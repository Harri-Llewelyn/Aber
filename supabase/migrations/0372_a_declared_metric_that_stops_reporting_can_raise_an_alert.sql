-- 0372: A declared metric that stops reporting can raise an alert.
--
-- A sensor that fails on a working machine shows as a flat line nobody looks at: the device stays
-- online, and only that metric goes quiet. Nothing detected it. Now a site can write an automation
-- with a `stopped_reporting` trigger, and it attaches as 0360 lets a type attach: its parse, read and
-- words functions and its row. Nothing is switched on: a fresh install has no automation.
--
--   * It watches each metric a device's last birth declared, on devices that are online and modelled
--     (a schema attached): every such device when the trigger names none, or the ones it names. A
--     trigger may name one `metric`. A declared metric whose birth stated no value the historian keeps
--     (a template, a data set, a null) is not watched.
--   * A metric has stopped when its device has gone on reporting for `intervals` of its intervals (3
--     when left out) since the metric was last sent, in a reading or in a birth. A series the
--     historian no longer holds counts as stopped from its birth. A device that reports nothing at all
--     is left as it was, so an ingestion outage raises nothing here.
--   * A device's interval is learned from the historian's hourly rollups over the last day: for each
--     series, the median number of readings in an hour it restated a single value through, and the
--     device's slowest series sets it. A device that only reports changes shows no such hour, so it is
--     not judged.
--   * It is judged at the evaluator's runs on a whole five minutes. Between them its pairs stay as they
--     are, and the historian is not asked. A pair that leaves what the rule covers (its device goes
--     offline or loses its schemas, or stops declaring the metric) is judged not stopped, so its alert
--     resolves.
--   * Its alert names the device, the metric and how long it has sent nothing: "Lathe 3: Spindle/LOAD
--     has sent nothing for 14m, more than 3 intervals of 2m". One alert for each silent series.
--   * It has no past read, so Try Against History answers that it cannot be tried.
--
-- No core function is declared again.
--
-- Reasoning: supabase/README.md, "A declared metric that stops reporting can raise an alert (0372)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The keys
-- -------------------------------------------------------------------------------------------------
-- The core has checked the type, the keys it takes and each device in `device`. `metric` is one
-- catalogue metric a device can send, so not a derived one; `intervals` a whole number from 2 to 100,
-- kept in settings unless it is the default. One row per device kept, or one with no device.
CREATE OR REPLACE FUNCTION public.stopped_reporting_trigger_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_intervals CONSTANT integer := 3;
  c_least     CONSTANT integer := 2;
  c_most      CONSTANT integer := 100;
  v_reasons   jsonb := '[]'::jsonb;
  v_rows      jsonb := '[]'::jsonb;
  v_settings  jsonb := '{}'::jsonb;
  v_val       jsonb;
  v_metric    text;
  v_derived   boolean;
  v_num       numeric;
BEGIN
  IF p_item ? 'metric' THEN
    v_val := p_item -> 'metric';
    IF jsonb_typeof(v_val) <> 'string' THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.metric',
        '`metric` is the catalogue name of one metric, such as Spindle/LOAD. Leave it out to watch every metric a device declares.');
    ELSE
      v_metric := v_val #>> '{}';
      SELECT m.derivation IS NOT NULL INTO v_derived FROM public.metric_catalog m WHERE m.name = v_metric;
      IF v_derived IS NULL THEN
        v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
          '`%s` is not in the metric catalogue. Register it on the Metrics page first.', v_metric));
        v_metric := NULL;
      ELSIF v_derived THEN
        v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
          '`%s` is derived: Aber computes it, and no device sends it. Name one of its inputs.', v_metric));
        v_metric := NULL;
      END IF;
    END IF;
  END IF;

  IF p_item ? 'intervals' THEN
    v_val := p_item -> 'intervals';
    IF jsonb_typeof(v_val) = 'number' THEN
      v_num := (v_val #>> '{}')::numeric;
    END IF;
    IF v_num IS NULL OR v_num <> trunc(v_num) OR v_num NOT BETWEEN c_least AND c_most THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.intervals', format(
        '`intervals` is how many of its device''s intervals a metric may send nothing for: a whole number from %s to %s.',
        c_least, c_most));
    ELSIF v_num <> c_intervals THEN
      v_settings := jsonb_build_object('intervals', v_num::integer);
    END IF;
  END IF;

  IF jsonb_typeof(p_context -> 'devices') = 'array' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('device_position', d -> 'position', 'entity_id', d -> 'id',
                                                 'metric_name', v_metric, 'settings', v_settings)), '[]'::jsonb)
      INTO v_rows
      FROM jsonb_array_elements(p_context -> 'devices') d;
  ELSE
    v_rows := jsonb_build_array(jsonb_build_object('metric_name', v_metric, 'settings', v_settings));
  END IF;

  RETURN jsonb_build_object('reasons', v_reasons,
                            'rows', CASE WHEN jsonb_array_length(v_reasons) = 0 THEN v_rows ELSE '[]'::jsonb END);
END
$$;

ALTER FUNCTION public.stopped_reporting_trigger_parse(jsonb, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stopped_reporting_trigger_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.stopped_reporting_trigger_parse(jsonb, text, jsonb) IS
  'The `stopped_reporting` trigger''s own keys, after the core''s: an optional catalogue `metric` that is '
  'not derived, and an optional whole number of `intervals` from 2 to 100, kept in settings unless it is '
  '3, the default. {reasons, rows}: one row per device, or one with no device. Called by '
  'automations_parse() (0372).';

-- -------------------------------------------------------------------------------------------------
-- 2. The read
-- -------------------------------------------------------------------------------------------------
-- At a run on a whole five minutes, the verdict of each pair it covers: the live triggers' online,
-- modelled devices that are not archived or quarantined, and each metric a device's last birth
-- declared and stated a value the historian keeps (asset_config holds it), or the trigger's one metric.
--
-- One remote query for every series' newest reading (read whole from c_whole devices, as threshold's
-- read is), and one each to the hourly and state rollups for how often each declared series restates,
-- over the 24 whole hours before the run: the median number of readings in the hours it held one value
-- through two readings or more. The rollups are read by the declared metrics' names, from any number
-- of devices, so a read that names devices names its metrics too. The device's slowest series gives its interval, so a device whose series
-- restate at different rates judges each by the slowest. A pair whose device has no such hour, or no
-- reading at all, has no row.
--
-- A metric was last sent at its newest reading or at the birth that stated it, whichever is later, so a
-- metric a birth has just declared is not stopped before it has had its intervals. It has stopped when
-- its device's newest reading is more than `intervals` of its intervals after that. Both times are the
-- device's, so its clock's offset cancels, and a device that has gone quiet as a whole moves neither.
-- The value is the seconds since it was last sent. A pair whose state is pending or firing and that it
-- no longer covers is answered not stopped, with what it was judged against, so its alert resolves.
CREATE OR REPLACE FUNCTION public.stopped_reporting_trigger_read(p_triggers jsonb, p_at timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision,
               observed_at timestamp with time zone, breached boolean, judged jsonb)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  -- The minutes between its runs. The evaluator runs every minute; at the others this answers nothing.
  c_every     CONSTANT integer := 5;
  c_intervals CONSTANT integer := 3;
  -- Devices from which every series is read whole rather than by their ids.
  c_whole     CONSTANT integer := 150;
  c_lookback  CONSTANT interval := INTERVAL '24 hours';
  v_pairs     jsonb;
  v_assets    text[];
  v_names     text[];
  v_until     timestamp with time zone;
  v_whole     boolean;
BEGIN
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'stopped_reporting_trigger_read: p_at is the instant to judge at' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (floor(extract(epoch FROM p_at) / 60)::bigint % c_every) <> 0 THEN
    RETURN;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trigger_id', t.id, 'entity_id', d.id, 'asset_id', d.sparkplug_id, 'metric_name', m.name,
           'stated_at', c.stated_at, 'intervals', coalesce((t.settings ->> 'intervals')::integer, c_intervals))),
           '[]'::jsonb),
         coalesce(array_agg(DISTINCT d.sparkplug_id), ARRAY[]::text[])
    INTO v_pairs, v_assets
    FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, settings jsonb)
    JOIN public.devices d ON t.entity_id IS NULL OR d.id = t.entity_id
   CROSS JOIN LATERAL unnest(d.last_birth_metrics) AS m(name)
    JOIN public.asset_config c ON c.asset_id = d.sparkplug_id AND c.metric_name = m.name
   WHERE d.status = 'ONLINE' AND NOT coalesce(d.is_archived, false) AND NOT coalesce(d.is_quarantined, false)
     AND d.sparkplug_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.device_submodels s WHERE s.device_id = d.id)
     AND (t.metric_name IS NULL OR m.name = t.metric_name);

  -- What it covered and covers no longer: not stopped, so an alert it raised resolves.
  -- EXCEPT, so each side is read once: a NOT EXISTS against the pairs read them again for every state.
  RETURN QUERY
  WITH gone AS (
    SELECT o.trigger_id, o.entity_id, o.metric_name
      FROM public.automation_trigger_states o
     WHERE o.trigger_id IN (SELECT t.id FROM jsonb_to_recordset(p_triggers) AS t(id uuid))
       AND (o.pending_since IS NOT NULL OR o.firing_since IS NOT NULL)
    EXCEPT
    SELECT p.trigger_id, p.entity_id, p.metric_name
      FROM jsonb_to_recordset(v_pairs) AS p(trigger_id uuid, entity_id uuid, metric_name text)
  )
  SELECT s.trigger_id, s.entity_id, s.metric_name, NULL::double precision, s.last_observed_at, false, s.judged
    FROM gone g
    JOIN public.automation_trigger_states s
      ON s.trigger_id = g.trigger_id AND s.entity_id = g.entity_id AND s.metric_name = g.metric_name;

  -- Nothing to read asks the historian nothing.
  IF jsonb_array_length(v_pairs) = 0 THEN
    RETURN;
  END IF;
  v_until := date_trunc('hour', p_at);
  v_whole := cardinality(v_assets) >= c_whole;
  -- Every metric the devices declared, which is what their rollups are read by, whatever the trigger names.
  SELECT coalesce(array_agg(DISTINCT m.name), ARRAY[]::text[]) INTO v_names
    FROM public.devices d CROSS JOIN LATERAL unnest(d.last_birth_metrics) AS m(name)
   WHERE d.sparkplug_id = ANY (v_assets);

  RETURN QUERY EXECUTE format($q$
    WITH p AS (
      SELECT x.trigger_id, x.entity_id, x.asset_id, x.metric_name, x.stated_at, x.intervals
        FROM jsonb_to_recordset($1)
          AS x(trigger_id uuid, entity_id uuid, asset_id text, metric_name text, stated_at timestamptz, intervals integer)
    ),
    latest AS MATERIALIZED (
      SELECT l.asset_id, l.metric_name, l."time" FROM timescale.telemetry_latest l %1$s
    ),
    newest AS (
      SELECT l.asset_id, max(l."time") AS "time" FROM latest l GROUP BY l.asset_id
    ),
    restated AS MATERIALIZED (
      SELECT h.asset_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY h.n_double) AS n
        FROM timescale.telemetry_1h h
       WHERE h.bucket >= $3 AND h.bucket < $4 AND h.metric_name = ANY ($6) %2$s
         AND h.n_double >= 2 AND h.min_double = h.max_double
       GROUP BY h.asset_id, h.metric_name
      UNION ALL
      SELECT s.asset_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY s.n_rows) AS n
        FROM timescale.telemetry_state_1h s
       WHERE s.bucket >= $3 AND s.bucket < $4 AND s.metric_name = ANY ($6) %3$s
         AND s.n_rows >= 2 AND (s.min_string = s.max_string OR s.any_true = s.all_true)
       GROUP BY s.asset_id, s.metric_name
    ),
    every AS (
      SELECT r.asset_id, ceil(3600.0 / min(r.n))::integer AS seconds FROM restated r GROUP BY r.asset_id
    )
    SELECT q.trigger_id, q.entity_id, q.metric_name,
           (CASE WHEN q.sent IS NOT NULL THEN greatest(extract(epoch FROM $2 - q.sent), 0) END)::double precision,
           q.sent,
           q.sent IS NULL OR q.newest - q.sent > make_interval(secs => q.intervals * q.seconds),
           jsonb_build_object('intervals', q.intervals, 'every', q.seconds)
      FROM (SELECT p.trigger_id, p.entity_id, p.metric_name, p.intervals, e.seconds, n."time" AS newest,
                   greatest(l."time", p.stated_at) AS sent
              FROM p
              JOIN every e ON e.asset_id = p.asset_id
              JOIN newest n ON n.asset_id = p.asset_id
              LEFT JOIN latest l ON l.asset_id = p.asset_id AND l.metric_name = p.metric_name) q
  $q$,
    CASE WHEN v_whole THEN '' ELSE 'WHERE l.asset_id = ANY ($5)' END,
    CASE WHEN v_whole THEN '' ELSE 'AND h.asset_id = ANY ($5)' END,
    CASE WHEN v_whole THEN '' ELSE 'AND s.asset_id = ANY ($5)' END)
  USING v_pairs, p_at, v_until - c_lookback, v_until, v_assets, v_names;
END
$$;

ALTER FUNCTION public.stopped_reporting_trigger_read(jsonb, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stopped_reporting_trigger_read(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.stopped_reporting_trigger_read(jsonb, timestamp with time zone) IS
  'The `stopped_reporting` trigger''s read, at the evaluator''s runs on a whole five minutes: for each '
  'metric a covered device declared (online, modelled, not archived or quarantined), whether its device '
  'has reported for more than `intervals` of its intervals since the metric was last sent, in a reading or '
  'in a birth. A device''s interval is from its slowest series: the median count of an hour''s readings of '
  'one restated value, over the last day of the hourly rollups; a device with none is not judged. A pair '
  'it no longer covers is answered not stopped. Raises when the historian cannot be read (0372).';

-- -------------------------------------------------------------------------------------------------
-- 3. The words
-- -------------------------------------------------------------------------------------------------
-- "Spindle/LOAD has sent nothing for 14m, more than 3 intervals of 2m": the silence cut down to its
-- unit, so "more than" stays true. A series the historian no longer holds has no silence to count.
-- The alert's values are the seconds, the interval and how many, as numbers.
CREATE OR REPLACE FUNCTION public.stopped_reporting_trigger_words(p_pairs jsonb)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, words text, "values" jsonb)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT x.trigger_id, x.entity_id, x.metric_name,
         CASE WHEN x.value IS NULL
              THEN format('%s has sent nothing for longer than the historian keeps raw readings', x.metric_name)
              ELSE format('%s has sent nothing for %s, more than %s intervals of %s', x.metric_name,
                          CASE WHEN x.value < 120 THEN floor(x.value)::bigint || 's'
                               WHEN x.value < 7200 THEN floor(x.value / 60)::bigint || 'm'
                               WHEN x.value < 172800 THEN floor(x.value / 3600)::bigint || 'h'
                               ELSE floor(x.value / 86400)::bigint || 'd' END,
                          x.judged ->> 'intervals', public.automation_duration_text((x.judged ->> 'every')::integer))
         END,
         jsonb_build_object('silent_seconds', round(x.value), 'every_seconds', (x.judged ->> 'every')::integer,
                            'intervals', (x.judged ->> 'intervals')::integer)
    FROM jsonb_to_recordset(p_pairs) AS x(trigger_id uuid, entity_id uuid, metric_name text, value double precision, judged jsonb);
$$;

ALTER FUNCTION public.stopped_reporting_trigger_words(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stopped_reporting_trigger_words(jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.stopped_reporting_trigger_words(jsonb) IS
  'Silent pairs in words, one row each: "Spindle/LOAD has sent nothing for 14m, more than 3 intervals of '
  '2m", and the seconds, the interval and how many as numbers, the alert''s values (0372).';

-- -------------------------------------------------------------------------------------------------
-- 4. The row
-- -------------------------------------------------------------------------------------------------
SELECT public.register_automation_type('stopped_reporting', 'triggers',
  p_keys => ARRAY['trigger', 'device', 'metric', 'intervals'],
  p_parse => 'stopped_reporting_trigger_parse', p_read => 'stopped_reporting_trigger_read',
  p_words => 'stopped_reporting_trigger_words', p_fires_from => 'read');

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.automation_types
                  WHERE name = 'stopped_reporting' AND list = 'triggers' AND fires_from = 'read'
                    AND keys = ARRAY['trigger', 'device', 'metric', 'intervals']
                    AND parse_function = 'stopped_reporting_trigger_parse' AND read_function = 'stopped_reporting_trigger_read'
                    AND words_function = 'stopped_reporting_trigger_words' AND past_read_function IS NULL
                    AND writers IS NULL) THEN
    RAISE EXCEPTION '0372: stopped_reporting is not registered with its functions';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.stopped_reporting_trigger_parse(jsonb, text, jsonb)',
                              'public.stopped_reporting_trigger_read(jsonb, timestamp with time zone)',
                              'public.stopped_reporting_trigger_words(jsonb)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND NOT p.prosecdef
                      AND p.proconfig = ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0372: % is not SECURITY INVOKER with its search_path pinned to public', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0372: an API role may execute %', v_fn;
    END IF;
  END LOOP;
  -- The read covers online, modelled devices only, learns each one's interval from its restated hours, and
  -- runs on its own minutes.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.stopped_reporting_trigger_read(jsonb, timestamp with time zone)'::regprocedure;
  IF position('d.status = ''ONLINE''' IN v_src) = 0 OR position('public.device_submodels' IN v_src) = 0
     OR position('h.min_double = h.max_double' IN v_src) = 0 OR position('c_every     CONSTANT integer := 5;' IN v_src) = 0 THEN
    RAISE EXCEPTION '0372: stopped_reporting_trigger_read() no longer covers online modelled devices by their restated hours, every five minutes';
  END IF;
  -- A file needs only its type to switch it on, and the parse refuses a derived metric.
  IF public.stopped_reporting_trigger_parse('{"trigger": "stopped_reporting"}'::jsonb, '$[0].triggers[0]', '{"devices": null}'::jsonb)
     <> '{"reasons": [], "rows": [{"metric_name": null, "settings": {}}]}'::jsonb THEN
    RAISE EXCEPTION '0372: a stopped_reporting trigger with no keys of its own is not one site-wide row';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
