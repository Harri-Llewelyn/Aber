-- 0387: A backtest checks its draft once.
--
-- Try Against History checked a draft twice before it read a minute (#1920): the save's preview,
-- apply_automations(p_doc, true), parsed it, and then automations_parse() parsed it again for the
-- automation as it would be stored, which the preview leaves out of its answer. On 1,000 devices a
-- threshold on a derived metric was also checked device by device, until 0386 checked them at once.
--
--   * apply_automations_canon(doc, dry_run) is apply_automations()'s work, declared from 0376's body,
--     with each result's `canon` kept: the automation as it would be stored. No API role may run it.
--   * apply_automations() is declared again: it checks its caller as before, and answers the work's
--     results without `canon`, each now with `warnings` beside `reasons` (0386): what is kept but may
--     not do what it says. A warning refuses nothing, and a dry run carries the same. Its contract is
--     otherwise as it was.
--   * backtest_automation() is declared again from 0378's body. It checks the draft with
--     apply_automations_canon(), as the save's preview, and tries the canon that answers, so it parses
--     the draft once. Each pair counts fewer minutes beyond its window (c_pair), as measured on 0369's
--     bench.
--
-- Reasoning: supabase/README.md, "A backtest checks its draft once (0387)". Idempotent.
--
-- Redefines public.apply_automations: 0387 answers apply_automations_canon()'s results without canon,
--   with each one's warnings; 0376's did the work itself
-- Redefines public.backtest_automation: 0387 tries the canon the save's check answers, and counts each
--   pair fewer minutes; 0378's parsed the draft a second time

-- -------------------------------------------------------------------------------------------------
-- 1. Applying a document, with what it would store
-- -------------------------------------------------------------------------------------------------
-- 0376's apply_automations(), with each automation's warnings beside its reasons and its canon kept in
-- the answer. A warning of the parse is placed as its reasons are: on the input or the blueprint it
-- comes from, and left out with them when the use itself is refused. Its callers check who calls.
CREATE OR REPLACE FUNCTION public.apply_automations_canon(p_doc jsonb, p_dry_run boolean) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_expanded  jsonb;
  v_parsed    jsonb;
  v_item      jsonb;
  v_canon     jsonb;
  v_new_doc   jsonb;
  v_old_doc   jsonb;
  v_existing  public.automations;
  v_work      jsonb := '[]'::jsonb;
  v_out       jsonb := '[]'::jsonb;
  v_status    text;
  v_changes   jsonb;
  v_reasons   jsonb;
  v_warnings  jsonb;
  v_denied    jsonb;
  v_id        uuid;
  v_refused   boolean := false;
  v_row       jsonb;
  v_used      uuid[];
  v_match     uuid;
  v_use       jsonb;
  v_link      jsonb;
BEGIN
  PERFORM 1 FROM public.automation_blueprints b
   WHERE b.key IN (SELECT a -> 'use_blueprint' ->> 'blueprint'
                     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_doc) = 'array' THEN p_doc ELSE '[]'::jsonb END) a)
     FOR SHARE;
  v_expanded := public.expand_automation_blueprints(p_doc);
  v_parsed := public.automations_parse(v_expanded -> 'document');

  -- What each would be, without writing.
  FOR v_item IN SELECT x FROM jsonb_array_elements(v_parsed) x LOOP
    v_canon := v_item -> 'canon';
    v_reasons := coalesce(v_item -> 'reasons', '[]'::jsonb);
    v_warnings := coalesce(v_item -> 'warnings', '[]'::jsonb);
    v_id := NULL;
    v_changes := '[]'::jsonb;
    v_new_doc := NULL;
    v_link := NULL;
    v_use := (SELECT u FROM jsonb_array_elements(v_expanded -> 'uses') u WHERE u -> 'index' = v_item -> 'index');
    IF v_use IS NOT NULL AND jsonb_array_length(v_use -> 'reasons') > 0 THEN
      -- The use is refused: what the parse says of the rows it did not make is left out.
      v_canon := NULL;
      v_reasons := (v_use -> 'reasons') || coalesce((
        SELECT jsonb_agg(r ORDER BY ord) FROM jsonb_array_elements(v_reasons) WITH ORDINALITY AS e(r, ord)
         WHERE substr(r ->> 'path', char_length(format('$[%s]', v_item ->> 'index')) + 1) !~ '^\.(triggers|conditions|actions)([.\[]|$)'),
        '[]'::jsonb);
      v_warnings := coalesce((
        SELECT jsonb_agg(r ORDER BY ord) FROM jsonb_array_elements(v_warnings) WITH ORDINALITY AS e(r, ord)
         WHERE substr(r ->> 'path', char_length(format('$[%s]', v_item ->> 'index')) + 1) !~ '^\.(triggers|conditions|actions)([.\[]|$)'),
        '[]'::jsonb);
    ELSIF v_use IS NOT NULL THEN
      v_reasons := coalesce((SELECT jsonb_agg(public.automation_blueprint_reason(r, v_use) ORDER BY ord)
                               FROM jsonb_array_elements(v_reasons) WITH ORDINALITY AS e(r, ord)), '[]'::jsonb);
      v_warnings := coalesce((SELECT jsonb_agg(public.automation_blueprint_reason(r, v_use) ORDER BY ord)
                                FROM jsonb_array_elements(v_warnings) WITH ORDINALITY AS e(r, ord)), '[]'::jsonb);
      v_link := jsonb_build_object('blueprint', v_use -> 'blueprint', 'input', v_use -> 'input');
    END IF;
    IF v_canon IS NULL OR jsonb_typeof(v_canon) = 'null' THEN
      v_status := 'refused';
      v_refused := true;
    ELSE
      v_new_doc := public.automation_document(v_canon)
                   || CASE WHEN v_link IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('use_blueprint', v_link) END;
      SELECT * INTO v_existing FROM public.automations WHERE key = v_canon ->> 'key';
      IF NOT FOUND THEN
        v_status := 'new';
      ELSE
        v_id := v_existing.id;
        v_old_doc := public.automation_stored_document(v_existing.id)
                     || CASE WHEN v_existing.blueprint_id IS NULL THEN '{}'::jsonb
                             ELSE jsonb_build_object('use_blueprint', public.automation_blueprint_use(v_existing.id)) END;
        IF v_old_doc = v_new_doc THEN
          v_status := 'unchanged';
        ELSE
          v_status := 'changed';
          SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb) INTO v_changes
            FROM (SELECT jsonb_object_keys(v_new_doc) AS k UNION SELECT jsonb_object_keys(v_old_doc)) c
           WHERE v_old_doc -> c.k IS DISTINCT FROM v_new_doc -> c.k;
        END IF;
      END IF;

      -- A type its row gives to some roles: what the file writes holds it, or what it changes held it.
      IF v_status IN ('new', 'changed') THEN
        SELECT coalesce(jsonb_agg(public.automation_reason(w.path, format('Only %s may write an automation with %s `%s` %s.',
                 who.roles, CASE WHEN y.name ~ '^[aeiou]' THEN 'an' ELSE 'a' END, y.name, rtrim(y.list, 's')))
                 ORDER BY w.path), '[]'::jsonb)
          INTO v_denied
          FROM (SELECT k ->> 'path' AS path, k ->> 'kind' AS kind FROM jsonb_array_elements(v_item -> 'kinds') k
                UNION
                SELECT format('$[%s]', v_item ->> 'index'), s.kind
                  FROM (SELECT t.kind FROM public.automation_triggers t WHERE t.automation_id = v_id
                        UNION SELECT c.kind FROM public.automation_conditions c WHERE c.automation_id = v_id
                        UNION SELECT x.kind FROM public.automation_actions x WHERE x.automation_id = v_id) s
                 WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_item -> 'kinds') k WHERE k ->> 'kind' = s.kind)) w
          JOIN public.automation_types y ON y.name = w.kind
         CROSS JOIN LATERAL (SELECT string_agg(CASE WHEN r ~ '^[AEIOU]' THEN 'an ' ELSE 'a ' END || replace(r, '_', ' '), ' or ') AS roles
                               FROM unnest(y.writers) AS r) who
         WHERE y.writers IS NOT NULL AND NOT public.has_role(y.writers);
        IF jsonb_array_length(v_denied) > 0 THEN
          v_status := 'refused';
          v_refused := true;
          v_reasons := v_reasons || CASE WHEN v_use IS NULL THEN v_denied ELSE coalesce((
                         SELECT jsonb_agg(public.automation_blueprint_reason(r, v_use) ORDER BY ord)
                           FROM jsonb_array_elements(v_denied) WITH ORDINALITY AS e(r, ord)), '[]'::jsonb) END;
          v_changes := '[]'::jsonb;
        END IF;
      END IF;
    END IF;
    v_work := v_work || jsonb_build_object(
      'index', v_item -> 'index', 'key', v_item -> 'key', 'status', v_status, 'id', v_id,
      'changes', v_changes, 'reasons', v_reasons, 'warnings', v_warnings, 'canon', v_canon, 'doc', v_new_doc,
      'blueprint_id', CASE WHEN v_link IS NULL THEN NULL ELSE v_use -> 'blueprint_id' END,
      'inputs', CASE WHEN v_link IS NULL THEN NULL ELSE v_use -> 'input' END);
  END LOOP;

  IF NOT p_dry_run AND NOT v_refused THEN
    FOR v_item IN SELECT x FROM jsonb_array_elements(v_work) x LOOP
      v_status := v_item ->> 'status';
      IF v_status NOT IN ('new', 'changed') THEN CONTINUE; END IF;
      v_canon := v_item -> 'canon';
      v_new_doc := v_item -> 'doc';

      IF v_status = 'new' THEN
        INSERT INTO public.automations (key, alias, description, enabled, blueprint_id, blueprint_inputs)
        VALUES (v_canon ->> 'key', v_canon ->> 'alias', v_canon ->> 'description', (v_canon ->> 'enabled')::boolean,
                (v_item ->> 'blueprint_id')::uuid, nullif(v_item -> 'inputs', 'null'::jsonb))
        RETURNING id INTO v_id;
        INSERT INTO public.automation_triggers (automation_id, "position", device_position, kind, entity_id,
                                                metric_name, comparison, threshold, hold_seconds, settings)
        SELECT v_id, (r ->> 'position')::integer, (r ->> 'device_position')::integer, r ->> 'kind',
               (r ->> 'entity_id')::uuid, r ->> 'metric_name', r ->> 'comparison',
               (r ->> 'threshold')::double precision, (r ->> 'hold_seconds')::integer, r -> 'settings'
          FROM jsonb_array_elements(v_canon -> 'rows') r;
        INSERT INTO public.automation_conditions (automation_id, "position", kind, settings)
        SELECT v_id, (c ->> 'position')::integer, c ->> 'kind', c -> 'settings'
          FROM jsonb_array_elements(v_canon -> 'conditions') c;
        INSERT INTO public.automation_actions (automation_id, "position", kind, severity, settings)
        SELECT v_id, (a ->> 'position')::integer, a ->> 'kind', a ->> 'severity', a -> 'settings'
          FROM jsonb_array_elements(v_canon -> 'actions') a;
        PERFORM public.file_automation_act('created', v_id, NULL,
          public.automation_audit_identity(v_id, v_new_doc, NULL));
      ELSE
        v_id := (v_item ->> 'id')::uuid;
        SELECT * INTO v_existing FROM public.automations WHERE id = v_id FOR UPDATE;
        v_old_doc := public.automation_stored_document(v_id)
                     || CASE WHEN v_existing.blueprint_id IS NULL THEN '{}'::jsonb
                             ELSE jsonb_build_object('use_blueprint', public.automation_blueprint_use(v_id)) END;
        UPDATE public.automations
           SET alias = v_canon ->> 'alias', description = v_canon ->> 'description',
               enabled = (v_canon ->> 'enabled')::boolean,
               blueprint_id = (v_item ->> 'blueprint_id')::uuid,
               blueprint_inputs = nullif(v_item -> 'inputs', 'null'::jsonb),
               updated_at = now()
         WHERE id = v_id;

        -- A row of the same kind that still names the same device and metric, or the same absence of
        -- either, is kept with the content it has now; the best match is the one whose content is
        -- already what the document says.
        v_used := ARRAY[]::uuid[];
        FOR v_row IN SELECT r FROM jsonb_array_elements(v_canon -> 'rows') r LOOP
          SELECT t.id INTO v_match
            FROM public.automation_triggers t
           WHERE t.automation_id = v_id AND NOT t.is_archived AND t.kind = v_row ->> 'kind'
             AND t.entity_id IS NOT DISTINCT FROM (v_row ->> 'entity_id')::uuid
             AND t.metric_name IS NOT DISTINCT FROM v_row ->> 'metric_name'
             AND t.id <> ALL (v_used)
           ORDER BY (t.comparison IS NOT DISTINCT FROM v_row ->> 'comparison'
                     AND t.threshold IS NOT DISTINCT FROM (v_row ->> 'threshold')::double precision
                     AND t.hold_seconds = (v_row ->> 'hold_seconds')::integer
                     AND t.settings = v_row -> 'settings') DESC,
                    t.position, t.device_position, t.id
           LIMIT 1;
          IF v_match IS NULL THEN
            INSERT INTO public.automation_triggers (automation_id, "position", device_position, kind, entity_id,
                                                    metric_name, comparison, threshold, hold_seconds, settings)
            VALUES (v_id, (v_row ->> 'position')::integer, (v_row ->> 'device_position')::integer,
                    v_row ->> 'kind', (v_row ->> 'entity_id')::uuid, v_row ->> 'metric_name',
                    v_row ->> 'comparison', (v_row ->> 'threshold')::double precision,
                    (v_row ->> 'hold_seconds')::integer, v_row -> 'settings')
            RETURNING id INTO v_match;
          ELSE
            UPDATE public.automation_triggers
               SET "position" = (v_row ->> 'position')::integer,
                   device_position = (v_row ->> 'device_position')::integer,
                   comparison = v_row ->> 'comparison',
                   threshold = (v_row ->> 'threshold')::double precision,
                   hold_seconds = (v_row ->> 'hold_seconds')::integer,
                   settings = v_row -> 'settings'
             WHERE id = v_match;
          END IF;
          v_used := v_used || v_match;
        END LOOP;
        -- What the document no longer names goes, and takes its open alerts with it (0257, 0287).
        DELETE FROM public.automation_triggers
         WHERE automation_id = v_id AND NOT is_archived AND id <> ALL (v_used);

        DELETE FROM public.automation_conditions WHERE automation_id = v_id;
        INSERT INTO public.automation_conditions (automation_id, "position", kind, settings)
        SELECT v_id, (c ->> 'position')::integer, c ->> 'kind', c -> 'settings'
          FROM jsonb_array_elements(v_canon -> 'conditions') c;
        DELETE FROM public.automation_actions WHERE automation_id = v_id;
        INSERT INTO public.automation_actions (automation_id, "position", kind, severity, settings)
        SELECT v_id, (a ->> 'position')::integer, a ->> 'kind', a ->> 'severity', a -> 'settings'
          FROM jsonb_array_elements(v_canon -> 'actions') a;

        -- The act is named for what it changed: only the switch, or the automation.
        IF v_item -> 'changes' = '["enabled"]'::jsonb AND (v_canon ->> 'enabled')::boolean THEN
          PERFORM public.file_automation_act('enabled', v_id,
            public.automation_audit_identity(v_id, v_old_doc, NULL),
            public.automation_audit_identity(v_id, v_new_doc, NULL));
        ELSIF v_item -> 'changes' = '["enabled"]'::jsonb THEN
          PERFORM public.file_automation_act('disabled', v_id,
            public.automation_audit_identity(v_id, v_old_doc, NULL),
            public.automation_audit_identity(v_id, v_new_doc, NULL));
        ELSE
          PERFORM public.file_automation_act('changed', v_id,
            public.automation_audit_identity(v_id, v_old_doc, NULL),
            public.automation_audit_identity(v_id, v_new_doc, NULL));
        END IF;
      END IF;
      -- The id of a new automation, for the result.
      v_work := (SELECT jsonb_agg(CASE WHEN w -> 'index' = v_item -> 'index'
                                       THEN w || jsonb_build_object('id', v_id) ELSE w END ORDER BY ord)
                   FROM jsonb_array_elements(v_work) WITH ORDINALITY AS e(w, ord));
    END LOOP;
  END IF;

  SELECT coalesce(jsonb_agg(w - 'doc' - 'blueprint_id' - 'inputs' ORDER BY ord), '[]'::jsonb) INTO v_out
    FROM jsonb_array_elements(v_work) WITH ORDINALITY AS e(w, ord);
  RETURN v_out;
END
$$;


ALTER FUNCTION public.apply_automations_canon(jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_automations_canon(jsonb, boolean) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.apply_automations_canon(jsonb, boolean) IS
  'apply_automations()''s work, for the functions that call it: each automation''s result {index, key, '
  'status, id, changes, reasons, warnings, canon}, canon the automation as it would be stored, so a '
  'caller that needs it does not parse the document again. Writes as apply_automations() writes when '
  'p_dry_run is false. Checks no caller: apply_automations() and backtest_automation() do, and no API '
  'role may execute it (0387).';

-- -------------------------------------------------------------------------------------------------
-- 2. Applying a document
-- -------------------------------------------------------------------------------------------------
-- The caller's checks, as 0376's, then the work, answered without `canon`.
CREATE OR REPLACE FUNCTION public.apply_automations(p_doc jsonb, p_dry_run boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may apply automations.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();
  IF p_dry_run IS NULL THEN
    RAISE EXCEPTION 'p_dry_run is true to preview and false to apply.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(w - 'canon' ORDER BY ord), '[]'::jsonb)
            FROM jsonb_array_elements(public.apply_automations_canon(p_doc, p_dry_run)) WITH ORDINALITY AS e(w, ord));
END
$$;

ALTER FUNCTION public.apply_automations(jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_automations(jsonb, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.apply_automations(jsonb, boolean) TO authenticated;

COMMENT ON FUNCTION public.apply_automations(jsonb, boolean) IS
  'Checks a document of automations and applies it: a Shopfloor Manager or an Administrator (42501 '
  'otherwise). Answers one result per automation, {index, key, status, id, changes, reasons, warnings}: '
  'status new, changed, unchanged or refused, changes the document keys that differ, and for a refusal '
  'reasons, each {path, message} with a JSON path such as $[0].triggers[1].above. Warnings are of the '
  'same shape and refuse nothing: what is kept but may not do what it says, such as a device that has '
  'not reported the metric a trigger names. All or nothing: '
  'with any refusal, or with p_dry_run true, nothing is written, so a preview and an apply are one '
  'call. Never deletes: an automation the document leaves out is left alone. An automation is found '
  'by its key, and a changed one keeps the trigger rows of the same kind, device and metric. A type '
  'whose row names its writers is refused to anyone else. An automation made from a blueprint '
  '(`use_blueprint`) is expanded first, keeps its link and inputs, and has a refusal placed on the input '
  'or the blueprint it comes from; one given rows of its own drops its link. A change writes one Audit '
  'Trail row; an unchanged automation writes none. The work is apply_automations_canon()''s, which '
  'backtest_automation() shares (0256, 0360, 0376, 0387).';

-- -------------------------------------------------------------------------------------------------
-- 3. The backtest
-- -------------------------------------------------------------------------------------------------
-- 0378's, checking the draft once. A draft of one automation, saved or not, judged at every whole
-- minute of a window as the evaluator would have judged it, and nothing written. The save's preview
-- checks it first, as the caller: a Shopfloor Manager or an Administrator, the second factor where the
-- switch asks for it, and every reason the save gives; what it would store is what is tried. Runs as
-- the owner, as apply_automations() does, because a type's functions are no API role's; what it reads
-- is the devices and the telemetry every signed-in role reads.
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
  -- The minutes each pair counts whatever the window: what checking and holding it costs ("A run grows
  -- with its pairs (0378)", "A backtest checks its draft once (0387)").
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

  -- The save's own check: every reason the draft is refused for, and what it would store.
  v_checked := public.apply_automations_canon(p_doc, true);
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

  v_canon := v_checked -> 0 -> 'canon';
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
  'automation_hold(). Writes nothing and sends nothing. Checked first by apply_automations_canon(p_doc, true), '
  'so it refuses whom and what the save refuses, with the same reasons, as {status: refused, reasons}, '
  'and tries what that check would store: the draft is parsed once. '
  'What only a backtest cannot try (a file of other than one automation, a condition, a type that cannot '
  'be replayed, a derived metric of a kind it cannot replay, more than 500,000 pairs times minutes, each '
  'input of a derived metric counted twice over the window and the minutes its value looks back, and each '
  'pair 240 minutes longer) is {status: cannot_try, reasons}. Otherwise {status: tried, from, to, minutes, '
  'series, read, count, seconds, short, still_firing, occurrences, near_misses, devices} (0364, 0369, 0378, 0387).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_src text;
BEGIN
  -- The work is no API role's, runs as its caller, and keeps canon and warnings in its answer.
  IF has_function_privilege('anon', 'public.apply_automations_canon(jsonb, boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.apply_automations_canon(jsonb, boolean)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.apply_automations_canon(jsonb, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION '0387: an API role may execute apply_automations_canon()';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.apply_automations_canon(jsonb, boolean)'::regprocedure AND NOT p.prosecdef
     AND p.proconfig = ARRAY['search_path=public'];
  IF v_src IS NULL OR position('jsonb_agg(w - ''doc'' - ''blueprint_id'' - ''inputs''' IN v_src) = 0
     OR position('''warnings'', v_warnings' IN v_src) = 0 OR position('public.automations_parse(v_expanded -> ''document'')' IN v_src) = 0 THEN
    RAISE EXCEPTION '0387: apply_automations_canon() is not SECURITY INVOKER and pinned, or does not answer canon and warnings';
  END IF;
  -- The save checks its caller and answers the work without canon: authenticated's alone, SECURITY
  -- DEFINER and pinned.
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.apply_automations(jsonb, boolean)'::regprocedure AND p.prosecdef
     AND p.proconfig = ARRAY['search_path=public'];
  IF v_src IS NULL OR position('public.require_mfa()' IN v_src) = 0
     OR position('public.has_role(ARRAY[''Administrator'', ''Shopfloor_Manager''])' IN v_src) = 0
     OR position('jsonb_agg(w - ''canon''' IN v_src) = 0 OR position('public.apply_automations_canon(p_doc, p_dry_run)' IN v_src) = 0
     OR has_function_privilege('anon', 'public.apply_automations(jsonb, boolean)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.apply_automations(jsonb, boolean)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.apply_automations(jsonb, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION '0387: apply_automations() does not check its caller and answer the work without canon, or is not authenticated''s alone, SECURITY DEFINER and pinned';
  END IF;
  -- The backtest checks with the work and tries its canon, parsing nothing else; it still counts each
  -- pair's minutes and a derived metric's inputs, holds through automation_hold(), and is
  -- authenticated's alone, SECURITY DEFINER and pinned.
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)'::regprocedure
     AND p.prosecdef AND p.proconfig = ARRAY['search_path=public'];
  IF v_src IS NULL OR position('v_checked := public.apply_automations_canon(p_doc, true);' IN v_src) = 0
     OR position('v_canon := v_checked -> 0 -> ''canon'';' IN v_src) = 0 OR position('automations_parse(' IN v_src) > 0
     OR position('public.apply_automations(' IN v_src) > 0 OR position('c_pair    CONSTANT integer := ' IN v_src) = 0
     OR position('c.inputs * (c.before + c_pair)' IN v_src) = 0 OR position('public.automation_hold(' IN v_src) = 0
     OR has_function_privilege('anon', 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)', 'EXECUTE') THEN
    RAISE EXCEPTION '0387: backtest_automation() does not check its draft once, count its pairs and hold as 0378''s, or is not authenticated''s alone, SECURITY DEFINER and pinned';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
