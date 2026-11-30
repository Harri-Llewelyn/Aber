-- 0351: The evaluator reads a metric watched on many devices whole.
--
-- machine_condition_readings() (0270, 0283) asks the historian for each measured metric with one
-- remote query carrying the ids of every device the metric is watched on. On the historian that
-- filter is an index condition on each chunk, and its cost grows faster than the ids: at 1,000
-- devices of ten metrics, 10,000 pairs took 18 s a run, a third of each minute the evaluator holds
-- its lock. This file declares the read again with one change:
--
--   * A measured metric watched on 150 devices or more is read whole: one remote query naming the
--     metric alone, which returns one row for each device that publishes it, joined here to the
--     pairs that watch it. The same 10,000 pairs took 1.3 to 4 s. A metric watched on fewer devices
--     is read as it was, with their ids, which is quicker there. A derived metric is read as it was,
--     through derived_current().
--
-- The verdicts are the same: the same pairs, the same value, the same time and the same breach, for
-- every pair, measured at 10 to 10,000 pairs. The columns are 0270's, since a replay runs 0270 again
-- first. Nothing is granted to an API role, as in 0270 and 0283.
--
-- Reasoning: supabase/README.md, "The evaluator reads a metric watched on many devices whole (0351)".
-- Idempotent.
--
-- Redefines public.machine_condition_readings: 0351 reads a measured metric watched on 150 devices
--   or more whole, by its name alone, and joins it to its pairs here; 0283 sent every watched
--   device's id with each metric's query, which costs the historian more than the ids grow.
--   A metric on fewer devices, and a derived metric, are read as they were

-- -------------------------------------------------------------------------------------------------
-- 1. The read
-- -------------------------------------------------------------------------------------------------
-- 0283's function with one arm added. c_whole is where a metric's ids stop paying: on a historian of
-- 1,000 devices of ten metrics over 15 chunks, the two reads crossed between 100 and 200 watched
-- devices, at 0.57 and 7 million rows. The whole read costs what the site's devices of that metric
-- cost, so a site with more of them reads it slower. Drift check 678 holds the documents to it.
--
-- The whole read is a MATERIALIZED CTE so that it is one remote query: a join the planner may turn
-- into a parameterised foreign scan would ask once for each device. Only the metric's name and the
-- numeric tests are shipped. The tests sit above the historian's DISTINCT ON, as they do in the
-- filtered read, so a newest value that is NULL or NaN is still no reading, never an older one.
CREATE OR REPLACE FUNCTION public.machine_condition_readings()
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, comparison text, threshold double precision,
               value double precision, observed_at timestamp with time zone, breached boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  -- Devices one call of derived_current() carries: a call is bounded by its own cap, and a metric on
  -- more devices than that is read in parts.
  c_chunk CONSTANT integer := 500;
  -- A measured metric watched on this many devices or more is read whole, by its name alone.
  c_whole CONSTANT integer := 150;
  v_metric record;
  v_part text[];
BEGIN
  FOR v_metric IN
    SELECT t.metric_name AS name, coalesce(bool_or(m.derivation IS NOT NULL), false) AS derived,
           array_agg(DISTINCT d.sparkplug_id) AS assets
      FROM public.automation_triggers t
      JOIN public.automations a ON a.id = t.automation_id AND a.enabled
      JOIN public.devices d ON d.id = t.entity_id AND NOT coalesce(d.is_archived, false)
      LEFT JOIN public.metric_catalog m ON m.name = t.metric_name
     WHERE t.kind = 'threshold' AND NOT t.is_archived AND d.sparkplug_id IS NOT NULL
     GROUP BY t.metric_name
     ORDER BY t.metric_name
  LOOP
    IF v_metric.derived THEN
      FOR v_at IN 1..cardinality(v_metric.assets) BY c_chunk LOOP
        v_part := v_metric.assets[v_at : v_at + c_chunk - 1];
        RETURN QUERY
        SELECT t.id, t.entity_id, t.metric_name, t.comparison, t.threshold, c.value, c.observed_at,
               CASE t.comparison WHEN 'above' THEN c.value > t.threshold ELSE c.value < t.threshold END
          FROM public.automation_triggers t
          JOIN public.automations a ON a.id = t.automation_id AND a.enabled
          JOIN public.devices d ON d.id = t.entity_id AND NOT coalesce(d.is_archived, false)
          JOIN public.derived_current(v_part, ARRAY[v_metric.name]) c
            ON c.asset_id = d.sparkplug_id AND c.metric_name = t.metric_name
         WHERE t.kind = 'threshold' AND NOT t.is_archived AND t.metric_name = v_metric.name
           AND d.sparkplug_id = ANY (v_part)
           AND c.value IS NOT NULL AND c.value <> 'NaN'::double precision;
      END LOOP;
    ELSIF cardinality(v_metric.assets) < c_whole THEN
      RETURN QUERY
      SELECT t.id, t.entity_id, t.metric_name, t.comparison, t.threshold, l.val_double, l."time",
             CASE t.comparison WHEN 'above' THEN l.val_double > t.threshold ELSE l.val_double < t.threshold END
        FROM public.automation_triggers t
        JOIN public.automations a ON a.id = t.automation_id AND a.enabled
        JOIN public.devices d ON d.id = t.entity_id AND NOT coalesce(d.is_archived, false)
        JOIN timescale.telemetry_latest l ON l.asset_id = d.sparkplug_id AND l.metric_name = t.metric_name
       WHERE t.kind = 'threshold' AND NOT t.is_archived AND t.metric_name = v_metric.name
         AND l.asset_id = ANY (v_metric.assets) AND l.metric_name = v_metric.name
         AND l.val_double IS NOT NULL AND l.val_double <> 'NaN'::double precision;
    ELSE
      RETURN QUERY
      WITH l AS MATERIALIZED (
        SELECT x.asset_id, x.val_double, x."time"
          FROM timescale.telemetry_latest x
         WHERE x.metric_name = v_metric.name
           AND x.val_double IS NOT NULL AND x.val_double <> 'NaN'::double precision
      )
      SELECT t.id, t.entity_id, t.metric_name, t.comparison, t.threshold, l.val_double, l."time",
             CASE t.comparison WHEN 'above' THEN l.val_double > t.threshold ELSE l.val_double < t.threshold END
        FROM public.automation_triggers t
        JOIN public.automations a ON a.id = t.automation_id AND a.enabled
        JOIN public.devices d ON d.id = t.entity_id AND NOT coalesce(d.is_archived, false)
        JOIN l ON l.asset_id = d.sparkplug_id
       WHERE t.kind = 'threshold' AND NOT t.is_archived AND t.metric_name = v_metric.name;
    END IF;
  END LOOP;
END
$$;

ALTER FUNCTION public.machine_condition_readings() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.machine_condition_readings() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.machine_condition_readings() IS
  'One row for each live threshold pair that has a value, with that value, when it arrived, the '
  'trigger''s comparison and threshold, and whether the value breaches. A measured metric''s value is '
  'its latest in the historian, one remote query for each metric: a metric watched on 150 devices or '
  'more is read whole, by its name alone, and joined to its pairs here; one on fewer carries their ids. '
  'A derived metric''s is its current value from derived_current(): over the last hour for a counter '
  'rate and a time in state, at the last whole minute for a sum, observed_at being the minute that '
  'ends at. A pair with no value has no row. Raises when the historian cannot be read. Run by '
  'evaluate_automations() as the owner, and granted to no API role (0270, 0283, 0351).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_src text;
BEGIN
  IF has_function_privilege('anon', 'public.machine_condition_readings()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.machine_condition_readings()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.machine_condition_readings()', 'EXECUTE') THEN
    RAISE EXCEPTION '0351: an API role may execute machine_condition_readings()';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.machine_condition_readings()'::regprocedure AND p.prosecdef
                    AND p.proconfig @> ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0351: machine_condition_readings() is not SECURITY DEFINER with its search_path pinned';
  END IF;

  -- One remote query for each metric still: a few devices carry their ids, many read the metric
  -- whole in one materialised query, and a derived metric goes through derived_current().
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.machine_condition_readings()'::regprocedure;
  IF position('FOR v_metric IN' IN v_src) = 0 OR position('= ANY (v_metric.assets)' IN v_src) = 0
     OR position('c_whole CONSTANT integer :=' IN v_src) = 0
     OR position('cardinality(v_metric.assets) < c_whole' IN v_src) = 0
     OR position('WITH l AS MATERIALIZED' IN v_src) = 0
     OR position('timescale.telemetry_latest' IN v_src) = 0
     OR position('public.derived_current(' IN v_src) = 0 THEN
    RAISE EXCEPTION '0351: machine_condition_readings() no longer reads a measured metric watched on many devices whole and one on a few by their ids, or a derived one through derived_current()';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
