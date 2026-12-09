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
-- The reads it calls joined sets too. Where the statistics took the devices and the triggers for empty,
-- as other work can leave them, the live triggers scanned the devices once for each trigger, and the
-- threshold read could scan its pairs once for each device or each value.
--
--   * automation_live_triggers(), automation_readings() and threshold_trigger_read() are declared again
--     from 0360's bodies, and the evaluator's last joins go too. The automations, the devices, the
--     triggers given, a metric's pairs and each type's conditions, words and actions are objects built
--     once, which each row looks its own up in. automation_hold() is declared again from 0364's body,
--     and carries each pair's state to its steps by a window. Each statement scans one table or list
--     once, whatever its statistics say. What each returns is as it was.
--
-- A backtest's pairs cost more than its bound said. Each pair costs about as much to check, parse and
-- hold whatever its window, so 1,000 pairs over a short window took half as long again as a few pairs
-- over a week, and a derived metric's longer still.
--
--   * backtest_automation() is declared again from 0369's body. Its bound counts each pair 240 minutes
--     longer than its window, and the refusal's suggestions fit by the same count.
--
-- Reasoning: supabase/README.md, "A run grows with its pairs (0378)". Idempotent.
--
-- Redefines public.evaluate_automations: 0378 looks each pair up in an object keyed by pair, trigger,
--   device, automation or fingerprint; 0364 joined the pairs to the hold's answer, the alerts, the
--   triggers, the devices, the conditions and the actions
-- Redefines public.automation_live_triggers: 0378 looks each trigger's automation and device up; 0360
--   joined the triggers to the automations and the devices
-- Redefines public.automation_readings: 0378 looks each row up in the triggers given; 0360 matched the
--   rows to the list
-- Redefines public.threshold_trigger_read: 0378 looks each value's pairs up by wire id; 0360 joined the
--   pairs to the devices, the catalogue and the values
-- Redefines public.automation_hold: 0378 carries each pair's state to its steps by a window; 0364
--   joined the steps to the pairs
-- Redefines public.backtest_automation: 0378 counts each pair 240 minutes longer than its window;
--   0369 counted its minutes alone

-- -------------------------------------------------------------------------------------------------
-- 1. The evaluator
-- -------------------------------------------------------------------------------------------------
-- 0364's run, with every match of a pair against a set as a lookup in a jsonb object, which a binary
-- search answers: the enabled automations, the devices, the live triggers, the hold's answer, the alerts
-- firing, the pairs that went, ended, passed a condition or were held back, and each type's conditions,
-- words and actions. A statement scans one table, or one list, once, and joins none to another.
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
  v_enabled  jsonb;
  v_devices  jsonb;
  v_kinds    text[];
  v_triggers jsonb;
  v_hold     jsonb;
  v_gone     jsonb;
  v_firing   jsonb;
  v_ended    jsonb;
  v_confirm  jsonb;
  v_due      jsonb;
  v_due_automations  jsonb;
  v_condition_kinds  jsonb;
  v_kind_conditions  jsonb;
  v_blocked  jsonb := '{}'::jsonb;
  v_pairs    jsonb;
  v_passed   jsonb;
  v_fired    jsonb;
  v_kind_words       jsonb;
  v_said     jsonb := '[]'::jsonb;
  v_said_automations jsonb;
  v_action_runs      jsonb;
  v_kind_actions     jsonb;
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

  -- The enabled automations and the devices not archived, keyed by id, with what an alert names them by.
  SELECT coalesce(jsonb_object_agg(a.id, jsonb_build_object('key', a.key, 'alias', a.alias)), '{}'::jsonb)
    INTO v_enabled
    FROM public.automations a
   WHERE a.enabled;
  SELECT coalesce(jsonb_object_agg(d.id, jsonb_build_object('name', d.name, 'sparkplug_id', d.sparkplug_id)), '{}'::jsonb)
    INTO v_devices
    FROM public.devices d
   WHERE NOT coalesce(d.is_archived, false);
  -- The live triggers, keyed by trigger: not archived, of an enabled automation and a type that fires
  -- from a read, with their type, their `for`, their automation, and the device and metric they name,
  -- if any.
  SELECT coalesce(array_agg(y.name), ARRAY[]::text[]) INTO v_kinds
    FROM public.automation_types y WHERE y.list = 'triggers' AND y.fires_from = 'read';
  SELECT coalesce(jsonb_object_agg(t.id, jsonb_build_object('kind', t.kind, 'hold_seconds', t.hold_seconds,
                                                            'automation_id', t.automation_id, 'entity_id', t.entity_id,
                                                            'metric_name', t.metric_name)),
                  '{}'::jsonb)
    INTO v_triggers
    FROM public.automation_triggers t
   WHERE NOT t.is_archived AND v_enabled ? t.automation_id::text AND t.kind = ANY (v_kinds);

  -- What is no longer live goes: a disabled automation, an archived trigger or device, a trigger
  -- given another device or metric, of any type. An alert one still holds resolves with it, as a
  -- trigger that watches every device has no row of its own that an archived device archives.
  WITH gone AS (
    DELETE FROM public.automation_trigger_states s
     WHERE NOT (v_triggers ? s.trigger_id::text
                AND coalesce(v_triggers -> s.trigger_id::text ->> 'entity_id', s.entity_id::text) = s.entity_id::text
                AND coalesce(v_triggers -> s.trigger_id::text ->> 'metric_name', s.metric_name) = s.metric_name
                AND v_devices ? s.entity_id::text)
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

  -- The conditions of the pairs due to fire, each type called by name with the pairs it is for. The
  -- automations with a pair due to fire are keyed by id, and the kinds of condition they have by kind.
  SELECT coalesce(jsonb_object_agg(d ->> 'automation_id', true), '{}'::jsonb)
    INTO v_due_automations
    FROM jsonb_array_elements(v_due) d
   WHERE (d ->> 'fires')::boolean AND d ->> 'automation_id' IS NOT NULL;
  SELECT coalesce(jsonb_object_agg(c.kind, true), '{}'::jsonb)
    INTO v_condition_kinds
    FROM public.automation_conditions c
   WHERE v_due_automations ? c.automation_id::text;
  FOR v_check IN
    SELECT y.name, y.check_function
      FROM public.automation_types y
     WHERE y.list = 'conditions' AND v_condition_kinds ? y.name
     ORDER BY y.name
  LOOP
    -- This type's conditions of each of those automations, keyed by automation, which each pair looks
    -- its own up in.
    SELECT coalesce(jsonb_object_agg(g.automation_id, g.conditions), '{}'::jsonb)
      INTO v_kind_conditions
      FROM (SELECT c.automation_id, jsonb_agg(jsonb_build_object('condition_id', c.id, 'settings', c.settings)) AS conditions
              FROM public.automation_conditions c
             WHERE c.kind = v_check.name AND v_due_automations ? c.automation_id::text
             GROUP BY c.automation_id) g;
    SELECT coalesce(jsonb_agg(c || jsonb_build_object('trigger_id', d.trigger_id, 'entity_id', d.entity_id,
                                                      'metric_name', d.metric_name, 'value', d.value)), '[]'::jsonb)
      INTO v_pairs
      FROM jsonb_to_recordset(v_due) AS d(trigger_id uuid, entity_id uuid, metric_name text, automation_id uuid,
                                          value double precision, fires boolean)
     CROSS JOIN LATERAL jsonb_array_elements(v_kind_conditions -> d.automation_id::text) c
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

  -- What fired, keyed by its type, each pair with its trigger's, automation's and device's own looked up.
  SELECT coalesce(jsonb_object_agg(f.kind, f.pairs), '{}'::jsonb)
    INTO v_fired
    FROM (SELECT k.t ->> 'kind' AS kind,
                 jsonb_agg(jsonb_build_object(
                   'trigger_id', d.trigger_id, 'entity_id', d.entity_id, 'metric_name', d.metric_name, 'kind', k.t -> 'kind',
                   'value', d.value, 'observed_at', d.observed_at, 'judged', d.judged,
                   'automation_id', k.t -> 'automation_id', 'automation_key', k.a -> 'key', 'alias', k.a -> 'alias',
                   'hold_seconds', k.t -> 'hold_seconds', 'device_name', k.dev -> 'name',
                   'sparkplug_id', k.dev -> 'sparkplug_id')) AS pairs
            FROM jsonb_to_recordset(v_due) AS d(trigger_id uuid, entity_id uuid, metric_name text, value double precision,
                                                observed_at timestamp with time zone, judged jsonb, fires boolean)
           CROSS JOIN LATERAL (SELECT v_triggers -> d.trigger_id::text AS t, v_devices -> d.entity_id::text AS dev,
                                      v_enabled -> (v_triggers -> d.trigger_id::text ->> 'automation_id') AS a) k
           WHERE d.fires AND k.t IS NOT NULL AND k.dev IS NOT NULL
           GROUP BY 1) f;

  -- Each type's words for what of its type fired, keyed by pair, which each pair looks its own up in.
  FOR v_words IN
    SELECT y.name, y.words_function FROM public.automation_types y
     WHERE y.list = 'triggers' AND v_fired ? y.name
     ORDER BY y.name
  LOOP
    v_part := v_fired -> v_words.name;
    EXECUTE format(
      'SELECT coalesce(jsonb_object_agg(w.trigger_id::text || w.entity_id::text || w.metric_name,'
      '                                 jsonb_build_object(''words'', w.words, ''values'', w."values")), ''{}''::jsonb)'
      '  FROM public.%I($1) w'
      ' WHERE w.trigger_id IS NOT NULL AND w.entity_id IS NOT NULL AND w.metric_name IS NOT NULL', v_words.words_function)
      INTO v_kind_words USING v_part;
    SELECT v_said || coalesce(jsonb_agg(x || jsonb_build_object('words', coalesce(v_kind_words -> k.pair ->> 'words', x ->> 'metric_name'),
                                                                'values', v_kind_words -> k.pair -> 'values')), '[]'::jsonb)
      INTO v_said
      FROM jsonb_array_elements(v_part) x
     CROSS JOIN LATERAL (SELECT (x ->> 'trigger_id') || (x ->> 'entity_id') || (x ->> 'metric_name') AS pair) k;
  END LOOP;

  -- "Lathe 3: Spindle/LOAD is 82.5 °C, above 80 °C for 5m": the device, the type's words, the hold.
  SELECT coalesce(jsonb_agg(x || jsonb_build_object('summary', format('%s: %s%s', x ->> 'device_name', x ->> 'words',
           CASE WHEN (x ->> 'hold_seconds')::integer > 0
                THEN ' for ' || public.automation_duration_text((x ->> 'hold_seconds')::integer) ELSE '' END))), '[]'::jsonb)
    INTO v_said
    FROM jsonb_array_elements(v_said) x;

  -- Each action of each automation that fired, in the order of its list. The automations that fired
  -- and the action types are keyed by id and name.
  SELECT coalesce(jsonb_object_agg(x ->> 'automation_id', true), '{}'::jsonb)
    INTO v_said_automations
    FROM jsonb_array_elements(v_said) x
   WHERE x ->> 'automation_id' IS NOT NULL;
  SELECT coalesce(jsonb_object_agg(y.name, y.run_function), '{}'::jsonb)
    INTO v_action_runs
    FROM public.automation_types y
   WHERE y.list = 'actions';
  FOR v_action IN
    SELECT ac."position", ac.kind, v_action_runs ->> ac.kind AS run_function
      FROM public.automation_actions ac
     WHERE v_said_automations ? ac.automation_id::text AND v_action_runs ? ac.kind
     GROUP BY ac."position", ac.kind
     ORDER BY ac."position", ac.kind
  LOOP
    -- This action of each of those automations, keyed by automation, which each pair looks its own up in.
    SELECT coalesce(jsonb_object_agg(ac.automation_id, jsonb_build_object('action_id', ac.id, 'severity', ac.severity,
                                                                         'settings', ac.settings)), '{}'::jsonb)
      INTO v_kind_actions
      FROM public.automation_actions ac
     WHERE ac."position" = v_action."position" AND ac.kind = v_action.kind
       AND v_said_automations ? ac.automation_id::text;
    SELECT coalesce(jsonb_agg(x || (v_kind_actions -> (x ->> 'automation_id'))), '[]'::jsonb)
      INTO v_part
      FROM jsonb_array_elements(v_said) x
     WHERE v_kind_actions ? (x ->> 'automation_id');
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
  'up in an object keyed by pair, trigger, device, automation or fingerprint, so a run grows with its '
  'pairs. Returns how many pairs it '
  'read. p_at is the instant to judge at, now() for the job. Granted to no API role (0271, 0283, 0360, '
  '0364, 0378).';

-- -------------------------------------------------------------------------------------------------
-- 2. The reads
-- -------------------------------------------------------------------------------------------------
-- 0360's live triggers of a type. The enabled automations and the devices not archived are each an
-- object built once, by a subquery that runs once for the statement, and each trigger looks its own
-- up: no join, so no estimate of either table can make the planner scan one for each row of the other.
CREATE OR REPLACE FUNCTION public.automation_live_triggers(p_kind text) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'automation_id', t.automation_id, 'entity_id', t.entity_id, 'metric_name', t.metric_name,
           'comparison', t.comparison, 'threshold', t.threshold, 'hold_seconds', t.hold_seconds, 'settings', t.settings)
         ORDER BY t.automation_id, t.position, t.device_position, t.id), '[]'::jsonb)
    FROM public.automation_triggers t
   WHERE t.kind = p_kind AND NOT t.is_archived
     AND (SELECT coalesce(jsonb_object_agg(a.id, true), '{}'::jsonb) FROM public.automations a WHERE a.enabled)
         ? t.automation_id::text
     AND (t.entity_id IS NULL
          OR (SELECT coalesce(jsonb_object_agg(d.id, true), '{}'::jsonb) FROM public.devices d
               WHERE NOT coalesce(d.is_archived, false)) ? t.entity_id::text);
$$;

ALTER FUNCTION public.automation_live_triggers(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_live_triggers(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_live_triggers(text) IS
  'The live triggers of one type as a JSON list, each {id, automation_id, entity_id, metric_name, '
  'comparison, threshold, hold_seconds, settings}: an enabled automation''s unarchived triggers on a '
  'device that is not archived, or on none. Each trigger looks its automation and device up in an object '
  'built once. What the core hands a type''s read (0360, 0378).';

-- 0360's readings. The triggers a type was given are keyed by id, and each row of its read looks its
-- own up, where 0360 matched the rows to the list.
CREATE OR REPLACE FUNCTION public.automation_readings(p_at timestamp with time zone DEFAULT now())
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision,
               observed_at timestamp with time zone, breached boolean, judged jsonb)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_type     record;
  v_triggers jsonb;
  v_given    jsonb;
BEGIN
  -- Each row's columns are set by RETURN QUERY EXECUTE, which plpgsql_check cannot follow in a loop.
  trigger_id := NULL; entity_id := NULL; metric_name := NULL; value := NULL;
  observed_at := NULL; breached := NULL; judged := NULL;
  FOR v_type IN
    SELECT y.name, y.read_function FROM public.automation_types y
     WHERE y.list = 'triggers' AND y.fires_from = 'read'
     ORDER BY y.name
  LOOP
    v_triggers := public.automation_live_triggers(v_type.name);
    CONTINUE WHEN jsonb_array_length(v_triggers) = 0;
    SELECT jsonb_object_agg(x ->> 'id', true) INTO v_given FROM jsonb_array_elements(v_triggers) x;
    RETURN QUERY EXECUTE format(
      'SELECT r.trigger_id, r.entity_id, r.metric_name, r.value, r.observed_at, r.breached, r.judged'
      '  FROM public.%I($1, $2) r'
      ' WHERE $3 ? r.trigger_id::text',
      v_type.read_function) USING v_triggers, p_at, v_given;
  END LOOP;
END
$$;

ALTER FUNCTION public.automation_readings(timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_readings(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_readings(timestamp with time zone) IS
  'Every read type''s pairs at an instant: each type''s read function, called by name with its live '
  'triggers, one row for each pair with a reading, {trigger_id, entity_id, metric_name, value, '
  'observed_at, breached, judged}. Raises when the historian cannot be read. Run by '
  'evaluate_automations() as the owner, and granted to no API role (0360, 0378).';

-- 0360's threshold read, with the same remote queries: one for each metric, as 0270, 0283 and 0351
-- read it. A measured metric watched on c_whole devices or more is read whole, by its name; one on
-- fewer carries their ids; a derived metric takes its current value from derived_current(), in
-- chunks. Each device's wire id and each derived metric are an object built once, and each metric's
-- pairs an object keyed by wire id, so each value read looks up the pairs it is for and no statement
-- joins one set to another. The newest value is compared whenever it arrived. NULL and NaN are no
-- reading. A threshold reads the latest value known at p_at, which is the value at the instant of a
-- run; a read of a past instant is a change to this function alone.
CREATE OR REPLACE FUNCTION public.threshold_trigger_read(p_triggers jsonb, p_at timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision,
               observed_at timestamp with time zone, breached boolean, judged jsonb)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  -- Devices one call of derived_current() carries: a call is bounded by its own cap, and a metric on
  -- more devices than that is read in parts.
  c_chunk CONSTANT integer := 500;
  -- A measured metric watched on this many devices or more is read whole, by its name alone.
  c_whole CONSTANT integer := 150;
  v_wire    jsonb;
  v_derived jsonb;
  v_metric  record;
  v_part    text[];
BEGIN
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'threshold_trigger_read: p_at is the instant to judge at' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Each device's wire id, keyed by device, and the derived metrics, keyed by name.
  SELECT coalesce(jsonb_object_agg(d.id, d.sparkplug_id), '{}'::jsonb)
    INTO v_wire
    FROM public.devices d
   WHERE d.sparkplug_id IS NOT NULL;
  SELECT coalesce(jsonb_object_agg(m.name, true), '{}'::jsonb)
    INTO v_derived
    FROM public.metric_catalog m
   WHERE m.derivation IS NOT NULL;
  -- Each metric's pairs are taken apart once, keyed by their device's wire id.
  FOR v_metric IN
    SELECT g.metric_name AS name, coalesce(v_derived ? g.metric_name, false) AS derived,
           array_agg(g.asset ORDER BY g.asset) AS assets, jsonb_object_agg(g.asset, g.pairs) AS pairs
      FROM (SELECT t.metric_name, v_wire ->> t.entity_id::text AS asset,
                   jsonb_agg(jsonb_build_object('id', t.id, 'entity_id', t.entity_id, 'comparison', t.comparison,
                                                'threshold', t.threshold)) AS pairs
              FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, comparison text,
                                                       threshold double precision)
             WHERE v_wire ? t.entity_id::text
             GROUP BY 1, 2) g
     GROUP BY g.metric_name
     ORDER BY g.metric_name
  LOOP
    IF v_metric.derived THEN
      FOR v_at IN 1..cardinality(v_metric.assets) BY c_chunk LOOP
        v_part := v_metric.assets[v_at : v_at + c_chunk - 1];
        RETURN QUERY
        SELECT t.id, t.entity_id, v_metric.name, c.value, c.observed_at,
               CASE t.comparison WHEN 'above' THEN c.value > t.threshold ELSE c.value < t.threshold END,
               jsonb_build_object('comparison', t.comparison, 'threshold', t.threshold)
          FROM public.derived_current(v_part, ARRAY[v_metric.name]) c
         CROSS JOIN LATERAL jsonb_to_recordset(v_metric.pairs -> c.asset_id)
                 AS t(id uuid, entity_id uuid, comparison text, threshold double precision)
         WHERE c.metric_name = v_metric.name AND v_metric.pairs ? c.asset_id
           AND c.value IS NOT NULL AND c.value <> 'NaN'::double precision;
      END LOOP;
    ELSIF cardinality(v_metric.assets) < c_whole THEN
      RETURN QUERY
      SELECT t.id, t.entity_id, v_metric.name, l.val_double, l."time",
             CASE t.comparison WHEN 'above' THEN l.val_double > t.threshold ELSE l.val_double < t.threshold END,
             jsonb_build_object('comparison', t.comparison, 'threshold', t.threshold)
        FROM timescale.telemetry_latest l
       CROSS JOIN LATERAL jsonb_to_recordset(v_metric.pairs -> l.asset_id)
               AS t(id uuid, entity_id uuid, comparison text, threshold double precision)
       WHERE l.asset_id = ANY (v_metric.assets) AND l.metric_name = v_metric.name AND v_metric.pairs ? l.asset_id
         AND l.val_double IS NOT NULL AND l.val_double <> 'NaN'::double precision;
    ELSE
      RETURN QUERY
      SELECT t.id, t.entity_id, v_metric.name, l.val_double, l."time",
             CASE t.comparison WHEN 'above' THEN l.val_double > t.threshold ELSE l.val_double < t.threshold END,
             jsonb_build_object('comparison', t.comparison, 'threshold', t.threshold)
        FROM timescale.telemetry_latest l
       CROSS JOIN LATERAL jsonb_to_recordset(v_metric.pairs -> l.asset_id)
               AS t(id uuid, entity_id uuid, comparison text, threshold double precision)
       WHERE l.metric_name = v_metric.name AND v_metric.pairs ? l.asset_id
         AND l.val_double IS NOT NULL AND l.val_double <> 'NaN'::double precision;
    END IF;
  END LOOP;
END
$$;

ALTER FUNCTION public.threshold_trigger_read(jsonb, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.threshold_trigger_read(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.threshold_trigger_read(jsonb, timestamp with time zone) IS
  'The `threshold` trigger''s read: for each of the live triggers given, the value its device''s metric '
  'has, when it arrived, whether it breaches, and the comparison and threshold judged against. A '
  'measured metric''s latest in the historian, one remote query for each metric: read whole on 150 '
  'devices or more, by their ids below. A derived metric''s current value from derived_current(). Each '
  'value looks up the pairs it is for. A pair with no value has no row. Raises when the historian cannot '
  'be read (0270, 0283, 0351, 0360, 0378).';

-- -------------------------------------------------------------------------------------------------
-- 3. The hold
-- -------------------------------------------------------------------------------------------------
-- 0364's hold, with each pair's state carried to its steps by a window over one list of both, where
-- 0364 joined the steps to the pairs. What it answers is as it was.
CREATE OR REPLACE FUNCTION public.automation_hold(p_pairs jsonb, p_steps jsonb, p_every interval DEFAULT NULL)
RETURNS TABLE (pair text, started_at timestamp with time zone, fired_at timestamp with time zone,
               ended_at timestamp with time zone)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  -- Each pair's own row and its steps, in one list: the pair's own row first, so a window carries its
  -- state to its steps, and no join matches the two.
  WITH u AS (
    SELECT x.pair, true AS own, NULL::timestamp with time zone AS "at", NULL::timestamp with time zone AS until,
           NULL::boolean AS breached, false AS blocked, coalesce(x.hold_seconds, 0) AS hold_seconds, x.pending_since,
           x.firing_since
      FROM jsonb_to_recordset(p_pairs) AS x(pair text, hold_seconds integer, pending_since timestamp with time zone,
                                             firing_since timestamp with time zone)
    UNION ALL
    SELECT x.pair, false, x."at", coalesce(x.until, x."at"), x.breached, coalesce(x.blocked, false), NULL, NULL, NULL
      FROM jsonb_to_recordset(p_steps) AS x(pair text, "at" timestamp with time zone, until timestamp with time zone,
                                             breached boolean, blocked boolean)
     WHERE x.breached IS NOT NULL
  ),
  -- Each step's breach: how many steps that did not breach came before it. A step that does not breach
  -- ends the breach it is numbered with. Each step takes its pair's state from the pair's own row.
  s AS (
    SELECT u.pair, u.own, u."at", u.until, u.breached, u.blocked,
           count(*) FILTER (WHERE NOT u.breached)
             OVER (PARTITION BY u.pair ORDER BY u.own DESC, u."at" ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS breach,
           first_value(u.own) OVER w AS paired,
           first_value(u.hold_seconds) OVER w AS hold_seconds,
           first_value(u.pending_since) OVER w AS pending_since,
           first_value(u.firing_since) OVER w AS firing_since
      FROM u
    WINDOW w AS (PARTITION BY u.pair ORDER BY u.own DESC, u."at")
  ),
  -- The state a pair starts in belongs to its first breach. Otherwise a breach begins to count at its
  -- first breaching step. A step of a pair not given is no step.
  b AS (
    SELECT s.pair, s.breach, s."at", s.until, s.breached, s.blocked, s.hold_seconds,
           CASE WHEN s.breach = 0 THEN s.firing_since END AS firing_since,
           coalesce(CASE WHEN s.breach = 0 THEN s.pending_since END,
                    min(s."at") FILTER (WHERE s.breached) OVER (PARTITION BY s.pair, s.breach)) AS started_at
      FROM s
     WHERE NOT s.own AND s.paired
  ),
  -- Each breaching step's first instant held for `for`: its own, or the first later one on its grid.
  d AS (
    SELECT b.pair, b.breach, b.started_at, b.firing_since, b.until,
           CASE WHEN NOT b.breached OR b.blocked OR b.firing_since IS NOT NULL THEN NULL
                WHEN b."at" >= b.started_at + make_interval(secs => b.hold_seconds) THEN b."at"
                WHEN p_every IS NULL THEN NULL
                ELSE b."at" + p_every * ceil(extract(epoch FROM b.started_at + make_interval(secs => b.hold_seconds) - b."at")
                                             / extract(epoch FROM p_every))::double precision
           END AS due,
           CASE WHEN NOT b.breached THEN b."at" END AS stopped
      FROM b
  )
  SELECT d.pair,
         coalesce(d.firing_since, d.started_at),
         coalesce(d.firing_since, min(d.due) FILTER (WHERE d.due <= d.until)),
         min(d.stopped)
    FROM d
   GROUP BY d.pair, d.breach, d.started_at, d.firing_since
  HAVING d.started_at IS NOT NULL OR d.firing_since IS NOT NULL;
$$;

ALTER FUNCTION public.automation_hold(jsonb, jsonb, interval) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_hold(jsonb, jsonb, interval) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_hold(jsonb, jsonb, interval) IS
  'The hold, written once: from each pair''s `for`, the state it starts from and its verdicts over a '
  'sequence of instants, one row for each breach: when it began to count, when it fired and when it '
  'stopped. Each step takes its pair''s state by a window, with no join. Writes nothing. '
  'evaluate_automations() calls it for the instant it runs at, and backtest_automation() over a window, '
  'so the two agree. Granted to no API role (0364, 0378).';

-- -------------------------------------------------------------------------------------------------
-- 4. The backtest's bound
-- -------------------------------------------------------------------------------------------------
-- 0369's, with each pair counted c_pair minutes longer than its window.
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
  -- The minutes each pair counts whatever the window: what checking, parsing and holding it costs
  -- ("A run grows with its pairs (0378)").
  c_pair    CONSTANT integer := 240;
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
  -- minutes, a draft at the bound on a few devices costs what a measured one does. Each pair counts
  -- c_pair minutes more, what it costs whatever the window, so a draft at the bound on many devices
  -- costs what one on a few does.
  SELECT count(*) INTO v_live FROM public.devices d WHERE NOT coalesce(d.is_archived, false);
  SELECT coalesce(sum(c.n), 0), coalesce(sum(c.n * c.inputs), 0), coalesce(sum(c.n * c.inputs * (c.before + c_pair)), 0),
         coalesce(max(c.inputs * (v_minutes + c.before + c_pair)), v_minutes + c_pair)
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
      'This tries %s over %s minutes, %s pair-minutes, counting %seach pair %s minutes longer, and a backtest reads at most %s. Name %s%s.',
      CASE WHEN v_series = 1 THEN 'one device and metric' ELSE to_char(v_series, 'FM999,999,999') || ' devices and metrics' END,
      to_char(v_minutes, 'FM999,999,999'), to_char(v_weight * v_minutes + v_fixed, 'FM999,999,999,999'),
      CASE WHEN v_weight > v_series THEN 'each input of a derived metric twice and ' ELSE '' END, c_pair,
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
  'input of a derived metric counted twice over the window and the minutes its value looks back, and each '
  'pair 240 minutes longer) is {status: cannot_try, reasons}. Otherwise {status: tried, from, to, minutes, '
  'series, read, count, seconds, short, still_firing, occurrences, near_misses, devices} (0364, 0369, 0378).';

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
  -- No statement joins a set of pairs: the live triggers, the hold's answer, the alerts and the pairs held
  -- back are looked up.
  IF position('v_triggers ? s.trigger_id::text' IN v_src) = 0 OR position('jsonb_to_recordset(v_hold)' IN v_src) > 0 OR position('jsonb_to_recordset(v_passed)' IN v_src) > 0
     OR position('jsonb_to_recordset(v_blocked)' IN v_src) > 0 OR position('v_hold -> k.pair' IN v_src) = 0
     OR position('v_firing ->> public.automation_alert_fingerprint(' IN v_src) = 0 THEN
    RAISE EXCEPTION '0378: evaluate_automations() joins its pairs to a set where it should look each one up';
  END IF;

  -- The evaluator, the reads it calls and the hold join no set to another: each JOIN is a lateral
  -- lookup, and the devices and the triggers given are looked up. The threshold read still reads a
  -- metric whole from c_whole devices.
  FOREACH v_fn IN ARRAY ARRAY['public.evaluate_automations(timestamp with time zone)', 'public.automation_live_triggers(text)',
                              'public.automation_readings(timestamp with time zone)', 'public.automation_hold(jsonb, jsonb, interval)',
                              'public.threshold_trigger_read(jsonb, timestamp with time zone)'] LOOP
    SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_fn::regprocedure;
    IF regexp_count(v_src, 'JOIN') <> regexp_count(v_src, 'CROSS JOIN LATERAL') OR position(' IN (SELECT' IN v_src) > 0
       OR position('EXISTS (SELECT 1 FROM public.devices' IN v_src) > 0 THEN
      RAISE EXCEPTION '0378: % joins a set to another where it should look each row up', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0378: an API role may execute %', v_fn;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.proconfig @> ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0378: % does not pin its search_path', v_fn;
    END IF;
  END LOOP;
  IF position('v_devices ? s.entity_id::text' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'public.evaluate_automations(timestamp with time zone)'::regprocedure)) = 0
     OR position('? t.entity_id::text' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'public.automation_live_triggers(text)'::regprocedure)) = 0
     OR position('$3 ? r.trigger_id::text' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'public.automation_readings(timestamp with time zone)'::regprocedure)) = 0
     OR position('v_wire ? t.entity_id::text' IN v_src) = 0 OR v_src !~ 'c_whole CONSTANT integer := \d+;' THEN
    RAISE EXCEPTION '0378: a read or the evaluator no longer looks the devices and the triggers given up';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.automation_readings(timestamp with time zone)'::regprocedure AND p.prosecdef) THEN
    RAISE EXCEPTION '0378: automation_readings() is not SECURITY DEFINER';
  END IF;
  v_fn := 'public.evaluate_automations(timestamp with time zone)';
  IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0378: an API role may execute %', v_fn;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                    AND p.proconfig @> ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0378: % is not SECURITY DEFINER with its search_path pinned', v_fn;
  END IF;

  -- The backtest counts each pair's minutes beyond its window, and is still 0369's: a derived metric's
  -- inputs counted, the save's preview, the hold, signed-in roles alone, SECURITY DEFINER and pinned.
  v_fn := 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)';
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_fn::regprocedure;
  IF position('c.inputs * (c.before + c_pair)' IN v_src) = 0 OR position('c.inputs * (v_minutes + c.before + c_pair)' IN v_src) = 0
     OR position('public.derived_window_minutes(m.derivation)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0378: backtest_automation() does not count each pair''s minutes beyond its window';
  END IF;
  IF position('public.automation_hold(' IN v_src) = 0 OR position('public.apply_automations(p_doc, true)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0378: backtest_automation() no longer checks with the save''s preview and holds as 0364''s did';
  END IF;
  IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0378: % is not for signed-in roles alone', v_fn;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                    AND p.proconfig @> ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0378: % is not SECURITY DEFINER with its search_path pinned', v_fn;
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
