-- 0379: A device's interval is learned in one place.
--
-- `stopped_reporting` (0372) learns each device's pace from the historian's hourly rollups: the median
-- number of readings in the hours a series restated one value, the device's slowest series setting its
-- interval. A second trigger type that counts in a device's intervals, `frozen_value` (0380), judges by
-- the same pace, so the rule is taken out of the read into a function of its own, and both call it.
--
--   * automation_device_intervals(assets, metrics, at) answers each device's interval in seconds, from
--     the 24 whole hours before `at`. It reads the hourly rollups by the metrics' names, from every device
--     at 150 devices or more and by the devices' ids below.
--   * stopped_reporting_trigger_read() is declared again from 0372's body, with its interval from the
--     function. What it reads, judges and answers is as it was.
--
-- 0372's read joined its triggers to every device by `t.entity_id IS NULL OR d.id = t.entity_id`, which
-- no plan can run but as a loop over the devices for each trigger: a device list of 300 compared 300
-- triggers with every device. Its other joins, to the states, the newest readings and the intervals,
-- loop the same way wherever the statistics take a side for a row. So each set the read matches its
-- pairs against is now an object built once, which each pair looks itself up in: the devices it covers,
-- what their births stated, the pairs it covers, the newest readings and the intervals. No statement
-- joins one set to another.
--
-- Reasoning: supabase/README.md, "A device's interval is learned in one place (0379)". Idempotent.
--
-- Redefines public.stopped_reporting_trigger_read: 0379 takes each device's interval from
--   automation_device_intervals() and looks each pair up; 0372 learned it inline and joined its sets

-- -------------------------------------------------------------------------------------------------
-- 1. A device's interval
-- -------------------------------------------------------------------------------------------------
-- Over the 24 whole hours before p_at, each series of p_metrics on the devices of p_assets: the median
-- number of readings in the hours it held one value through two readings or more, from the hourly
-- rollups of numbers and of states. The device's slowest series sets its interval, ceil(3600 / n)
-- seconds. A device with no such hour has no row. The rollups are read whole from c_whole devices, as a
-- read of every device's newest readings is, and by the devices' ids below.
CREATE OR REPLACE FUNCTION public.automation_device_intervals(p_assets text[], p_metrics text[], p_at timestamp with time zone)
RETURNS TABLE (asset_id text, seconds integer)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_whole    CONSTANT integer := 150;
  c_lookback CONSTANT interval := INTERVAL '24 hours';
  v_until    timestamp with time zone;
  v_whole    boolean;
BEGIN
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'automation_device_intervals: p_at is the instant to learn before' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Its columns are set by RETURN QUERY EXECUTE, which plpgsql_check cannot follow.
  asset_id := NULL; seconds := NULL;
  IF coalesce(cardinality(p_assets), 0) = 0 OR coalesce(cardinality(p_metrics), 0) = 0 THEN
    RETURN;
  END IF;
  v_until := date_trunc('hour', p_at);
  v_whole := cardinality(p_assets) >= c_whole;
  RETURN QUERY EXECUTE format($q$
    WITH restated AS MATERIALIZED (
      SELECT h.asset_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY h.n_double) AS n
        FROM timescale.telemetry_1h h
       WHERE h.bucket >= $1 AND h.bucket < $2 AND h.metric_name = ANY ($4) %1$s
         AND h.n_double >= 2 AND h.min_double = h.max_double
       GROUP BY h.asset_id, h.metric_name
      UNION ALL
      SELECT s.asset_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY s.n_rows) AS n
        FROM timescale.telemetry_state_1h s
       WHERE s.bucket >= $1 AND s.bucket < $2 AND s.metric_name = ANY ($4) %2$s
         AND s.n_rows >= 2 AND (s.min_string = s.max_string OR s.any_true = s.all_true)
       GROUP BY s.asset_id, s.metric_name
    )
    SELECT r.asset_id, ceil(3600.0 / min(r.n))::integer
      FROM restated r
     WHERE r.asset_id = ANY ($3)
     GROUP BY r.asset_id
  $q$,
    CASE WHEN v_whole THEN '' ELSE 'AND h.asset_id = ANY ($3)' END,
    CASE WHEN v_whole THEN '' ELSE 'AND s.asset_id = ANY ($3)' END)
  USING v_until - c_lookback, v_until, p_assets, p_metrics;
END
$$;

ALTER FUNCTION public.automation_device_intervals(text[], text[], timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_device_intervals(text[], text[], timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_device_intervals(text[], text[], timestamp with time zone) IS
  'Each device''s interval in seconds, as a trigger that counts in a device''s intervals judges by it: '
  'over the 24 whole hours before p_at, the median count of readings in the hours each of p_metrics '
  'restated one value, from the hourly rollups of numbers and states, the slowest series setting it. A '
  'device with no such hour has no row. Granted to no API role (0379).';

-- -------------------------------------------------------------------------------------------------
-- 2. `stopped_reporting`'s read
-- -------------------------------------------------------------------------------------------------
-- 0372's, with each device's interval from automation_device_intervals(), and every set it matches its
-- pairs against an object built once, which each pair looks itself up in, so no statement joins one set
-- to another and no estimate can make one loop over the other. At a run on a whole five minutes, the
-- verdict of each pair it covers: the live triggers' online, modelled devices that are not archived or
-- quarantined, and each metric a device's last birth declared and stated a value the historian keeps
-- (asset_config holds it), or the trigger's one metric.
--
-- One remote query for every series' newest reading (read whole from c_whole devices, as threshold's
-- read is), and the devices' intervals, learned from the rollups of every metric the devices declared,
-- so a read that names devices names its metrics too. A pair whose device has no interval, or no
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
  v_whole     boolean;
  v_latest    jsonb;
  v_newest    jsonb;
  v_every     jsonb;
BEGIN
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'stopped_reporting_trigger_read: p_at is the instant to judge at' USING ERRCODE = 'invalid_parameter_value';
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
  -- wire id and what their last birth declared, and what a birth of theirs stated, keyed by series.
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
  SELECT coalesce(jsonb_object_agg(c.asset_id || chr(31) || c.metric_name, c.stated_at), '{}'::jsonb)
    INTO v_stated
    FROM public.asset_config c
   WHERE v_wire ? c.asset_id;

  -- Each trigger's pairs: its device, or every device, and each metric it declared and stated, or the
  -- trigger's one metric.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trigger_id', t.id, 'entity_id', d.key, 'asset_id', d.value ->> 'asset_id', 'metric_name', m.name,
           'stated_at', v_stated -> ((d.value ->> 'asset_id') || chr(31) || m.name),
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

  -- What it covered and covers no longer: not stopped, so an alert it raised resolves.
  RETURN QUERY
  SELECT s.trigger_id, s.entity_id, s.metric_name, NULL::double precision, s.last_observed_at, false, s.judged
    FROM public.automation_trigger_states s
   WHERE v_given ? s.trigger_id::text AND (s.pending_since IS NOT NULL OR s.firing_since IS NOT NULL)
     AND NOT v_covered ? (s.trigger_id::text || s.entity_id::text || s.metric_name);

  -- Nothing to read asks the historian nothing.
  IF jsonb_array_length(v_pairs) = 0 THEN
    RETURN;
  END IF;
  v_whole := cardinality(v_assets) >= c_whole;
  -- Every metric the devices declared, which is what their rollups are read by, whatever the trigger names.
  SELECT coalesce(array_agg(DISTINCT m.name), ARRAY[]::text[])
    INTO v_names
    FROM jsonb_each(v_devices) d
   CROSS JOIN LATERAL jsonb_array_elements_text(d.value -> 'declared') AS m(name)
   WHERE v_watched ? (d.value ->> 'asset_id');

  -- Each series' newest reading, keyed by series, and each device's newest, keyed by its wire id.
  EXECUTE format($q$
    WITH l AS MATERIALIZED (
      SELECT l.asset_id, l.metric_name, l."time" FROM timescale.telemetry_latest l %1$s
    )
    SELECT (SELECT coalesce(jsonb_object_agg(l.asset_id || chr(31) || l.metric_name, l."time"), '{}'::jsonb)
              FROM l WHERE $2 ? l.asset_id),
           (SELECT coalesce(jsonb_object_agg(n.asset_id, n."time"), '{}'::jsonb)
              FROM (SELECT l.asset_id, max(l."time") AS "time" FROM l WHERE $2 ? l.asset_id GROUP BY l.asset_id) n)
  $q$,
    CASE WHEN v_whole THEN '' ELSE 'WHERE l.asset_id = ANY ($1)' END)
    INTO v_latest, v_newest USING v_assets, v_watched;
  SELECT coalesce(jsonb_object_agg(i.asset_id, i.seconds), '{}'::jsonb)
    INTO v_every
    FROM public.automation_device_intervals(v_assets, v_names, p_at) i;

  RETURN QUERY
  SELECT p.trigger_id, p.entity_id, p.metric_name,
         (CASE WHEN q.sent IS NOT NULL THEN greatest(extract(epoch FROM p_at - q.sent), 0) END)::double precision,
         q.sent,
         q.sent IS NULL OR q.newest - q.sent > make_interval(secs => p.intervals * q.seconds),
         jsonb_build_object('intervals', p.intervals, 'every', q.seconds)
    FROM jsonb_to_recordset(v_pairs)
      AS p(trigger_id uuid, entity_id uuid, asset_id text, metric_name text, stated_at timestamp with time zone, intervals integer)
   CROSS JOIN LATERAL (SELECT (v_every ->> p.asset_id)::integer AS seconds, (v_newest ->> p.asset_id)::timestamptz AS newest,
                              greatest((v_latest ->> (p.asset_id || chr(31) || p.metric_name))::timestamptz, p.stated_at) AS sent) q
   WHERE q.seconds IS NOT NULL AND q.newest IS NOT NULL;
END
$$;

ALTER FUNCTION public.stopped_reporting_trigger_read(jsonb, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stopped_reporting_trigger_read(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.stopped_reporting_trigger_read(jsonb, timestamp with time zone) IS
  'The `stopped_reporting` trigger''s read, at the evaluator''s runs on a whole five minutes: for each '
  'metric a covered device declared (online, modelled, not archived or quarantined), whether its device '
  'has reported for more than `intervals` of its intervals since the metric was last sent, in a reading or '
  'in a birth. A device''s interval is automation_device_intervals()''s; a device with none is not judged. '
  'A pair it no longer covers is answered not stopped. Raises when the historian cannot be read (0372, '
  '0379).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.automation_device_intervals(text[], text[], timestamp with time zone)',
                              'public.stopped_reporting_trigger_read(jsonb, timestamp with time zone)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND NOT p.prosecdef
                      AND p.proconfig = ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0379: % is not SECURITY INVOKER with its search_path pinned to public', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0379: an API role may execute %', v_fn;
    END IF;
  END LOOP;
  -- The interval is learned from each series' restated hours, and stopped_reporting judges by it alone.
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.automation_device_intervals(text[], text[], timestamp with time zone)'::regprocedure;
  IF position('h.min_double = h.max_double' IN v_src) = 0 OR position('percentile_disc(0.5)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0379: automation_device_intervals() no longer learns an interval from the restated hours';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.stopped_reporting_trigger_read(jsonb, timestamp with time zone)'::regprocedure;
  IF position('public.automation_device_intervals(' IN v_src) = 0 OR position('telemetry_1h' IN v_src) > 0
     OR position('d.status = ''ONLINE''' IN v_src) = 0 OR position('c_every     CONSTANT integer := 5;' IN v_src) = 0 THEN
    RAISE EXCEPTION '0379: stopped_reporting_trigger_read() does not take its intervals from automation_device_intervals()';
  END IF;
  -- It joins no set to another: each JOIN is a lateral lookup, and the devices, the states and the
  -- newest readings are looked up.
  IF regexp_count(v_src, 'JOIN') <> regexp_count(v_src, 'CROSS JOIN LATERAL') OR position(' IN (SELECT' IN v_src) > 0
     OR position('v_devices -> t.entity_id::text' IN v_src) = 0 OR position('v_given ? s.trigger_id::text' IN v_src) = 0
     OR position('v_newest ->> p.asset_id' IN v_src) = 0 THEN
    RAISE EXCEPTION '0379: stopped_reporting_trigger_read() joins a set to another where it should look each pair up';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.automation_device_intervals(text[], text[], timestamp with time zone)'::regprocedure;
  IF position('JOIN' IN v_src) > 0 THEN
    RAISE EXCEPTION '0379: automation_device_intervals() joins a set to another';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
