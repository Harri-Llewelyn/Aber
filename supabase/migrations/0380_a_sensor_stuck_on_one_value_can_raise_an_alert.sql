-- 0380: A sensor stuck on one value can raise an alert.
--
-- A sensor that sticks keeps publishing its last good reading: the device is online, the value looks
-- plausible, and no threshold fires because it never moves. Now a site can write an automation with a
-- `frozen_value` trigger, and it attaches as 0360 lets a type attach: its parse, read and words
-- functions and its row. Nothing is switched on: a fresh install has no automation.
--
--   * It watches each number a device's last birth declared, on devices that are online and modelled
--     (a schema attached): every such device when the trigger names none, or the ones it names. A
--     trigger may name one `metric`, a number in the catalogue that is not derived.
--   * A metric is frozen when it has read one value for more than `intervals` of its device's
--     intervals (60 when left out), and it has read another value before. A metric that has never
--     varied, a setpoint or a serial number, does not fire. A device's interval is
--     automation_device_intervals()'s, as `stopped_reporting` learns it; a device with none is not
--     judged.
--   * frozen_value_series keeps, for each series it watches, the value it holds, since when, its
--     newest reading and whether it has ever varied, so a run reads only what arrived since the last.
--     A series it sees first is filled from its newest reading, and whether it varied from the hourly
--     rollups of the 30 days before. Its hold starts at that reading.
--   * Every set its read matches its pairs against (the devices it covers, what their births stated,
--     the pairs, the series and what it knows of them) is a jsonb object built once, which each looks
--     itself up in. No statement joins one set to another, so no estimate can make one loop over the
--     other, whatever the statistics say of the devices.
--   * It is judged at the evaluator's runs on a whole five minutes. A pair that leaves what the rule
--     covers is judged not frozen, so its alert resolves.
--   * Its alert names the device, the metric, the value and how long it has held: "Lathe 3:
--     Spindle/LOAD has read 42.5 % for 1h, more than 60 intervals of 1m". One alert for each series.
--   * It has no past read, so Try Against History answers that it cannot be tried.
--
-- No core function is declared again.
--
-- Reasoning: supabase/README.md, "A sensor stuck on one value can raise an alert (0380)". Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. What it keeps for each series
-- -------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.frozen_value_series (
    asset_id text NOT NULL,
    metric_name text NOT NULL,
    value double precision,
    since timestamp with time zone,
    newest timestamp with time zone NOT NULL,
    varied boolean NOT NULL,
    seen_at timestamp with time zone NOT NULL,
    CONSTRAINT frozen_value_series_pkey PRIMARY KEY (asset_id, metric_name),
    CONSTRAINT frozen_value_series_held CHECK ((value IS NULL) = (since IS NULL))
)
WITH (fillfactor = 70);

ALTER TABLE public.frozen_value_series OWNER TO postgres;
ALTER TABLE public.frozen_value_series ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.frozen_value_series FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.frozen_value_series IS
  'What the `frozen_value` trigger''s read knows of each series it watches (a device''s sparkplug id '
  'and a metric): the value it has held since `since`, by the device''s clock, or neither while its '
  'newest readings vary; the newest reading folded in; whether it has ever read two values; and the '
  'run that last saw it. Written by frozen_value_trigger_read() alone, which drops a series it no '
  'longer covers. No API role reads it (0380).';

-- -------------------------------------------------------------------------------------------------
-- 2. The keys
-- -------------------------------------------------------------------------------------------------
-- The core has checked the type, the keys it takes and each device in `device`. `metric` is one
-- catalogue number a device can send, so not a derived one; `intervals` a whole number from 5 to 1,000,
-- kept in settings unless it is the default. One row per device kept, or one with no device.
CREATE OR REPLACE FUNCTION public.frozen_value_trigger_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_intervals CONSTANT integer := 60;
  c_least     CONSTANT integer := 5;
  c_most      CONSTANT integer := 1000;
  v_reasons   jsonb := '[]'::jsonb;
  v_rows      jsonb := '[]'::jsonb;
  v_settings  jsonb := '{}'::jsonb;
  v_val       jsonb;
  v_metric    text;
  v_derived   boolean;
  v_number    boolean;
  v_num       numeric;
BEGIN
  IF p_item ? 'metric' THEN
    v_val := p_item -> 'metric';
    IF jsonb_typeof(v_val) <> 'string' THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.metric',
        '`metric` is the catalogue name of one number, such as Spindle/LOAD. Leave it out to watch every number a device declares.');
    ELSE
      v_metric := v_val #>> '{}';
      SELECT m.derivation IS NOT NULL, coalesce(m.datatype BETWEEN 1 AND 10, false) INTO v_derived, v_number
        FROM public.metric_catalog m WHERE m.name = v_metric;
      IF v_derived IS NULL THEN
        v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
          '`%s` is not in the metric catalogue. Register it on the Metrics page first.', v_metric));
        v_metric := NULL;
      ELSIF v_derived THEN
        v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
          '`%s` is derived: Aber computes it, and no device sends it. Name one of its inputs.', v_metric));
        v_metric := NULL;
      ELSIF NOT v_number THEN
        v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
          '`%s` is not a number. A frozen value is a number that stops moving: name a number.', v_metric));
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
        '`intervals` is how many of its device''s intervals a metric may read one value for: a whole number from %s to %s.',
        c_least, to_char(c_most, 'FM9,999')));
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

ALTER FUNCTION public.frozen_value_trigger_parse(jsonb, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.frozen_value_trigger_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.frozen_value_trigger_parse(jsonb, text, jsonb) IS
  'The `frozen_value` trigger''s own keys, after the core''s: an optional catalogue `metric` that is a '
  'number and not derived, and an optional whole number of `intervals` from 5 to 1,000, kept in settings '
  'unless it is 60, the default. {reasons, rows}: one row per device, or one with no device. Called by '
  'automations_parse() (0380).';

-- -------------------------------------------------------------------------------------------------
-- 3. The read
-- -------------------------------------------------------------------------------------------------
-- At a run on a whole five minutes, the verdict of each pair it covers: the live triggers' online,
-- modelled devices that are not archived or quarantined and have an interval, and each number a
-- device's last birth declared and stated (asset_config holds it), or the trigger's one metric.
--
-- Every set is a jsonb object keyed by device, pair or series, built once, and each looks itself up in
-- it, so no statement joins one set to another and no estimate can make one loop over the other. A
-- series is folded from the readings since its newest, that one included: one remote query for those
-- whose newest is within the hour of the newest of all (read whole from c_whole devices, as threshold's
-- read is), and one by their ids for the rest. While every reading since is one value, its hold goes
-- on; a second value ends it, and the next run that finds one value starts it again at the newest
-- reading it knew. A series it sees first, or did not see at the last three runs, is filled from its
-- newest number, and whether it varied from the hourly rollups of the 30 days before.
--
-- A pair is frozen when its series has varied and has held one value for more than `intervals` of its
-- device's intervals, by the device's clock. The value is the seconds it has held. A pair whose state
-- is pending or firing and that it no longer covers is answered not frozen, with what it was judged
-- against, so its alert resolves.
CREATE OR REPLACE FUNCTION public.frozen_value_trigger_read(p_triggers jsonb, p_at timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision,
               observed_at timestamp with time zone, breached boolean, judged jsonb)
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  -- The minutes between its runs. The evaluator runs every minute; at the others this answers nothing.
  c_every     CONSTANT integer := 5;
  c_intervals CONSTANT integer := 60;
  -- Devices from which every series is read whole rather than by their ids.
  c_whole     CONSTANT integer := 150;
  -- How far back a series seen first is looked for a second value.
  c_varied    CONSTANT interval := INTERVAL '30 days';
  v_everywhere boolean;
  v_named     jsonb;
  v_given     jsonb;
  v_modelled  jsonb;
  v_devices   jsonb;
  v_wire      jsonb;
  v_stated    jsonb;
  v_pairs     jsonb;
  v_assets    text[];
  v_covered   jsonb;
  v_watched   jsonb;
  v_names     text[];
  v_every     jsonb;
  v_keys      jsonb;
  v_state     jsonb;
  v_new       jsonb;
  v_new_assets text[];
  v_new_names text[];
  v_latest    jsonb := '{}'::jsonb;
  v_seed      jsonb := '{}'::jsonb;
  v_bounds    jsonb;
  v_window    jsonb := '{}'::jsonb;
  v_part      jsonb;
  v_now       jsonb;
  v_group     record;
BEGIN
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'frozen_value_trigger_read: p_at is the instant to judge at' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (floor(extract(epoch FROM p_at) / 60)::bigint % c_every) <> 0 THEN
    RETURN;
  END IF;

  -- The triggers given, and the devices they name, keyed by id; a trigger that names none covers every
  -- device.
  SELECT coalesce(bool_or(t.entity_id IS NULL), false),
         coalesce(jsonb_object_agg(t.entity_id, true) FILTER (WHERE t.entity_id IS NOT NULL), '{}'::jsonb),
         coalesce(jsonb_object_agg(t.id, true), '{}'::jsonb)
    INTO v_everywhere, v_named, v_given
    FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid);
  -- Of those, the online, modelled devices that are not archived or quarantined, keyed by id, with their
  -- wire id and what their last birth declared, and the numbers a birth of theirs stated, keyed by series.
  SELECT coalesce(jsonb_object_agg(s.device_id, true), '{}'::jsonb)
    INTO v_modelled
    FROM public.device_submodels s
   WHERE v_everywhere OR v_named ? s.device_id::text;
  SELECT coalesce(jsonb_object_agg(d.id, jsonb_build_object('asset_id', d.sparkplug_id,
                                                            'declared', coalesce(to_jsonb(d.last_birth_metrics), '[]'::jsonb))),
                  '{}'::jsonb),
         coalesce(jsonb_object_agg(d.sparkplug_id, true), '{}'::jsonb)
    INTO v_devices, v_wire
    FROM public.devices d
   WHERE (v_everywhere OR v_named ? d.id::text) AND v_modelled ? d.id::text
     AND d.status = 'ONLINE' AND NOT coalesce(d.is_archived, false) AND NOT coalesce(d.is_quarantined, false)
     AND d.sparkplug_id IS NOT NULL;
  SELECT coalesce(jsonb_object_agg(c.asset_id || chr(31) || c.metric_name, true), '{}'::jsonb)
    INTO v_stated
    FROM public.asset_config c
   WHERE v_wire ? c.asset_id AND c.val_double IS NOT NULL;

  -- Each trigger's pairs: its device, or every device, and each number it declared and stated, or the
  -- trigger's one metric.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trigger_id', t.id, 'entity_id', d.key, 'asset_id', d.value ->> 'asset_id', 'metric_name', m.name,
           'intervals', coalesce((t.settings ->> 'intervals')::integer, c_intervals))), '[]'::jsonb),
         coalesce(array_agg(DISTINCT d.value ->> 'asset_id'), ARRAY[]::text[])
    INTO v_pairs, v_assets
    FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, settings jsonb)
   CROSS JOIN LATERAL jsonb_each(CASE WHEN t.entity_id IS NULL THEN v_devices
                                      ELSE jsonb_strip_nulls(jsonb_build_object(t.entity_id, v_devices -> t.entity_id::text)) END) d
   CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN t.metric_name IS NULL THEN d.value -> 'declared'
                                                     ELSE jsonb_build_array(t.metric_name) END) AS m(name)
   WHERE (t.metric_name IS NULL OR (d.value -> 'declared') ? t.metric_name)
     AND v_stated ? ((d.value ->> 'asset_id') || chr(31) || m.name);
  SELECT coalesce(jsonb_object_agg((p ->> 'trigger_id') || (p ->> 'entity_id') || (p ->> 'metric_name'), true), '{}'::jsonb),
         coalesce(jsonb_object_agg(p ->> 'asset_id', true), '{}'::jsonb)
    INTO v_covered, v_watched
    FROM jsonb_array_elements(v_pairs) p;

  -- What it covered and covers no longer: not frozen, so an alert it raised resolves.
  RETURN QUERY
  SELECT s.trigger_id, s.entity_id, s.metric_name, 0::double precision, s.last_observed_at, false, s.judged
    FROM public.automation_trigger_states s
   WHERE v_given ? s.trigger_id::text AND (s.pending_since IS NOT NULL OR s.firing_since IS NOT NULL)
     AND NOT v_covered ? (s.trigger_id::text || s.entity_id::text || s.metric_name);

  -- Each device's interval, from every metric it declared, as stopped_reporting learns it.
  IF jsonb_array_length(v_pairs) > 0 THEN
    SELECT coalesce(array_agg(DISTINCT m.name), ARRAY[]::text[])
      INTO v_names
      FROM jsonb_each(v_devices) d
     CROSS JOIN LATERAL jsonb_array_elements_text(d.value -> 'declared') AS m(name)
     WHERE v_watched ? (d.value ->> 'asset_id');
    SELECT coalesce(jsonb_object_agg(i.asset_id, i.seconds), '{}'::jsonb) INTO v_every
      FROM public.automation_device_intervals(v_assets, v_names, p_at) i;
  ELSE
    v_every := '{}'::jsonb;
  END IF;

  -- The series it watches, of the devices with an interval.
  SELECT coalesce(jsonb_object_agg(k.key, jsonb_build_object('asset_id', k.asset_id, 'metric_name', k.metric_name)), '{}'::jsonb)
    INTO v_keys
    FROM (SELECT DISTINCT p.asset_id || chr(31) || p.metric_name AS key, p.asset_id, p.metric_name
            FROM jsonb_to_recordset(v_pairs) AS p(asset_id text, metric_name text)
           WHERE v_every ? p.asset_id) k;
  IF v_keys = '{}'::jsonb THEN
    DELETE FROM public.frozen_value_series;
    RETURN;
  END IF;

  -- What it knew of them at one of the last three runs.
  SELECT coalesce(jsonb_object_agg(f.asset_id || chr(31) || f.metric_name, jsonb_build_object(
           'value', f.value, 'since', f.since, 'newest', f.newest, 'varied', f.varied)), '{}'::jsonb)
    INTO v_state
    FROM public.frozen_value_series f
   WHERE f.seen_at >= p_at - make_interval(mins => 3 * c_every)
     AND v_keys ? (f.asset_id || chr(31) || f.metric_name);

  -- A series seen first: its newest number, and whether it read two values over the days before.
  SELECT coalesce(jsonb_object_agg(k.key, k.value), '{}'::jsonb) INTO v_new
    FROM jsonb_each(v_keys) k
   WHERE NOT v_state ? k.key;
  IF v_new <> '{}'::jsonb THEN
    SELECT array_agg(DISTINCT k.value ->> 'asset_id'), array_agg(DISTINCT k.value ->> 'metric_name')
      INTO v_new_assets, v_new_names
      FROM jsonb_each(v_new) k;
    -- Materialized, so the match by series stays here: sent to the historian it defeats its skip scan.
    EXECUTE format($q$
      WITH l AS MATERIALIZED (
        SELECT l.asset_id, l.metric_name, l."time", l.val_double
          FROM timescale.telemetry_latest l
         WHERE l.val_double IS NOT NULL %1$s
      )
      SELECT coalesce(jsonb_object_agg(l.asset_id || chr(31) || l.metric_name,
                                       jsonb_build_object('at', l."time", 'value', l.val_double)), '{}'::jsonb)
        FROM l
       WHERE $2 ? (l.asset_id || chr(31) || l.metric_name)
    $q$, CASE WHEN cardinality(v_new_assets) >= c_whole THEN '' ELSE 'AND l.asset_id = ANY ($1)' END)
      INTO v_latest USING v_new_assets, v_new;
    EXECUTE format($q$
      SELECT coalesce(jsonb_object_agg(h.asset_id || chr(31) || h.metric_name, h.lo < h.hi), '{}'::jsonb)
        FROM (SELECT h.asset_id, h.metric_name, min(h.min_double) AS lo, max(h.max_double) AS hi
                FROM timescale.telemetry_1h h
               WHERE h.bucket >= $3 AND h.metric_name = ANY ($2) %1$s
               GROUP BY h.asset_id, h.metric_name) h
    $q$, CASE WHEN cardinality(v_new_assets) >= c_whole THEN '' ELSE 'AND h.asset_id = ANY ($1)' END)
      INTO v_seed USING v_new_assets, v_new_names, date_trunc('hour', p_at) - c_varied;
  END IF;

  -- A series it knows: every reading since its newest, that one included, as the count, the least and
  -- the greatest value, and the first and the last time. Those within the hour of the newest of all
  -- are read in one query, whole from c_whole devices, and the rest by their ids.
  SELECT coalesce(jsonb_object_agg(s.key, extract(epoch FROM (s.value ->> 'newest')::timestamptz)), '{}'::jsonb)
    INTO v_bounds
    FROM jsonb_each(v_state) s;
  FOR v_group IN
    WITH b AS (
      SELECT s.key, to_timestamp(s.value::text::double precision) AS newest
        FROM jsonb_each(v_bounds) s
    )
    SELECT b.newest >= (SELECT max(x.newest) FROM b x) - interval '1 hour' AS recent,
           min(b.newest) AS least, jsonb_object_agg(b.key, v_bounds -> b.key) AS bounds,
           array_agg(DISTINCT v_keys -> b.key ->> 'asset_id') AS assets,
           array_agg(DISTINCT v_keys -> b.key ->> 'metric_name') AS names
      FROM b
     GROUP BY 1
  LOOP
    EXECUTE format($q$
      SELECT coalesce(jsonb_object_agg(w.asset_id || chr(31) || w.metric_name, jsonb_build_object(
               'n', w.n, 'lo', w.lo, 'hi', w.hi, 'first', w.first, 'last', w.last)), '{}'::jsonb)
        FROM (SELECT t.asset_id, t.metric_name, count(*) AS n, min(t.val_double) AS lo, max(t.val_double) AS hi,
                     min(t."time") AS first, max(t."time") AS last
                FROM timescale.telemetry t
               WHERE t."time" >= $1 AND t.val_double IS NOT NULL
                 AND t."time" >= to_timestamp(($2 -> (t.asset_id || chr(31) || t.metric_name))::double precision) %1$s
               GROUP BY t.asset_id, t.metric_name) w
    $q$, CASE WHEN v_group.recent AND cardinality(v_group.assets) >= c_whole THEN ''
              ELSE 'AND t.asset_id = ANY ($3) AND t.metric_name = ANY ($4)' END)
      INTO v_part USING v_group.least, v_group.bounds, v_group.assets, v_group.names;
    v_window := v_window || v_part;
  END LOOP;

  -- Each series now. One it knows holds on while every reading since is the value it holds, and
  -- varies when one is not; one that varied holds again from its newest known reading once every
  -- reading since is one value. One seen first holds its newest number from then.
  SELECT coalesce(jsonb_object_agg(k.key, CASE
           WHEN s IS NULL THEN jsonb_build_object(
             'value', l -> 'value', 'since', l -> 'at', 'newest', l -> 'at', 'varied', coalesce((v_seed ->> k.key)::boolean, false))
           WHEN w IS NULL OR (w ->> 'last')::timestamptz <= (s ->> 'newest')::timestamptz THEN s
           WHEN (w ->> 'lo')::double precision = (w ->> 'hi')::double precision
                AND (s ->> 'value' IS NULL OR (s ->> 'value')::double precision = (w ->> 'lo')::double precision) THEN
             jsonb_build_object('value', w -> 'lo', 'since', CASE WHEN s ->> 'since' IS NULL THEN w -> 'first' ELSE s -> 'since' END,
                                'newest', w -> 'last', 'varied', s -> 'varied')
           ELSE jsonb_build_object('value', NULL, 'since', NULL, 'newest', w -> 'last', 'varied', true)
         END), '{}'::jsonb)
    INTO v_now
    FROM jsonb_each(v_keys) k
   CROSS JOIN LATERAL (SELECT v_state -> k.key AS s, v_window -> k.key AS w, v_latest -> k.key AS l) x
   WHERE x.s IS NOT NULL OR x.l IS NOT NULL;

  INSERT INTO public.frozen_value_series AS f (asset_id, metric_name, value, since, newest, varied, seen_at)
  SELECT v_keys -> n.key ->> 'asset_id', v_keys -> n.key ->> 'metric_name', (n.value ->> 'value')::double precision,
         (n.value ->> 'since')::timestamptz, (n.value ->> 'newest')::timestamptz, (n.value ->> 'varied')::boolean, p_at
    FROM jsonb_each(v_now) n
  ON CONFLICT ON CONSTRAINT frozen_value_series_pkey DO UPDATE
     SET value = excluded.value, since = excluded.since, newest = excluded.newest, varied = excluded.varied,
         seen_at = excluded.seen_at;
  DELETE FROM public.frozen_value_series f WHERE NOT v_now ? (f.asset_id || chr(31) || f.metric_name);

  RETURN QUERY
  SELECT p.trigger_id, p.entity_id, p.metric_name,
         coalesce(extract(epoch FROM (x.n ->> 'newest')::timestamptz - (x.n ->> 'since')::timestamptz), 0)::double precision,
         (x.n ->> 'newest')::timestamptz,
         coalesce((x.n ->> 'varied')::boolean
                  AND (x.n ->> 'newest')::timestamptz - (x.n ->> 'since')::timestamptz > make_interval(secs => p.intervals * x.every),
                  false),
         jsonb_build_object('intervals', p.intervals, 'every', x.every, 'held', x.n -> 'value')
    FROM jsonb_to_recordset(v_pairs) AS p(trigger_id uuid, entity_id uuid, asset_id text, metric_name text, intervals integer)
   CROSS JOIN LATERAL (SELECT v_now -> (p.asset_id || chr(31) || p.metric_name) AS n, (v_every ->> p.asset_id)::integer AS every) x
   WHERE x.n IS NOT NULL AND x.every IS NOT NULL;
END
$$;

ALTER FUNCTION public.frozen_value_trigger_read(jsonb, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.frozen_value_trigger_read(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.frozen_value_trigger_read(jsonb, timestamp with time zone) IS
  'The `frozen_value` trigger''s read, at the evaluator''s runs on a whole five minutes: for each number '
  'a covered device declared (online, modelled, not archived or quarantined, with an interval), whether '
  'it has read one value for more than `intervals` of its device''s intervals and has varied before. '
  'Folds the readings since each series'' newest into frozen_value_series, which it writes; a series '
  'seen first is filled from its newest number and the hourly rollups of the 30 days before. A pair it '
  'no longer covers is answered not frozen. Raises when the historian cannot be read (0380).';

-- -------------------------------------------------------------------------------------------------
-- 4. The words
-- -------------------------------------------------------------------------------------------------
-- "Spindle/LOAD has read 42.5 % for 1h, more than 60 intervals of 1m": the hold cut down to its unit,
-- so "more than" stays true. The alert's values are the seconds, the value, the interval and how many.
CREATE OR REPLACE FUNCTION public.frozen_value_trigger_words(p_pairs jsonb)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, words text, "values" jsonb)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT x.trigger_id, x.entity_id, x.metric_name,
         format('%s has read %s for %s, more than %s intervals of %s', x.metric_name,
                public.automation_value_words(x.metric_name, (x.judged ->> 'held')::double precision),
                CASE WHEN x.value < 120 THEN floor(x.value)::bigint || 's'
                     WHEN x.value < 7200 THEN floor(x.value / 60)::bigint || 'm'
                     WHEN x.value < 172800 THEN floor(x.value / 3600)::bigint || 'h'
                     ELSE floor(x.value / 86400)::bigint || 'd' END,
                x.judged ->> 'intervals', public.automation_duration_text((x.judged ->> 'every')::integer)),
         jsonb_build_object('held_seconds', round(x.value), 'value', (x.judged ->> 'held')::double precision,
                            'every_seconds', (x.judged ->> 'every')::integer, 'intervals', (x.judged ->> 'intervals')::integer)
    FROM jsonb_to_recordset(p_pairs) AS x(trigger_id uuid, entity_id uuid, metric_name text, value double precision, judged jsonb);
$$;

ALTER FUNCTION public.frozen_value_trigger_words(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.frozen_value_trigger_words(jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.frozen_value_trigger_words(jsonb) IS
  'Frozen pairs in words, one row each: "Spindle/LOAD has read 42.5 % for 1h, more than 60 intervals of '
  '1m", and the seconds, the value, the interval and how many as numbers, the alert''s values (0380).';

-- -------------------------------------------------------------------------------------------------
-- 5. The row
-- -------------------------------------------------------------------------------------------------
SELECT public.register_automation_type('frozen_value', 'triggers',
  p_keys => ARRAY['trigger', 'device', 'metric', 'intervals'],
  p_parse => 'frozen_value_trigger_parse', p_read => 'frozen_value_trigger_read',
  p_words => 'frozen_value_trigger_words', p_fires_from => 'read');

-- Which blueprint input fits each of its keys; skipped on a database without 0376's describer.
DO $$
BEGIN
  IF to_regprocedure('public.describe_automation_type_selectors(text, jsonb)') IS NOT NULL THEN
    PERFORM public.describe_automation_type_selectors('frozen_value', '{"metric": "metric", "intervals": "number"}'::jsonb);
  END IF;
END $$;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.automation_types
                  WHERE name = 'frozen_value' AND list = 'triggers' AND fires_from = 'read'
                    AND keys = ARRAY['trigger', 'device', 'metric', 'intervals']
                    AND parse_function = 'frozen_value_trigger_parse' AND read_function = 'frozen_value_trigger_read'
                    AND words_function = 'frozen_value_trigger_words' AND past_read_function IS NULL
                    AND writers IS NULL) THEN
    RAISE EXCEPTION '0380: frozen_value is not registered with its functions';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.frozen_value_trigger_parse(jsonb, text, jsonb)',
                              'public.frozen_value_trigger_read(jsonb, timestamp with time zone)',
                              'public.frozen_value_trigger_words(jsonb)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND NOT p.prosecdef
                      AND p.proconfig = ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0380: % is not SECURITY INVOKER with its search_path pinned to public', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0380: an API role may execute %', v_fn;
    END IF;
  END LOOP;
  -- What it keeps is no API role's.
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.frozen_value_series'::regclass)
     OR has_table_privilege('anon', 'public.frozen_value_series', 'SELECT')
     OR has_table_privilege('authenticated', 'public.frozen_value_series', 'SELECT')
     OR has_table_privilege('service_role', 'public.frozen_value_series', 'SELECT') THEN
    RAISE EXCEPTION '0380: public.frozen_value_series is readable by an API role, or has no row level security';
  END IF;
  -- The read covers online, modelled devices only, judges in their learned intervals, and runs on its
  -- own minutes.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.frozen_value_trigger_read(jsonb, timestamp with time zone)'::regprocedure;
  IF position('d.status = ''ONLINE''' IN v_src) = 0 OR position('public.device_submodels' IN v_src) = 0
     OR position('public.automation_device_intervals(' IN v_src) = 0 OR position('c_every     CONSTANT integer := 5;' IN v_src) = 0 THEN
    RAISE EXCEPTION '0380: frozen_value_trigger_read() no longer covers online modelled devices in their intervals, every five minutes';
  END IF;
  -- It joins no set to another: each JOIN is a lateral lookup, and the devices and the states are looked
  -- up.
  IF regexp_count(v_src, 'JOIN') <> regexp_count(v_src, 'CROSS JOIN LATERAL') OR position(' IN (SELECT' IN v_src) > 0
     OR position('v_devices -> t.entity_id::text' IN v_src) = 0 OR position('v_given ? s.trigger_id::text' IN v_src) = 0 THEN
    RAISE EXCEPTION '0380: frozen_value_trigger_read() joins a set to another where it should look each pair up';
  END IF;
  -- A file needs only its type to switch it on.
  IF public.frozen_value_trigger_parse('{"trigger": "frozen_value"}'::jsonb, '$[0].triggers[0]', '{"devices": null}'::jsonb)
     <> '{"reasons": [], "rows": [{"metric_name": null, "settings": {}}]}'::jsonb THEN
    RAISE EXCEPTION '0380: a frozen_value trigger with no keys of its own is not one site-wide row';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
