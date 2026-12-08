-- 0369: A threshold on a derived metric is tried against history.
--
-- A threshold on a derived metric judges its current value: a counter rate and a time in state over the
-- hour ending at the last whole minute, a sum at the last whole minute (derived_current(), 0282). The
-- backtest (0364) replayed only a measured metric, the last of each minute, and answered a derived one
-- cannot_try. These are the thresholds most worth trying: "parts per hour below 5" is guessed as much as
-- a temperature is.
--
--   * threshold_trigger_past_read() gives a derived metric, at every instant of the window, the value
--     derived_current() would have given then. It reads the inputs' minutes once for the window and
--     the hour before it, carries each value as telemetry_carried() does, from a seed found by its rule,
--     computes each minute as derived_series() does at one minute, and folds the hour before each
--     instant as derived_current() does. A measured metric is read as 0364 read it.
--   * backtest_automation() counts a derived metric against its bound by what it costs: each input
--     twice, over the window and the minutes its value looks back, so that a draft at the bound on a
--     few devices costs what a measured one does. The refusal's suggestions fit by the same count.
--
-- Redefines public.threshold_trigger_past_read: 0369 reads a derived metric's value at each instant from
--   its inputs' minutes, where 0364 refused it; a measured metric is read as 0364 read it
-- Redefines public.backtest_automation: 0369 counts a derived metric's inputs against the bound, twice,
--   and the minutes before the window they are read over
--
-- Reasoning: supabase/README.md, "A threshold on a derived metric is tried against history (0369)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The `threshold` trigger's past read
-- -------------------------------------------------------------------------------------------------
-- 0364's, with a derived metric read. Each pair at every instant of a window, p_from to p_to, whole
-- minutes.
--
-- A measured metric: the value an instant judges is the last of the minute that ends at it, carried
-- forward through quiet minutes as telemetry_gapfill() carries it. The value carried in is the newest
-- reading before the window within 14 days, the raw readings the live read sees by default, as a run at
-- p_from would have read it. A row for each instant a pair's value is new, and one at p_from for the
-- value carried in. `brushed` is a value the minute held that breached when its last did not: its
-- maximum for `above`, its minimum for `below`. Each metric asks the historian for its hours, then its
-- minutes; NULL and NaN are no reading.
--
-- A derived metric: the value derived_current() gives at the instant, the mean of the hour of minutes
-- before it for a rate and a time in state, the minute before it for a sum. Its inputs' minutes are read
-- as they are, at once for every device, as a measured metric's are; each value is carried to the next
-- as telemetry_carried() carries it, which re-aggregates the minutes on the historian and costs about
-- twice as much. A row for each instant its value is new; `brushed` is NULL, since a value computed from
-- whole minutes has nothing inside one.
CREATE OR REPLACE FUNCTION public.threshold_trigger_past_read(p_triggers jsonb, p_from timestamp with time zone,
                                                              p_to timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, instant timestamp with time zone,
               value double precision, breached boolean, judged jsonb, brushed double precision)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_carried CONSTANT interval := interval '14 days';
  -- As the live read: a metric's latest readings on this many devices or more are read whole.
  c_whole   CONSTANT integer := 150;
  -- How far before its first minute a read seeks each input's value first: telemetry_carried()'s 288
  -- one-minute buckets.
  c_lookback  CONSTANT interval := interval '288 minutes';
  v_metric  record;
  v_first   timestamp with time zone;
  v_last    timestamp with time zone;
  v_lo      timestamp with time zone;
  v_back    timestamp with time zone;
  v_since   timestamp with time zone;
  v_stale   text[];
  v_search  text[];
  v_hourless text[];
  v_h_asset text[];
  v_h_at    timestamp with time zone[];
  v_h_value double precision[];
  v_l_asset text[];
  v_l_at    timestamp with time zone[];
  v_l_value double precision[];
  v_s_asset text[];
  v_s_at    timestamp with time zone[];
  v_s_value double precision[];
  v_def     jsonb;
  v_kind    text;
  v_win     integer;
  v_names   text[];
  v_signs   integer[];
  v_states  text[];
  v_before  integer;
  v_rs      timestamp with time zone;
  v_seek    timestamp with time zone;
  v_seek_h  timestamp with time zone;
  v_sd_aid  text[];
  v_sd_mn   text[];
  v_sd_d    double precision[];
  v_sd_s    text[];
  v_lack_aid text[];
  v_lack_mn text[];
  v_m_asset text[];
  v_m_at    timestamp with time zone[];
  v_m_value double precision[];
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from
     OR date_bin(interval '1 minute', p_from, timestamptz 'epoch') <> p_from
     OR date_bin(interval '1 minute', p_to, timestamptz 'epoch') <> p_to THEN
    RAISE EXCEPTION 'threshold_trigger_past_read: p_from and p_to are whole minutes, p_from first'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The minute each end of the window judges, and the hour the minutes are read from.
  v_first := p_from - interval '1 minute';
  v_last := p_to - interval '1 minute';
  v_lo := date_bin(interval '1 hour', v_first - interval '1 hour', timestamptz 'epoch');
  -- A bound computed here, not in the query: postgres_fdw ships a parameter, and evaluates an interval's
  -- arithmetic itself, after fetching every hour.
  v_back := v_first - c_carried;
  FOR v_metric IN
    SELECT t.metric_name AS name, coalesce(bool_or(m.derivation IS NOT NULL), false) AS derived,
           min(t.id::text) AS first_trigger,
           array_agg(DISTINCT d.sparkplug_id) AS assets,
           jsonb_agg(jsonb_build_object('id', t.id, 'entity_id', t.entity_id, 'comparison', t.comparison,
                                        'threshold', t.threshold, 'sparkplug_id', d.sparkplug_id,
                                        'judged', jsonb_build_object('comparison', t.comparison, 'threshold', t.threshold))) AS pairs
      FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, comparison text, threshold double precision)
      JOIN public.devices d ON d.id = t.entity_id
      LEFT JOIN public.metric_catalog m ON m.name = t.metric_name
     WHERE d.sparkplug_id IS NOT NULL
     GROUP BY t.metric_name
     ORDER BY t.metric_name
  LOOP
    IF v_metric.derived THEN
      SELECT m.derivation INTO v_def FROM public.metric_catalog m WHERE m.name = v_metric.name;
      v_kind := v_def ->> 'kind';
      v_win := public.derived_window_minutes(v_def);
      IF v_win IS NULL THEN
        RAISE EXCEPTION '`%` is a derived metric of a kind a backtest cannot replay yet.', v_metric.name
          USING ERRCODE = 'feature_not_supported', DETAIL = v_metric.first_trigger || ' metric';
      END IF;
      IF v_kind = 'sum' THEN
        SELECT array_agg(i ->> 'metric' ORDER BY o), array_agg((i ->> 'sign')::integer ORDER BY o)
          INTO v_names, v_signs
          FROM jsonb_array_elements(v_def -> 'inputs') WITH ORDINALITY AS e(i, o);
      ELSE
        v_names := ARRAY[v_def ->> 'input'];
        v_signs := ARRAY[1];
      END IF;
      v_states := ARRAY(SELECT jsonb_array_elements_text(v_def -> 'states'));
      -- The minutes before an instant its value is computed from, and one more for a rate's first
      -- increase. They and the window's minutes are read at once, for every device.
      v_before := greatest(v_win, 1) + CASE WHEN v_kind = 'counter_rate' THEN 1 ELSE 0 END;
      -- The minutes read, from v_before before the first instant to the one before the last; the bounds
      -- are computed here, so postgres_fdw ships them as parameters.
      v_rs := p_from - make_interval(mins => v_before);
      v_seek := v_rs - c_lookback;
      v_seek_h := date_bin(interval '1 hour', v_seek, timestamptz 'epoch');

      -- Each input's value at the first minute read, by telemetry_carried()'s rule: its newest in the
      -- 288 minutes before, else its newest minute before those, else its newest hour before them.
      SELECT coalesce(array_agg(x.aid), '{}'), coalesce(array_agg(x.mn), '{}'), coalesce(array_agg(x.d), '{}'),
             coalesce(array_agg(x.s), '{}')
        INTO v_sd_aid, v_sd_mn, v_sd_d, v_sd_s
        FROM (SELECT t.asset_id AS aid, t.metric_name AS mn,
                     (array_agg(t.last_double ORDER BY t.bucket DESC) FILTER (WHERE t.last_double IS NOT NULL))[1] AS d,
                     coalesce((array_agg(t.last_string ORDER BY t.bucket DESC) FILTER (WHERE t.last_string IS NOT NULL))[1],
                              ((array_agg(t.last_bool ORDER BY t.bucket DESC) FILTER (WHERE t.last_bool IS NOT NULL))[1])::text) AS s
                FROM timescale.telemetry_1m t
               WHERE t.bucket >= v_seek AND t.bucket < v_rs
                 AND t.asset_id = ANY (v_metric.assets) AND t.metric_name = ANY (v_names)
               GROUP BY 1, 2) x;
      FOR v_seed_from IN 1..2 LOOP
        SELECT coalesce(array_agg(a.aid), '{}'), coalesce(array_agg(n.mn), '{}') INTO v_lack_aid, v_lack_mn
          FROM unnest(v_metric.assets) AS a(aid) CROSS JOIN unnest(v_names) AS n(mn)
         WHERE NOT EXISTS (SELECT 1 FROM unnest(v_sd_aid, v_sd_mn) AS s(aid, mn) WHERE s.aid = a.aid AND s.mn = n.mn);
        EXIT WHEN cardinality(v_lack_aid) = 0;
        -- The newest row of each, its values null or not, in one remote aggregate for them all.
        IF v_seed_from = 1 THEN
          SELECT v_sd_aid || coalesce(array_agg(x.aid), '{}'), v_sd_mn || coalesce(array_agg(x.mn), '{}'),
                 v_sd_d || coalesce(array_agg(x.d), '{}'), v_sd_s || coalesce(array_agg(x.s), '{}')
            INTO v_sd_aid, v_sd_mn, v_sd_d, v_sd_s
            FROM (SELECT t.asset_id AS aid, t.metric_name AS mn, (array_agg(t.last_double ORDER BY t.bucket DESC))[1] AS d,
                         coalesce((array_agg(t.last_string ORDER BY t.bucket DESC))[1],
                                  ((array_agg(t.last_bool ORDER BY t.bucket DESC))[1])::text) AS s
                    FROM timescale.telemetry_1m t
                   WHERE t.asset_id = ANY (v_lack_aid) AND t.metric_name = ANY (v_names) AND t.bucket < v_seek
                   GROUP BY 1, 2) x
           WHERE EXISTS (SELECT 1 FROM unnest(v_lack_aid, v_lack_mn) AS l(aid, mn) WHERE l.aid = x.aid AND l.mn = x.mn);
        ELSE
          SELECT v_sd_aid || coalesce(array_agg(x.aid), '{}'), v_sd_mn || coalesce(array_agg(x.mn), '{}'),
                 v_sd_d || coalesce(array_agg(x.d), '{}'), v_sd_s || coalesce(array_agg(x.s), '{}')
            INTO v_sd_aid, v_sd_mn, v_sd_d, v_sd_s
            FROM (SELECT t.asset_id AS aid, t.metric_name AS mn, (array_agg(t.last_double ORDER BY t.bucket DESC))[1] AS d,
                         coalesce((array_agg(t.last_string ORDER BY t.bucket DESC))[1],
                                  ((array_agg(t.last_bool ORDER BY t.bucket DESC))[1])::text) AS s
                    FROM timescale.telemetry_1h t
                   WHERE t.asset_id = ANY (v_lack_aid) AND t.metric_name = ANY (v_names) AND t.bucket < v_seek_h
                   GROUP BY 1, 2) x
           WHERE EXISTS (SELECT 1 FROM unnest(v_lack_aid, v_lack_mn) AS l(aid, mn) WHERE l.aid = x.aid AND l.mn = x.mn);
        END IF;
      END LOOP;

      -- Each minute's value, as derived_series() computes it at one minute: the minutes are read as
      -- they are, and each value is carried from the minute it starts at, or from the seed at the first
      -- minute read, to the next.
      IF v_kind = 'counter_rate' THEN
        -- The increase per hour: a fall is a reset, whose new value counts as the increase. The first
        -- minute with a value has none before it, so it has no increase.
        SELECT coalesce(array_agg(z.aid), '{}'), coalesce(array_agg(z.b), '{}'), coalesce(array_agg(z.v), '{}')
          INTO v_m_asset, v_m_at, v_m_value
          FROM (WITH r AS MATERIALIZED (
                  SELECT x.asset_id AS aid, x.bucket AS b, x.last_double AS d
                    FROM timescale.telemetry_1m x
                   WHERE x.asset_id = ANY (v_metric.assets) AND x.metric_name = ANY (v_names)
                     AND x.bucket >= v_rs AND x.bucket < p_to AND x.last_double IS NOT NULL
                ),
                k AS (
                  SELECT u.aid, u.b, u.d, lag(u.d) OVER w AS pd, coalesce(lead(u.b) OVER w, p_to) AS nb
                    FROM (SELECT s.aid, v_rs AS b, s.d FROM unnest(v_sd_aid, v_sd_d) AS s(aid, d)
                           WHERE s.d IS NOT NULL AND NOT EXISTS (SELECT 1 FROM r WHERE r.aid = s.aid AND r.b = v_rs)
                          UNION ALL
                          SELECT r.aid, r.b, r.d FROM r) u
                  WINDOW w AS (PARTITION BY u.aid ORDER BY u.b)
                )
                SELECT k.aid, g.b, (CASE WHEN k.d >= p.pv THEN k.d - p.pv ELSE k.d END) * 60 AS v
                  FROM k
                 CROSS JOIN LATERAL generate_series(k.b, k.nb - interval '1 minute', interval '1 minute') AS g(b)
                 CROSS JOIN LATERAL (SELECT CASE WHEN g.b = k.b THEN k.pd ELSE k.d END AS pv) p
                 WHERE p.pv IS NOT NULL) z;
      ELSIF v_kind = 'time_in_state' THEN
        -- 1 for a minute whose state is one of the states, else 0.
        SELECT coalesce(array_agg(z.aid), '{}'), coalesce(array_agg(z.b), '{}'), coalesce(array_agg(z.v), '{}')
          INTO v_m_asset, v_m_at, v_m_value
          FROM (WITH r AS MATERIALIZED (
                  SELECT x.asset_id AS aid, x.bucket AS b, coalesce(x.last_string, x.last_bool::text) AS s
                    FROM timescale.telemetry_1m x
                   WHERE x.asset_id = ANY (v_metric.assets) AND x.metric_name = ANY (v_names)
                     AND x.bucket >= v_rs AND x.bucket < p_to AND (x.last_string IS NOT NULL OR x.last_bool IS NOT NULL)
                ),
                k AS (
                  SELECT u.aid, u.b, u.s, coalesce(lead(u.b) OVER (PARTITION BY u.aid ORDER BY u.b), p_to) AS nb
                    FROM (SELECT s.aid, v_rs AS b, s.s FROM unnest(v_sd_aid, v_sd_s) AS s(aid, s)
                           WHERE s.s IS NOT NULL AND NOT EXISTS (SELECT 1 FROM r WHERE r.aid = s.aid AND r.b = v_rs)
                          UNION ALL
                          SELECT r.aid, r.b, r.s FROM r) u
                )
                SELECT k.aid, g.b, CASE WHEN k.s = ANY (v_states) THEN 1 ELSE 0 END::double precision AS v
                  FROM k
                 CROSS JOIN LATERAL generate_series(k.b, k.nb - interval '1 minute', interval '1 minute') AS g(b)) z;
      ELSE
        -- The signed sum of the minute's last values, only where every input has a value, and none
        -- in a minute whose readings of an input have no mean.
        SELECT coalesce(array_agg(z.aid), '{}'), coalesce(array_agg(z.b), '{}'), coalesce(array_agg(z.v), '{}')
          INTO v_m_asset, v_m_at, v_m_value
          FROM (WITH r AS MATERIALIZED (
                  SELECT x.asset_id AS aid, x.metric_name AS mn, x.bucket AS b, x.last_double AS d,
                         x.sum_double / nullif(x.n_double, 0) AS a
                    FROM timescale.telemetry_1m x
                   WHERE x.asset_id = ANY (v_metric.assets) AND x.metric_name = ANY (v_names)
                     AND x.bucket >= v_rs AND x.bucket < p_to
                ),
                k AS (
                  SELECT u.aid, u.mn, u.b, u.d, coalesce(lead(u.b) OVER (PARTITION BY u.aid, u.mn ORDER BY u.b), p_to) AS nb
                    FROM (SELECT s.aid, s.mn, v_rs AS b, s.d FROM unnest(v_sd_aid, v_sd_mn, v_sd_d) AS s(aid, mn, d)
                           WHERE s.d IS NOT NULL
                             AND NOT EXISTS (SELECT 1 FROM r WHERE r.aid = s.aid AND r.mn = s.mn AND r.b = v_rs AND r.d IS NOT NULL)
                          UNION ALL
                          SELECT r.aid, r.mn, r.b, r.d FROM r WHERE r.d IS NOT NULL) u
                )
                SELECT k.aid, g.b, sum(i.sg * k.d) AS v
                  FROM k
                 CROSS JOIN LATERAL generate_series(k.b, k.nb - interval '1 minute', interval '1 minute') AS g(b)
                  JOIN unnest(v_names, v_signs) AS i(mn, sg) ON i.mn = k.mn
                 WHERE NOT EXISTS (SELECT 1 FROM r WHERE r.a IS NULL AND r.aid = k.aid AND r.mn = k.mn AND r.b = g.b)
                 GROUP BY k.aid, g.b
                HAVING count(*) = cardinality(v_names)) z;
      END IF;

      -- An instant's value is the mean of the minutes in the window before it, derived_current()'s
      -- fold: the hour, or the one minute of a sum. A row where it is new.
      RETURN QUERY
      WITH v AS (
        SELECT m.aid, m.b + interval '1 minute' AS instant,
               avg(m.v) OVER (PARTITION BY m.aid ORDER BY m.b
                              RANGE BETWEEN make_interval(mins => greatest(v_win, 1) - 1) PRECEDING AND CURRENT ROW) AS v
          FROM unnest(v_m_asset, v_m_at, v_m_value) AS m(aid, b, v)
      ),
      n AS (
        SELECT v.aid, v.instant, v.v, lag(v.v) OVER (PARTITION BY v.aid ORDER BY v.instant) AS pv
          FROM v
         WHERE v.instant >= p_from AND v.instant <= p_to AND v.v IS NOT NULL AND v.v <> 'NaN'::double precision
      )
      SELECT t.id, t.entity_id, v_metric.name, n.instant, n.v,
             CASE t.comparison WHEN 'above' THEN n.v > t.threshold ELSE n.v < t.threshold END,
             t.judged, NULL::double precision
        FROM jsonb_to_recordset(v_metric.pairs) AS t(id uuid, entity_id uuid, comparison text, threshold double precision,
                                                      sparkplug_id text, judged jsonb)
        JOIN n ON n.aid = t.sparkplug_id
       WHERE n.pv IS DISTINCT FROM n.v;
      CONTINUE;
    END IF;
    -- Each device's newest hour before the minutes.
    SELECT coalesce(array_agg(x.asset_id), '{}'), coalesce(array_agg(x.read_at), '{}'), coalesce(array_agg(x.last_double), '{}')
      INTO v_h_asset, v_h_at, v_h_value
      FROM (SELECT y.asset_id, max(y.bucket) AS read_at, (array_agg(y.last_double ORDER BY y.bucket DESC))[1] AS last_double
              FROM timescale.telemetry_1h y
             WHERE y.metric_name = v_metric.name AND y.asset_id = ANY (v_metric.assets)
               AND y.bucket >= v_back AND y.bucket < v_lo
               AND y.last_double IS NOT NULL AND y.last_double <> 'NaN'::double precision
             GROUP BY y.asset_id) x;
    -- A device whose hours stop short of the minutes was silent, or its last hours were never rolled up:
    -- a stop longer than the rollup's refresh reaches back leaves them so for good. Its latest reading,
    -- if older than the minutes, is the newest; else the newest minute since its newest hour is.
    v_l_asset := '{}';
    v_l_at := '{}';
    v_l_value := '{}';
    v_s_asset := '{}';
    v_s_at := '{}';
    v_s_value := '{}';
    SELECT coalesce(array_agg(a.asset_id), '{}') INTO v_stale
      FROM unnest(v_metric.assets) AS a(asset_id)
     WHERE NOT EXISTS (SELECT 1 FROM unnest(v_h_asset, v_h_at) AS h(asset_id, read_at)
                        WHERE h.asset_id = a.asset_id AND h.read_at >= v_lo - interval '1 hour');
    IF cardinality(v_stale) > 0 THEN
      IF cardinality(v_stale) < c_whole THEN
        SELECT coalesce(array_agg(l.asset_id), '{}'), coalesce(array_agg(l."time"), '{}'), coalesce(array_agg(l.val_double), '{}')
          INTO v_l_asset, v_l_at, v_l_value
          FROM timescale.telemetry_latest l
         WHERE l.metric_name = v_metric.name AND l.asset_id = ANY (v_stale);
      ELSE
        WITH w AS MATERIALIZED (
          SELECT x.asset_id, x."time", x.val_double FROM timescale.telemetry_latest x WHERE x.metric_name = v_metric.name
        )
        SELECT coalesce(array_agg(l.asset_id), '{}'), coalesce(array_agg(l."time"), '{}'), coalesce(array_agg(l.val_double), '{}')
          INTO v_l_asset, v_l_at, v_l_value
          FROM w l
         WHERE l.asset_id = ANY (v_stale);
      END IF;
      -- The devices with an hour search after the oldest of their newest hours; those with none, all 14
      -- days, apart, so that one new device does not take the others' search back with it.
      SELECT coalesce(array_agg(s.asset_id) FILTER (WHERE h.read_at IS NOT NULL), '{}'),
             coalesce(array_agg(s.asset_id) FILTER (WHERE h.read_at IS NULL), '{}'),
             min(h.read_at) + interval '1 hour'
        INTO v_search, v_hourless, v_since
        FROM unnest(v_stale) AS s(asset_id)
        LEFT JOIN unnest(v_h_asset, v_h_at) AS h(asset_id, read_at) ON h.asset_id = s.asset_id
       WHERE NOT EXISTS (SELECT 1 FROM unnest(v_l_asset, v_l_at) AS l(asset_id, read_at)
                          WHERE l.asset_id = s.asset_id AND l.read_at < v_lo);
      IF cardinality(v_search) > 0 THEN
        SELECT coalesce(array_agg(x.asset_id), '{}'), coalesce(array_agg(x.read_at), '{}'), coalesce(array_agg(x.last_double), '{}')
          INTO v_s_asset, v_s_at, v_s_value
          FROM (SELECT y.asset_id, max(y.bucket) AS read_at, (array_agg(y.last_double ORDER BY y.bucket DESC))[1] AS last_double
                  FROM timescale.telemetry_1m y
                 WHERE y.metric_name = v_metric.name AND y.asset_id = ANY (v_search)
                   AND y.bucket >= v_since AND y.bucket < v_lo
                   AND y.last_double IS NOT NULL AND y.last_double <> 'NaN'::double precision
                 GROUP BY y.asset_id) x;
      END IF;
      IF cardinality(v_hourless) > 0 THEN
        SELECT v_s_asset || coalesce(array_agg(x.asset_id), '{}'), v_s_at || coalesce(array_agg(x.read_at), '{}'),
               v_s_value || coalesce(array_agg(x.last_double), '{}')
          INTO v_s_asset, v_s_at, v_s_value
          FROM (SELECT y.asset_id, max(y.bucket) AS read_at, (array_agg(y.last_double ORDER BY y.bucket DESC))[1] AS last_double
                  FROM timescale.telemetry_1m y
                 WHERE y.metric_name = v_metric.name AND y.asset_id = ANY (v_hourless)
                   AND y.bucket >= v_back AND y.bucket < v_lo
                   AND y.last_double IS NOT NULL AND y.last_double <> 'NaN'::double precision
                 GROUP BY y.asset_id) x;
      END IF;
    END IF;
    RETURN QUERY
    WITH m AS MATERIALIZED (
      SELECT x.asset_id, x.bucket, x.last_double, x.min_double, x.max_double
        FROM timescale.telemetry_1m x
       WHERE x.metric_name = v_metric.name AND x.asset_id = ANY (v_metric.assets)
         AND x.bucket >= v_lo AND x.bucket <= v_last
         AND x.last_double IS NOT NULL AND x.last_double <> 'NaN'::double precision
    ),
    carried AS (
      SELECT DISTINCT ON (y.asset_id) y.asset_id, y.last_double
        FROM (SELECT m.asset_id, m.bucket AS read_at, m.last_double FROM m WHERE m.bucket < v_first
              UNION ALL
              SELECT h.asset_id, h.read_at, h.last_double FROM unnest(v_h_asset, v_h_at, v_h_value) AS h(asset_id, read_at, last_double)
              UNION ALL
              SELECT f.asset_id, f.read_at, f.last_double FROM unnest(v_s_asset, v_s_at, v_s_value) AS f(asset_id, read_at, last_double)
              UNION ALL
              SELECT l.asset_id, l.read_at, l.last_double FROM unnest(v_l_asset, v_l_at, v_l_value) AS l(asset_id, read_at, last_double)
               WHERE l.read_at < v_lo AND l.read_at >= v_back
                 AND l.last_double IS NOT NULL AND l.last_double <> 'NaN'::double precision) y
       ORDER BY y.asset_id, y.read_at DESC
    ),
    o AS (
      SELECT m.asset_id, m.bucket + interval '1 minute' AS instant, m.last_double, m.min_double, m.max_double
        FROM m
       WHERE m.bucket >= v_first
      UNION ALL
      SELECT c.asset_id, p_from, c.last_double, NULL::double precision, NULL::double precision
        FROM carried c
       WHERE NOT EXISTS (SELECT 1 FROM m WHERE m.asset_id = c.asset_id AND m.bucket = v_first)
    )
    SELECT t.id, t.entity_id, v_metric.name, o.instant, o.last_double,
           CASE t.comparison WHEN 'above' THEN o.last_double > t.threshold ELSE o.last_double < t.threshold END,
           t.judged,
           CASE WHEN t.comparison = 'above' AND NOT o.last_double > t.threshold AND o.max_double > t.threshold
                     AND o.max_double <> 'NaN'::double precision THEN o.max_double
                WHEN t.comparison = 'below' AND NOT o.last_double < t.threshold AND o.min_double < t.threshold THEN o.min_double
           END
      FROM jsonb_to_recordset(v_metric.pairs) AS t(id uuid, entity_id uuid, comparison text, threshold double precision,
                                                    sparkplug_id text, judged jsonb)
      JOIN o ON o.asset_id = t.sparkplug_id;
  END LOOP;
END
$$;

ALTER FUNCTION public.threshold_trigger_past_read(jsonb, timestamp with time zone, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.threshold_trigger_past_read(jsonb, timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.threshold_trigger_past_read(jsonb, timestamp with time zone, timestamp with time zone) IS
  'The `threshold` trigger''s past read: for each trigger given, at every whole minute from p_from to p_to, '
  'the value its device''s metric had, whether it breached, and the comparison and threshold judged against. '
  'A measured metric''s value is the last of the minute ending then, carried through quiet minutes and into '
  'the window from the newest reading before it within 14 days, with a value the minute held that breached '
  'when its last did not. A derived metric''s is the value derived_current() gave then, from its inputs'' '
  'minutes over the window and the hour before it. A row where the value is new, and one at p_from for a '
  'measured value carried in (0364, 0369).';

-- -------------------------------------------------------------------------------------------------
-- 2. The bound
-- -------------------------------------------------------------------------------------------------
-- 0364's, with a derived metric counted by what its past read reads.
--
-- A draft of one automation, saved or not, judged at every whole minute of a window as the evaluator
-- would have judged it, and nothing written. The save's preview checks it first, as the caller: a
-- Shopfloor Manager or an Administrator, the second factor where the switch asks for it, and every
-- reason the save gives. Runs as the owner, as apply_automations() does, because a type's functions are
-- no API role's; what it reads is the devices and the telemetry every signed-in role reads.
--
-- Each past read answers the instants a pair's value is new. A run of instants with one verdict is one
-- step of automation_hold(), a minute apart. A pair with no reading has no step.
CREATE OR REPLACE FUNCTION public.backtest_automation(p_doc jsonb, p_from timestamp with time zone,
                                                      p_to timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  -- Pairs times minutes one backtest reads at most, from its cost at 1,000 devices (supabase/README.md,
  -- "A draft automation is tried against history (0364)"), a derived metric's inputs counted twice
  -- ("A threshold on a derived metric is tried against history (0369)").
  c_most    CONSTANT bigint := 500000;
  -- An occurrence that stops within this is short: the sign of an alarm that fires and clears again.
  c_short   CONSTANT integer := 120;
  -- How many occurrences, and how many near misses, the result lists. Its counts cover them all.
  c_listed  CONSTANT integer := 500;
  v_checked jsonb;
  v_reasons jsonb;
  v_canon   jsonb;
  v_first   timestamp with time zone;
  v_last    timestamp with time zone;
  v_minutes bigint;
  v_live    bigint;
  v_series  bigint;
  v_weight  bigint;
  v_fixed   bigint;
  v_dearest bigint;
  v_fits    bigint;
  v_triggers jsonb;
  v_by_type jsonb;
  v_message text;
  v_detail  text;
  v_result  jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may try an automation against history.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN
    RAISE EXCEPTION 'backtest_automation: p_to (%) must be after p_from (%)', p_to, p_from
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Every whole minute of the window, up to the last the historian holds whole.
  v_first := date_bin(interval '1 minute', p_from, timestamptz 'epoch');
  IF v_first < p_from THEN
    v_first := v_first + interval '1 minute';
  END IF;
  v_last := date_bin(interval '1 minute', least(p_to, now()), timestamptz 'epoch');
  IF v_last < v_first THEN
    RAISE EXCEPTION 'backtest_automation: the window holds no whole minute before now'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_minutes := (extract(epoch FROM v_last - v_first) / 60)::bigint + 1;

  -- The save's own check: every reason the draft is refused for.
  v_checked := public.apply_automations(p_doc, true);
  SELECT coalesce(jsonb_agg(r), '[]'::jsonb) INTO v_reasons
    FROM jsonb_array_elements(v_checked) c, jsonb_array_elements(coalesce(c -> 'reasons', '[]'::jsonb)) r;
  IF jsonb_array_length(v_reasons) > 0 THEN
    RETURN jsonb_build_object('status', 'refused', 'reasons', v_reasons);
  END IF;
  -- From here on, what is answered is what a backtest cannot try: the save would take the draft.
  IF jsonb_array_length(p_doc) <> 1 THEN
    RETURN jsonb_build_object('status', 'cannot_try', 'reasons', jsonb_build_array(public.automation_reason('$', CASE jsonb_array_length(p_doc)
      WHEN 0 THEN 'The file holds no automation. Write the one to try.'
      ELSE format('A backtest tries one automation, and this file holds %s. Keep the one to try.', jsonb_array_length(p_doc)) END)));
  END IF;

  v_canon := public.automations_parse(p_doc) -> 0 -> 'canon';
  -- Each trigger row as a type's read takes it, with an id of its own for this backtest.
  SELECT coalesce(jsonb_agg(r || jsonb_build_object(
           'id', md5(format('backtest:%s:%s', r ->> 'position', r ->> 'device_position'))::uuid,
           'automation_id', NULL) ORDER BY (r ->> 'position')::integer, (r ->> 'device_position')::integer), '[]'::jsonb)
    INTO v_triggers
    FROM jsonb_array_elements(v_canon -> 'rows') r;

  -- What cannot be replayed: a condition, a type that fires from a queue, a type with no past read.
  SELECT coalesce(jsonb_agg(x.reason ORDER BY x.path), '[]'::jsonb) INTO v_reasons
    FROM (SELECT '$[0].conditions' AS path, public.automation_reason('$[0].conditions',
                   'A condition is checked at the run a trigger is due at, and no condition type can check a past one yet. Try the automation without its conditions.') AS reason
           WHERE jsonb_array_length(v_canon -> 'conditions') > 0
          UNION ALL
          SELECT '$[0].triggers', public.automation_reason('$[0].triggers', 'It has no trigger to try. Add one.')
           WHERE jsonb_array_length(v_triggers) = 0
          UNION ALL
          SELECT DISTINCT format('$[0].triggers[%s].trigger', t ->> 'position'),
                 public.automation_reason(format('$[0].triggers[%s].trigger', t ->> 'position'), CASE
                   WHEN y.fires_from = 'queue' THEN format('A `%s` trigger fires once for each event, from a queue, so it has no past to replay.', y.name)
                   ELSE format('A `%s` trigger cannot be tried against history yet.', y.name) END)
            FROM jsonb_array_elements(v_triggers) t
            JOIN public.automation_types y ON y.name = t ->> 'kind'
           WHERE y.past_read_function IS NULL) x;
  IF jsonb_array_length(v_reasons) > 0 THEN
    RETURN jsonb_build_object('status', 'cannot_try', 'reasons', v_reasons);
  END IF;

  -- Pairs times minutes: a trigger row with no device is every live device. A threshold on a derived
  -- metric reads its inputs, each over the window and the minutes before it the value looks back over.
  -- An input's minute, read and computed, costs two to three times a measured one, and gives a row only
  -- where the value changes: counted as twice as many pairs as it has inputs, over that many more
  -- minutes, a draft at the bound on a few devices costs what a measured one does.
  SELECT count(*) INTO v_live FROM public.devices d WHERE NOT coalesce(d.is_archived, false);
  SELECT coalesce(sum(c.n), 0), coalesce(sum(c.n * c.inputs), 0), coalesce(sum(c.n * c.inputs * c.before), 0),
         coalesce(max(c.inputs * (v_minutes + c.before)), v_minutes)
    INTO v_series, v_weight, v_fixed, v_dearest
    FROM (SELECT CASE WHEN jsonb_typeof(t -> 'entity_id') = 'string' THEN 1 ELSE v_live END AS n,
                 CASE WHEN m.derivation IS NULL THEN 1 ELSE 2 * coalesce(jsonb_array_length(m.derivation -> 'inputs'), 1) END AS inputs,
                 coalesce(public.derived_window_minutes(m.derivation), 0) AS before
            FROM jsonb_array_elements(v_triggers) t
            LEFT JOIN public.metric_catalog m
              ON m.name = t ->> 'metric_name' AND m.derivation IS NOT NULL AND t ->> 'kind' = 'threshold') c;
  IF v_weight * v_minutes + v_fixed > c_most THEN
    -- The longest window the pairs fit, if one minute does.
    v_fits := (c_most - v_fixed) / greatest(v_weight, 1);
    RETURN jsonb_build_object('status', 'cannot_try', 'reasons', jsonb_build_array(public.automation_reason('$[0].triggers', format(
      'This tries %s over %s minutes, %s pair-minutes%s, and a backtest reads at most %s. Name %s%s.',
      CASE WHEN v_series = 1 THEN 'one device and metric' ELSE to_char(v_series, 'FM999,999,999') || ' devices and metrics' END,
      to_char(v_minutes, 'FM999,999,999'), to_char(v_weight * v_minutes + v_fixed, 'FM999,999,999,999'),
      CASE WHEN v_weight > v_series OR v_fixed > 0 THEN ' counting each input of a derived metric twice' ELSE '' END,
      to_char(c_most, 'FM999,999,999'),
      CASE WHEN c_most / v_dearest >= 1 THEN 'at most ' || to_char(c_most / v_dearest, 'FM999,999') || ' of them over this window'
           ELSE 'one device' END,
      CASE WHEN v_fits >= 2880 THEN ', or try a window of at most ' || (v_fits / 1440)::text || ' days'
           WHEN v_fits >= 1440 THEN ', or try a window of at most a day'
           WHEN v_fits >= 120 THEN ', or try a window of at most ' || (v_fits / 60)::text || ' hours'
           WHEN v_fits >= 1 THEN ', or try a window of at most ' || v_fits::text || ' minutes'
           ELSE '' END))));
  END IF;

  SELECT jsonb_object_agg(k.kind, k.triggers) INTO v_by_type
    FROM (SELECT t ->> 'kind' AS kind, jsonb_agg(t) AS triggers FROM jsonb_array_elements(v_triggers) t GROUP BY 1) k;

  BEGIN
    WITH
      -- Each instant a pair's value is new, with the verdict carried to it from the one before.
      o AS (
        SELECT r.trigger_id, r.entity_id, r.metric_name, r.instant, r.value, r.breached, r.brushed,
               lag(r.breached) OVER (PARTITION BY r.trigger_id, r.entity_id, r.metric_name ORDER BY r.instant) AS before
          FROM public.automation_past_readings(v_by_type, v_first, v_last) r
         WHERE r.breached IS NOT NULL
      ),
      -- The instants that matter, in one pass over every reading: where the verdict changed, and a
      -- crossing inside one minute that the minute's last value does not show.
      marks AS MATERIALIZED (
        SELECT o.trigger_id::text || o.entity_id::text || o.metric_name AS pair, o.trigger_id, o.entity_id, o.metric_name,
               o.instant, o.value, o.breached, o.brushed, o.before IS DISTINCT FROM o.breached AS changed,
               o.brushed IS NOT NULL AND NOT o.breached AND NOT coalesce(o.before, false) AS within
          FROM o
         WHERE o.before IS DISTINCT FROM o.breached
            OR (o.brushed IS NOT NULL AND NOT o.breached AND NOT coalesce(o.before, false))
      ),
      -- A run of instants with one verdict: from an instant whose verdict changed to the one before the next.
      runs AS (
        SELECT m.pair, m.trigger_id, m.entity_id, m.metric_name, m.instant, m.breached, m.value,
               coalesce(lead(m.instant) OVER (PARTITION BY m.pair ORDER BY m.instant) - interval '1 minute', v_last) AS until
          FROM marks m
         WHERE m.changed
      ),
      pairs AS (
        SELECT DISTINCT u.pair, u.trigger_id, u.entity_id, u.metric_name, t.hold_seconds, t."position"
          FROM runs u JOIN jsonb_to_recordset(v_triggers) AS t(id uuid, hold_seconds integer, "position" integer) ON t.id = u.trigger_id
      ),
      h AS MATERIALIZED (
        SELECT x.pair, x.started_at, x.fired_at, x.ended_at
          FROM public.automation_hold(
                 (SELECT coalesce(jsonb_agg(jsonb_build_object('pair', p.pair, 'hold_seconds', p.hold_seconds)), '[]'::jsonb) FROM pairs p),
                 (SELECT coalesce(jsonb_agg(jsonb_build_object('pair', u.pair, 'at', u.instant, 'until', u.until,
                                                               'breached', u.breached)), '[]'::jsonb) FROM runs u),
                 interval '1 minute') x
      ),
      -- What it would have raised, and the value that crossed: the reading its breach began with.
      occ AS (
        SELECT p.entity_id, p.metric_name, p."position", h.fired_at AS start, h.ended_at AS stop,
               extract(epoch FROM coalesce(h.ended_at, v_last) - h.fired_at)::bigint AS seconds, u.value
          FROM h JOIN pairs p ON p.pair = h.pair
          LEFT JOIN runs u ON u.pair = h.pair AND u.instant = h.started_at
         WHERE h.fired_at IS NOT NULL
      ),
      -- A breach that stopped before its `for`, and a crossing inside one minute.
      near AS (
        SELECT p.entity_id, p.metric_name, p."position", 'held_short' AS kind, h.started_at AS start, h.ended_at AS stop,
               extract(epoch FROM h.ended_at - h.started_at)::bigint AS seconds, u.value
          FROM h JOIN pairs p ON p.pair = h.pair
          LEFT JOIN runs u ON u.pair = h.pair AND u.instant = h.started_at
         WHERE h.fired_at IS NULL AND h.ended_at IS NOT NULL
        UNION ALL
        SELECT m.entity_id, m.metric_name, t."position", 'within_a_minute', m.instant - interval '1 minute', m.instant,
               60::bigint, m.brushed
          FROM marks m JOIN jsonb_to_recordset(v_triggers) AS t(id uuid, "position" integer) ON t.id = m.trigger_id
         WHERE m.within
      ),
      named AS (
        SELECT d.id, d.name FROM public.devices d
         WHERE d.id IN (SELECT occ.entity_id FROM occ UNION SELECT near.entity_id FROM near)
      ),
      by_device AS (
        SELECT e.entity_id, count(*) FILTER (WHERE e.occurrence) AS occurrences,
               coalesce(sum(e.seconds) FILTER (WHERE e.occurrence), 0) AS seconds,
               count(*) FILTER (WHERE e.occurrence AND e.stop IS NOT NULL AND e.seconds < c_short) AS short,
               count(*) FILTER (WHERE NOT e.occurrence) AS near_misses
          FROM (SELECT occ.entity_id, true AS occurrence, occ.stop, occ.seconds FROM occ
                UNION ALL SELECT near.entity_id, false, near.stop, near.seconds FROM near) e
         GROUP BY e.entity_id
      )
    SELECT jsonb_build_object(
      'read', (SELECT count(*) FROM pairs),
      'count', (SELECT count(*) FROM occ),
      'seconds', (SELECT coalesce(sum(occ.seconds), 0) FROM occ),
      'short', (SELECT count(*) FROM occ WHERE occ.stop IS NOT NULL AND occ.seconds < c_short),
      'still_firing', (SELECT count(*) FROM occ WHERE occ.stop IS NULL),
      'near_misses', jsonb_build_object(
        'count', (SELECT count(*) FROM near),
        'held_short', (SELECT count(*) FROM near WHERE near.kind = 'held_short'),
        'within_a_minute', (SELECT count(*) FROM near WHERE near.kind = 'within_a_minute'),
        'listed', (SELECT coalesce(jsonb_agg(to_jsonb(z) ORDER BY z.start, z.device_name, z.metric), '[]'::jsonb)
                     FROM (SELECT near.entity_id AS device, n.name AS device_name, near.metric_name AS metric,
                                  near."position" AS trigger, near.kind, near.start, near.stop AS "end", near.seconds, near.value
                             FROM near LEFT JOIN named n ON n.id = near.entity_id
                            ORDER BY near.start, n.name, near.metric_name LIMIT c_listed) z)),
      'occurrences', (SELECT coalesce(jsonb_agg(to_jsonb(z) ORDER BY z.start, z.device_name, z.metric), '[]'::jsonb)
                        FROM (SELECT occ.entity_id AS device, n.name AS device_name, occ.metric_name AS metric,
                                     occ."position" AS trigger, occ.start, occ.stop AS "end", occ.seconds, occ.value
                                FROM occ LEFT JOIN named n ON n.id = occ.entity_id
                               ORDER BY occ.start, n.name, occ.metric_name LIMIT c_listed) z),
      'devices', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                           'device', b.entity_id, 'name', n.name, 'occurrences', b.occurrences, 'seconds', b.seconds,
                           'short', b.short, 'near_misses', b.near_misses)
                         ORDER BY b.occurrences DESC, b.seconds DESC, b.near_misses DESC, n.name), '[]'::jsonb)
                    FROM by_device b LEFT JOIN named n ON n.id = b.entity_id))
      INTO v_result;
  EXCEPTION WHEN feature_not_supported THEN
    -- A past read refuses a trigger it cannot read: the detail is the trigger's id, then, after a
    -- space, the key the refusal is about, if it names one.
    GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
    RETURN jsonb_build_object('status', 'cannot_try', 'reasons', jsonb_build_array(public.automation_reason(
      coalesce((SELECT format('$[0].triggers[%s]', t ->> 'position') || coalesce('.' || nullif(split_part(v_detail, ' ', 2), ''), '')
                  FROM jsonb_array_elements(v_triggers) t
                 WHERE t ->> 'id' = split_part(v_detail, ' ', 1) LIMIT 1), '$[0].triggers'), v_message)));
  END;

  RETURN jsonb_build_object('status', 'tried', 'from', v_first, 'to', v_last, 'minutes', v_minutes,
                            'every_seconds', 60, 'series', v_series, 'short_seconds', c_short, 'listed_at_most', c_listed)
         || v_result;
END
$$;

ALTER FUNCTION public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone) TO authenticated;

COMMENT ON FUNCTION public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone) IS
  'Tries a draft of one automation against history: judged at every whole minute from p_from to p_to, '
  'or now, as the evaluator would have judged it, through each trigger type''s past read and '
  'automation_hold(). Writes nothing and sends nothing. Checked first by apply_automations(p_doc, true), '
  'so it refuses whom and what the save refuses, with the same reasons, as {status: refused, reasons}. '
  'What only a backtest cannot try (a file of other than one automation, a condition, a type that cannot '
  'be replayed, a derived metric of a kind it cannot replay, more than 500,000 pairs times minutes, each '
  'input of a derived metric counted twice over the window and the minutes its value looks back) is '
  '{status: cannot_try, reasons}. Otherwise {status: tried, from, to, minutes, series, read, count, seconds, '
  'short, still_firing, occurrences, near_misses, devices} (0364, 0369).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text := 'public.threshold_trigger_past_read(jsonb, timestamp with time zone, timestamp with time zone)';
  v_src text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.automation_types
                  WHERE name = 'threshold' AND past_read_function = 'threshold_trigger_past_read') THEN
    RAISE EXCEPTION '0369: threshold does not name its past read';
  END IF;
  IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0369: an API role may execute %', v_fn;
  END IF;
  -- A derived metric is read over the window its live value is computed over, and a measured one as 0364
  -- read it.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_fn::regprocedure;
  IF position('public.derived_window_minutes(' IN v_src) = 0 OR position('= ANY (v_names)' IN v_src) = 0
     OR position('timescale.telemetry_latest' IN v_src) = 0 OR position('timescale.telemetry_1h' IN v_src) = 0 THEN
    RAISE EXCEPTION '0369: threshold_trigger_past_read() does not read a derived metric from its inputs and a measured one from its minutes';
  END IF;

  -- The backtest counts a derived metric's inputs against its bound, and is still 0364's: the save's
  -- preview, the hold, signed-in roles alone, SECURITY DEFINER and pinned.
  v_fn := 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)';
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_fn::regprocedure;
  IF position('public.derived_window_minutes(m.derivation)' IN v_src) = 0
     OR position('public.automation_hold(' IN v_src) = 0 OR position('public.apply_automations(p_doc, true)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0369: backtest_automation() does not count a derived metric''s inputs against its bound';
  END IF;
  IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0369: % is not for signed-in roles alone', v_fn;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                    AND p.proconfig @> ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0369: % is not SECURITY DEFINER with its search_path pinned', v_fn;
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
