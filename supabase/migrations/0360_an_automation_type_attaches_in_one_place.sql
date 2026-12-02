-- 0360: An automation type attaches in one place.
--
-- A trigger, condition or action type was a set of arms in the same released functions: the parse,
-- the re-upload, the renderer, the read, the evaluator and the words. Adding one meant declaring all
-- of them again whole. Now a type is a row, and the functions the row names; the core around them
-- knows no type.
--
--   * automation_types: one row per type, written by migrations only. It says which list the type
--     belongs to, the keys a file may give it, how many one automation may hold, and the names of
--     its functions. A trigger's row says whether it fires from its read (held, fired and resolved
--     at each run) or from a queue of events (once each, never held). A row may name the roles that
--     alone may write the type. A trigger on the table refuses a row whose functions are missing,
--     have another shape, or are executable by an API role.
--   * A type's own keys are stored in one JSON column, `settings`, on its trigger, condition or
--     action row. The file does not change: the keys stay flat beside `trigger:`. `threshold` keeps
--     its released columns, which the API serves, and its settings are empty.
--   * automation_conditions holds the conditions, one row each. No condition type ships yet.
--   * automation_trigger_states keeps each read's verdict (`breached`) and what it was judged
--     against (`judged`). A change of `judged` starts the hold again.
--   * The core: automations_parse() checks an automation and its three lists, and the common keys
--     (`device`, `for`), then calls each item's type by name. apply_automations() writes what it
--     made, and keeps a trigger row by its kind, device and metric, with IS NOT DISTINCT FROM. The
--     renderer writes a type's settings back beside its type key. The evaluator reads every type
--     through its read, holds and fires from the verdict, checks the automation's conditions, and
--     runs each of its actions in order.
--   * `threshold` and `alert` are the first two types: threshold_trigger_parse(),
--     threshold_trigger_read() and threshold_trigger_words(), and alert_action_parse() and
--     alert_action_run(). They hold the rules 0256, 0283, 0292, 0336 and 0351 hold, word for word.
--
-- Three faults go with the arms. The evaluator judged a breach again from the state row's comparison
-- and threshold in three places: it reads the verdict now. It kept only `threshold` triggers' state
-- rows: it keeps every live trigger's. A re-upload matched a trigger row with `=` on its device and
-- metric, so a trigger with neither got a new id each time and its open alert resolved: it matches
-- with IS NOT DISTINCT FROM.
--
-- A threshold automation's alerts, holds, words, notifications and Audit Trail rows are as they were.
-- The functions declared again keep their grants. Of the new ones, only automation_document() is
-- granted to an API role, authenticated, since automations_document() runs as its caller.
--
-- Reasoning: supabase/README.md, "An automation type attaches in one place (0360)". Idempotent.
--
-- Redefines public.automations_parse: 0360 checks an automation, its lists and the common keys, and
--   calls each item's type by name from automation_types; 0336 held the threshold trigger's and the
--   alert action's rules inline, which threshold_trigger_parse() and alert_action_parse() now hold,
--   and refused every condition
-- Redefines public.apply_automations: 0360 writes each type's settings and the conditions, matches a
--   kept trigger row by its kind, device and metric with IS NOT DISTINCT FROM, and refuses a type
--   its row gives to other roles; 0256 matched with `=`, so a trigger with no device was never kept
-- Redefines public.automation_document_of: 0360 renders through automation_document(), which writes
--   a type's settings beside its type key and leaves out a device or a metric a trigger has not;
--   0256 wrote both always
-- Redefines public.automation_stored_document: 0360 reads each row's settings and the conditions
-- Redefines public.machine_condition_readings: 0360 answers every type's read through
--   automation_readings(), with the comparison and the threshold where a type judged against them;
--   0351 read threshold pairs inline, which threshold_trigger_read() now does
-- Redefines public.machine_condition_rows: 0360 words each breaching pair with its type's words;
--   0283 worded every pair as a threshold
-- Redefines public.evaluate_automations: 0360 holds, fires and resolves from the verdict each read
--   keeps, keeps every live trigger's state, checks the conditions and runs each action in order;
--   0283 judged each breach again from the comparison and the threshold, deleted the state of every
--   type but threshold, and raised the alert inline

-- -------------------------------------------------------------------------------------------------
-- 1. The types
-- -------------------------------------------------------------------------------------------------
-- A type's functions are named, not referenced: the core calls public.<name> with the arguments its
-- list's contract gives (supabase/README.md has them), and the table's trigger checks each exists in
-- that shape. A name is a plain identifier, so a call built from one cannot be anything else.
CREATE TABLE IF NOT EXISTS public.automation_types (
    name text NOT NULL,
    list text NOT NULL,
    keys text[] NOT NULL,
    most integer,
    fires_from text,
    parse_function text NOT NULL,
    read_function text,
    words_function text,
    check_function text,
    run_function text,
    writers text[],
    CONSTRAINT automation_types_pkey PRIMARY KEY (name),
    CONSTRAINT automation_types_name_format CHECK ((name ~ '^[a-z][a-z_]{0,31}$'::text)),
    CONSTRAINT automation_types_list_valid CHECK ((list = ANY (ARRAY['triggers'::text, 'conditions'::text, 'actions'::text]))),
    CONSTRAINT automation_types_keys_start_with_the_type
        CHECK (((cardinality(keys) >= 1) AND (keys[1] = rtrim(list, 's')))),
    CONSTRAINT automation_types_most_valid CHECK (((most IS NULL) OR (most >= 1))),
    CONSTRAINT automation_types_function_names CHECK ((
        (parse_function ~ '^[a-z][a-z0-9_]{0,62}$'::text)
        AND ((read_function IS NULL) OR (read_function ~ '^[a-z][a-z0-9_]{0,62}$'::text))
        AND ((words_function IS NULL) OR (words_function ~ '^[a-z][a-z0-9_]{0,62}$'::text))
        AND ((check_function IS NULL) OR (check_function ~ '^[a-z][a-z0-9_]{0,62}$'::text))
        AND ((run_function IS NULL) OR (run_function ~ '^[a-z][a-z0-9_]{0,62}$'::text)))),
    CONSTRAINT automation_types_shape CHECK ((
        CASE list
          WHEN 'triggers'::text THEN ((fires_from = ANY (ARRAY['read'::text, 'queue'::text])) AND (words_function IS NOT NULL)
                                      AND ((fires_from = 'queue'::text) OR (read_function IS NOT NULL))
                                      AND (check_function IS NULL) AND (run_function IS NULL))
          WHEN 'conditions'::text THEN ((fires_from IS NULL) AND (check_function IS NOT NULL) AND (read_function IS NULL)
                                        AND (words_function IS NULL) AND (run_function IS NULL))
          ELSE ((fires_from IS NULL) AND (run_function IS NOT NULL) AND (read_function IS NULL)
                AND (words_function IS NULL) AND (check_function IS NULL))
        END)),
    CONSTRAINT automation_types_writers_valid CHECK (((writers IS NULL) OR (cardinality(writers) >= 1)))
);

ALTER TABLE public.automation_types OWNER TO postgres;
ALTER TABLE public.automation_types ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.automation_types IS
  'One row per trigger, condition and action type an automation may use, and the functions the core '
  'calls it by. Written by migrations only, through register_automation_type(); every signed-in role '
  'reads it (0360).';
COMMENT ON COLUMN public.automation_types.list IS
  'The list of an automation the type belongs to: triggers, conditions or actions (0360).';
COMMENT ON COLUMN public.automation_types.keys IS
  'Every key a file may give an item of this type, its type key first. Any other is refused. The JSON '
  'Schema''s definition of the type has the same properties, which mirror check 71 holds (0360).';
COMMENT ON COLUMN public.automation_types.most IS
  'How many items of this type one automation may hold, or NULL for as many as its list takes (0360).';
COMMENT ON COLUMN public.automation_types.fires_from IS
  'A trigger''s: `read` is judged at each run of the evaluator, held for `for`, fired and resolved; '
  '`queue` fires once for each event, from a queue, and is never held. NULL for a condition or an action (0360).';
COMMENT ON COLUMN public.automation_types.writers IS
  'The roles that alone may write an automation that holds this type, or NULL for every writer of '
  'automations (0360).';

-- Each function the row names exists with its list's arguments and result, and no API role may execute
-- it: the core calls it as the owner.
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
        ('run', NEW.run_function, 'jsonb, timestamp with time zone', 'void')) AS x(role, name, args, result)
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
  'BEFORE INSERT OR UPDATE on automation_types: refuses a type whose functions are missing, have '
  'another shape than their list''s contract, or are executable by an API role (0360).';

SELECT public.replay_trigger('public.automation_types', 'trg_automation_types_name_their_functions', $ddl$
CREATE TRIGGER trg_automation_types_name_their_functions BEFORE INSERT OR UPDATE ON public.automation_types FOR EACH ROW EXECUTE FUNCTION public.automation_type_names_its_functions();
$ddl$);

-- A type is registered by its migration, after its functions, on every boot. A row that already says
-- the same is not written again.
CREATE OR REPLACE FUNCTION public.register_automation_type(
    p_name text, p_list text, p_keys text[], p_parse text,
    p_read text DEFAULT NULL, p_words text DEFAULT NULL, p_check text DEFAULT NULL, p_run text DEFAULT NULL,
    p_fires_from text DEFAULT NULL, p_most integer DEFAULT NULL, p_writers text[] DEFAULT NULL) RETURNS void
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  INSERT INTO public.automation_types AS y (name, list, keys, most, fires_from, parse_function, read_function,
                                            words_function, check_function, run_function, writers)
  VALUES (p_name, p_list, p_keys, p_most, p_fires_from, p_parse, p_read, p_words, p_check, p_run, p_writers)
  ON CONFLICT (name) DO UPDATE
     SET list = excluded.list, keys = excluded.keys, most = excluded.most, fires_from = excluded.fires_from,
         parse_function = excluded.parse_function, read_function = excluded.read_function,
         words_function = excluded.words_function, check_function = excluded.check_function,
         run_function = excluded.run_function, writers = excluded.writers
   WHERE (y.list, y.keys, y.most, y.fires_from, y.parse_function, y.read_function, y.words_function,
          y.check_function, y.run_function, y.writers)
         IS DISTINCT FROM (excluded.list, excluded.keys, excluded.most, excluded.fires_from, excluded.parse_function,
                           excluded.read_function, excluded.words_function, excluded.check_function,
                           excluded.run_function, excluded.writers);
$$;

ALTER FUNCTION public.register_automation_type(text, text, text[], text, text, text, text, text, text, integer, text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_automation_type(text, text, text[], text, text, text, text, text, text, integer, text[])
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.register_automation_type(text, text, text[], text, text, text, text, text, text, integer, text[]) IS
  'Adds or updates a type''s row: its name, its list, its keys and its functions. Called by the '
  'migration that adds the type, after its functions, so it runs on every boot and writes only a '
  'change. Granted to no API role (0360).';

-- -------------------------------------------------------------------------------------------------
-- 2. Settings, conditions and the verdict
-- -------------------------------------------------------------------------------------------------
-- A column with a constant default is added without rewriting the table. threshold's and alert's rows
-- keep their settings empty: their keys are the released columns.
ALTER TABLE public.automation_triggers ADD COLUMN IF NOT EXISTS settings jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE public.automation_actions ADD COLUMN IF NOT EXISTS settings jsonb DEFAULT '{}'::jsonb NOT NULL;

CREATE TABLE IF NOT EXISTS public.automation_conditions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    automation_id uuid NOT NULL,
    "position" integer NOT NULL,
    kind text NOT NULL,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT automation_conditions_pkey PRIMARY KEY (id),
    CONSTRAINT automation_conditions_automation_id_fkey FOREIGN KEY (automation_id)
        REFERENCES public.automations(id) ON DELETE CASCADE,
    CONSTRAINT automation_conditions_position_key UNIQUE (automation_id, "position"),
    CONSTRAINT automation_conditions_kind_format CHECK ((kind ~ '^[a-z][a-z_]{0,31}$'::text)),
    CONSTRAINT automation_conditions_position_valid CHECK (("position" >= 0)),
    CONSTRAINT automation_conditions_settings_object CHECK ((jsonb_typeof(settings) = 'object'::text))
);

ALTER TABLE public.automation_conditions OWNER TO postgres;
ALTER TABLE public.automation_conditions ENABLE ROW LEVEL SECURITY;

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'automation_triggers_settings_object' AND conrelid = 'public.automation_triggers'::regclass) THEN
    ALTER TABLE public.automation_triggers
      ADD CONSTRAINT automation_triggers_settings_object CHECK ((jsonb_typeof(settings) = 'object'::text));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'automation_actions_settings_object' AND conrelid = 'public.automation_actions'::regclass) THEN
    ALTER TABLE public.automation_actions
      ADD CONSTRAINT automation_actions_settings_object CHECK ((jsonb_typeof(settings) = 'object'::text));
  END IF;
END
$guard$;

COMMENT ON COLUMN public.automation_triggers.settings IS
  'The trigger type''s own keys, as the file writes them, checked by the type''s parse function. Empty '
  'for `threshold`, whose keys are the columns (0360).';
COMMENT ON COLUMN public.automation_actions.settings IS
  'The action type''s own keys, as the file writes them. Empty for `alert`, whose severity is a column (0360).';
COMMENT ON TABLE public.automation_conditions IS
  'Checks made when a trigger is due to fire: one row per condition, in the order of the automation''s '
  '`conditions` list. A pair whose conditions do not all pass waits, pending. Read by every signed-in '
  'role; written by apply_automations() only (0360).';
COMMENT ON COLUMN public.automation_conditions.settings IS
  'The condition type''s own keys, as the file writes them (0360).';

-- The verdict, and what it was judged against. A state row written before this release has neither
-- until its next read; a threshold row is given both here, once, so its hold goes on.
ALTER TABLE public.automation_trigger_states ADD COLUMN IF NOT EXISTS breached boolean;
ALTER TABLE public.automation_trigger_states ADD COLUMN IF NOT EXISTS judged jsonb;
ALTER TABLE public.automation_trigger_states ALTER COLUMN comparison DROP NOT NULL;
ALTER TABLE public.automation_trigger_states ALTER COLUMN threshold DROP NOT NULL;

UPDATE public.automation_trigger_states
   SET judged = jsonb_build_object('comparison', comparison, 'threshold', threshold),
       breached = CASE comparison WHEN 'above' THEN last_value > threshold ELSE last_value < threshold END
 WHERE judged IS NULL AND comparison IS NOT NULL AND threshold IS NOT NULL;

COMMENT ON COLUMN public.automation_trigger_states.breached IS
  'The verdict of the last read: whether the pair breached its trigger''s rule. The hold, the firing '
  'and the resolve are judged from it (0360).';
COMMENT ON COLUMN public.automation_trigger_states.judged IS
  'What the last read judged the pair against, as its type says it: a threshold''s comparison and '
  'threshold. A change of it starts the hold again (0360).';
COMMENT ON COLUMN public.automation_trigger_states.comparison IS
  'The comparison the last read judged against, above or below, for a type that has one; NULL for one '
  'that has not (0270, 0360).';
COMMENT ON COLUMN public.automation_trigger_states.threshold IS
  'The threshold the last read judged against, for a type that has one; NULL for one that has not (0270, 0360).';

-- Every role reads the types and the conditions, as every role reads every automation (0255). anon is
-- revoked by name, and no role writes either directly.
REVOKE ALL ON TABLE public.automation_types FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.automation_conditions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.automation_types TO authenticated, service_role;
GRANT SELECT ON TABLE public.automation_conditions TO authenticated, service_role;

SELECT public.replay_policy('public.automation_types', 'automation_types_select_authenticated', $ddl$
CREATE POLICY automation_types_select_authenticated ON public.automation_types FOR SELECT TO authenticated USING (true);
$ddl$);
SELECT public.replay_policy('public.automation_conditions', 'automation_conditions_select_authenticated', $ddl$
CREATE POLICY automation_conditions_select_authenticated ON public.automation_conditions FOR SELECT TO authenticated USING (true);
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 3. The `threshold` trigger
-- -------------------------------------------------------------------------------------------------
-- The keys only threshold has: `metric` a number in the catalogue, exactly one of `above` and
-- `below`, and `device` required. The core has checked the type, the keys it takes, `for` and each
-- device; p_context.devices is what it kept, each {id, path, position}, or null when `device` is left
-- out. A threshold on a derived metric is for a device that has it, unless the automation watches it
-- already (0336). One row per device kept.
CREATE OR REPLACE FUNCTION public.threshold_trigger_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_reasons   jsonb := '[]'::jsonb;
  v_rows      jsonb := '[]'::jsonb;
  v_val       jsonb;
  v_metric    text;
  v_metric_ok boolean;
  v_derived   boolean;
  v_cmp       text;
  v_num       numeric;
  v_threshold double precision;
  v_ok        boolean;
  v_dev       jsonb;
BEGIN
  -- metric: one in the catalogue, and a number
  v_val := p_item -> 'metric';
  IF v_val IS NULL OR jsonb_typeof(v_val) <> 'string' THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.metric',
      '`metric` is the catalogue name of the reading, such as Spindle/LOAD.');
  ELSE
    v_metric := v_val #>> '{}';
    -- A derived metric is accepted: every one is a Double, and the read takes its current value.
    SELECT m.datatype BETWEEN 1 AND 10, m.derivation IS NOT NULL INTO v_metric_ok, v_derived
      FROM public.metric_catalog m WHERE m.name = v_metric;
    IF v_metric_ok IS NULL THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
        '`%s` is not in the metric catalogue. Register it on the Metrics page first.', v_metric));
      v_metric := NULL;
    ELSIF NOT v_metric_ok THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
        '`%s` is not a number, so it has no threshold to compare with. Use a numeric metric.', v_metric));
      v_metric := NULL;
    END IF;
  END IF;

  -- above or below: exactly one, a number
  IF (p_item ? 'above') AND (p_item ? 'below') THEN
    v_reasons := v_reasons || public.automation_reason(p_path, 'Give `above` or `below`, not both.');
  ELSIF NOT (p_item ? 'above') AND NOT (p_item ? 'below') THEN
    v_reasons := v_reasons || public.automation_reason(p_path, 'A threshold trigger needs `above` or `below`.');
  ELSE
    v_cmp := CASE WHEN p_item ? 'above' THEN 'above' ELSE 'below' END;
    v_val := p_item -> v_cmp;
    v_ok := false;
    IF jsonb_typeof(v_val) = 'number' THEN
      v_num := (v_val #>> '{}')::numeric;
      IF abs(v_num) <= 1.7976931348623157e308::numeric THEN
        BEGIN
          v_threshold := v_num::double precision;
          v_ok := true;
        EXCEPTION WHEN numeric_value_out_of_range THEN
          v_ok := false;
        END;
      END IF;
    END IF;
    IF NOT v_ok THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.' || v_cmp,
        format('`%s` is a number, with no unit: the value is in the metric''s catalogue unit.', v_cmp));
    END IF;
  END IF;

  -- device: required, and each one has a derived metric it is given
  IF jsonb_typeof(p_context -> 'devices') IS DISTINCT FROM 'array' THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.device',
      '`device` is the id of the device to watch, or a list of ids. Copy them from the Devices page.');
  ELSE
    FOR v_dev IN SELECT d FROM jsonb_array_elements(p_context -> 'devices') d LOOP
      IF v_metric IS NOT NULL AND v_derived
         AND NOT EXISTS (SELECT 1 FROM public.device_derived_metrics(ARRAY[(v_dev ->> 'id')::uuid]) x WHERE x.metric_name = v_metric)
         AND NOT EXISTS (SELECT 1 FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id
                          WHERE a.key = p_context ->> 'automation' AND NOT t.is_archived
                            AND t.entity_id = (v_dev ->> 'id')::uuid AND t.metric_name = v_metric) THEN
        v_reasons := v_reasons || public.automation_reason(
          v_dev ->> 'path', public.device_lacks_derived_metric_words((v_dev ->> 'id')::uuid, v_metric));
      ELSE
        v_rows := v_rows || jsonb_build_object(
          'device_position', v_dev -> 'position', 'entity_id', v_dev -> 'id', 'metric_name', v_metric,
          'comparison', v_cmp, 'threshold', to_jsonb(v_threshold));
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('reasons', v_reasons,
                            'rows', CASE WHEN jsonb_array_length(v_reasons) = 0 THEN v_rows ELSE '[]'::jsonb END);
END
$$;

ALTER FUNCTION public.threshold_trigger_parse(jsonb, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.threshold_trigger_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.threshold_trigger_parse(jsonb, text, jsonb) IS
  'The `threshold` trigger''s own keys, after the core''s: a numeric catalogue metric, `above` or `below`, '
  'and a device each row is for, which has a derived metric unless the automation watches it already. '
  '{reasons, rows}, one row per device. Called by automations_parse() (0256, 0336, 0360).';

-- One remote query for each metric, as 0270, 0283 and 0351 read it: a measured metric watched on
-- c_whole devices or more is read whole, by its name, and joined to its pairs here; one on fewer
-- carries their ids; a derived metric takes its current value from derived_current(), in chunks.
-- The newest value is compared whenever it arrived. NULL and NaN are no reading. A threshold reads
-- the latest value known at p_at, which is the value at the instant of a run; a read of a past
-- instant is a change to this function alone.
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
  v_metric record;
  v_part text[];
BEGIN
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'threshold_trigger_read: p_at is the instant to judge at' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Each metric's pairs are taken apart once, with their device's wire id, and each arm reads its own.
  FOR v_metric IN
    SELECT t.metric_name AS name, coalesce(bool_or(m.derivation IS NOT NULL), false) AS derived,
           array_agg(DISTINCT d.sparkplug_id) AS assets,
           jsonb_agg(jsonb_build_object('id', t.id, 'entity_id', t.entity_id, 'comparison', t.comparison,
                                        'threshold', t.threshold, 'sparkplug_id', d.sparkplug_id)) AS pairs
      FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, comparison text, threshold double precision)
      JOIN public.devices d ON d.id = t.entity_id
      LEFT JOIN public.metric_catalog m ON m.name = t.metric_name
     WHERE d.sparkplug_id IS NOT NULL
     GROUP BY t.metric_name
     ORDER BY t.metric_name
  LOOP
    IF v_metric.derived THEN
      FOR v_at IN 1..cardinality(v_metric.assets) BY c_chunk LOOP
        v_part := v_metric.assets[v_at : v_at + c_chunk - 1];
        RETURN QUERY
        SELECT t.id, t.entity_id, v_metric.name, c.value, c.observed_at,
               CASE t.comparison WHEN 'above' THEN c.value > t.threshold ELSE c.value < t.threshold END,
               jsonb_build_object('comparison', t.comparison, 'threshold', t.threshold)
          FROM jsonb_to_recordset(v_metric.pairs) AS t(id uuid, entity_id uuid, comparison text, threshold double precision, sparkplug_id text)
          JOIN public.derived_current(v_part, ARRAY[v_metric.name]) c
            ON c.asset_id = t.sparkplug_id AND c.metric_name = v_metric.name
         WHERE t.sparkplug_id = ANY (v_part)
           AND c.value IS NOT NULL AND c.value <> 'NaN'::double precision;
      END LOOP;
    ELSIF cardinality(v_metric.assets) < c_whole THEN
      RETURN QUERY
      SELECT t.id, t.entity_id, v_metric.name, l.val_double, l."time",
             CASE t.comparison WHEN 'above' THEN l.val_double > t.threshold ELSE l.val_double < t.threshold END,
             jsonb_build_object('comparison', t.comparison, 'threshold', t.threshold)
        FROM jsonb_to_recordset(v_metric.pairs) AS t(id uuid, entity_id uuid, comparison text, threshold double precision, sparkplug_id text)
        JOIN timescale.telemetry_latest l ON l.asset_id = t.sparkplug_id AND l.metric_name = v_metric.name
       WHERE l.asset_id = ANY (v_metric.assets) AND l.metric_name = v_metric.name
         AND l.val_double IS NOT NULL AND l.val_double <> 'NaN'::double precision;
    ELSE
      RETURN QUERY
      WITH l AS MATERIALIZED (
        SELECT x.asset_id, x.val_double, x."time"
          FROM timescale.telemetry_latest x
         WHERE x.metric_name = v_metric.name
           AND x.val_double IS NOT NULL AND x.val_double <> 'NaN'::double precision
      )
      SELECT t.id, t.entity_id, v_metric.name, l.val_double, l."time",
             CASE t.comparison WHEN 'above' THEN l.val_double > t.threshold ELSE l.val_double < t.threshold END,
             jsonb_build_object('comparison', t.comparison, 'threshold', t.threshold)
        FROM jsonb_to_recordset(v_metric.pairs) AS t(id uuid, entity_id uuid, comparison text, threshold double precision, sparkplug_id text)
        JOIN l ON l.asset_id = t.sparkplug_id;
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
  'devices or more, by their ids below. A derived metric''s current value from derived_current(). A '
  'pair with no value has no row. Raises when the historian cannot be read (0270, 0283, 0351, 0360).';

-- "Spindle/BEARING_TEMPERATURE is 82.5 °C, above 80 °C", through 0292's words for a value and a
-- threshold; the alert's values are the reading and the threshold, unrounded and with no unit. One call
-- for the pairs of a run: a function with a pinned path is not inlined, and costs a call each.
CREATE OR REPLACE FUNCTION public.threshold_trigger_words(p_pairs jsonb)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, words text, "values" jsonb)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT x.trigger_id, x.entity_id, x.metric_name,
         format('%s is %s, %s %s', x.metric_name, public.automation_value_words(x.metric_name, x.value),
                x.judged ->> 'comparison',
                public.automation_threshold_words(x.metric_name, (x.judged ->> 'threshold')::double precision)),
         jsonb_build_object('value', x.value, 'threshold', (x.judged ->> 'threshold')::double precision)
    FROM jsonb_to_recordset(p_pairs) AS x(trigger_id uuid, entity_id uuid, metric_name text, value double precision, judged jsonb);
$$;

ALTER FUNCTION public.threshold_trigger_words(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.threshold_trigger_words(jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.threshold_trigger_words(jsonb) IS
  'Breaching threshold pairs in words, one row each: "Spindle/LOAD is 82.5 °C, above 80 °C", and the '
  'reading and the threshold as numbers, the alert''s values (0271, 0283, 0292, 0360).';

-- -------------------------------------------------------------------------------------------------
-- 4. The `alert` action
-- -------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.alert_action_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE WHEN coalesce(jsonb_typeof(p_item -> 'severity') = 'string'
                            AND (p_item ->> 'severity') = ANY (ARRAY['critical', 'warning', 'info']), false)
              THEN jsonb_build_object('reasons', '[]'::jsonb,
                                      'rows', jsonb_build_array(jsonb_build_object('severity', p_item ->> 'severity')))
              ELSE jsonb_build_object('reasons', jsonb_build_array(public.automation_reason(p_path || '.severity',
                                        '`severity` is critical, warning or info.')),
                                      'rows', '[]'::jsonb)
         END;
$$;

ALTER FUNCTION public.alert_action_parse(jsonb, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.alert_action_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.alert_action_parse(jsonb, text, jsonb) IS
  'The `alert` action''s own key: a severity of critical, warning or info, the vocabulary '
  'platform_alerts.severity holds. {reasons, rows}. Called by automations_parse() (0256, 0360).';

-- One occurrence row for each pair that fired, as grafana-alert-webhook writes one, so acknowledging,
-- suppressing and sending it work as for any other. The alert is the record of a firing: the
-- evaluator reads platform_alerts to know what fires, and resolves it by its fingerprint.
CREATE OR REPLACE FUNCTION public.alert_action_run(p_fired jsonb, p_at timestamp with time zone) RETURNS void
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  INSERT INTO public.platform_alerts (fingerprint, entity_type, entity_id, sparkplug_id, alert_name, severity, status,
                                      summary, starts_at, rule_uid, labels, "values", last_confirmed_at)
  SELECT public.automation_alert_fingerprint(f.trigger_id, f.entity_id, f.metric_name),
         'device', f.entity_id, f.sparkplug_id, f.alias, f.severity, 'firing', f.summary, p_at, NULL,
         jsonb_build_object('severity', f.severity, 'entity_type', 'device', 'metric', f.metric_name,
                            'automation', f.automation_key, 'trigger_id', f.trigger_id::text),
         f."values", p_at
    FROM jsonb_to_recordset(p_fired) AS f(trigger_id uuid, entity_id uuid, metric_name text, sparkplug_id text,
                                          alias text, severity text, summary text, automation_key text, "values" jsonb);
$$;

ALTER FUNCTION public.alert_action_run(jsonb, timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.alert_action_run(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.alert_action_run(jsonb, timestamp with time zone) IS
  'The `alert` action: one firing platform_alerts row for each pair that fired, under '
  'automation_alert_fingerprint(), with the alias as its name, the action''s severity, the device as '
  'its subject, the summary and values the trigger''s words give, and no rule_uid (0271, 0360).';

-- -------------------------------------------------------------------------------------------------
-- 5. The two types, registered
-- -------------------------------------------------------------------------------------------------
SELECT public.register_automation_type('threshold', 'triggers',
  p_keys => ARRAY['trigger', 'device', 'metric', 'above', 'below', 'for'],
  p_parse => 'threshold_trigger_parse', p_read => 'threshold_trigger_read', p_words => 'threshold_trigger_words',
  p_fires_from => 'read');
SELECT public.register_automation_type('alert', 'actions',
  p_keys => ARRAY['action', 'severity'],
  p_parse => 'alert_action_parse', p_run => 'alert_action_run',
  p_most => 1);

-- -------------------------------------------------------------------------------------------------
-- 6. Checking a document
-- -------------------------------------------------------------------------------------------------
-- "a, b and c", for a reason that lists names.
CREATE OR REPLACE FUNCTION public.automation_and_list(p_items text[]) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE WHEN cardinality(p_items) <= 1 THEN coalesce(p_items[1], '')
              ELSE array_to_string(p_items[1 : cardinality(p_items) - 1], ', ') || ' and ' || p_items[cardinality(p_items)] END;
$$;

ALTER FUNCTION public.automation_and_list(text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_and_list(text[]) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_and_list(text[]) IS
  'Names joined for a sentence: "a", "a and b", "a, b and c" (0360).';

-- Reads the catalogue, the devices and the types, and writes nothing. A file is bounded: 500
-- automations, 100 triggers each, 500 devices a trigger and 10,000 devices in all. For each automation,
-- in order: {index, key, reasons, canon, kinds}. `canon` is the automation as it would be stored, with
-- every value typed and every default made explicit, and null when there is any reason to refuse it.
-- `kinds` is each item's type and the path of its type key. Every reason is collected, so a person
-- fixes a file in one pass.
--
-- The core checks an automation's own keys, each list, each item's type and the keys that type takes,
-- and the two keys every type means alike: `device` (one id or a list, each a device that is there and
-- not archived) and a trigger's `for` (its hold). Then the type's parse function checks its own keys
-- and makes its rows. A list with one type checks an item whose type is missing or unknown as that
-- type's too, so the rest of a file is checked in the same pass.
CREATE OR REPLACE FUNCTION public.automations_parse(p_doc jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_id      CONSTANT text := '^[a-z0-9][a-z0-9_-]{0,63}$';
  c_uuid    CONSTANT text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_for     CONSTANT text := '^(0|[1-9][0-9]{0,2})[smh]$';
  c_max_automations CONSTANT integer := 500;
  c_max_triggers    CONSTANT integer := 100;
  c_max_conditions  CONSTANT integer := 100;
  c_max_actions     CONSTANT integer := 10;
  c_max_devices     CONSTANT integer := 500;
  c_max_rows        CONSTANT integer := 10000;
  v_out      jsonb := '[]'::jsonb;
  v_seen     jsonb := '{}'::jsonb;
  v_auto     jsonb;
  v_apath    text;
  v_reasons  jsonb;
  v_rows     jsonb;
  v_conds    jsonb;
  v_actions  jsonb;
  v_kinds    jsonb;
  v_key      text;
  v_id       text;
  v_alias    text;
  v_desc     text := '';
  v_enabled  boolean := true;
  v_listname text;
  v_tell     text;
  v_list     jsonb;
  v_lpath    text;
  v_names    text[];
  v_item     jsonb;
  v_ipath    text;
  v_type     public.automation_types;
  v_known    boolean;
  v_article  text;
  v_dpath    text;
  v_devs     jsonb;
  v_dev      jsonb;
  v_dev_id   text;
  v_dev_ids  text[];
  v_devices  jsonb;
  v_visited  bigint;
  v_val      jsonb;
  v_hold     integer;
  v_for      text;
  v_ok       boolean;
  v_made     jsonb;
  v_row      jsonb;
BEGIN
  IF jsonb_typeof(p_doc) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_array(jsonb_build_object('index', NULL, 'key', NULL, 'reasons', jsonb_build_array(
      public.automation_reason('$', 'A file holds a list of automations. Start each one with `- id:`.')), 'canon', NULL));
  END IF;
  IF jsonb_array_length(p_doc) > c_max_automations THEN
    RETURN jsonb_build_array(jsonb_build_object('index', NULL, 'key', NULL, 'reasons', jsonb_build_array(
      public.automation_reason('$', format('A file holds at most %s automations. Split it.', c_max_automations))),
      'canon', NULL));
  END IF;

  -- Every device of every trigger is a row to check, so the whole file is bounded before any is looked up.
  SELECT coalesce(sum(CASE jsonb_typeof(t -> 'device')
                        WHEN 'string' THEN 1
                        WHEN 'array' THEN CASE WHEN jsonb_array_length(t -> 'device') BETWEEN 1 AND c_max_devices
                                               THEN jsonb_array_length(t -> 'device') ELSE 0 END
                        ELSE 0 END), 0)
    INTO v_visited
    FROM jsonb_array_elements(p_doc) a,
         jsonb_array_elements(CASE WHEN jsonb_typeof(a -> 'triggers') IS DISTINCT FROM 'array' THEN '[]'::jsonb
                                   WHEN jsonb_array_length(a -> 'triggers') > c_max_triggers THEN '[]'::jsonb
                                   ELSE a -> 'triggers' END) t
   WHERE jsonb_typeof(t) = 'object';
  IF v_visited > c_max_rows THEN
    RETURN jsonb_build_array(jsonb_build_object('index', NULL, 'key', NULL, 'reasons', jsonb_build_array(
      public.automation_reason('$', format('A file holds at most %s devices across its triggers. Split it.', c_max_rows))),
      'canon', NULL));
  END IF;

  FOR i IN 0 .. jsonb_array_length(p_doc) - 1 LOOP
    v_auto := p_doc -> i;
    v_apath := format('$[%s]', i);
    v_reasons := '[]'::jsonb;
    v_rows := '[]'::jsonb;
    v_conds := '[]'::jsonb;
    v_actions := '[]'::jsonb;
    v_kinds := '[]'::jsonb;
    v_id := NULL;
    v_alias := NULL;
    v_desc := '';
    v_enabled := true;

    IF jsonb_typeof(v_auto) IS DISTINCT FROM 'object' THEN
      v_out := v_out || jsonb_build_object('index', i, 'key', NULL, 'canon', NULL, 'kinds', '[]'::jsonb, 'reasons', jsonb_build_array(
        public.automation_reason(v_apath, 'An automation is a set of keys: id, alias, triggers and actions at least.')));
      CONTINUE;
    END IF;

    -- A key nothing here means is refused, never ignored.
    FOR v_key IN SELECT jsonb_object_keys(v_auto) LOOP
      IF NOT v_key = ANY (ARRAY['id', 'alias', 'description', 'enabled', 'triggers', 'conditions', 'actions']) THEN
        v_reasons := v_reasons || public.automation_reason(public.automation_path(v_apath, v_key), format(
          '`%s` is not a key an automation takes. Remove it. The keys are id, alias, description, enabled, triggers, conditions and actions.', v_key));
      END IF;
    END LOOP;

    -- id
    v_val := v_auto -> 'id';
    IF v_val IS NULL OR jsonb_typeof(v_val) <> 'string' OR (v_val #>> '{}') !~ c_id THEN
      v_reasons := v_reasons || public.automation_reason(v_apath || '.id',
        '`id` is the automation''s fixed name: 1 to 64 lowercase letters, digits, hyphens or underscores, starting with a letter or a digit.');
    ELSE
      v_id := v_val #>> '{}';
      IF v_seen ? v_id THEN
        v_reasons := v_reasons || public.automation_reason(v_apath || '.id', format(
          '`%s` is already the id of the automation at %s. Give each automation its own id.', v_id, v_seen ->> v_id));
      ELSE
        v_seen := v_seen || jsonb_build_object(v_id, v_apath);
      END IF;
    END IF;

    -- alias
    v_val := v_auto -> 'alias';
    IF v_val IS NULL OR jsonb_typeof(v_val) <> 'string'
       OR char_length(v_val #>> '{}') NOT BETWEEN 1 AND 120
       OR (v_val #>> '{}') !~ '^\S' OR (v_val #>> '{}') !~ '\S$' OR (v_val #>> '{}') ~ '[[:cntrl:]]' THEN
      v_reasons := v_reasons || public.automation_reason(v_apath || '.alias',
        '`alias` is the name the list shows: 1 to 120 characters, with no space or control character at either end.');
    ELSE
      v_alias := v_val #>> '{}';
    END IF;

    -- description
    IF v_auto ? 'description' THEN
      v_val := v_auto -> 'description';
      IF jsonb_typeof(v_val) <> 'string' OR char_length(v_val #>> '{}') > 1000 THEN
        v_reasons := v_reasons || public.automation_reason(v_apath || '.description',
          '`description` is text of at most 1,000 characters.');
      ELSE
        v_desc := v_val #>> '{}';
      END IF;
    END IF;

    -- enabled
    IF v_auto ? 'enabled' THEN
      v_val := v_auto -> 'enabled';
      IF jsonb_typeof(v_val) <> 'boolean' THEN
        v_reasons := v_reasons || public.automation_reason(v_apath || '.enabled', '`enabled` is true or false.');
      ELSE
        v_enabled := (v_val #>> '{}')::boolean;
      END IF;
    END IF;

    -- The three lists, in the order a file reads them: what must also hold, what starts it, what it does.
    FOREACH v_listname IN ARRAY ARRAY['conditions', 'triggers', 'actions'] LOOP
      v_tell := rtrim(v_listname, 's');
      v_lpath := v_apath || '.' || v_listname;
      v_list := v_auto -> v_listname;
      v_names := ARRAY(SELECT '`' || y.name || '`' FROM public.automation_types y WHERE y.list = v_listname ORDER BY y.name);

      IF v_listname = 'conditions' THEN
        -- Optional. With no condition type, only an absent or empty list is accepted.
        IF v_list IS NULL THEN
          CONTINUE;
        ELSIF cardinality(v_names) = 0
              AND (CASE WHEN jsonb_typeof(v_list) = 'array' THEN jsonb_array_length(v_list) > 0 ELSE true END) THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath,
            'This release has no condition types. Remove `conditions`, or leave it empty.');
          CONTINUE;
        ELSIF jsonb_typeof(v_list) <> 'array' THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath, format(
            '`conditions` is a list of the checks made when a trigger is due to fire. This release has %s.',
            public.automation_and_list(v_names)));
          CONTINUE;
        ELSIF jsonb_array_length(v_list) > c_max_conditions THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath,
            format('An automation takes at most %s conditions.', c_max_conditions));
          CONTINUE;
        END IF;
      ELSIF v_listname = 'triggers' THEN
        IF v_list IS NULL OR jsonb_typeof(v_list) <> 'array' THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath,
            '`triggers` is the list of what starts the automation. Give a list, with at least one trigger unless `enabled` is false.');
          CONTINUE;
        ELSIF jsonb_array_length(v_list) > c_max_triggers THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath,
            format('An automation takes at most %s triggers.', c_max_triggers));
          CONTINUE;
        ELSIF jsonb_array_length(v_list) = 0 AND v_enabled THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath,
            'An enabled automation needs a trigger. Add one, or set `enabled: false`.');
        END IF;
      ELSE
        IF v_list IS NULL OR jsonb_typeof(v_list) <> 'array' THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath, format(
            '`actions` is what the automation does: a list of actions. This release has %s.', public.automation_and_list(v_names)));
          CONTINUE;
        ELSIF jsonb_array_length(v_list) = 0 THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath, format(
            'An automation takes at least one action. This release has %s.', public.automation_and_list(v_names)));
          CONTINUE;
        ELSIF jsonb_array_length(v_list) > c_max_actions THEN
          v_reasons := v_reasons || public.automation_reason(v_lpath,
            format('An automation takes at most %s actions.', c_max_actions));
          CONTINUE;
        END IF;
      END IF;

      FOR j IN 0 .. jsonb_array_length(v_list) - 1 LOOP
        v_item := v_list -> j;
        v_ipath := format('%s[%s]', v_lpath, j);
        v_type := NULL;
        v_known := false;
        IF cardinality(v_names) = 1 THEN
          SELECT * INTO v_type FROM public.automation_types y WHERE y.list = v_listname;
        END IF;

        IF jsonb_typeof(v_item) <> 'object' THEN
          v_reasons := v_reasons || public.automation_reason(v_ipath, CASE
            WHEN v_type.name IS NOT NULL THEN format('A %s is a set of keys: %s.', v_tell, public.automation_and_list(v_type.keys))
            ELSE format('A %s is a set of keys, `%s:` first.', v_tell, v_tell) END);
          CONTINUE;
        END IF;

        -- The type
        v_val := v_item -> v_tell;
        IF jsonb_typeof(v_val) = 'string' THEN
          SELECT y.name IS NOT NULL INTO v_known FROM public.automation_types y
           WHERE y.name = v_val #>> '{}' AND y.list = v_listname;
          v_known := coalesce(v_known, false);
          IF v_known THEN
            SELECT * INTO v_type FROM public.automation_types y WHERE y.name = v_val #>> '{}';
          END IF;
        END IF;
        IF NOT v_known THEN
          v_reasons := v_reasons || public.automation_reason(v_ipath || '.' || v_tell, format(
            '`%s` names the type. This release has %s.', v_tell, public.automation_and_list(v_names)));
          IF v_type.name IS NULL THEN
            CONTINUE;
          END IF;
        ELSE
          v_kinds := v_kinds || jsonb_build_object('path', v_ipath || '.' || v_tell, 'kind', v_type.name);
        END IF;

        -- The keys the type takes
        v_article := CASE WHEN v_type.name ~ '^[aeiou]' THEN 'an' ELSE 'a' END;
        FOR v_key IN SELECT jsonb_object_keys(v_item) LOOP
          IF NOT v_key = ANY (v_type.keys) THEN
            v_reasons := v_reasons || public.automation_reason(public.automation_path(v_ipath, v_key), format(
              '`%s` is not a key %s %s %s takes. Remove it. The keys are %s.', v_key, v_article, v_type.name, v_tell,
              public.automation_and_list(v_type.keys)));
          END IF;
        END LOOP;

        -- for: how long a trigger's breach must hold, 30s, 5m or 1h
        v_hold := 0;
        IF v_listname = 'triggers' AND 'for' = ANY (v_type.keys) AND v_item ? 'for' THEN
          v_val := v_item -> 'for';
          IF jsonb_typeof(v_val) <> 'string' OR (v_val #>> '{}') !~ c_for THEN
            v_reasons := v_reasons || public.automation_reason(v_ipath || '.for',
              '`for` is how long it must hold before it fires: a whole number and s, m or h, such as 30s, 5m or 1h, up to 999 of one unit.');
            v_hold := NULL;
          ELSE
            v_for := v_val #>> '{}';
            v_hold := substring(v_for FROM '^[0-9]+')::integer
                      * CASE right(v_for, 1) WHEN 's' THEN 1 WHEN 'm' THEN 60 ELSE 3600 END;
          END IF;
        END IF;

        -- device: one id or a list, each a device that exists and is not archived. Null when left out.
        v_devices := NULL;
        IF 'device' = ANY (v_type.keys) AND v_item ? 'device' THEN
          v_devices := '[]'::jsonb;
          v_devs := NULL;
          v_val := v_item -> 'device';
          v_dpath := v_ipath || '.device';
          IF jsonb_typeof(v_val) = 'string' THEN
            v_devs := jsonb_build_array(v_val);
          ELSIF jsonb_typeof(v_val) = 'array' AND jsonb_array_length(v_val) BETWEEN 1 AND c_max_devices THEN
            v_devs := v_val;
          ELSE
            v_reasons := v_reasons || public.automation_reason(v_dpath, format(
              '`device` is a device id, or a list of 1 to %s of them.', c_max_devices));
          END IF;
          IF v_devs IS NOT NULL THEN
            v_dev_ids := ARRAY[]::text[];
            FOR k IN 0 .. jsonb_array_length(v_devs) - 1 LOOP
              v_dev := v_devs -> k;
              IF jsonb_typeof(v_val) = 'array' THEN v_dpath := format('%s.device[%s]', v_ipath, k); END IF;
              v_dev_id := NULL;
              IF jsonb_typeof(v_dev) <> 'string' OR (v_dev #>> '{}') !~ c_uuid THEN
                v_reasons := v_reasons || public.automation_reason(v_dpath,
                  'A device is named by its id: a lowercase uuid, as the Devices page shows it.');
              ELSIF (v_dev #>> '{}') = ANY (v_dev_ids) THEN
                v_reasons := v_reasons || public.automation_reason(v_dpath, 'This device is listed twice.');
              ELSE
                v_dev_id := v_dev #>> '{}';
                v_dev_ids := v_dev_ids || v_dev_id;
                v_ok := NULL;
                SELECT NOT coalesce(d.is_archived, false) INTO v_ok FROM public.devices d WHERE d.id = v_dev_id::uuid;
                IF v_ok IS NULL THEN
                  v_reasons := v_reasons || public.automation_reason(v_dpath, format(
                    'No device has the id %s. Copy an id from the Devices page.', v_dev_id));
                ELSIF NOT v_ok THEN
                  v_reasons := v_reasons || public.automation_reason(v_dpath, format(
                    'Device %s is archived. Restore it, or name another device.', v_dev_id));
                ELSE
                  v_devices := v_devices || jsonb_build_object('id', v_dev_id, 'path', v_dpath, 'position', k);
                END IF;
              END IF;
            END LOOP;
          END IF;
        END IF;

        -- The type's own keys, and its rows.
        EXECUTE format('SELECT public.%I($1, $2, $3)', v_type.parse_function) INTO v_made
          USING v_item, v_ipath, jsonb_build_object('automation', v_id, 'devices', v_devices, 'hold', v_hold);
        v_reasons := v_reasons || coalesce(v_made -> 'reasons', '[]'::jsonb);
        CONTINUE WHEN NOT v_known OR v_hold IS NULL;
        FOR v_row IN SELECT r FROM jsonb_array_elements(coalesce(v_made -> 'rows', '[]'::jsonb)) r LOOP
          IF v_listname = 'triggers' THEN
            v_rows := v_rows || jsonb_build_object(
              'position', j, 'device_position', coalesce(v_row -> 'device_position', '0'::jsonb), 'kind', v_type.name,
              'entity_id', v_row -> 'entity_id', 'metric_name', v_row -> 'metric_name',
              'comparison', v_row -> 'comparison', 'threshold', v_row -> 'threshold', 'hold_seconds', v_hold,
              'settings', coalesce(v_row -> 'settings', '{}'::jsonb));
          ELSIF v_listname = 'conditions' THEN
            v_conds := v_conds || jsonb_build_object('position', j, 'kind', v_type.name,
              'settings', coalesce(v_row -> 'settings', '{}'::jsonb));
          ELSE
            v_actions := v_actions || jsonb_build_object('position', j, 'kind', v_type.name, 'severity', v_row -> 'severity',
              'settings', coalesce(v_row -> 'settings', '{}'::jsonb));
          END IF;
        END LOOP;
      END LOOP;

      -- How many of a type one automation may hold.
      SELECT v_reasons || coalesce(jsonb_agg(public.automation_reason(v_lpath, format('An automation takes at most %s `%s` %s.',
               CASE y.most WHEN 1 THEN 'one' ELSE y.most::text END, y.name, CASE y.most WHEN 1 THEN v_tell ELSE v_listname END))
               ORDER BY y.name), '[]'::jsonb)
        INTO v_reasons
        FROM public.automation_types y
       WHERE y.list = v_listname AND y.most IS NOT NULL
         AND (SELECT count(*) FROM jsonb_array_elements(v_kinds) k
               WHERE k ->> 'kind' = y.name AND starts_with(k ->> 'path', v_lpath || '[')) > y.most;
    END LOOP;

    v_out := v_out || jsonb_build_object(
      'index', i, 'key', v_id, 'reasons', v_reasons, 'kinds', v_kinds,
      'canon', CASE WHEN jsonb_array_length(v_reasons) = 0 THEN
                 jsonb_build_object('key', v_id, 'alias', v_alias, 'description', v_desc, 'enabled', v_enabled,
                                    'rows', v_rows, 'conditions', v_conds, 'actions', v_actions)
               END);
  END LOOP;
  RETURN v_out;
END
$$;

ALTER FUNCTION public.automations_parse(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automations_parse(jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automations_parse(jsonb) IS
  'Checks a document of automations and writes nothing: for each, {index, key, reasons, canon, kinds}. '
  'canon is the automation as it would be stored, typed and with its defaults explicit, and null when '
  'there is any reason to refuse it. Every reason is collected, each with a JSON path. Checks an '
  'automation''s keys, its lists, each item''s type and the keys the type takes, `device` and a '
  'trigger''s `for`, and calls each type''s parse function by name for the rest. Called by '
  'apply_automations() (0256, 0336, 0360).';

-- -------------------------------------------------------------------------------------------------
-- 7. An automation in the document's shape
-- -------------------------------------------------------------------------------------------------
-- One renderer for the rows and for a checked document, so "unchanged" compares two renderings of one
-- shape. Trigger rows group back into the trigger a person wrote: the same position, kind, metric,
-- comparison, threshold, hold and settings. One device is written as an id, several as a list, and a
-- trigger with none, which watches every device its type reads, writes no `device`. A hold of 0 is
-- the default and is left out. A type's settings are written beside its type key. `conditions` is
-- written only when it holds something, so a file without one renders as it did.
CREATE OR REPLACE FUNCTION public.automation_document(p_canon jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'id', p_canon ->> 'key',
    'alias', p_canon ->> 'alias',
    'description', p_canon ->> 'description',
    'enabled', (p_canon ->> 'enabled')::boolean,
    'triggers', coalesce((
      SELECT jsonb_agg(g.trigger ORDER BY g.pos, g.first_device)
        FROM (SELECT r.pos,
                     min(r.device_pos) AS first_device,
                     jsonb_build_object('trigger', r.kind)
                     || CASE WHEN count(r.entity_id) = 0 THEN '{}'::jsonb
                             WHEN count(*) = 1 THEN jsonb_build_object('device', min(r.entity_id))
                             ELSE jsonb_build_object('device', jsonb_agg(to_jsonb(r.entity_id) ORDER BY r.device_pos, r.entity_id)) END
                     || CASE WHEN r.metric_name IS NOT NULL THEN jsonb_build_object('metric', r.metric_name) ELSE '{}'::jsonb END
                     || CASE WHEN r.comparison IS NOT NULL
                             THEN jsonb_build_object(r.comparison, to_jsonb(r.threshold)) ELSE '{}'::jsonb END
                     || CASE WHEN r.hold_seconds > 0
                             THEN jsonb_build_object('for', public.automation_duration_text(r.hold_seconds)) ELSE '{}'::jsonb END
                     || r.settings AS trigger
                FROM (SELECT (x ->> 'position')::integer AS pos,
                             (x ->> 'device_position')::integer AS device_pos,
                             x ->> 'kind' AS kind,
                             x ->> 'entity_id' AS entity_id,
                             x ->> 'metric_name' AS metric_name,
                             x ->> 'comparison' AS comparison,
                             (x ->> 'threshold')::double precision AS threshold,
                             coalesce((x ->> 'hold_seconds')::integer, 0) AS hold_seconds,
                             CASE WHEN jsonb_typeof(x -> 'settings') = 'object' THEN x -> 'settings' ELSE '{}'::jsonb END AS settings
                        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_canon -> 'rows') = 'array'
                                                       THEN p_canon -> 'rows' ELSE '[]'::jsonb END) x) r
               GROUP BY r.pos, r.kind, r.metric_name, r.comparison, r.threshold, r.hold_seconds, r.settings) g), '[]'::jsonb),
    'actions', coalesce((
      SELECT jsonb_agg(jsonb_build_object('action', a ->> 'kind')
                       || CASE WHEN a ->> 'severity' IS NOT NULL THEN jsonb_build_object('severity', a ->> 'severity') ELSE '{}'::jsonb END
                       || CASE WHEN jsonb_typeof(a -> 'settings') = 'object' THEN a -> 'settings' ELSE '{}'::jsonb END
                       ORDER BY (a ->> 'position')::integer)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_canon -> 'actions') = 'array'
                                       THEN p_canon -> 'actions' ELSE '[]'::jsonb END) a), '[]'::jsonb))
  || coalesce((
      SELECT jsonb_build_object('conditions', jsonb_agg(jsonb_build_object('condition', c ->> 'kind')
                                                        || CASE WHEN jsonb_typeof(c -> 'settings') = 'object' THEN c -> 'settings' ELSE '{}'::jsonb END
                                                        ORDER BY (c ->> 'position')::integer))
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_canon -> 'conditions') = 'array'
                                       THEN p_canon -> 'conditions' ELSE '[]'::jsonb END) c
      HAVING count(*) > 0), '{}'::jsonb);
$$;

ALTER FUNCTION public.automation_document(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_document(jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.automation_document(jsonb) TO authenticated;

COMMENT ON FUNCTION public.automation_document(jsonb) IS
  'An automation in the document''s shape, from its canon {key, alias, description, enabled, rows, '
  'conditions, actions}: trigger rows grouped back into the triggers a person wrote, each type''s settings '
  'beside its type key, and `conditions` only when there is one. Used for the stored rows and a checked '
  'document alike, so "unchanged" compares two renderings of one shape. Granted to authenticated for '
  'automations_document(), which runs as its caller (0256, 0360).';

-- 0256's six arguments, kept for any caller, rendered by the one renderer.
CREATE OR REPLACE FUNCTION public.automation_document_of(p_key text, p_alias text, p_description text,
                                                         p_enabled boolean, p_rows jsonb, p_actions jsonb)
RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT public.automation_document(jsonb_build_object(
    'key', p_key, 'alias', p_alias, 'description', p_description, 'enabled', p_enabled,
    'rows', p_rows, 'actions', p_actions));
$$;

ALTER FUNCTION public.automation_document_of(text, text, text, boolean, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_document_of(text, text, text, boolean, jsonb, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.automation_document_of(text, text, text, boolean, jsonb, jsonb) TO authenticated;

COMMENT ON FUNCTION public.automation_document_of(text, text, text, boolean, jsonb, jsonb) IS
  'An automation in the document''s shape from its parts, through automation_document(), with no '
  'conditions. Kept with 0256''s arguments; the core calls automation_document() (0256, 0360).';

-- The stored automation, in the document's shape. Archived trigger rows are left out: they name a
-- device that is archived, and come back with it.
CREATE OR REPLACE FUNCTION public.automation_stored_document(p_automation_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT public.automation_document(jsonb_build_object(
    'key', a.key, 'alias', a.alias, 'description', a.description, 'enabled', a.enabled,
    'rows', (SELECT jsonb_agg(jsonb_build_object(
                      'position', t.position, 'device_position', t.device_position, 'kind', t.kind,
                      'entity_id', t.entity_id, 'metric_name', t.metric_name, 'comparison', t.comparison,
                      'threshold', t.threshold, 'hold_seconds', t.hold_seconds, 'settings', t.settings)
                    ORDER BY t.position, t.device_position, t.id)
               FROM public.automation_triggers t
              WHERE t.automation_id = a.id AND NOT t.is_archived),
    'conditions', (SELECT jsonb_agg(jsonb_build_object('position', c.position, 'kind', c.kind, 'settings', c.settings)
                                    ORDER BY c.position)
                     FROM public.automation_conditions c
                    WHERE c.automation_id = a.id),
    'actions', (SELECT jsonb_agg(jsonb_build_object('position', x.position, 'kind', x.kind, 'severity', x.severity,
                                                    'settings', x.settings)
                                 ORDER BY x.position)
                  FROM public.automation_actions x
                 WHERE x.automation_id = a.id)))
    FROM public.automations a
   WHERE a.id = p_automation_id;
$$;

ALTER FUNCTION public.automation_stored_document(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_stored_document(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.automation_stored_document(uuid) TO authenticated;

COMMENT ON FUNCTION public.automation_stored_document(uuid) IS
  'The stored automation in the document''s shape, with each type''s settings and its conditions, '
  'without the trigger rows archived with their device. SECURITY INVOKER: the tables'' own policies '
  'decide what the caller sees (0256, 0360).';

-- -------------------------------------------------------------------------------------------------
-- 8. Applying a document
-- -------------------------------------------------------------------------------------------------
-- 0256's, with four changes. The rows carry each type's settings, and conditions are written as the
-- actions are. A kept trigger row is the one of the same kind that names the same device and metric,
-- compared with IS NOT DISTINCT FROM, so a trigger that names neither keeps its id and its alert. And
-- an automation that holds a type whose row names its writers, new or changed, is refused to anyone
-- else.
CREATE OR REPLACE FUNCTION public.apply_automations(p_doc jsonb, p_dry_run boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid       uuid := auth.uid();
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
  v_denied    jsonb;
  v_id        uuid;
  v_refused   boolean := false;
  v_row       jsonb;
  v_used      uuid[];
  v_match     uuid;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may apply automations.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();
  IF p_dry_run IS NULL THEN
    RAISE EXCEPTION 'p_dry_run is true to preview and false to apply.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_parsed := public.automations_parse(p_doc);

  -- What each would be, without writing.
  FOR v_item IN SELECT x FROM jsonb_array_elements(v_parsed) x LOOP
    v_canon := v_item -> 'canon';
    v_reasons := coalesce(v_item -> 'reasons', '[]'::jsonb);
    v_id := NULL;
    v_changes := '[]'::jsonb;
    v_new_doc := NULL;
    IF v_canon IS NULL OR jsonb_typeof(v_canon) = 'null' THEN
      v_status := 'refused';
      v_refused := true;
    ELSE
      v_new_doc := public.automation_document(v_canon);
      SELECT * INTO v_existing FROM public.automations WHERE key = v_canon ->> 'key';
      IF NOT FOUND THEN
        v_status := 'new';
      ELSE
        v_id := v_existing.id;
        v_old_doc := public.automation_stored_document(v_existing.id);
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
          v_reasons := v_reasons || v_denied;
          v_changes := '[]'::jsonb;
        END IF;
      END IF;
    END IF;
    v_work := v_work || jsonb_build_object(
      'index', v_item -> 'index', 'key', v_item -> 'key', 'status', v_status, 'id', v_id,
      'changes', v_changes, 'reasons', v_reasons, 'canon', v_canon, 'doc', v_new_doc);
  END LOOP;

  IF NOT p_dry_run AND NOT v_refused THEN
    FOR v_item IN SELECT x FROM jsonb_array_elements(v_work) x LOOP
      v_status := v_item ->> 'status';
      IF v_status NOT IN ('new', 'changed') THEN CONTINUE; END IF;
      v_canon := v_item -> 'canon';
      v_new_doc := v_item -> 'doc';

      IF v_status = 'new' THEN
        INSERT INTO public.automations (key, alias, description, enabled)
        VALUES (v_canon ->> 'key', v_canon ->> 'alias', v_canon ->> 'description', (v_canon ->> 'enabled')::boolean)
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
        v_old_doc := public.automation_stored_document(v_id);
        UPDATE public.automations
           SET alias = v_canon ->> 'alias', description = v_canon ->> 'description',
               enabled = (v_canon ->> 'enabled')::boolean, updated_at = now()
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

  SELECT coalesce(jsonb_agg(w - 'canon' - 'doc' ORDER BY ord), '[]'::jsonb) INTO v_out
    FROM jsonb_array_elements(v_work) WITH ORDINALITY AS e(w, ord);
  RETURN v_out;
END
$$;

ALTER FUNCTION public.apply_automations(jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_automations(jsonb, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.apply_automations(jsonb, boolean) TO authenticated;

COMMENT ON FUNCTION public.apply_automations(jsonb, boolean) IS
  'Checks a document of automations and applies it: a Shopfloor Manager or an Administrator (42501 '
  'otherwise). Answers one result per automation, {index, key, status, id, changes, reasons}: status '
  'new, changed, unchanged or refused, changes the document keys that differ, and for a refusal '
  'reasons, each {path, message} with a JSON path such as $[0].triggers[1].above. All or nothing: '
  'with any refusal, or with p_dry_run true, nothing is written, so a preview and an apply are one '
  'call. Never deletes: an automation the document leaves out is left alone. An automation is found '
  'by its key, and a changed one keeps the trigger rows of the same kind, device and metric. A type '
  'whose row names its writers is refused to anyone else. A change writes one Audit Trail row; an '
  'unchanged automation writes none (0256, 0360).';

-- -------------------------------------------------------------------------------------------------
-- 9. The reads
-- -------------------------------------------------------------------------------------------------
-- The live triggers of a type, as its read takes them: an enabled automation's unarchived triggers,
-- each on a device that is there and not archived, or on none. Liveness is decided here once, so a
-- type's read reads what it is given.
CREATE OR REPLACE FUNCTION public.automation_live_triggers(p_kind text) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'automation_id', t.automation_id, 'entity_id', t.entity_id, 'metric_name', t.metric_name,
           'comparison', t.comparison, 'threshold', t.threshold, 'hold_seconds', t.hold_seconds, 'settings', t.settings)
         ORDER BY t.automation_id, t.position, t.device_position, t.id), '[]'::jsonb)
    FROM public.automation_triggers t
    JOIN public.automations a ON a.id = t.automation_id AND a.enabled
    LEFT JOIN public.devices d ON d.id = t.entity_id
   WHERE t.kind = p_kind AND NOT t.is_archived
     AND (t.entity_id IS NULL OR (d.id IS NOT NULL AND NOT coalesce(d.is_archived, false)));
$$;

ALTER FUNCTION public.automation_live_triggers(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_live_triggers(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_live_triggers(text) IS
  'The live triggers of one type as a JSON list, each {id, automation_id, entity_id, metric_name, '
  'comparison, threshold, hold_seconds, settings}: an enabled automation''s unarchived triggers on a '
  'device that is not archived, or on none. What the core hands a type''s read (0360).';

-- Every type that fires from its read, each called by name with its live triggers and the instant.
-- A type with no live trigger is not called, so nothing to read asks the historian nothing. A row for
-- a trigger the type was not given is dropped. A read that cannot reach the historian raises, and
-- that is the caller's to handle.
CREATE OR REPLACE FUNCTION public.automation_readings(p_at timestamp with time zone DEFAULT now())
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision,
               observed_at timestamp with time zone, breached boolean, judged jsonb)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_type     record;
  v_triggers jsonb;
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
    RETURN QUERY EXECUTE format(
      'SELECT r.trigger_id, r.entity_id, r.metric_name, r.value, r.observed_at, r.breached, r.judged'
      '  FROM public.%I($1, $2) r'
      ' WHERE r.trigger_id IN (SELECT (x ->> ''id'')::uuid FROM jsonb_array_elements($1) x)',
      v_type.read_function) USING v_triggers, p_at;
  END LOOP;
END
$$;

ALTER FUNCTION public.automation_readings(timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_readings(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_readings(timestamp with time zone) IS
  'Every read type''s pairs at an instant: each type''s read function, called by name with its live '
  'triggers, one row for each pair with a reading, {trigger_id, entity_id, metric_name, value, '
  'observed_at, breached, judged}. Raises when the historian cannot be read. Run by '
  'evaluate_automations() as the owner, and granted to no API role (0360).';

-- 0270's columns, which a replay declares first, from every read type: the comparison and the
-- threshold where the type judged against them.
CREATE OR REPLACE FUNCTION public.machine_condition_readings()
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, comparison text, threshold double precision,
               value double precision, observed_at timestamp with time zone, breached boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT r.trigger_id, r.entity_id, r.metric_name,
         CASE WHEN r.judged ->> 'comparison' IN ('above', 'below') THEN r.judged ->> 'comparison' END,
         CASE WHEN jsonb_typeof(r.judged -> 'threshold') = 'number' THEN (r.judged ->> 'threshold')::double precision END,
         r.value, r.observed_at, r.breached
    FROM public.automation_readings(now()) r;
$$;

ALTER FUNCTION public.machine_condition_readings() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.machine_condition_readings() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.machine_condition_readings() IS
  'One row for each live pair of every read type that has a value now, with that value, when it '
  'arrived, whether it breaches, and the comparison and threshold where its type judged against them. '
  'Through automation_readings(); a threshold''s read is threshold_trigger_read(). Raises when the '
  'historian cannot be read. Granted to no API role (0270, 0283, 0351, 0360).';

-- The breaching ones, as platform_health_rows() answers its conditions: the type, the device's wire
-- id, a subject, a value and the type's words, with the ids beside them.
CREATE OR REPLACE FUNCTION public.machine_condition_rows()
RETURNS TABLE (condition text, sparkplug_id text, subject text, value numeric, detail text,
               trigger_id uuid, entity_id uuid, metric_name text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_pairs jsonb;
  v_type  record;
BEGIN
  -- Each row's columns are set by RETURN QUERY EXECUTE, which plpgsql_check cannot follow in a loop.
  condition := NULL; sparkplug_id := NULL; subject := NULL; value := NULL; detail := NULL;
  trigger_id := NULL; entity_id := NULL; metric_name := NULL;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'kind', t.kind, 'trigger_id', r.trigger_id, 'entity_id', r.entity_id, 'metric_name', r.metric_name,
           'value', r.value, 'observed_at', r.observed_at, 'judged', r.judged)), '[]'::jsonb)
    INTO v_pairs
    FROM public.automation_readings(now()) r
    JOIN public.automation_triggers t ON t.id = r.trigger_id
   WHERE r.breached;
  FOR v_type IN
    SELECT y.name, y.words_function FROM public.automation_types y
     WHERE y.list = 'triggers' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_pairs) x WHERE x ->> 'kind' = y.name)
     ORDER BY y.name
  LOOP
    RETURN QUERY EXECUTE format(
      'SELECT p.kind, d.sparkplug_id, d.name, p.value::numeric, w.words, p.trigger_id, p.entity_id, p.metric_name'
      '  FROM jsonb_to_recordset($1) AS p(kind text, trigger_id uuid, entity_id uuid, metric_name text, value double precision)'
      '  JOIN public.devices d ON d.id = p.entity_id'
      '  LEFT JOIN public.%I((SELECT jsonb_agg(x) FROM jsonb_array_elements($1) x WHERE x ->> ''kind'' = $2)) w'
      '    ON w.trigger_id = p.trigger_id AND w.entity_id = p.entity_id AND w.metric_name = p.metric_name'
      ' WHERE p.kind = $2', v_type.words_function) USING v_pairs, v_type.name;
  END LOOP;
END
$$;

ALTER FUNCTION public.machine_condition_rows() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.machine_condition_rows() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.machine_condition_rows() IS
  'One row for each live pair whose value breaches now, in the shape of platform_health_rows(): '
  'condition (the trigger type), sparkplug_id, subject (the device''s name), value and detail (the '
  'type''s words), with trigger_id, entity_id and metric_name. Not an arm of platform_health_rows(): a '
  'historian outage must not take the platform conditions down with it. Granted to no API role (0270, 0283, 0360).';

-- -------------------------------------------------------------------------------------------------
-- 10. The evaluator
-- -------------------------------------------------------------------------------------------------
-- 0283's run, from the verdict. The read and the writes of what it found are one block, so a failure
-- leaves what the block rolled back: a foreign-key failure is a trigger deleted while the run read, a
-- deadlock or a serialization failure a person's act meeting the run, and anything else an outage.
--
-- Firing is what platform_alerts says: the `alert` action's row is the record of a firing. A state that
-- claims to fire with no open occurrence starts its hold again, and an open occurrence its state does
-- not know is adopted. A pair due to fire whose automation has conditions fires only if each passes,
-- and waits, pending, otherwise. A pair that fires runs each of its automation's actions, in the order
-- of its `actions` list, each type called by name with the pairs it is for.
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

  -- What stopped breaching resolves, as a resolved notification from Grafana does.
  UPDATE public.platform_alerts p
     SET status = 'resolved', ends_at = greatest(p_at, p.starts_at)
   WHERE p.status = 'firing'
     AND p.fingerprint IN (SELECT public.automation_alert_fingerprint(s.trigger_id, s.entity_id, s.metric_name)
                             FROM public.automation_trigger_states s
                            WHERE s.last_evaluated_at = p_at AND NOT s.breached);
  UPDATE public.automation_trigger_states s
     SET pending_since = NULL, firing_since = NULL
   WHERE s.last_evaluated_at = p_at
     AND (s.pending_since IS NOT NULL OR s.firing_since IS NOT NULL)
     AND NOT s.breached;

  -- What breaches: it begins to be pending, stays pending, or has held its time and is due to fire.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trigger_id', s.trigger_id, 'entity_id', s.entity_id, 'metric_name', s.metric_name,
           'automation_id', t.automation_id, 'value', s.last_value,
           'fires', s.firing_since IS NULL AND p_at - coalesce(s.pending_since, p_at) >= make_interval(secs => t.hold_seconds))),
         '[]'::jsonb)
    INTO v_due
    FROM public.automation_trigger_states s
    JOIN public.automation_triggers t ON t.id = s.trigger_id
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

  -- A pair a condition stopped is not due: it waits, pending, for a run at which each passes.
  SELECT coalesce(jsonb_agg(jsonb_build_object('trigger_id', d.trigger_id, 'entity_id', d.entity_id,
                                               'metric_name', d.metric_name, 'fires', d.fires AND b.trigger_id IS NULL)),
                  '[]'::jsonb)
    INTO v_due
    FROM jsonb_to_recordset(v_due) AS d(trigger_id uuid, entity_id uuid, metric_name text, fires boolean)
    LEFT JOIN (SELECT DISTINCT x.trigger_id, x.entity_id, x.metric_name
                 FROM jsonb_to_recordset(v_blocked) AS x(trigger_id uuid, entity_id uuid, metric_name text)) b
      ON b.trigger_id = d.trigger_id AND b.entity_id = d.entity_id AND b.metric_name = d.metric_name;

  UPDATE public.automation_trigger_states s
     SET pending_since = CASE WHEN d.fires OR s.firing_since IS NOT NULL THEN NULL
                              ELSE coalesce(s.pending_since, p_at) END,
         firing_since = CASE WHEN d.fires THEN p_at ELSE s.firing_since END
    FROM jsonb_to_recordset(v_due) AS d(trigger_id uuid, entity_id uuid, metric_name text, fires boolean)
   WHERE s.trigger_id = d.trigger_id AND s.entity_id = d.entity_id AND s.metric_name = d.metric_name;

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
  'automation_readings(), keeps each pair''s verdict in automation_trigger_states, fires a breach that has '
  'held for its `for` once its automation''s conditions pass, running each of its actions in order, and '
  'resolves one that stopped. The `alert` action writes platform_alerts under '
  'automation_alert_fingerprint(), and every row a run holds firing is confirmed. A pair with no value '
  'is left as it was. A run that cannot read the historian writes nothing but one platform alert, '
  'Automations Not Evaluated, which the next run that reads resolves. Returns how many pairs it read. '
  'p_at is the instant to judge at, now() for the job. Granted to no API role (0271, 0283, 0360).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_table text;
  v_fn    text;
  v_src   text;
  v_type  record;
  v_out   jsonb;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['automation_types', 'automation_conditions'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = ('public.' || v_table)::regclass AND c.relrowsecurity) THEN
      RAISE EXCEPTION '0360: row security is off on %', v_table;
    END IF;
    IF has_table_privilege('anon', 'public.' || v_table, 'SELECT') OR has_table_privilege('anon', 'public.' || v_table, 'INSERT') THEN
      RAISE EXCEPTION '0360: anon holds a privilege on %', v_table;
    END IF;
    IF NOT has_table_privilege('authenticated', 'public.' || v_table, 'SELECT')
       OR has_table_privilege('authenticated', 'public.' || v_table, 'INSERT')
       OR has_table_privilege('authenticated', 'public.' || v_table, 'UPDATE')
       OR has_table_privilege('authenticated', 'public.' || v_table, 'DELETE') THEN
      RAISE EXCEPTION '0360: authenticated does not read %, or may write it directly', v_table;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgname = 'trg_automation_types_name_their_functions' AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND position('BEFORE INSERT OR UPDATE ON public.automation_types' IN pg_get_triggerdef(t.oid)) > 0) THEN
    RAISE EXCEPTION '0360: trg_automation_types_name_their_functions is missing or disabled';
  END IF;

  -- The first two types, and every type's functions as its list's contract has them.
  IF NOT EXISTS (SELECT 1 FROM public.automation_types WHERE name = 'threshold' AND list = 'triggers' AND fires_from = 'read'
                    AND parse_function = 'threshold_trigger_parse' AND read_function = 'threshold_trigger_read'
                    AND words_function = 'threshold_trigger_words')
     OR NOT EXISTS (SELECT 1 FROM public.automation_types WHERE name = 'alert' AND list = 'actions' AND most = 1
                       AND parse_function = 'alert_action_parse' AND run_function = 'alert_action_run') THEN
    RAISE EXCEPTION '0360: threshold and alert are not registered with their functions';
  END IF;
  FOR v_type IN SELECT * FROM public.automation_types LOOP
    FOR v_fn IN
      SELECT x.sig FROM (VALUES
        (format('public.%I(jsonb, text, jsonb)', v_type.parse_function)),
        (CASE WHEN v_type.read_function IS NOT NULL THEN format('public.%I(jsonb, timestamp with time zone)', v_type.read_function) END),
        (CASE WHEN v_type.words_function IS NOT NULL THEN format('public.%I(jsonb)', v_type.words_function) END),
        (CASE WHEN v_type.check_function IS NOT NULL THEN format('public.%I(jsonb, timestamp with time zone)', v_type.check_function) END),
        (CASE WHEN v_type.run_function IS NOT NULL THEN format('public.%I(jsonb, timestamp with time zone)', v_type.run_function) END)
      ) AS x(sig) WHERE x.sig IS NOT NULL
    LOOP
      IF to_regprocedure(v_fn) IS NULL THEN
        RAISE EXCEPTION '0360: automation type % names %, which does not exist', v_type.name, v_fn;
      END IF;
      IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
         OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0360: an API role may execute %', v_fn;
      END IF;
    END LOOP;
  END LOOP;

  -- The core's readers and writers, as 0256, 0270 and 0271 hold them.
  FOREACH v_fn IN ARRAY ARRAY['public.automation_readings(timestamp with time zone)', 'public.machine_condition_readings()',
                              'public.machine_condition_rows()', 'public.evaluate_automations(timestamp with time zone)',
                              'public.apply_automations(jsonb, boolean)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                      AND p.proconfig @> ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0360: % is not SECURITY DEFINER with its search_path pinned', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['public.automation_readings(timestamp with time zone)', 'public.automation_live_triggers(text)',
                              'public.automations_parse(jsonb)', 'public.register_automation_type(text, text, text[], text, text, text, text, text, text, integer, text[])',
                              'public.automation_and_list(text[])', 'public.automation_type_names_its_functions()'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0360: an API role may execute %', v_fn;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.automation_document(jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.automation_document(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '0360: automation_document() is not for signed-in roles alone';
  END IF;

  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.apply_automations(jsonb, boolean)'::regprocedure;
  IF position('PERFORM public.require_mfa();' IN v_src) = 0
     OR position('t.entity_id IS NOT DISTINCT FROM' IN v_src) = 0 OR position('t.metric_name IS NOT DISTINCT FROM' IN v_src) = 0 THEN
    RAISE EXCEPTION '0360: apply_automations() does not ask for the second factor, or does not keep a trigger row with IS NOT DISTINCT FROM';
  END IF;
  -- The evaluator reads through the one function, judges from the verdict, keeps every type's state and
  -- composes its fingerprints in one place.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.evaluate_automations(timestamp with time zone)'::regprocedure;
  IF position('public.automation_readings(p_at)' IN v_src) = 0 OR position('s.breached' IN v_src) = 0
     OR position('s.last_value > s.threshold' IN v_src) <> 0 OR position('s.comparison WHEN' IN v_src) <> 0
     OR position('t.kind = ''threshold''' IN v_src) <> 0
     OR position('public.automation_alert_fingerprint(' IN v_src) = 0 OR position('''condition:'' ||' IN v_src) <> 0 THEN
    RAISE EXCEPTION '0360: evaluate_automations() does not read through automation_readings() and judge from the verdict for every type';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.threshold_trigger_read(jsonb, timestamp with time zone)'::regprocedure;
  IF position('c_whole CONSTANT integer :=' IN v_src) = 0 OR position('WITH l AS MATERIALIZED' IN v_src) = 0
     OR position('= ANY (v_metric.assets)' IN v_src) = 0 OR position('public.derived_current(' IN v_src) = 0 THEN
    RAISE EXCEPTION '0360: threshold_trigger_read() no longer reads as 0351 does';
  END IF;

  -- The checker still answers a refusal with a path, and an empty list with nothing to refuse.
  v_out := public.automations_parse('{}'::jsonb);
  IF v_out -> 0 -> 'reasons' -> 0 ->> 'path' <> '$' THEN
    RAISE EXCEPTION '0360: automations_parse() does not refuse a document that is not a list';
  END IF;
  IF public.automations_parse('[]'::jsonb) <> '[]'::jsonb THEN
    RAISE EXCEPTION '0360: automations_parse() finds something in an empty list';
  END IF;
  IF public.automation_and_list(ARRAY['a', 'b', 'c']) <> 'a, b and c' OR public.automation_and_list(ARRAY['a']) <> 'a' THEN
    RAISE EXCEPTION '0360: automation_and_list() does not say a, b and c';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
