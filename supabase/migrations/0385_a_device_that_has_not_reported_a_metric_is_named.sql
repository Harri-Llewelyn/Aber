-- 0385: A device that has not reported a metric is named.
--
-- A trigger may name a device and a metric the device has never sent: a machine added before it is
-- commissioned, or one of the machines a blueprint is given that lacks the blueprint's metric. It is
-- saved, and watches nothing, and nothing said so (#1919). The check is written once here, for the
-- save's warnings (0386) and for the Automations drawer:
--
--   * devices_not_reporting(ids, metric): those of the devices given that have not reported the
--     metric. A device has reported it when its last birth declared it, when a birth stated a value of
--     it (asset_config keeps the last), or when the historian holds a series of it. A device that has
--     never sent a birth has reported nothing, so only a device whose births say nothing of the metric
--     is asked of the historian, in one remote query of telemetry_latest by the devices' wire ids. A
--     historian that cannot answer leaves those devices out: nothing is said of what is not known.
--     Nor is it asked again in that transaction, so a save of many triggers, or the drawer's read of
--     many metrics, waits for it once (0388 bounds the wait).
--   * automation_devices_not_reporting(automation): each device an automation's triggers name with a
--     measured metric it has not reported, for the drawer's Applies To, read when the drawer opens: a
--     device that reports stops being named the moment it does.
--
-- Reasoning: supabase/README.md, "A trigger warns of a device that has not reported its metric (0385)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The check
-- -------------------------------------------------------------------------------------------------
-- The local answers first, from the devices and the stored births, and the historian only for the
-- devices they leave open: one remote query, by their wire ids and the metric, of the newest reading of
-- each series, which the historian's index answers a series at a time. A failed read sets
-- aber.historian_unreachable for the rest of the transaction, and a later call does not ask again;
-- VOLATILE because it sets it.
CREATE OR REPLACE FUNCTION public.devices_not_reporting(p_device_ids uuid[], p_metric text)
RETURNS TABLE (device_id uuid, device_name text)
    LANGUAGE plpgsql VOLATILE
    SET search_path TO 'public'
    AS $$
DECLARE
  -- The born devices whose births say nothing of the metric, keyed by wire id: {id, name}.
  v_open   jsonb;
  v_assets text[];
  v_heard  jsonb := '{}'::jsonb;
BEGIN
  IF p_metric IS NULL OR coalesce(cardinality(p_device_ids), 0) = 0 THEN
    RETURN;
  END IF;

  -- Never born: it has reported nothing.
  RETURN QUERY
  SELECT d.id, d.name FROM public.devices d
   WHERE d.id = ANY (p_device_ids) AND d.first_dbirth_at IS NULL;

  SELECT jsonb_object_agg(d.sparkplug_id, jsonb_build_object('id', d.id, 'name', d.name))
    INTO v_open
    FROM public.devices d
   WHERE d.id = ANY (p_device_ids) AND d.first_dbirth_at IS NOT NULL
     AND NOT coalesce(p_metric = ANY (d.last_birth_metrics), false)
     AND NOT EXISTS (SELECT 1 FROM public.asset_config c WHERE c.asset_id = d.sparkplug_id AND c.metric_name = p_metric);
  IF v_open IS NULL THEN
    RETURN;
  END IF;

  -- The historian could not answer earlier in this transaction: it is not asked again.
  IF coalesce(current_setting('aber.historian_unreachable', true), '') = 'on' THEN
    RETURN;
  END IF;
  v_assets := ARRAY(SELECT jsonb_object_keys(v_open));
  BEGIN
    SELECT coalesce(jsonb_object_agg(l.asset_id, true), '{}'::jsonb) INTO v_heard
      FROM timescale.telemetry_latest l
     WHERE l.asset_id = ANY (v_assets) AND l.metric_name = p_metric;
  EXCEPTION WHEN OTHERS THEN
    -- The historian could not answer: nothing is said of the devices it was asked about, and it is not
    -- asked again until the transaction ends.
    PERFORM set_config('aber.historian_unreachable', 'on', true);
    RETURN;
  END;

  RETURN QUERY
  SELECT (o.value ->> 'id')::uuid, o.value ->> 'name'
    FROM jsonb_each(v_open) o
   WHERE NOT v_heard ? o.key;
END
$$;

ALTER FUNCTION public.devices_not_reporting(uuid[], text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.devices_not_reporting(uuid[], text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.devices_not_reporting(uuid[], text) IS
  'Those of the devices given that have not reported the metric, with their names: never born, or born '
  'with no birth that declared it last or stated a value of it (asset_config), and no series of it in the '
  'historian (telemetry_latest, one remote query by wire id, asked only of those). A historian that '
  'cannot answer leaves those devices out, and is not asked again in the transaction '
  '(aber.historian_unreachable). For the save''s warnings and the Automations drawer (0385).';

-- -------------------------------------------------------------------------------------------------
-- 2. The drawer's mark
-- -------------------------------------------------------------------------------------------------
-- Each device an automation's live triggers name with a measured metric, and that has not reported it.
-- A derived metric is no device's to report. Every role reads the automations, the devices and the
-- telemetry this reads; it runs as the owner because the check is no API role's. A read: it does not
-- ask for the second factor (supabase/mfa-exemptions.json). VOLATILE, as the check is.
CREATE OR REPLACE FUNCTION public.automation_devices_not_reporting(p_automation_id uuid)
RETURNS TABLE (device_id uuid, metric_name text)
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_metric record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager', 'Operator', 'Auditor']) THEN
    RAISE EXCEPTION 'Sign in with a role to read an automation.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR v_metric IN
    SELECT t.metric_name AS name, array_agg(DISTINCT t.entity_id) AS devices
      FROM public.automation_triggers t
     WHERE t.automation_id = p_automation_id AND NOT t.is_archived
       AND t.entity_id IS NOT NULL AND t.metric_name IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.metric_catalog m WHERE m.name = t.metric_name AND m.derivation IS NOT NULL)
     GROUP BY t.metric_name
  LOOP
    RETURN QUERY
    SELECT n.device_id, v_metric.name FROM public.devices_not_reporting(v_metric.devices, v_metric.name) n;
  END LOOP;
END
$$;

ALTER FUNCTION public.automation_devices_not_reporting(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_devices_not_reporting(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.automation_devices_not_reporting(uuid) TO authenticated;

COMMENT ON FUNCTION public.automation_devices_not_reporting(uuid) IS
  'Each device an automation''s live triggers name with a measured metric it has not reported, as '
  'devices_not_reporting() answers, one row each: the Automations drawer marks it in Applies To. '
  'Read when the drawer opens, so a device that reports is no longer named. Any role; SECURITY '
  'DEFINER for the check, which reads only what every role reads (0385).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_src text;
BEGIN
  -- The check is no API role's, and is pinned; the historian is asked by wire id and metric, once, in a
  -- block that a failed read leaves, and not again in a transaction where it failed.
  IF has_function_privilege('anon', 'public.devices_not_reporting(uuid[], text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.devices_not_reporting(uuid[], text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.devices_not_reporting(uuid[], text)', 'EXECUTE') THEN
    RAISE EXCEPTION '0385: an API role may execute devices_not_reporting()';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.devices_not_reporting(uuid[], text)'::regprocedure AND NOT p.prosecdef
     AND p.proconfig = ARRAY['search_path=public'];
  IF v_src IS NULL THEN
    RAISE EXCEPTION '0385: devices_not_reporting() is not SECURITY INVOKER with its search_path pinned to public';
  END IF;
  IF regexp_count(v_src, 'timescale\.') <> 1
     OR position('WHERE l.asset_id = ANY (v_assets) AND l.metric_name = p_metric' IN v_src) = 0
     OR position('EXCEPTION WHEN OTHERS THEN' IN v_src) = 0
     OR position('set_config(''aber.historian_unreachable'', ''on'', true)' IN v_src) = 0
     OR position('current_setting(''aber.historian_unreachable'', true)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0385: devices_not_reporting() does not ask the historian once, by wire id and metric, survive its failure and skip it after one';
  END IF;
  -- The drawer's read is authenticated's and no other API role's, asks for a role, and is SECURITY
  -- DEFINER and pinned.
  IF has_function_privilege('anon', 'public.automation_devices_not_reporting(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.automation_devices_not_reporting(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.automation_devices_not_reporting(uuid)', 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.automation_devices_not_reporting(uuid)'::regprocedure
                     AND p.prosecdef AND p.proconfig = ARRAY['search_path=public']
                     AND position('public.has_role(ARRAY[''Administrator'', ''Shopfloor_Manager'', ''Operator'', ''Auditor''])' IN p.prosrc) > 0) THEN
    RAISE EXCEPTION '0385: automation_devices_not_reporting() is not authenticated''s alone, gated by a role, SECURITY DEFINER and pinned';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
