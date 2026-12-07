-- 0364: A draft automation is tried against history.
--
-- A threshold was chosen by guessing, and the first evidence of how often it fires was its live
-- alerts. Now a draft, saved or not, is replayed over the historian's one-minute rollups first, and
-- the result says when it would have fired. The replay writes nothing, sends nothing, and is not an
-- Audit Trail event.
--
--   * automation_hold() is the hold, written once. From each pair's verdicts over a sequence of
--     instants, and the state it starts from, it answers when each breach began to count, when it
--     fired and when it stopped. It writes nothing. The evaluator calls it for the instant it runs at,
--     and the backtest over the window, so the two agree by construction.
--   * evaluate_automations() is declared again with its hold taken out and called. What it reads,
--     writes, fires and resolves is as it was.
--   * A trigger type may name a past read: a function that judges each pair at every minute of a
--     window, from the one-minute rollups. threshold_trigger_past_read() is threshold's. A type with
--     none, and one that fires from a queue, cannot be tried, and a draft that holds one is answered
--     cannot_try with that reason.
--   * backtest_automation(doc, from, to) checks the draft with the save's own preview,
--     apply_automations(doc, true), so whoever may not save may not try, and a draft the save refuses
--     is refused here with the same reasons. What only a backtest cannot try (a condition, such a type,
--     a derived metric, more pairs times minutes than its bound) is answered cannot_try: a fault of the
--     draft and a limit of the backtest read differently, and the editor marks only the first. Then it
--     reads each type's past read, holds the verdicts with automation_hold(), and answers each
--     occurrence, a summary, the near misses and each device's count. Pairs times minutes are
--     bounded, from a measurement.
--
-- Reasoning: supabase/README.md, "A draft automation is tried against history (0364)". Idempotent.
--
-- Redefines public.automation_type_names_its_functions: 0364 checks a type's past read too, against its
--   contract; 0360 knew five functions
-- Redefines public.evaluate_automations: 0364 holds, fires and resolves through automation_hold(), which
--   the backtest replays over a window; 0360 held each pair inline in three statements

-- -------------------------------------------------------------------------------------------------
-- 1. A type's past read
-- -------------------------------------------------------------------------------------------------
-- Named as a type's other functions are, and only for a trigger judged at each run: a queue has no
-- instants to replay.
ALTER TABLE public.automation_types ADD COLUMN IF NOT EXISTS past_read_function text;

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'automation_types_past_read' AND conrelid = 'public.automation_types'::regclass) THEN
    ALTER TABLE public.automation_types ADD CONSTRAINT automation_types_past_read CHECK ((
      (past_read_function IS NULL)
      OR ((past_read_function ~ '^[a-z][a-z0-9_]{0,62}$'::text) AND (list = 'triggers'::text) AND (fires_from = 'read'::text))));
  END IF;
END
$guard$;

COMMENT ON COLUMN public.automation_types.past_read_function IS
  'A `read` trigger''s past read: judges each pair at every minute of a window from the one-minute '
  'rollups, so a draft can be tried against history. NULL for a type that cannot be (0364).';

-- 0360's, with the past read's contract beside the other five.
CREATE OR REPLACE FUNCTION public.automation_type_names_its_functions() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_role   text;
  v_name   text;
  v_args   text;
  v_result text;
  v_proc   regprocedure;
BEGIN
  FOR v_role, v_name, v_args, v_result IN
    SELECT x.role, x.name, x.args, x.result
      FROM (VALUES
        ('parse', NEW.parse_function, 'jsonb, text, jsonb', 'jsonb'),
        ('read', NEW.read_function, 'jsonb, timestamp with time zone',
         'TABLE(trigger_id uuid, entity_id uuid, metric_name text, value double precision, observed_at timestamp with time zone, breached boolean, judged jsonb)'),
        ('words', NEW.words_function, 'jsonb',
         'TABLE(trigger_id uuid, entity_id uuid, metric_name text, words text, "values" jsonb)'),
        ('check', NEW.check_function, 'jsonb, timestamp with time zone',
         'TABLE(condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)'),
        ('run', NEW.run_function, 'jsonb, timestamp with time zone', 'void'),
        ('past read', NEW.past_read_function, 'jsonb, timestamp with time zone, timestamp with time zone',
         'TABLE(trigger_id uuid, entity_id uuid, metric_name text, instant timestamp with time zone, value double precision, breached boolean, judged jsonb, brushed double precision)')
      ) AS x(role, name, args, result)
     WHERE x.name IS NOT NULL
  LOOP
    v_proc := to_regprocedure(format('public.%I(%s)', v_name, v_args));
    IF v_proc IS NULL THEN
      RAISE EXCEPTION 'automation type %: its % function public.%(%) does not exist', NEW.name, v_role, v_name, v_args
        USING ERRCODE = 'undefined_function';
    END IF;
    IF pg_get_function_result(v_proc) IS DISTINCT FROM v_result THEN
      RAISE EXCEPTION 'automation type %: its % function public.% returns %, not %', NEW.name, v_role, v_name,
        pg_get_function_result(v_proc), v_result USING ERRCODE = 'invalid_function_definition';
    END IF;
    IF has_function_privilege('anon', v_proc, 'EXECUTE') OR has_function_privilege('authenticated', v_proc, 'EXECUTE')
       OR has_function_privilege('service_role', v_proc, 'EXECUTE') THEN
      RAISE EXCEPTION 'automation type %: an API role may execute its % function public.%', NEW.name, v_role, v_name
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;

ALTER FUNCTION public.automation_type_names_its_functions() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_type_names_its_functions() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_type_names_its_functions() IS
  'BEFORE INSERT OR UPDATE on automation_types: refuses a type whose functions, its past read among them, '
  'are missing, have another shape than their list''s contract, or are executable by an API role (0360, 0364).';

-- register_automation_type() keeps 0360's arguments: a second form beside it would make 0360's own call
-- ambiguous on the next boot. A type that can be tried names its past read with this, after registering.
CREATE OR REPLACE FUNCTION public.register_automation_past_read(p_name text, p_past_read text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.automation_types y WHERE y.name = p_name) THEN
    RAISE EXCEPTION 'automation type % is not registered: register_automation_type() first', p_name
      USING ERRCODE = 'undefined_object';
  END IF;
  UPDATE public.automation_types y
     SET past_read_function = p_past_read
   WHERE y.name = p_name AND y.past_read_function IS DISTINCT FROM p_past_read;
END
$$;

ALTER FUNCTION public.register_automation_past_read(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_automation_past_read(text, text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.register_automation_past_read(text, text) IS
  'Names a registered trigger type''s past read, or NULL for none. Called by the migration that adds '
  'it, on every boot, and writes only a change. Granted to no API role (0364).';

-- -------------------------------------------------------------------------------------------------
-- 2. The hold
-- -------------------------------------------------------------------------------------------------
-- The rule the evaluator holds a breach by, and nothing else. p_pairs is each pair's trigger `for` and
-- the state it starts from, {pair, hold_seconds, pending_since, firing_since}. p_steps is its verdicts in
-- order, {pair, at, until, breached, blocked}: a run of instants p_every apart, from `at` to `until`,
-- or the one instant `at`. An instant with no reading is no step. A step that does not breach ends the
-- breach. One that breaches fires at its first instant held for `for` since the breach began, unless
-- `blocked` (a condition held it back), and stays firing until a step does not breach.
--
-- One row for each breach, the one a pair starts in among them: when it began to count (its
-- pending_since, or firing_since for one already firing), when it fired, and when it stopped, each
-- NULL for what has not happened by the last step.
CREATE OR REPLACE FUNCTION public.automation_hold(p_pairs jsonb, p_steps jsonb, p_every interval DEFAULT NULL)
RETURNS TABLE (pair text, started_at timestamp with time zone, fired_at timestamp with time zone,
               ended_at timestamp with time zone)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH p AS (
    SELECT x.pair, coalesce(x.hold_seconds, 0) AS hold_seconds, x.pending_since, x.firing_since
      FROM jsonb_to_recordset(p_pairs) AS x(pair text, hold_seconds integer, pending_since timestamp with time zone,
                                             firing_since timestamp with time zone)
  ),
  -- Each step's breach: how many steps that did not breach came before it. A step that does not breach
  -- ends the breach it is numbered with.
  s AS (
    SELECT x.pair, x."at", coalesce(x.until, x."at") AS until, x.breached, coalesce(x.blocked, false) AS blocked,
           count(*) FILTER (WHERE NOT x.breached)
             OVER (PARTITION BY x.pair ORDER BY x."at" ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS breach
      FROM jsonb_to_recordset(p_steps) AS x(pair text, "at" timestamp with time zone, until timestamp with time zone,
                                             breached boolean, blocked boolean)
     WHERE x.breached IS NOT NULL
  ),
  -- The state a pair starts in belongs to its first breach. Otherwise a breach begins to count at its
  -- first breaching step.
  b AS (
    SELECT s.pair, s.breach, s."at", s.until, s.breached, s.blocked, p.hold_seconds,
           CASE WHEN s.breach = 0 THEN p.firing_since END AS firing_since,
           coalesce(CASE WHEN s.breach = 0 THEN p.pending_since END,
                    min(s."at") FILTER (WHERE s.breached) OVER (PARTITION BY s.pair, s.breach)) AS started_at
      FROM s JOIN p ON p.pair = s.pair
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
  'stopped. Writes nothing. evaluate_automations() calls it for the instant it runs at, and '
  'backtest_automation() over a window, so the two agree. Granted to no API role (0364).';

-- -------------------------------------------------------------------------------------------------
-- 3. The evaluator
-- -------------------------------------------------------------------------------------------------
-- 0360's run, with the hold taken out: automation_hold() judges each pair this run read from its state
-- and its verdict now, and the run writes what it says. A pair a condition stops is judged again, held
-- back, so it waits, pending. Everything else is 0360's.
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
  v_hold     jsonb;
  v_due      jsonb;
  v_blocked  jsonb := '[]'::jsonb;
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
  UPDATE public.platform_alerts p
     SET status = 'resolved', ends_at = greatest(p_at, p.starts_at)
   WHERE p.status = 'firing' AND p.fingerprint IN (SELECT g.fingerprint FROM gone g);

  -- Firing is what platform_alerts says, for the pairs read this run.
  UPDATE public.automation_trigger_states s
     SET firing_since = o.since,
         pending_since = CASE WHEN o.since IS NULL THEN s.pending_since END
    FROM (SELECT x.trigger_id, x.entity_id, x.metric_name,
                 (SELECT p.starts_at
                    FROM public.platform_alerts p
                   WHERE p.fingerprint = public.automation_alert_fingerprint(x.trigger_id, x.entity_id, x.metric_name)
                     AND p.status = 'firing'
                   ORDER BY p.starts_at DESC
                   LIMIT 1) AS since
            FROM public.automation_trigger_states x
           WHERE x.last_evaluated_at = p_at) o
   WHERE s.trigger_id = o.trigger_id AND s.entity_id = o.entity_id AND s.metric_name = o.metric_name
     AND s.firing_since IS DISTINCT FROM o.since;

  -- The hold, for each pair read this run: its state, its trigger's `for` and its verdict now. A pair is
  -- named by its three ids, which a uuid's fixed length keeps apart.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'pair', s.trigger_id::text || s.entity_id::text || s.metric_name, 'hold_seconds', t.hold_seconds,
           'pending_since', s.pending_since, 'firing_since', s.firing_since)), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object(
           'pair', s.trigger_id::text || s.entity_id::text || s.metric_name, 'at', p_at, 'breached', s.breached)), '[]'::jsonb)
    INTO v_held, v_steps
    FROM public.automation_trigger_states s
    JOIN public.automation_triggers t ON t.id = s.trigger_id
   WHERE s.last_evaluated_at = p_at;
  SELECT coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb) INTO v_hold FROM public.automation_hold(v_held, v_steps) h;

  -- What stopped breaching while it fired resolves, as a resolved notification from Grafana does.
  UPDATE public.platform_alerts p
     SET status = 'resolved', ends_at = greatest(p_at, p.starts_at)
   WHERE p.status = 'firing'
     AND p.fingerprint IN (SELECT public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name)
                             FROM public.automation_trigger_states s
                             JOIN jsonb_to_recordset(v_hold) AS h(pair text, fired_at timestamp with time zone,
                                                                 ended_at timestamp with time zone)
                               ON h.pair = s.trigger_id::text || s.entity_id::text || s.metric_name
                            WHERE s.last_evaluated_at = p_at AND h.ended_at = p_at AND h.fired_at IS NOT NULL);
  -- Its state is the hold's: neither pending nor firing.
  UPDATE public.automation_trigger_states s
     SET pending_since = NULL, firing_since = NULL
    FROM jsonb_to_recordset(v_hold) AS h(pair text, ended_at timestamp with time zone)
   WHERE s.last_evaluated_at = p_at AND NOT s.breached
     AND h.pair = s.trigger_id::text || s.entity_id::text || s.metric_name AND h.ended_at = p_at
     AND (s.pending_since IS NOT NULL OR s.firing_since IS NOT NULL);

  -- What breaches and the hold fires now is due to fire.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trigger_id', s.trigger_id, 'entity_id', s.entity_id, 'metric_name', s.metric_name,
           'automation_id', t.automation_id, 'value', s.last_value,
           'fires', h.fired_at = p_at AND s.firing_since IS NULL)),
         '[]'::jsonb)
    INTO v_due
    FROM public.automation_trigger_states s
    JOIN public.automation_triggers t ON t.id = s.trigger_id
    JOIN jsonb_to_recordset(v_hold) AS h(pair text, fired_at timestamp with time zone)
      ON h.pair = s.trigger_id::text || s.entity_id::text || s.metric_name
   WHERE s.last_evaluated_at = p_at AND s.breached;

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
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM public.%I($1, $2) x', v_check.check_function)
      INTO v_passed USING v_pairs, p_at;
    SELECT v_blocked || coalesce(jsonb_agg(jsonb_build_object('trigger_id', p.trigger_id, 'entity_id', p.entity_id,
                                                              'metric_name', p.metric_name)), '[]'::jsonb)
      INTO v_blocked
      FROM jsonb_to_recordset(v_pairs) AS p(condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)
     WHERE NOT EXISTS (SELECT 1
                         FROM jsonb_to_recordset(v_passed) AS q(condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)
                        WHERE q.condition_id = p.condition_id AND q.trigger_id = p.trigger_id
                          AND q.entity_id = p.entity_id AND q.metric_name = p.metric_name);
  END LOOP;

  -- A pair a condition stopped is held back: the hold judges it again, and it waits, pending.
  IF jsonb_array_length(v_blocked) > 0 THEN
    SELECT jsonb_agg(x || jsonb_build_object('blocked', EXISTS (
             SELECT 1 FROM jsonb_to_recordset(v_blocked) AS b(trigger_id uuid, entity_id uuid, metric_name text)
              WHERE b.trigger_id::text || b.entity_id::text || b.metric_name = x ->> 'pair')))
      INTO v_steps
      FROM jsonb_array_elements(v_steps) x;
    SELECT coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb) INTO v_hold FROM public.automation_hold(v_held, v_steps) h;
    SELECT coalesce(jsonb_agg(d || jsonb_build_object('fires', (d ->> 'fires')::boolean AND h.fired_at = p_at)), '[]'::jsonb)
      INTO v_due
      FROM jsonb_array_elements(v_due) d
      JOIN jsonb_to_recordset(v_hold) AS h(pair text, fired_at timestamp with time zone)
        ON h.pair = (d ->> 'trigger_id') || (d ->> 'entity_id') || (d ->> 'metric_name');
  END IF;

  -- A breaching pair's state is the hold's: pending since its breach began to count, or firing since it
  -- fired.
  UPDATE public.automation_trigger_states s
     SET pending_since = CASE WHEN h.fired_at IS NULL THEN h.started_at END,
         firing_since = h.fired_at
    FROM jsonb_to_recordset(v_hold) AS h(pair text, started_at timestamp with time zone, fired_at timestamp with time zone)
   WHERE s.last_evaluated_at = p_at AND s.breached
     AND h.pair = s.trigger_id::text || s.entity_id::text || s.metric_name
     AND (s.pending_since, s.firing_since) IS DISTINCT FROM (CASE WHEN h.fired_at IS NULL THEN h.started_at END, h.fired_at);

  -- What fired, and its type's words for it.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trigger_id', s.trigger_id, 'entity_id', s.entity_id, 'metric_name', s.metric_name, 'kind', t.kind,
           'value', s.last_value, 'observed_at', s.last_observed_at, 'judged', s.judged,
           'automation_id', a.id, 'automation_key', a.key, 'alias', a.alias, 'hold_seconds', t.hold_seconds,
           'device_name', dev.name, 'sparkplug_id', dev.sparkplug_id)), '[]'::jsonb)
    INTO v_fired
    FROM jsonb_to_recordset(v_due) AS d(trigger_id uuid, entity_id uuid, metric_name text, fires boolean)
    JOIN public.automation_trigger_states s
      ON s.trigger_id = d.trigger_id AND s.entity_id = d.entity_id AND s.metric_name = d.metric_name
    JOIN public.automation_triggers t ON t.id = s.trigger_id
    JOIN public.automations a ON a.id = t.automation_id
    JOIN public.devices dev ON dev.id = s.entity_id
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
  UPDATE public.platform_alerts p
     SET last_confirmed_at = p_at
   WHERE p.status = 'firing' AND p.last_confirmed_at IS DISTINCT FROM p_at
     AND p.fingerprint IN (SELECT public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name)
                             FROM public.automation_trigger_states s
                            WHERE s.firing_since IS NOT NULL);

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
  'platform alert, Automations Not Evaluated, which the next run that reads resolves. Returns how many '
  'pairs it read. p_at is the instant to judge at, now() for the job. Granted to no API role (0271, 0283, '
  '0360, 0364).';

-- -------------------------------------------------------------------------------------------------
-- 4. The `threshold` trigger's past read
-- -------------------------------------------------------------------------------------------------
-- Each pair at every instant of a window, p_from to p_to, whole minutes: the value an instant judges is
-- the last of the minute that ends at it, carried forward through quiet minutes as telemetry_gapfill()
-- carries it. The value carried in is the newest reading before the window within 14 days, the raw
-- readings the live read sees by default, as a run at p_from would have read it. A row for each
-- instant a pair's value is new, and one at p_from for the value carried in. `brushed` is a value the
-- minute held that breached when its last did not: its maximum for `above`, its minimum for `below`.
-- Each metric asks the historian for its hours, then its minutes; NULL and NaN are no reading. A
-- derived metric's value at a run is computed over the hour before it, which the minutes do not hold.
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
      RAISE EXCEPTION '`%` is a derived metric: its value at a run is computed from the hour before, and a backtest reads the minutes of a measured metric.', v_metric.name
        USING ERRCODE = 'feature_not_supported', DETAIL = v_metric.first_trigger || ' metric';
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
  'the value its device''s metric had, the last of the minute ending then, carried through quiet minutes '
  'and into the window from the newest reading before it within 14 days, whether it breached, the comparison and threshold judged against, and a value the '
  'minute held that breached when its last did not. A row where the value is new, and one at p_from. A '
  'derived metric is refused (feature_not_supported, with a trigger''s id and its key `metric` as the detail) (0364).';

SELECT public.register_automation_past_read('threshold', 'threshold_trigger_past_read');

-- The minutes cross postgres_fdw 10,000 rows a fetch, as the device rollups do (0001, 0245): at the
-- default of 100, a day of 1,000 devices is 14,400 round trips. History's reads of the minutes, at most
-- 50,000 rows, fetch in five.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_1m'::regclass AND 'fetch_size=10000' = ANY (t.ftoptions)) THEN
    IF EXISTS (SELECT 1 FROM pg_foreign_table t, unnest(t.ftoptions) o
                WHERE t.ftrelid = 'timescale.telemetry_1m'::regclass AND starts_with(o, 'fetch_size=')) THEN
      ALTER FOREIGN TABLE timescale.telemetry_1m OPTIONS (SET fetch_size '10000');
    ELSE
      ALTER FOREIGN TABLE timescale.telemetry_1m OPTIONS (ADD fetch_size '10000');
    END IF;
  END IF;
END
$guard$;

-- -------------------------------------------------------------------------------------------------
-- 5. The backtest
-- -------------------------------------------------------------------------------------------------
-- Every past read of a draft's triggers at once: each type's past read, called by name with its
-- triggers, as automation_readings() calls each read. p_triggers is the triggers by type.
CREATE OR REPLACE FUNCTION public.automation_past_readings(p_triggers jsonb, p_from timestamp with time zone,
                                                           p_to timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, instant timestamp with time zone,
               value double precision, breached boolean, judged jsonb, brushed double precision)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_type record;
BEGIN
  -- Each row's columns are set by RETURN QUERY EXECUTE, which plpgsql_check cannot follow in a loop.
  trigger_id := NULL; entity_id := NULL; metric_name := NULL; instant := NULL;
  value := NULL; breached := NULL; judged := NULL; brushed := NULL;
  FOR v_type IN
    SELECT y.name, y.past_read_function FROM public.automation_types y
     WHERE y.list = 'triggers' AND y.past_read_function IS NOT NULL AND p_triggers ? y.name
     ORDER BY y.name
  LOOP
    RETURN QUERY EXECUTE format(
      'SELECT r.trigger_id, r.entity_id, r.metric_name, r.instant, r.value, r.breached, r.judged, r.brushed'
      '  FROM public.%I($1, $2, $3) r', v_type.past_read_function) USING p_triggers -> v_type.name, p_from, p_to;
  END LOOP;
END
$$;

ALTER FUNCTION public.automation_past_readings(jsonb, timestamp with time zone, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_past_readings(jsonb, timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_past_readings(jsonb, timestamp with time zone, timestamp with time zone) IS
  'Every past read a draft''s triggers need, from p_from to p_to: each type''s past read called by name '
  'with its triggers, p_triggers being them by type. Run by backtest_automation() as the owner, and '
  'granted to no API role (0364).';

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
  -- "A draft automation is tried against history (0364)").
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

  -- Pairs times minutes: a trigger row with no device is every live device.
  SELECT count(*) INTO v_live FROM public.devices d WHERE NOT coalesce(d.is_archived, false);
  SELECT coalesce(sum(CASE WHEN jsonb_typeof(t -> 'entity_id') = 'string' THEN 1 ELSE v_live END), 0)
    INTO v_series FROM jsonb_array_elements(v_triggers) t;
  IF v_series * v_minutes > c_most THEN
    RETURN jsonb_build_object('status', 'cannot_try', 'reasons', jsonb_build_array(public.automation_reason('$[0].triggers', format(
      'This tries %s over %s minutes, %s pair-minutes, and a backtest reads at most %s. Name %s, or try %s.',
      CASE WHEN v_series = 1 THEN 'one device and metric' ELSE to_char(v_series, 'FM999,999,999') || ' devices and metrics' END,
      to_char(v_minutes, 'FM999,999,999'), to_char(v_series * v_minutes, 'FM999,999,999,999'), to_char(c_most, 'FM999,999,999'),
      CASE WHEN c_most / v_minutes >= 1 THEN 'at most ' || to_char(c_most / v_minutes, 'FM999,999') || ' of them over this window'
           ELSE 'one device' END,
      CASE WHEN c_most / v_series >= 2880 THEN 'a window of at most ' || (c_most / v_series / 1440)::text || ' days'
           WHEN c_most / v_series >= 1440 THEN 'a window of at most a day'
           WHEN c_most / v_series >= 120 THEN 'a window of at most ' || (c_most / v_series / 60)::text || ' hours'
           ELSE 'a window of at most ' || (c_most / v_series)::text || ' minutes' END))));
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
  'be replayed, a derived metric, more than 500,000 pairs times minutes) is {status: cannot_try, '
  'reasons}. Otherwise {status: tried, from, to, minutes, series, read, count, seconds, short, '
  'still_firing, occurrences, near_misses, devices} (0364).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.automation_types
                  WHERE name = 'threshold' AND past_read_function = 'threshold_trigger_past_read') THEN
    RAISE EXCEPTION '0364: threshold does not name its past read';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'automation_types_past_read' AND conrelid = 'public.automation_types'::regclass) THEN
    RAISE EXCEPTION '0364: automation_types_past_read is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_foreign_table t
                  WHERE t.ftrelid = 'timescale.telemetry_1m'::regclass AND 'fetch_size=10000' = ANY (t.ftoptions)) THEN
    RAISE EXCEPTION '0364: timescale.telemetry_1m does not fetch 10,000 rows at a time';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.automation_type_names_its_functions()'::regprocedure;
  IF position('NEW.past_read_function' IN v_src) = 0 THEN
    RAISE EXCEPTION '0364: automation_type_names_its_functions() does not check a type''s past read';
  END IF;

  -- The functions no API role executes, and the one every signed-in role may call.
  FOREACH v_fn IN ARRAY ARRAY['public.automation_hold(jsonb, jsonb, interval)',
                              'public.threshold_trigger_past_read(jsonb, timestamp with time zone, timestamp with time zone)',
                              'public.register_automation_past_read(text, text)',
                              'public.automation_past_readings(jsonb, timestamp with time zone, timestamp with time zone)',
                              'public.evaluate_automations(timestamp with time zone)'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0364: an API role may execute %', v_fn;
    END IF;
  END LOOP;
  v_fn := 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)';
  IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0364: % is not for signed-in roles alone', v_fn;
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.evaluate_automations(timestamp with time zone)',
                              'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                      AND p.proconfig @> ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0364: % is not SECURITY DEFINER with its search_path pinned', v_fn;
    END IF;
  END LOOP;

  -- The evaluator and the backtest hold through the one function; the evaluator still reads, locks
  -- and fingerprints as 0360's does.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.evaluate_automations(timestamp with time zone)'::regprocedure;
  IF position('public.automation_hold(' IN v_src) = 0 OR position('public.automation_readings(p_at)' IN v_src) = 0
     OR position('pg_try_advisory_xact_lock(hashtextextended(''evaluate_automations'', 0))' IN v_src) = 0
     OR position('public.automation_alert_fingerprint(' IN v_src) = 0
     OR position('make_interval(secs => t.hold_seconds)' IN v_src) <> 0 THEN
    RAISE EXCEPTION '0364: evaluate_automations() does not hold through automation_hold()';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)'::regprocedure;
  IF position('public.automation_hold(' IN v_src) = 0 OR position('public.apply_automations(p_doc, true)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0364: backtest_automation() does not check with the save''s preview and hold through automation_hold()';
  END IF;

  -- The hold, on a pure case: a breach held 5 minutes fires at its sixth minute and stops at its eighth.
  IF (SELECT array_agg(ARRAY[h.started_at, h.fired_at, h.ended_at])
        FROM public.automation_hold('[{"pair": "a", "hold_seconds": 300}]'::jsonb,
               '[{"pair": "a", "at": "2026-01-01T00:00:00Z", "until": "2026-01-01T00:06:00Z", "breached": true},
                 {"pair": "a", "at": "2026-01-01T00:07:00Z", "breached": false}]'::jsonb, interval '1 minute') h)
     IS DISTINCT FROM ARRAY[ARRAY['2026-01-01T00:00:00Z'::timestamptz, '2026-01-01T00:05:00Z', '2026-01-01T00:07:00Z']] THEN
    RAISE EXCEPTION '0364: automation_hold() does not fire a breach when its `for` is served';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
