-- 0384: An alert an automation raises carries its acknowledgement.
--
-- A new occurrence of an alert takes the acknowledgement of the one before it, while that one is still
-- firing (0231). A trigger did it, before each row was inserted: it looked up the newest earlier
-- occurrence of the row's fingerprint. When an automation raised 10,000 alerts in one statement, that
-- was 10,000 lookups, each planned for a table the planner had last seen nearly empty, and the trigger
-- was about 5 s of a run of 8 (#1921).
--
--   * alert_action_run() is declared again from 0360's body. It reads the newest earlier occurrence of
--     every fingerprint it raises in one scan, keeps those still firing and acknowledged in an object
--     keyed by fingerprint, and each new row takes its acknowledgement from there as it is inserted.
--     For that one statement it sets aber.alert_action_insert.
--   * platform_alerts_inherit_acknowledgement() is declared again from 0231's body. It returns at once
--     for a row inserted while aber.alert_action_insert is on, and otherwise looks the row up as it did:
--     the webhook's one-row upserts and the platform's own alerts.
--
-- What is inherited, and when, is as it was. The trigger is 0231's, as 0231 states it.
--
-- Reasoning: supabase/README.md, "Many alerts raised at once queue their notifications in one pass
-- (0383)". Idempotent.
--
-- Redefines public.alert_action_run: 0384 carries the inherited acknowledgement in its insert; 0360's
--   left it to the trigger, one lookup a row
-- Redefines public.platform_alerts_inherit_acknowledgement: 0384 skips the alert action's rows, which
--   carry their own; 0231's looked up every row

-- -------------------------------------------------------------------------------------------------
-- 1. The alert action
-- -------------------------------------------------------------------------------------------------
-- 0360's, with the acknowledgement each new occurrence inherits read for all of them at once: the
-- newest earlier occurrence of each fingerprint, by the fingerprint's index, when it is still firing
-- and acknowledged. A later resolved occurrence supersedes an older firing one, as in 0231.
CREATE OR REPLACE FUNCTION public.alert_action_run(p_fired jsonb, p_at timestamp with time zone) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_fired   jsonb;
  v_prints  text[];
  v_carried jsonb;
BEGIN
  -- Each pair that fired, with its fingerprint.
  SELECT coalesce(jsonb_agg(f.pair || jsonb_build_object('fingerprint', public.automation_alert_fingerprint(
                    (f.pair ->> 'trigger_id')::uuid, (f.pair ->> 'entity_id')::uuid, f.pair ->> 'metric_name'))), '[]'::jsonb)
    INTO v_fired
    FROM jsonb_array_elements(p_fired) AS f(pair);
  v_prints := ARRAY(SELECT f ->> 'fingerprint' FROM jsonb_array_elements(v_fired) f);

  SELECT coalesce(jsonb_object_agg(p.fingerprint, to_jsonb(p) - 'fingerprint' - 'status'), '{}'::jsonb)
    INTO v_carried
    FROM (SELECT DISTINCT ON (a.fingerprint) a.fingerprint, a.status, a.acknowledged_at, a.acknowledged_by,
                 a.acknowledged_by_email, a.acknowledgement_reason, a.acknowledgement_note
            FROM public.platform_alerts a
           WHERE a.fingerprint = ANY (v_prints) AND a.starts_at < p_at
           ORDER BY a.fingerprint, a.starts_at DESC, a.recorded_at DESC) p
   WHERE p.status = 'firing' AND p.acknowledged_at IS NOT NULL;

  -- The inheritance trigger leaves these rows as they are given.
  PERFORM set_config('aber.alert_action_insert', 'on', true);
  INSERT INTO public.platform_alerts (fingerprint, entity_type, entity_id, sparkplug_id, alert_name, severity, status,
                                      summary, starts_at, rule_uid, labels, "values", last_confirmed_at,
                                      acknowledged_at, acknowledged_by, acknowledged_by_email,
                                      acknowledgement_reason, acknowledgement_note)
  SELECT f.fingerprint, 'device', f.entity_id, f.sparkplug_id, f.alias, f.severity, 'firing', f.summary, p_at, NULL,
         jsonb_build_object('severity', f.severity, 'entity_type', 'device', 'metric', f.metric_name,
                            'automation', f.automation_key, 'trigger_id', f.trigger_id::text),
         f."values", p_at,
         (v_carried -> f.fingerprint ->> 'acknowledged_at')::timestamp with time zone,
         (v_carried -> f.fingerprint ->> 'acknowledged_by')::uuid,
         v_carried -> f.fingerprint ->> 'acknowledged_by_email',
         v_carried -> f.fingerprint ->> 'acknowledgement_reason',
         v_carried -> f.fingerprint ->> 'acknowledgement_note'
    FROM jsonb_to_recordset(v_fired) AS f(fingerprint text, trigger_id uuid, entity_id uuid, metric_name text,
                                          sparkplug_id text, alias text, severity text, summary text,
                                          automation_key text, "values" jsonb);
  PERFORM set_config('aber.alert_action_insert', '', true);
END
$$;

ALTER FUNCTION public.alert_action_run(jsonb, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.alert_action_run(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.alert_action_run(jsonb, timestamp with time zone) IS
  'The `alert` action: one firing platform_alerts row for each pair that fired, under '
  'automation_alert_fingerprint(), with the alias as its name, the action''s severity, the device as '
  'its subject, the summary and values the trigger''s words give, and no rule_uid. Each carries the '
  'acknowledgement of the newest earlier occurrence of its fingerprint when that one is still firing, '
  'read for all of them in one scan, so platform_alerts_inherit_acknowledgement() skips them '
  '(0271, 0360, 0384).';

-- -------------------------------------------------------------------------------------------------
-- 2. The inheritance trigger
-- -------------------------------------------------------------------------------------------------
-- 0231's, which skips the alert action's rows: they carry their inheritance already.
CREATE OR REPLACE FUNCTION public.platform_alerts_inherit_acknowledgement() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_prior public.platform_alerts;
BEGIN
  IF NEW.status IS DISTINCT FROM 'firing' OR NEW.acknowledged_at IS NOT NULL
     OR current_setting('aber.alert_action_insert', true) = 'on' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_prior
    FROM public.platform_alerts a
   WHERE a.fingerprint = NEW.fingerprint
     AND a.starts_at < NEW.starts_at
   ORDER BY a.starts_at DESC, a.recorded_at DESC
   LIMIT 1;
  IF FOUND AND v_prior.status = 'firing' AND v_prior.acknowledged_at IS NOT NULL THEN
    NEW.acknowledged_at        := v_prior.acknowledged_at;
    NEW.acknowledged_by        := v_prior.acknowledged_by;
    NEW.acknowledged_by_email  := v_prior.acknowledged_by_email;
    NEW.acknowledgement_reason := v_prior.acknowledgement_reason;
    NEW.acknowledgement_note   := v_prior.acknowledgement_note;
  END IF;
  RETURN NEW;
END
$$;

ALTER FUNCTION public.platform_alerts_inherit_acknowledgement() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.platform_alerts_inherit_acknowledgement() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.platform_alerts_inherit_acknowledgement() IS
  'BEFORE INSERT on platform_alerts: a firing occurrence that arrives unacknowledged takes the '
  'acknowledgement of the newest earlier occurrence of its fingerprint, when that one is still '
  'firing and acknowledged. Writes no audit row: nobody acted. Skips the rows alert_action_run() '
  'inserts, which carry theirs (0231, 0384).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  -- The action reads what each row inherits in one scan, and says so to the trigger for its insert alone.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.alert_action_run(jsonb, timestamp with time zone)'::regprocedure;
  IF position('a.fingerprint = ANY (v_prints)' IN v_src) = 0
     OR position('set_config(''aber.alert_action_insert'', ''on'', true)' IN v_src) = 0
     OR position('set_config(''aber.alert_action_insert'', '''', true)' IN v_src) = 0
     OR position('v_carried -> f.fingerprint ->> ''acknowledged_at''' IN v_src) = 0 THEN
    RAISE EXCEPTION '0384: alert_action_run() does not carry the inherited acknowledgement in its insert';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.platform_alerts_inherit_acknowledgement()'::regprocedure;
  IF position('current_setting(''aber.alert_action_insert'', true) = ''on''' IN v_src) = 0 THEN
    RAISE EXCEPTION '0384: platform_alerts_inherit_acknowledgement() does not skip the alert action''s rows';
  END IF;
  -- Both are no API role's, and pinned; the trigger's function is SECURITY DEFINER, the action's is not.
  FOREACH v_fn IN ARRAY ARRAY['public.alert_action_run(jsonb, timestamp with time zone)',
                              'public.platform_alerts_inherit_acknowledgement()'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0384: an API role may execute %', v_fn;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.proconfig = ARRAY['search_path=public']
                      AND p.prosecdef = (v_fn LIKE '%inherit%')) THEN
      RAISE EXCEPTION '0384: % has lost its search_path pin or its security', v_fn;
    END IF;
  END LOOP;
END
$check$;
