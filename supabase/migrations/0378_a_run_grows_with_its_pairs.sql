-- 0378: A run grows with its pairs.
--
-- A run in which many pairs breached at once spent almost all its time matching each pair to the
-- hold's answer: 10,000 silent series took a run 45 s to 150 s, of which the read was 3 s. Each of
-- three statements joined the hold's answer to the pairs' states by a text key built from three
-- columns, filtered by the run's instant, which no statistic has seen. The planner took that side for
-- one row and looped over the hold for each state, building the key each time: the pairs squared.
-- Joined by the three columns instead, it still looped, wherever a filter on the states (breaching,
-- firing) was estimated at a row.
--
--   * evaluate_automations() is declared again. Each set a run matches its pairs against is an object
--     keyed by trigger, pair or fingerprint, built once: the live triggers, the hold's answer, the
--     alerts firing, and the pairs that went, ended, passed a condition or were held back. Each pair
--     looks itself up in it, so no statement joins the pairs read this run to another set, and the
--     planner's estimates cannot make one loop over the other. What a run reads, writes, fires and
--     resolves is as it was.
--
-- Reasoning: supabase/README.md, "A run grows with its pairs (0378)". Idempotent.
--
-- Redefines public.evaluate_automations: 0378 looks each pair up in an object keyed by pair or
--   fingerprint; 0364 joined the pairs to the hold's answer and to the alerts

-- -------------------------------------------------------------------------------------------------
-- 1. The evaluator
-- -------------------------------------------------------------------------------------------------
-- 0364's run, with every match of a pair against a set as a lookup in a jsonb object, which a binary
-- search answers: the live triggers, the hold's answer, the alerts firing and the pairs that went, ended,
-- passed a condition or were held back. A statement scans the pairs' states, or the firing alerts, once.
CREATE OR REPLACE FUNCTION public.evaluate_automations(p_at timestamp with time zone DEFAULT now()) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  c_not_evaluated CONSTANT text := 'condition:not-evaluated';
  v_read     integer;
  v_failed   boolean := false;
  v_sqlstate text;
  v_message  text;
  v_held     jsonb;
  v_steps    jsonb;
  v_triggers jsonb;
  v_hold     jsonb;
  v_gone     jsonb;
  v_firing   jsonb;
  v_ended    jsonb;
  v_confirm  jsonb;
  v_due      jsonb;
  v_blocked  jsonb := '{}'::jsonb;
  v_pairs    jsonb;
  v_passed   jsonb;
  v_fired    jsonb;
  v_said     jsonb := '[]'::jsonb;
  v_part     jsonb;
  v_check    record;
  v_words    record;
  v_action   record;
BEGIN
  -- One run at a time: a run started by hand while pg_cron's is under way finds nothing to do.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('evaluate_automations', 0)) THEN
    RETURN 0;
  END IF;

  BEGIN
    INSERT INTO public.automation_trigger_states AS s
           (trigger_id, entity_id, metric_name, last_evaluated_at, last_value, last_observed_at, breached, judged,
            comparison, threshold)
    SELECT r.trigger_id, r.entity_id, r.metric_name, p_at, r.value, r.observed_at, r.breached, r.judged,
           CASE WHEN r.judged ->> 'comparison' IN ('above', 'below') THEN r.judged ->> 'comparison' END,
           CASE WHEN jsonb_typeof(r.judged -> 'threshold') = 'number' THEN (r.judged ->> 'threshold')::double precision END
      FROM public.automation_readings(p_at) r
     WHERE r.breached IS NOT NULL
    ON CONFLICT (trigger_id, entity_id, metric_name) DO UPDATE
       SET last_evaluated_at = excluded.last_evaluated_at,
           last_value = excluded.last_value,
           last_observed_at = excluded.last_observed_at,
           breached = excluded.breached,
           pending_since = CASE WHEN s.judged IS NOT NULL AND s.judged IS DISTINCT FROM excluded.judged
                                THEN NULL ELSE s.pending_since END,
           judged = excluded.judged,
           comparison = excluded.comparison,
           threshold = excluded.threshold;
    GET DIAGNOSTICS v_read = ROW_COUNT;
  EXCEPTION
    WHEN foreign_key_violation OR deadlock_detected OR serialization_failure THEN
      RETURN 0;
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_failed := true;
  END;

  IF v_failed THEN
    RAISE WARNING 'evaluate_automations: the historian could not be read (%): %', v_sqlstate, v_message;
    INSERT INTO public.platform_alerts (fingerprint, entity_type, alert_name, severity, status, summary, starts_at,
                                        labels, last_confirmed_at)
    SELECT c_not_evaluated, 'platform', 'Automations Not Evaluated', 'warning', 'firing',
           format('The historian could not be read (SQLSTATE %s), so no automation was judged. Alerts that were firing stay as they are.',
                  v_sqlstate),
           p_at, jsonb_build_object('severity', 'warning', 'entity_type', 'platform'), p_at
     WHERE NOT EXISTS (SELECT 1 FROM public.platform_alerts p WHERE p.fingerprint = c_not_evaluated AND p.status = 'firing');
    UPDATE public.platform_alerts p
       SET last_confirmed_at = p_at
     WHERE p.fingerprint = c_not_evaluated AND p.status = 'firing' AND p.last_confirmed_at IS DISTINCT FROM p_at;
    RETURN 0;
  END IF;

  -- The run read, so it was evaluated: the alert that said it could not is over.
  UPDATE public.platform_alerts p
     SET status = 'resolved', ends_at = greatest(p_at, p.starts_at)
   WHERE p.fingerprint = c_not_evaluated AND p.status = 'firing';

  -- What is no longer live goes: a disabled automation, an archived trigger or device, a trigger
  -- given another device or metric, of any type. An alert one still holds resolves with it, as a
  -- trigger that watches every device has no row of its own that an archived device archives.
  WITH gone AS (
    DELETE FROM public.automation_trigger_states s
     WHERE NOT EXISTS (SELECT 1
                         FROM public.automation_triggers t
                         JOIN public.automations a ON a.id = t.automation_id AND a.enabled
                         JOIN public.automation_types y ON y.name = t.kind AND y.list = 'triggers' AND y.fires_from = 'read'
                         JOIN public.devices d ON d.id = s.entity_id AND NOT coalesce(d.is_archived, false)
                        WHERE t.id = s.trigger_id AND NOT t.is_archived
                          AND (t.entity_id IS NULL OR t.entity_id = s.entity_id)
                          AND (t.metric_name IS NULL OR t.metric_name = s.metric_name))
    RETURNING public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name) AS fingerprint
  )
  SELECT coalesce(jsonb_object_agg(g.fingerprint, true), '{}'::jsonb) INTO v_gone FROM gone g;
  IF v_gone <> '{}'::jsonb THEN
    UPDATE public.platform_alerts p
       SET status = 'resolved', ends_at = greatest(p_at, p.starts_at)
     WHERE p.status = 'firing' AND v_gone ? p.fingerprint;
  END IF;

  -- Firing is what platform_alerts says, for the pairs read this run: since its newest firing alert.
  SELECT coalesce(jsonb_object_agg(f.fingerprint, f.since), '{}'::jsonb)
    INTO v_firing
    FROM (SELECT p.fingerprint, max(p.starts_at) AS since
            FROM public.platform_alerts p
           WHERE p.status = 'firing' AND p.fingerprint LIKE 'condition:%'
           GROUP BY p.fingerprint) f;
  UPDATE public.automation_trigger_states s
     SET firing_since = (v_firing ->> public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name))::timestamptz,
         pending_since = CASE WHEN NOT v_firing ? public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name)
                              THEN s.pending_since END
   WHERE s.last_evaluated_at = p_at
     AND s.firing_since IS DISTINCT FROM
         (v_firing ->> public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name))::timestamptz;

  -- The live triggers' `for` and automation, keyed by trigger.
  SELECT coalesce(jsonb_object_agg(t.id, jsonb_build_object('hold_seconds', t.hold_seconds, 'automation_id', t.automation_id)),
                  '{}'::jsonb)
    INTO v_triggers
    FROM public.automation_triggers t
   WHERE NOT t.is_archived;

  -- The hold, for each pair read this run: its state, its trigger's `for` and its verdict now. A pair is
  -- named by its three ids, which a uuid's fixed length keeps apart.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'pair', s.trigger_id::text || s.entity_id::text || s.metric_name,
           'hold_seconds', (v_triggers -> s.trigger_id::text ->> 'hold_seconds')::integer,
           'pending_since', s.pending_since, 'firing_since', s.firing_since)), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object(
           'pair', s.trigger_id::text || s.entity_id::text || s.metric_name, 'at', p_at, 'breached', s.breached)), '[]'::jsonb)
    INTO v_held, v_steps
    FROM public.automation_trigger_states s
   WHERE s.last_evaluated_at = p_at;
  -- Its answer is an object keyed by pair, which each pair looks itself up in.
  SELECT coalesce(jsonb_object_agg(h.pair, jsonb_build_object('started_at', h.started_at, 'fired_at', h.fired_at,
                                                              'ended_at', h.ended_at)), '{}'::jsonb)
    INTO v_hold
    FROM public.automation_hold(v_held, v_steps) h;

  -- What stopped breaching while it fired resolves, as a resolved notification from Grafana does.
  SELECT coalesce(jsonb_object_agg(public.automation_alert_fingerprint(substr(h.key, 1, 36)::uuid,
                                                                       substr(h.key, 37, 36)::uuid, substr(h.key, 73)), true),
                  '{}'::jsonb)
    INTO v_ended
    FROM jsonb_each(v_hold) h
   WHERE (h.value ->> 'ended_at')::timestamptz = p_at AND h.value ->> 'fired_at' IS NOT NULL;
  IF v_ended <> '{}'::jsonb THEN
    UPDATE public.platform_alerts p
       SET status = 'resolved', ends_at = greatest(p_at, p.starts_at)
     WHERE p.status = 'firing' AND v_ended ? p.fingerprint;
  END IF;
  -- Its state is the hold's: neither pending nor firing.
  UPDATE public.automation_trigger_states s
     SET pending_since = NULL, firing_since = NULL
   WHERE s.last_evaluated_at = p_at AND NOT s.breached
     AND (v_hold -> (s.trigger_id::text || s.entity_id::text || s.metric_name) ->> 'ended_at')::timestamptz = p_at
     AND (s.pending_since IS NOT NULL OR s.firing_since IS NOT NULL);

  -- What breaches and the hold fires now is due to fire.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'pair', k.pair, 'trigger_id', s.trigger_id, 'entity_id', s.entity_id, 'metric_name', s.metric_name,
           'automation_id', v_triggers -> s.trigger_id::text -> 'automation_id', 'value', s.last_value,
           'observed_at', s.last_observed_at, 'judged', s.judged,
           'fires', (v_hold -> k.pair ->> 'fired_at')::timestamptz = p_at AND s.firing_since IS NULL)),
         '[]'::jsonb)
    INTO v_due
    FROM public.automation_trigger_states s
   CROSS JOIN LATERAL (SELECT s.trigger_id::text || s.entity_id::text || s.metric_name AS pair) k
   WHERE s.last_evaluated_at = p_at AND s.breached AND v_hold ? k.pair;

  -- The conditions of the pairs due to fire, each type called by name with the pairs it is for.
  FOR v_check IN
    SELECT y.name, y.check_function
      FROM public.automation_types y
     WHERE y.list = 'conditions'
       AND EXISTS (SELECT 1
                     FROM public.automation_conditions c
                     JOIN jsonb_to_recordset(v_due) AS d(automation_id uuid, fires boolean)
                       ON d.automation_id = c.automation_id AND d.fires
                    WHERE c.kind = y.name)
     ORDER BY y.name
  LOOP
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'condition_id', c.id, 'settings', c.settings, 'trigger_id', d.trigger_id, 'entity_id', d.entity_id,
             'metric_name', d.metric_name, 'value', d.value)), '[]'::jsonb)
      INTO v_pairs
      FROM jsonb_to_recordset(v_due) AS d(trigger_id uuid, entity_id uuid, metric_name text, automation_id uuid,
                                          value double precision, fires boolean)
      JOIN public.automation_conditions c ON c.automation_id = d.automation_id AND c.kind = v_check.name
     WHERE d.fires;
    -- What passed, keyed by its condition and pair; what did not is held back, keyed by its pair.
    EXECUTE format('SELECT coalesce(jsonb_object_agg(x.condition_id::text || x.trigger_id::text || x.entity_id::text || x.metric_name, true), ''{}''::jsonb)'
                   '  FROM public.%I($1, $2) x', v_check.check_function)
      INTO v_passed USING v_pairs, p_at;
    SELECT v_blocked || coalesce(jsonb_object_agg(p.trigger_id::text || p.entity_id::text || p.metric_name, true), '{}'::jsonb)
      INTO v_blocked
      FROM jsonb_to_recordset(v_pairs) AS p(condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)
     WHERE NOT v_passed ? (p.condition_id::text || p.trigger_id::text || p.entity_id::text || p.metric_name);
  END LOOP;

  -- A pair a condition stopped is held back: the hold judges it again, and it waits, pending.
  IF v_blocked <> '{}'::jsonb THEN
    SELECT jsonb_agg(x || jsonb_build_object('blocked', v_blocked ? (x ->> 'pair')))
      INTO v_steps
      FROM jsonb_array_elements(v_steps) x;
    SELECT coalesce(jsonb_object_agg(h.pair, jsonb_build_object('started_at', h.started_at, 'fired_at', h.fired_at,
                                                                'ended_at', h.ended_at)), '{}'::jsonb)
      INTO v_hold
      FROM public.automation_hold(v_held, v_steps) h;
    SELECT coalesce(jsonb_agg(d || jsonb_build_object('fires', (d ->> 'fires')::boolean
                                                      AND (v_hold -> (d ->> 'pair') ->> 'fired_at')::timestamptz = p_at)), '[]'::jsonb)
      INTO v_due
      FROM jsonb_array_elements(v_due) d;
  END IF;

  -- A breaching pair's state is the hold's: pending since its breach began to count, or firing since it
  -- fired.
  UPDATE public.automation_trigger_states s
     SET pending_since = CASE WHEN v_hold -> (s.trigger_id::text || s.entity_id::text || s.metric_name) ->> 'fired_at' IS NULL
                              THEN (v_hold -> (s.trigger_id::text || s.entity_id::text || s.metric_name) ->> 'started_at')::timestamptz END,
         firing_since = (v_hold -> (s.trigger_id::text || s.entity_id::text || s.metric_name) ->> 'fired_at')::timestamptz
   WHERE s.last_evaluated_at = p_at AND s.breached
     AND v_hold ? (s.trigger_id::text || s.entity_id::text || s.metric_name)
     AND (s.pending_since, s.firing_since) IS DISTINCT FROM
         (CASE WHEN v_hold -> (s.trigger_id::text || s.entity_id::text || s.metric_name) ->> 'fired_at' IS NULL
               THEN (v_hold -> (s.trigger_id::text || s.entity_id::text || s.metric_name) ->> 'started_at')::timestamptz END,
          (v_hold -> (s.trigger_id::text || s.entity_id::text || s.metric_name) ->> 'fired_at')::timestamptz);

  -- What fired, and its type's words for it.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trigger_id', d.trigger_id, 'entity_id', d.entity_id, 'metric_name', d.metric_name, 'kind', t.kind,
           'value', d.value, 'observed_at', d.observed_at, 'judged', d.judged,
           'automation_id', a.id, 'automation_key', a.key, 'alias', a.alias, 'hold_seconds', t.hold_seconds,
           'device_name', dev.name, 'sparkplug_id', dev.sparkplug_id)), '[]'::jsonb)
    INTO v_fired
    FROM jsonb_to_recordset(v_due) AS d(trigger_id uuid, entity_id uuid, metric_name text, value double precision,
                                        observed_at timestamp with time zone, judged jsonb, fires boolean)
    JOIN public.automation_triggers t ON t.id = d.trigger_id
    JOIN public.automations a ON a.id = t.automation_id
    JOIN public.devices dev ON dev.id = d.entity_id
   WHERE d.fires;

  FOR v_words IN
    SELECT y.name, y.words_function FROM public.automation_types y
     WHERE y.list = 'triggers' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_fired) x WHERE x ->> 'kind' = y.name)
     ORDER BY y.name
  LOOP
    SELECT jsonb_agg(x) INTO v_part FROM jsonb_array_elements(v_fired) x WHERE x ->> 'kind' = v_words.name;
    EXECUTE format(
      'SELECT coalesce(jsonb_agg(x || jsonb_build_object(''words'', coalesce(w.words, x ->> ''metric_name''), ''values'', w."values")), ''[]''::jsonb)'
      '  FROM jsonb_array_elements($1) x'
      '  LEFT JOIN public.%I($1) w ON w.trigger_id = (x ->> ''trigger_id'')::uuid AND w.entity_id = (x ->> ''entity_id'')::uuid'
      '                           AND w.metric_name = x ->> ''metric_name''', v_words.words_function)
      INTO v_part USING v_part;
    v_said := v_said || v_part;
  END LOOP;

  -- "Lathe 3: Spindle/LOAD is 82.5 °C, above 80 °C for 5m": the device, the type's words, the hold.
  SELECT coalesce(jsonb_agg(x || jsonb_build_object('summary', format('%s: %s%s', x ->> 'device_name', x ->> 'words',
           CASE WHEN (x ->> 'hold_seconds')::integer > 0
                THEN ' for ' || public.automation_duration_text((x ->> 'hold_seconds')::integer) ELSE '' END))), '[]'::jsonb)
    INTO v_said
    FROM jsonb_array_elements(v_said) x;

  -- Each action of each automation that fired, in the order of its list.
  FOR v_action IN
    SELECT ac."position", ac.kind, y.run_function
      FROM public.automation_actions ac
      JOIN public.automation_types y ON y.name = ac.kind AND y.list = 'actions'
     WHERE ac.automation_id IN (SELECT (x ->> 'automation_id')::uuid FROM jsonb_array_elements(v_said) x)
     GROUP BY ac."position", ac.kind, y.run_function
     ORDER BY ac."position", ac.kind
  LOOP
    SELECT coalesce(jsonb_agg(x || jsonb_build_object('action_id', ac.id, 'severity', ac.severity, 'settings', ac.settings)),
                    '[]'::jsonb)
      INTO v_part
      FROM jsonb_array_elements(v_said) x
      JOIN public.automation_actions ac
        ON ac.automation_id = (x ->> 'automation_id')::uuid AND ac."position" = v_action."position" AND ac.kind = v_action.kind;
    EXECUTE format('SELECT public.%I($1, $2)', v_action.run_function) USING v_part, p_at;
  END LOOP;

  -- Every firing row is confirmed by the run that holds it, a pair that returned no value included.
  -- It changes no status, so it queues nothing.
  SELECT coalesce(jsonb_object_agg(public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name), true),
                  '{}'::jsonb)
    INTO v_confirm
    FROM public.automation_trigger_states s
   WHERE s.firing_since IS NOT NULL;
  IF v_confirm <> '{}'::jsonb THEN
    UPDATE public.platform_alerts p
       SET last_confirmed_at = p_at
     WHERE p.status = 'firing' AND p.last_confirmed_at IS DISTINCT FROM p_at AND v_confirm ? p.fingerprint;
  END IF;

  RETURN v_read;
END
$$;

ALTER FUNCTION public.evaluate_automations(timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.evaluate_automations(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.evaluate_automations(timestamp with time zone) IS
  'The evaluator pg_cron runs every minute. Reads every type that fires from its read through '
  'automation_readings(), keeps each pair''s verdict in automation_trigger_states, and holds it with '
  'automation_hold(): fires a breach that has held for its `for` once its automation''s conditions pass, '
  'running each of its actions in order, and resolves one that stopped. The `alert` action writes '
  'platform_alerts under automation_alert_fingerprint(), and every row a run holds firing is confirmed. A '
  'pair with no value is left as it was. A run that cannot read the historian writes nothing but one '
  'platform alert, Automations Not Evaluated, which the next run that reads resolves. Each pair is looked '
  'up in an object keyed by pair or fingerprint, so a run grows with its pairs. Returns how many pairs it '
  'read. p_at is the instant to judge at, now() for the job. Granted to no API role (0271, 0283, 0360, '
  '0364, 0378).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text := 'public.evaluate_automations(timestamp with time zone)';
  v_src text;
BEGIN
  -- The evaluator is still 0364's: it holds through automation_hold(), reads, locks and fingerprints,
  -- is no API role's, and is SECURITY DEFINER and pinned.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_fn::regprocedure;
  IF position('public.automation_hold(v_held, v_steps)' IN v_src) = 0 OR position('public.automation_readings(p_at)' IN v_src) = 0
     OR position('pg_try_advisory_xact_lock(hashtextextended(''evaluate_automations'', 0))' IN v_src) = 0
     OR position('public.automation_alert_fingerprint(' IN v_src) = 0 THEN
    RAISE EXCEPTION '0378: evaluate_automations() no longer reads, locks, holds and fingerprints as 0364''s did';
  END IF;
  -- No statement joins a set of pairs: the hold's answer, the alerts and the pairs held back are looked up.
  IF position('jsonb_to_recordset(v_hold)' IN v_src) > 0 OR position('jsonb_to_recordset(v_passed)' IN v_src) > 0
     OR position('jsonb_to_recordset(v_blocked)' IN v_src) > 0 OR position('v_hold -> k.pair' IN v_src) = 0
     OR position('v_firing ->> public.automation_alert_fingerprint(' IN v_src) = 0 THEN
    RAISE EXCEPTION '0378: evaluate_automations() joins its pairs to a set where it should look each one up';
  END IF;
  IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0378: an API role may execute %', v_fn;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                    AND p.proconfig @> ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0378: % is not SECURITY DEFINER with its search_path pinned', v_fn;
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
