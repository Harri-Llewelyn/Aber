-- 0376: A blueprint makes one rule for many machines.
--
-- Twenty lathes that need the same rule were twenty automations, written once and pasted nineteen
-- times, and a change to the rule was twenty changes. Now a blueprint is the rule with named inputs in
-- place of what varies, and an automation made from it names the blueprint and gives the inputs. The
-- shape is Home Assistant's: a `blueprint:` header, `!input <name>` where an input goes, and
-- `use_blueprint: {blueprint, input}` on the automation. In JSON, `!input limit` is {"!input": "limit"}.
--
--   * automation_blueprints: one row per blueprint, found by its key. Its inputs, triggers, conditions
--     and actions are kept as the file gave them, checked when it is saved: every `!input` names a
--     declared input, every declared input is used, each input fills a field its selector fits, and
--     no device is named. A blueprint names no asset, so its file moves between sites.
--   * A selector is one of device, metric, number, duration and severity. It fits a field by the
--     field's own definition: `device` and a trigger's `for` are the core's, and a type's own keys are
--     described on its row (automation_types.selectors), which mirror check 239 holds to the JSON
--     Schema's definition of the type.
--   * expand_automation_blueprints() makes an automation made from a blueprint an ordinary one: its
--     triggers, conditions and actions are the blueprint's with each input put in. apply_automations()
--     calls it before the parse, so no type knows about blueprints and the evaluator reads the rows it
--     always reads. The blueprint and the inputs are kept beside the rows (automations.blueprint_id,
--     blueprint_inputs), and a refusal is placed on the input or the blueprint it comes from.
--   * apply_automation_blueprint() saves a file of one blueprint. A changed blueprint expands every
--     automation made from it again, in the same transaction, so the Audit Trail reads the blueprint's
--     change and theirs under one causation id. The preview lists them; a change that leaves one of them
--     without a value it needs is refused, naming it. delete_automation_blueprint() is refused while an
--     automation uses it, and detach_automation_blueprint() keeps an automation's rows and drops the link.
--   * automations_document() renders an automation made from a blueprint as `use_blueprint`, with its
--     rows beside the document under `expanded` for the list, so an export applies back unchanged.
--
-- The Audit Trail's lane, class and map for the blueprint's three acts are 0377's.
--
-- Reasoning: supabase/README.md, "A blueprint makes one rule for many machines (0376)". Idempotent.
--
-- Redefines public.apply_automations: 0376 expands each automation made from a blueprint before the
--   parse, places a refusal on the input or the blueprint it comes from, compares and keeps the link
--   and the inputs, and drops the link of an automation the document gives rows of its own; 0360 took
--   no blueprint
-- Redefines public.automations_document: 0376 renders an automation made from a blueprint as
--   `use_blueprint`, with its rows under `expanded`; 0293 rendered every automation's rows

-- -------------------------------------------------------------------------------------------------
-- 1. The blueprints, and the link on an automation
-- -------------------------------------------------------------------------------------------------
-- The body is kept as the file wrote it, an input as {"!input": name}; `inputs` is each declaration in
-- the order the body first uses it, its selector written out.
CREATE TABLE IF NOT EXISTS public.automation_blueprints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    inputs jsonb DEFAULT '[]'::jsonb NOT NULL,
    triggers jsonb DEFAULT '[]'::jsonb NOT NULL,
    conditions jsonb DEFAULT '[]'::jsonb NOT NULL,
    actions jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT automation_blueprints_pkey PRIMARY KEY (id),
    CONSTRAINT automation_blueprints_key_key UNIQUE (key),
    CONSTRAINT automation_blueprints_key_format CHECK ((key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'::text)),
    CONSTRAINT automation_blueprints_name_valid
        CHECK (((char_length(name) >= 1) AND (char_length(name) <= 120) AND (name = btrim(name)))),
    CONSTRAINT automation_blueprints_description_valid CHECK ((char_length(description) <= 1000)),
    CONSTRAINT automation_blueprints_lists
        CHECK (((jsonb_typeof(inputs) = 'array'::text) AND (jsonb_typeof(triggers) = 'array'::text)
                AND (jsonb_typeof(conditions) = 'array'::text) AND (jsonb_typeof(actions) = 'array'::text)))
);

ALTER TABLE public.automation_blueprints OWNER TO postgres;
ALTER TABLE public.automation_blueprints ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.automation_blueprints IS
  'One row per blueprint: an automation''s triggers, conditions and actions with named inputs where '
  'what varies goes. Found by its key, as an automation is. Written by apply_automation_blueprint() and '
  'delete_automation_blueprint() only; every signed-in role reads it (0376).';
COMMENT ON COLUMN public.automation_blueprints.inputs IS
  'Each input, {input, name, description, default, selector}, in the order the body first uses it. '
  'An input with no default is required (0376).';
COMMENT ON COLUMN public.automation_blueprints.triggers IS
  'The triggers as the file wrote them, each input as {"!input": <name>} (0376).';

ALTER TABLE public.automations ADD COLUMN IF NOT EXISTS blueprint_id uuid;
ALTER TABLE public.automations ADD COLUMN IF NOT EXISTS blueprint_inputs jsonb;

DO $guard$
BEGIN
  -- RESTRICT: a blueprint goes only once nothing is made from it, as delete_automation_blueprint() says.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'automations_blueprint_id_fkey' AND conrelid = 'public.automations'::regclass) THEN
    ALTER TABLE public.automations ADD CONSTRAINT automations_blueprint_id_fkey FOREIGN KEY (blueprint_id)
      REFERENCES public.automation_blueprints(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'automations_blueprint_inputs_shape' AND conrelid = 'public.automations'::regclass) THEN
    ALTER TABLE public.automations ADD CONSTRAINT automations_blueprint_inputs_shape CHECK ((
      ((blueprint_id IS NULL) AND (blueprint_inputs IS NULL))
      OR ((blueprint_id IS NOT NULL) AND (jsonb_typeof(blueprint_inputs) = 'object'::text))));
  END IF;
END
$guard$;

CREATE INDEX IF NOT EXISTS idx_automations_blueprint ON public.automations USING btree (blueprint_id)
  WHERE (blueprint_id IS NOT NULL);

COMMENT ON COLUMN public.automations.blueprint_id IS
  'The blueprint the automation is made from, or NULL for one written whole. Its rows are the '
  'blueprint''s, expanded with blueprint_inputs, and change when the blueprint does (0376).';
COMMENT ON COLUMN public.automations.blueprint_inputs IS
  'The inputs the automation gives its blueprint, by name, as its document gave them; an input left out '
  'takes the blueprint''s default. NULL with no blueprint (0376).';

-- Every role reads the blueprints, as every role reads the automations. anon is revoked by name, and
-- no role writes them directly.
REVOKE ALL ON TABLE public.automation_blueprints FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.automation_blueprints TO authenticated, service_role;

SELECT public.replay_policy('public.automation_blueprints', 'automation_blueprints_select_authenticated', $ddl$
CREATE POLICY automation_blueprints_select_authenticated ON public.automation_blueprints FOR SELECT TO authenticated USING (true);
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 2. Which selector fits a type's own keys
-- -------------------------------------------------------------------------------------------------
-- `device` and a trigger's `for` are the core's, and every type means them alike. A key a type's row
-- does not describe takes no input: its value is written in the blueprint.
ALTER TABLE public.automation_types ADD COLUMN IF NOT EXISTS selectors jsonb DEFAULT '{}'::jsonb NOT NULL;

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'automation_types_selectors_object' AND conrelid = 'public.automation_types'::regclass) THEN
    ALTER TABLE public.automation_types
      ADD CONSTRAINT automation_types_selectors_object CHECK ((jsonb_typeof(selectors) = 'object'::text));
  END IF;
END
$guard$;

COMMENT ON COLUMN public.automation_types.selectors IS
  'Which blueprint selector fits each of the type''s own keys: {"above": "number"}. A key it does not '
  'name takes no input. `device` and `for` are the core''s. Written by describe_automation_type_selectors() '
  'in the migration that adds the type; mirror check 239 holds it to the JSON Schema''s definition (0376).';

-- Written by the migration that adds a type, after register_automation_type(), on every boot; a row that
-- already says the same is not written again.
CREATE OR REPLACE FUNCTION public.describe_automation_type_selectors(p_name text, p_selectors jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_keys text[];
  v_key  text;
  v_kind text;
BEGIN
  SELECT y.keys INTO v_keys FROM public.automation_types y WHERE y.name = p_name;
  IF v_keys IS NULL THEN
    RAISE EXCEPTION 'describe_automation_type_selectors: no automation type is named %', p_name
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_typeof(p_selectors) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'describe_automation_type_selectors: % gives its selectors as an object', p_name
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR v_key, v_kind IN SELECT e.key, e.value #>> '{}' FROM jsonb_each(p_selectors) e LOOP
    IF NOT v_key = ANY (v_keys[2:]) OR v_key IN ('device', 'for') THEN
      RAISE EXCEPTION 'describe_automation_type_selectors: % is not one of %''s own keys', v_key, p_name
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_kind IS NULL OR NOT v_kind = ANY (ARRAY['metric', 'number', 'severity']) THEN
      RAISE EXCEPTION 'describe_automation_type_selectors: % of % takes metric, number or severity, not %', v_key, p_name, v_kind
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;
  UPDATE public.automation_types SET selectors = p_selectors
   WHERE name = p_name AND selectors IS DISTINCT FROM p_selectors;
END
$$;

ALTER FUNCTION public.describe_automation_type_selectors(text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.describe_automation_type_selectors(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.describe_automation_type_selectors(text, jsonb) IS
  'Says which blueprint selector fits each of a type''s own keys: metric, number or severity. Called by '
  'the migration that adds the type, so it runs on every boot and writes only a change. Granted to no '
  'API role (0376).';

SELECT public.describe_automation_type_selectors('threshold', '{"metric": "metric", "above": "number", "below": "number"}'::jsonb);
SELECT public.describe_automation_type_selectors('stopped_reporting', '{"metric": "metric", "intervals": "number"}'::jsonb);
SELECT public.describe_automation_type_selectors('alert', '{"severity": "severity"}'::jsonb);

-- -------------------------------------------------------------------------------------------------
-- 3. Inputs, selectors and values
-- -------------------------------------------------------------------------------------------------
-- The input a value names, when it is one: {"!input": <name>} and nothing else. NULL otherwise.
CREATE OR REPLACE FUNCTION public.automation_input_marker(p_value jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE WHEN jsonb_typeof(p_value) = 'object' AND jsonb_typeof(p_value -> '!input') = 'string'
                   AND (SELECT count(*) FROM jsonb_object_keys(p_value)) = 1
              THEN p_value ->> '!input' END;
$$;

ALTER FUNCTION public.automation_input_marker(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_input_marker(jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_input_marker(jsonb) IS
  'The input a blueprint''s value names, {"!input": <name>} and nothing else, or NULL (0376).';

-- A selector as a blueprint declares it: one of the closed list, with its options. {reasons, selector},
-- the selector written out ({"device": {"multiple": false}}) and null when there is any reason.
CREATE OR REPLACE FUNCTION public.automation_selector_check(p_selector jsonb, p_path text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_reasons jsonb := '[]'::jsonb;
  v_kind    text;
  v_opts    jsonb;
  v_allowed text[];
  v_key     text;
  v_out     jsonb;
BEGIN
  IF jsonb_typeof(p_selector) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(p_selector)) <> 1 THEN
    RETURN jsonb_build_object('selector', NULL, 'reasons', jsonb_build_array(public.automation_reason(p_path,
      '`selector` is one of device, metric, number, duration and severity, with its options, such as `number: {}`.')));
  END IF;
  v_kind := (SELECT k FROM jsonb_object_keys(p_selector) k);
  v_opts := CASE WHEN jsonb_typeof(p_selector -> v_kind) = 'null' THEN '{}'::jsonb ELSE p_selector -> v_kind END;
  IF NOT v_kind = ANY (ARRAY['device', 'metric', 'number', 'duration', 'severity']) THEN
    RETURN jsonb_build_object('selector', NULL, 'reasons', jsonb_build_array(public.automation_reason(public.automation_path(p_path, v_kind), format(
      '`%s` is not a selector this release has. It has device, metric, number, duration and severity.', v_kind))));
  END IF;
  IF jsonb_typeof(v_opts) <> 'object' THEN
    RETURN jsonb_build_object('selector', NULL, 'reasons', jsonb_build_array(public.automation_reason(public.automation_path(p_path, v_kind), format(
      'A `%s` selector''s options are a set of keys, or `{}` for none.', v_kind))));
  END IF;

  v_allowed := CASE v_kind WHEN 'device' THEN ARRAY['multiple'] WHEN 'metric' THEN ARRAY['type', 'unit']
                           WHEN 'number' THEN ARRAY['min', 'max'] ELSE ARRAY[]::text[] END;
  FOR v_key IN SELECT jsonb_object_keys(v_opts) LOOP
    IF NOT v_key = ANY (v_allowed) THEN
      v_reasons := v_reasons || public.automation_reason(public.automation_path(public.automation_path(p_path, v_kind), v_key), CASE
        WHEN cardinality(v_allowed) = 0 THEN format('A `%s` selector takes no options. Write `%s: {}`.', v_kind, v_kind)
        ELSE format('`%s` is not an option of a `%s` selector. Its options are %s.', v_key, v_kind,
                    public.automation_and_list(v_allowed)) END);
    END IF;
  END LOOP;

  IF v_kind = 'device' AND v_opts ? 'multiple' AND jsonb_typeof(v_opts -> 'multiple') <> 'boolean' THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.device.multiple',
      '`multiple` is true for a list of devices, or false for one.');
  ELSIF v_kind = 'metric' AND v_opts ? 'type'
        AND (jsonb_typeof(v_opts -> 'type') <> 'string' OR NOT (v_opts ->> 'type') = ANY (ARRAY['number', 'boolean', 'text'])) THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.metric.type', '`type` is number, boolean or text.');
  ELSIF v_kind = 'metric' AND v_opts ? 'unit'
        AND (jsonb_typeof(v_opts -> 'unit') <> 'string' OR btrim(v_opts ->> 'unit') = '') THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.metric.unit',
      '`unit` is a unit as the metric catalogue writes it, such as °C.');
  ELSIF v_kind = 'number' AND ((v_opts ? 'min' AND jsonb_typeof(v_opts -> 'min') <> 'number')
                               OR (v_opts ? 'max' AND jsonb_typeof(v_opts -> 'max') <> 'number')) THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.number', '`min` and `max` are numbers.');
  ELSIF v_kind = 'number' AND v_opts ? 'min' AND v_opts ? 'max' AND (v_opts ->> 'min')::numeric > (v_opts ->> 'max')::numeric THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.number.min', '`min` is more than `max`.');
  END IF;

  IF jsonb_array_length(v_reasons) > 0 THEN
    RETURN jsonb_build_object('selector', NULL, 'reasons', v_reasons);
  END IF;
  v_out := CASE WHEN v_kind = 'device' THEN jsonb_build_object('multiple', coalesce(v_opts -> 'multiple', 'false'::jsonb)) ELSE v_opts END;
  RETURN jsonb_build_object('selector', jsonb_build_object(v_kind, v_out), 'reasons', '[]'::jsonb);
END
$$;

ALTER FUNCTION public.automation_selector_check(jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_selector_check(jsonb, text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_selector_check(jsonb, text) IS
  'A blueprint input''s selector, checked: device {multiple}, metric {type, unit}, number {min, max}, '
  'duration or severity, and nothing else. {reasons, selector}, the selector written out (0376).';

-- A value for an input, as a use of the blueprint gives it or as its default: {reasons, value}, the value
-- as it is kept (one device made a list where the input takes several). The selector's own rules only:
-- whether a device is there, or a metric is a number a threshold can compare, is its field's type's to
-- say once the value is in place.
CREATE OR REPLACE FUNCTION public.automation_input_value(p_input jsonb, p_value jsonb, p_path text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_for     CONSTANT text := '^(0|[1-9][0-9]{0,2})[smh]$';
  v_name    text := p_input ->> 'input';
  v_kind    text := (SELECT k FROM jsonb_object_keys(p_input -> 'selector') k);
  v_opts    jsonb := p_input -> 'selector' -> (SELECT k FROM jsonb_object_keys(p_input -> 'selector') k);
  v_value   jsonb := p_value;
  v_message text;
  v_metric  record;
BEGIN
  IF v_kind = 'device' THEN
    IF (v_opts ->> 'multiple')::boolean THEN
      IF jsonb_typeof(p_value) = 'string' THEN
        v_value := jsonb_build_array(p_value);
      ELSIF jsonb_typeof(p_value) IS DISTINCT FROM 'array' OR jsonb_array_length(p_value) = 0
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_value) d WHERE jsonb_typeof(d) <> 'string') THEN
        v_message := format('`%s` is a list of device ids, as the Devices page shows them.', v_name);
      END IF;
    ELSIF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN
      v_message := format('`%s` is one device id, as the Devices page shows it.', v_name);
    END IF;
  ELSIF v_kind = 'metric' THEN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN
      v_message := format('`%s` is the catalogue name of a metric, such as Spindle/LOAD.', v_name);
    ELSIF v_opts ? 'type' OR v_opts ? 'unit' THEN
      SELECT m.datatype, m.units, m.derivation IS NOT NULL AS derived INTO v_metric
        FROM public.metric_catalog m WHERE m.name = p_value #>> '{}';
      IF NOT FOUND THEN
        v_message := format('`%s` is not in the metric catalogue. Register it on the Metrics page first.', p_value #>> '{}');
      ELSIF v_opts ->> 'type' = 'number' AND NOT (v_metric.derived OR v_metric.datatype BETWEEN 1 AND 10) THEN
        v_message := format('`%s` is not a number, and `%s` takes a numeric metric.', p_value #>> '{}', v_name);
      ELSIF v_opts ->> 'type' = 'boolean' AND v_metric.datatype IS DISTINCT FROM 11 THEN
        v_message := format('`%s` is not a boolean, and `%s` takes a boolean metric.', p_value #>> '{}', v_name);
      ELSIF v_opts ->> 'type' = 'text' AND NOT coalesce(v_metric.datatype IN (12, 14), false) THEN
        v_message := format('`%s` is not text, and `%s` takes a text metric.', p_value #>> '{}', v_name);
      ELSIF v_opts ? 'unit' AND v_metric.units IS DISTINCT FROM v_opts ->> 'unit' THEN
        v_message := format('`%s` is in %s, and `%s` takes a metric in %s.', p_value #>> '{}',
                            coalesce(v_metric.units, 'no unit'), v_name, v_opts ->> 'unit');
      END IF;
    END IF;
  ELSIF v_kind = 'number' THEN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'number' THEN
      v_message := format('`%s` is a number, with no unit.', v_name);
    ELSIF v_opts ? 'min' AND (p_value #>> '{}')::numeric < (v_opts ->> 'min')::numeric THEN
      v_message := format('`%s` is at least %s.', v_name, v_opts ->> 'min');
    ELSIF v_opts ? 'max' AND (p_value #>> '{}')::numeric > (v_opts ->> 'max')::numeric THEN
      v_message := format('`%s` is at most %s.', v_name, v_opts ->> 'max');
    END IF;
  ELSIF v_kind = 'duration' THEN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' OR (p_value #>> '{}') !~ c_for THEN
      v_message := format('`%s` is a length of time: a whole number and s, m or h, such as 30s, 5m or 1h, up to 999 of one unit.', v_name);
    END IF;
  ELSIF v_kind = 'severity' THEN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' OR NOT (p_value #>> '{}') = ANY (ARRAY['critical', 'warning', 'info']) THEN
      v_message := format('`%s` is critical, warning or info.', v_name);
    END IF;
  ELSE
    v_message := format('`%s` has no selector this release knows.', v_name);
  END IF;

  IF v_message IS NOT NULL THEN
    RETURN jsonb_build_object('value', NULL, 'reasons', jsonb_build_array(public.automation_reason(p_path, v_message)));
  END IF;
  RETURN jsonb_build_object('value', v_value, 'reasons', '[]'::jsonb);
END
$$;

ALTER FUNCTION public.automation_input_value(jsonb, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_input_value(jsonb, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_input_value(jsonb, jsonb, text) IS
  'A value for a blueprint input, checked against its selector: a device id or, for `multiple`, a list '
  'of them, a metric of the catalogue''s type and unit it names, a number within its min and max, a '
  'duration, a severity. {reasons, value}, one device made a list where the input takes several (0376).';

-- -------------------------------------------------------------------------------------------------
-- 4. Checking a blueprint
-- -------------------------------------------------------------------------------------------------
-- Reads the types, the catalogue and the parse, and writes nothing. {key, reasons, canon}, canon the
-- blueprint as it would be kept and null with any reason. Paths are the file's: $.blueprint.input.limit,
-- $.triggers[0].above. Every reason is collected, so a person fixes a file in one pass.
--
-- What only the blueprint can be refused for is checked here: its header, each input and its selector,
-- each `!input` (declared, a whole value, in a field its selector fits) and each declared input used,
-- and no device named. The rest is the parse's, on the body with each input taken out: a number is given
-- one, and every other input is left out, so what the parse says at an input's place is the input's to
-- answer when the blueprint is used, and is dropped here.
CREATE OR REPLACE FUNCTION public.automation_blueprint_parse(p_doc jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_id          CONSTANT text := '^[a-z0-9][a-z0-9_-]{0,63}$';
  c_input       CONSTANT text := '^[a-z][a-z0-9_]{0,63}$';
  c_most_inputs CONSTANT integer := 50;
  v_reasons  jsonb := '[]'::jsonb;
  v_key      text;
  v_head     jsonb;
  v_val      jsonb;
  v_id       text;
  v_name     text;
  v_desc     text := '';
  v_decls    jsonb := '{}'::jsonb;
  v_decl     jsonb;
  v_built    jsonb;
  v_ipath    text;
  v_checked  jsonb;
  v_listname text;
  v_tell     text;
  v_list     jsonb;
  v_lpath    text;
  v_item     jsonb;
  v_itpath   text;
  v_type     public.automation_types;
  v_article  text;
  v_marker   text;
  v_kind     text;
  v_fit      text;
  v_kpath    text;
  v_taken    jsonb := '[]'::jsonb;
  v_order    text[] := ARRAY[]::text[];
  v_lists    jsonb := '{}'::jsonb;
  v_plist    jsonb;
  v_pitem    jsonb;
  v_probe    jsonb;
  v_reason   jsonb;
  v_path     text;
BEGIN
  IF jsonb_typeof(p_doc) IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('key', NULL, 'canon', NULL, 'reasons', jsonb_build_array(public.automation_reason('$',
      'A blueprint file holds one blueprint: a `blueprint:` header with its id, name and inputs, then its `triggers` and `actions`.')));
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(p_doc) LOOP
    IF NOT v_key = ANY (ARRAY['blueprint', 'triggers', 'conditions', 'actions']) THEN
      v_reasons := v_reasons || public.automation_reason(public.automation_path('$', v_key), CASE
        WHEN v_key IN ('id', 'name', 'description', 'input')
          THEN format('`%s` goes under `blueprint:`, the header.', v_key)
        WHEN v_key IN ('alias', 'enabled', 'use_blueprint')
          THEN format('`%s` is an automation''s, given where the blueprint is used. Remove it.', v_key)
        ELSE format('`%s` is not a key a blueprint takes. Remove it. The keys are blueprint, triggers, conditions and actions.', v_key) END);
    END IF;
  END LOOP;

  -- The header
  v_head := p_doc -> 'blueprint';
  IF jsonb_typeof(v_head) IS DISTINCT FROM 'object' THEN
    v_reasons := v_reasons || public.automation_reason('$.blueprint',
      '`blueprint` is the header: the blueprint''s id, its name, a description and its inputs.');
  ELSE
    FOR v_key IN SELECT jsonb_object_keys(v_head) LOOP
      IF NOT v_key = ANY (ARRAY['id', 'name', 'description', 'input']) THEN
        v_reasons := v_reasons || public.automation_reason(public.automation_path('$.blueprint', v_key), format(
          '`%s` is not a key the header takes. Remove it. The keys are id, name, description and input.', v_key));
      END IF;
    END LOOP;

    v_val := v_head -> 'id';
    IF v_val IS NULL OR jsonb_typeof(v_val) <> 'string' OR (v_val #>> '{}') !~ c_id THEN
      v_reasons := v_reasons || public.automation_reason('$.blueprint.id',
        '`id` is the blueprint''s fixed name: 1 to 64 lowercase letters, digits, hyphens or underscores, starting with a letter or a digit. A file with the same id changes that blueprint.');
    ELSE
      v_id := v_val #>> '{}';
    END IF;

    v_val := v_head -> 'name';
    IF v_val IS NULL OR jsonb_typeof(v_val) <> 'string'
       OR char_length(v_val #>> '{}') NOT BETWEEN 1 AND 120
       OR (v_val #>> '{}') !~ '^\S' OR (v_val #>> '{}') !~ '\S$' OR (v_val #>> '{}') ~ '[[:cntrl:]]' THEN
      v_reasons := v_reasons || public.automation_reason('$.blueprint.name',
        '`name` is the name the list shows: 1 to 120 characters, with no space or control character at either end.');
    ELSE
      v_name := v_val #>> '{}';
    END IF;

    IF v_head ? 'description' THEN
      v_val := v_head -> 'description';
      IF jsonb_typeof(v_val) <> 'string' OR char_length(v_val #>> '{}') > 1000 THEN
        v_reasons := v_reasons || public.automation_reason('$.blueprint.description',
          '`description` is text of at most 1,000 characters.');
      ELSE
        v_desc := v_val #>> '{}';
      END IF;
    END IF;

    -- Each input: its name for people, a description, a default and its selector.
    v_val := v_head -> 'input';
    IF v_val IS NOT NULL AND jsonb_typeof(v_val) NOT IN ('object', 'null') THEN
      v_reasons := v_reasons || public.automation_reason('$.blueprint.input',
        '`input` declares each input under its own name: its selector, and its name for people, a description and a default.');
    ELSIF jsonb_typeof(v_val) = 'object' AND (SELECT count(*) FROM jsonb_object_keys(v_val)) > c_most_inputs THEN
      v_reasons := v_reasons || public.automation_reason('$.blueprint.input',
        format('A blueprint takes at most %s inputs.', c_most_inputs));
    ELSIF jsonb_typeof(v_val) = 'object' THEN
      FOR v_key, v_decl IN SELECT e.key, e.value FROM jsonb_each(v_val) e LOOP
        v_ipath := public.automation_path('$.blueprint.input', v_key);
        IF v_key !~ c_input THEN
          v_reasons := v_reasons || public.automation_reason(v_ipath, format(
            '`%s` is not an input''s name: 1 to 64 lowercase letters, digits or underscores, starting with a letter.', v_key));
          CONTINUE;
        END IF;
        -- Declared, whatever is wrong with it, so a use of it is not also refused as undeclared.
        v_decls := v_decls || jsonb_build_object(v_key, jsonb_build_object('input', v_key, 'selector', NULL));
        IF jsonb_typeof(v_decl) <> 'object' THEN
          v_reasons := v_reasons || public.automation_reason(v_ipath,
            'An input is a set of keys: its `selector`, and its name, a description and a default.');
          CONTINUE;
        END IF;
        FOR v_kpath IN SELECT jsonb_object_keys(v_decl) LOOP
          IF NOT v_kpath = ANY (ARRAY['name', 'description', 'default', 'selector']) THEN
            v_reasons := v_reasons || public.automation_reason(public.automation_path(v_ipath, v_kpath), format(
              '`%s` is not a key an input takes. Remove it. The keys are name, description, default and selector.', v_kpath));
          END IF;
        END LOOP;
        v_built := jsonb_build_object('input', v_key);
        IF v_decl ? 'name' THEN
          IF jsonb_typeof(v_decl -> 'name') <> 'string' OR char_length(v_decl ->> 'name') NOT BETWEEN 1 AND 120
             OR (v_decl ->> 'name') <> btrim(v_decl ->> 'name') THEN
            v_reasons := v_reasons || public.automation_reason(v_ipath || '.name',
              '`name` is what a person calls the input: 1 to 120 characters, with no space at either end.');
          ELSE
            v_built := v_built || jsonb_build_object('name', v_decl -> 'name');
          END IF;
        END IF;
        IF v_decl ? 'description' THEN
          IF jsonb_typeof(v_decl -> 'description') <> 'string' OR char_length(v_decl ->> 'description') > 1000 THEN
            v_reasons := v_reasons || public.automation_reason(v_ipath || '.description',
              '`description` is text of at most 1,000 characters.');
          ELSE
            v_built := v_built || jsonb_build_object('description', v_decl -> 'description');
          END IF;
        END IF;
        IF NOT v_decl ? 'selector' THEN
          v_reasons := v_reasons || public.automation_reason(v_ipath || '.selector',
            'An input needs a `selector`: device, metric, number, duration or severity.');
          CONTINUE;
        END IF;
        v_checked := public.automation_selector_check(v_decl -> 'selector', v_ipath || '.selector');
        v_reasons := v_reasons || (v_checked -> 'reasons');
        CONTINUE WHEN jsonb_typeof(v_checked -> 'selector') IS DISTINCT FROM 'object';
        v_built := v_built || jsonb_build_object('selector', v_checked -> 'selector');
        IF v_decl ? 'default' THEN
          IF v_checked -> 'selector' ? 'device' THEN
            v_reasons := v_reasons || public.automation_reason(v_ipath || '.default',
              'A blueprint never names a device, so a device input has no default.');
          ELSE
            v_checked := public.automation_input_value(v_built, v_decl -> 'default', v_ipath || '.default');
            v_reasons := v_reasons || (v_checked -> 'reasons');
            IF jsonb_array_length(v_checked -> 'reasons') = 0 THEN
              v_built := v_built || jsonb_build_object('default', v_checked -> 'value');
            END IF;
          END IF;
        END IF;
        v_decls := v_decls || jsonb_build_object(v_key, v_built);
      END LOOP;
    END IF;
  END IF;

  -- The body: each value that is an input, where it is and whether it fits.
  FOREACH v_listname IN ARRAY ARRAY['triggers', 'conditions', 'actions'] LOOP
    v_tell := rtrim(v_listname, 's');
    v_lpath := '$.' || v_listname;
    v_list := p_doc -> v_listname;
    IF public.automation_input_marker(v_list) IS NOT NULL THEN
      v_reasons := v_reasons || public.automation_reason(v_lpath, format(
        'An input fills one value of %s %s, never the whole list. Write the %s, with `!input <name>` where a value varies.',
        CASE WHEN v_tell = 'action' THEN 'an' ELSE 'a' END, v_tell, v_listname));
      v_taken := v_taken || jsonb_build_object('path', v_lpath);
      CONTINUE;
    END IF;
    IF v_listname = 'triggers' AND jsonb_typeof(v_list) = 'array' AND jsonb_array_length(v_list) = 0 THEN
      v_reasons := v_reasons || public.automation_reason(v_lpath,
        'A blueprint needs a trigger: every automation made from it starts from its triggers.');
      v_taken := v_taken || jsonb_build_object('path', v_lpath);
    END IF;
    CONTINUE WHEN jsonb_typeof(v_list) IS DISTINCT FROM 'array';

    v_plist := '[]'::jsonb;
    FOR j IN 0 .. jsonb_array_length(v_list) - 1 LOOP
      v_item := v_list -> j;
      v_itpath := format('%s[%s]', v_lpath, j);
      IF jsonb_typeof(v_item) <> 'object' THEN
        v_plist := v_plist || jsonb_build_array(v_item);
        CONTINUE;
      END IF;
      v_type := NULL;
      IF jsonb_typeof(v_item -> v_tell) = 'string' THEN
        SELECT * INTO v_type FROM public.automation_types y WHERE y.name = v_item ->> v_tell AND y.list = v_listname;
      END IF;
      v_article := CASE WHEN v_type.name ~ '^[aeiou]' THEN 'an' ELSE 'a' END;
      v_pitem := '{}'::jsonb;
      -- In the order the type lists its keys, so the inputs are kept in the order a person reads them.
      FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(v_item) e
                           ORDER BY array_position(v_type.keys, e.key) NULLS LAST, e.key LOOP
        v_kpath := public.automation_path(v_itpath, v_key);
        v_marker := public.automation_input_marker(v_val);
        IF v_key = v_tell AND (v_marker IS NOT NULL OR jsonb_path_exists(v_val, '$.**."!input"')) THEN
          v_reasons := v_reasons || public.automation_reason(v_kpath, format(
            'The %s''s type is the blueprint''s own. Write it, as `%s: %s`, not an input.', v_tell, v_tell,
            CASE v_listname WHEN 'triggers' THEN 'threshold' WHEN 'actions' THEN 'alert' ELSE '<type>' END));
          v_taken := v_taken || jsonb_build_object('path', v_kpath);
        ELSIF v_marker IS NOT NULL THEN
          v_decl := v_decls -> v_marker;
          v_kind := (SELECT k FROM jsonb_object_keys(CASE WHEN jsonb_typeof(v_decl -> 'selector') = 'object'
                                                          THEN v_decl -> 'selector' ELSE '{}'::jsonb END) k);
          v_taken := v_taken || jsonb_build_object('path', v_kpath);
          IF NOT v_marker = ANY (v_order) THEN
            v_order := v_order || v_marker;
          END IF;
          IF v_decl IS NULL THEN
            v_reasons := v_reasons || public.automation_reason(v_kpath, format(
              '`!input %s` names no input. Declare `%s` under `blueprint.input`%s.', v_marker, v_marker,
              CASE WHEN v_decls = '{}'::jsonb THEN ''
                   ELSE ', or use one of ' || public.automation_and_list(ARRAY(SELECT '`' || k || '`' FROM jsonb_object_keys(v_decls) k ORDER BY k)) END));
          ELSIF v_kind IS NOT NULL AND v_type.name IS NOT NULL AND v_key = ANY (v_type.keys) THEN
            v_fit := CASE WHEN v_key = 'device' THEN 'device'
                          WHEN v_key = 'for' AND v_listname = 'triggers' THEN 'duration'
                          ELSE v_type.selectors ->> v_key END;
            IF v_fit IS NULL THEN
              v_reasons := v_reasons || public.automation_reason(v_kpath, format(
                '`%s` of %s `%s` %s takes no input. Write its value in the blueprint.', v_key, v_article, v_type.name, v_tell));
            ELSIF v_fit <> v_kind THEN
              v_reasons := v_reasons || public.automation_reason(v_kpath, format(
                '`%s` of %s `%s` %s takes a %s input, and `%s` is a %s input.', v_key, v_article, v_type.name, v_tell,
                v_fit, v_marker, v_kind));
            END IF;
          END IF;
          -- In the parse, a number is given one, so a comparison it is is still there.
          IF v_kind = 'number' THEN
            v_pitem := v_pitem || jsonb_build_object(v_key, coalesce(v_decl -> 'default', v_decl -> 'selector' -> 'number' -> 'min',
                                                                     v_decl -> 'selector' -> 'number' -> 'max', '0'::jsonb));
          END IF;
        ELSIF jsonb_path_exists(v_val, '$.**."!input"') THEN
          v_reasons := v_reasons || public.automation_reason(v_kpath, format(
            'An input fills a whole value, never part of one. Write `%s: !input <name>`.', v_key));
          v_taken := v_taken || jsonb_build_object('path', v_kpath);
        ELSIF v_key = 'device' THEN
          v_reasons := v_reasons || public.automation_reason(v_kpath,
            'A blueprint never names a device. Give `device` an input with a device selector, as `device: !input machines`.');
          v_taken := v_taken || jsonb_build_object('path', v_kpath);
        ELSE
          v_pitem := v_pitem || jsonb_build_object(v_key, v_val);
        END IF;
      END LOOP;
      v_plist := v_plist || jsonb_build_array(v_pitem);
    END LOOP;
    v_lists := v_lists || jsonb_build_object(v_listname, v_plist);
  END LOOP;

  -- Every declared input is used.
  FOR v_key IN SELECT k FROM jsonb_object_keys(v_decls) k ORDER BY k LOOP
    IF NOT v_key = ANY (v_order) THEN
      v_reasons := v_reasons || public.automation_reason(public.automation_path('$.blueprint.input', v_key), format(
        '`%s` is declared and never used. Put `!input %s` where it goes, or remove it.', v_key, v_key));
    END IF;
  END LOOP;

  -- The parse, on the body with each input taken out. A list that is not one is handed on as it is,
  -- so the parse says what it is.
  v_probe := jsonb_build_object('id', 'blueprint', 'alias', 'Blueprint');
  FOREACH v_listname IN ARRAY ARRAY['triggers', 'conditions', 'actions'] LOOP
    IF v_lists ? v_listname THEN
      v_probe := v_probe || jsonb_build_object(v_listname, v_lists -> v_listname);
    ELSIF p_doc ? v_listname AND jsonb_typeof(p_doc -> v_listname) <> 'null' THEN
      v_probe := v_probe || jsonb_build_object(v_listname, p_doc -> v_listname);
    END IF;
  END LOOP;
  FOR v_reason IN
    SELECT r FROM jsonb_array_elements(coalesce(public.automations_parse(jsonb_build_array(v_probe)) -> 0 -> 'reasons', '[]'::jsonb)) r
  LOOP
    v_path := '$' || substr(v_reason ->> 'path', 5);
    CONTINUE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_taken) t
                           WHERE v_path = t ->> 'path' OR starts_with(v_path, (t ->> 'path') || '.')
                              OR starts_with(v_path, (t ->> 'path') || '['));
    v_reasons := v_reasons || public.automation_reason(v_path, v_reason ->> 'message');
  END LOOP;

  IF jsonb_array_length(v_reasons) > 0 THEN
    RETURN jsonb_build_object('key', v_id, 'reasons', v_reasons, 'canon', NULL);
  END IF;
  RETURN jsonb_build_object('key', v_id, 'reasons', '[]'::jsonb, 'canon', jsonb_build_object(
    'key', v_id, 'name', v_name, 'description', v_desc,
    'inputs', coalesce((SELECT jsonb_agg(v_decls -> u.n ORDER BY u.ord) FROM unnest(v_order) WITH ORDINALITY AS u(n, ord)), '[]'::jsonb),
    'triggers', p_doc -> 'triggers',
    'conditions', CASE WHEN jsonb_typeof(p_doc -> 'conditions') = 'array' THEN p_doc -> 'conditions' ELSE '[]'::jsonb END,
    'actions', p_doc -> 'actions'));
END
$$;

ALTER FUNCTION public.automation_blueprint_parse(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_blueprint_parse(jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_blueprint_parse(jsonb) IS
  'Checks a file of one blueprint and writes nothing: {key, reasons, canon}, canon null with any reason. '
  'Its header and each input and selector; each `!input` declared, a whole value, in a field its selector '
  'fits; each declared input used; no device named; and the rest through automations_parse() with the '
  'inputs taken out. Called by apply_automation_blueprint() (0376).';

-- The blueprint as it is kept, the shape automation_blueprint_parse() makes: what "unchanged" compares and
-- what the Audit Trail keeps.
CREATE OR REPLACE FUNCTION public.automation_blueprint_document(p_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object('key', b.key, 'name', b.name, 'description', b.description, 'inputs', b.inputs,
                            'triggers', b.triggers, 'conditions', b.conditions, 'actions', b.actions)
    FROM public.automation_blueprints b
   WHERE b.id = p_id;
$$;

ALTER FUNCTION public.automation_blueprint_document(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_blueprint_document(uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_blueprint_document(uuid) IS
  'A kept blueprint as automation_blueprint_parse() writes its canon: {key, name, description, inputs, '
  'triggers, conditions, actions} (0376).';

-- -------------------------------------------------------------------------------------------------
-- 5. Expanding an automation made from a blueprint
-- -------------------------------------------------------------------------------------------------
-- A document of automations with each `use_blueprint` made the triggers, conditions and actions it
-- stands for: {document, uses}. An automation with no `use_blueprint` is handed on as it is. Each use is
-- {index, blueprint_id, blueprint, input, reasons, paths}: `input` the values it gave, as they are kept;
-- `reasons` what is wrong with the use itself; `paths` where each input was put, {from, to, blueprint},
-- so a reason the parse gives there is placed on the input. With a reason, the automation is handed on
-- without its `use_blueprint` and without rows.
--
-- Read by apply_automations() before the parse, and by the dashboard to try a use against history,
-- which a Shopfloor Manager or an Administrator does. It reads only the blueprints and the catalogue,
-- which every role reads, and writes nothing; SECURITY DEFINER because its helpers are no API role's.
CREATE OR REPLACE FUNCTION public.expand_automation_blueprints(p_doc jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_out      jsonb := '[]'::jsonb;
  v_uses     jsonb := '[]'::jsonb;
  v_auto     jsonb;
  v_apath    text;
  v_reasons  jsonb;
  v_use      jsonb;
  v_upath    text;
  v_key      text;
  v_row      public.automation_blueprints;
  v_given    jsonb;
  v_values   jsonb;
  v_decl     jsonb;
  v_checked  jsonb;
  v_paths    jsonb;
  v_lists    jsonb;
  v_list     jsonb;
  v_item     jsonb;
  v_made     jsonb;
  v_val      jsonb;
  v_marker   text;
  v_listname text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may expand an automation made from a blueprint.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_doc) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('document', p_doc, 'uses', '[]'::jsonb);
  END IF;
  FOR i IN 0 .. jsonb_array_length(p_doc) - 1 LOOP
    v_auto := p_doc -> i;
    IF jsonb_typeof(v_auto) IS DISTINCT FROM 'object' OR NOT v_auto ? 'use_blueprint' THEN
      v_out := v_out || jsonb_build_array(v_auto);
      CONTINUE;
    END IF;
    v_apath := format('$[%s]', i);
    v_upath := v_apath || '.use_blueprint';
    v_reasons := '[]'::jsonb;
    v_row := NULL;
    v_values := '{}'::jsonb;
    v_paths := '[]'::jsonb;

    FOREACH v_listname IN ARRAY ARRAY['triggers', 'conditions', 'actions'] LOOP
      IF v_auto ? v_listname THEN
        v_reasons := v_reasons || public.automation_reason(v_apath || '.' || v_listname, format(
          'An automation made from a blueprint takes its %s from it. Remove `%s`, or remove `use_blueprint` and write them yourself.',
          v_listname, v_listname));
      END IF;
    END LOOP;

    v_use := v_auto -> 'use_blueprint';
    IF jsonb_typeof(v_use) IS DISTINCT FROM 'object' THEN
      v_reasons := v_reasons || public.automation_reason(v_upath,
        '`use_blueprint` names the blueprint, as `blueprint: bearing-hot`, and gives its inputs under `input:`.');
    ELSE
      FOR v_key IN SELECT jsonb_object_keys(v_use) LOOP
        IF NOT v_key = ANY (ARRAY['blueprint', 'input']) THEN
          v_reasons := v_reasons || public.automation_reason(public.automation_path(v_upath, v_key), format(
            '`%s` is not a key `use_blueprint` takes. Remove it. The keys are blueprint and input.', v_key));
        END IF;
      END LOOP;
      IF jsonb_typeof(v_use -> 'blueprint') IS DISTINCT FROM 'string' THEN
        v_reasons := v_reasons || public.automation_reason(v_upath || '.blueprint',
          '`blueprint` is the id of the blueprint, as the Blueprints tab shows it.');
      ELSE
        SELECT * INTO v_row FROM public.automation_blueprints b WHERE b.key = v_use ->> 'blueprint';
        IF v_row.id IS NULL THEN
          v_reasons := v_reasons || public.automation_reason(v_upath || '.blueprint', format(
            'No blueprint has the id %s. Upload it on the Blueprints tab first.', v_use ->> 'blueprint'));
        END IF;
      END IF;
      v_given := CASE WHEN jsonb_typeof(v_use -> 'input') IN ('object', 'null') OR v_use -> 'input' IS NULL
                      THEN coalesce(nullif(v_use -> 'input', 'null'::jsonb), '{}'::jsonb) END;
      IF v_given IS NULL THEN
        v_reasons := v_reasons || public.automation_reason(v_upath || '.input',
          '`input` gives each input''s value under its name.');
      ELSIF v_row.id IS NOT NULL THEN
        FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(v_given) e LOOP
          SELECT d INTO v_decl FROM jsonb_array_elements(v_row.inputs) d WHERE d ->> 'input' = v_key;
          IF v_decl IS NULL THEN
            v_reasons := v_reasons || public.automation_reason(public.automation_path(v_upath || '.input', v_key), format(
              '`%s` is not an input of %s. %s', v_key, v_row.key, CASE WHEN jsonb_array_length(v_row.inputs) = 0 THEN 'It has none.'
                ELSE 'Its inputs are ' || public.automation_and_list(ARRAY(SELECT '`' || (d ->> 'input') || '`'
                                                                          FROM jsonb_array_elements(v_row.inputs) d)) || '.' END));
          ELSE
            v_checked := public.automation_input_value(v_decl, v_val, public.automation_path(v_upath || '.input', v_key));
            v_reasons := v_reasons || (v_checked -> 'reasons');
            IF jsonb_array_length(v_checked -> 'reasons') = 0 THEN
              v_values := v_values || jsonb_build_object(v_key, v_checked -> 'value');
            END IF;
          END IF;
        END LOOP;
        -- An input it does not give takes the blueprint's default; one with none needs a value.
        FOR v_decl IN SELECT d FROM jsonb_array_elements(v_row.inputs) d LOOP
          IF NOT v_given ? (v_decl ->> 'input') AND NOT v_decl ? 'default' THEN
            v_reasons := v_reasons || public.automation_reason(public.automation_path(v_upath || '.input', v_decl ->> 'input'), format(
              '`%s`%s needs a value: the blueprint gives it no default.', v_decl ->> 'input',
              CASE WHEN v_decl ? 'name' THEN format(' (%s)', v_decl ->> 'name') ELSE '' END));
          END IF;
        END LOOP;
      END IF;
    END IF;

    IF jsonb_array_length(v_reasons) > 0 OR v_row.id IS NULL THEN
      v_out := v_out || jsonb_build_array(v_auto - 'use_blueprint' - 'triggers' - 'conditions' - 'actions');
      v_uses := v_uses || jsonb_build_object('index', i, 'blueprint_id', v_row.id, 'blueprint', v_row.key,
                                             'input', v_values, 'reasons', v_reasons, 'paths', '[]'::jsonb);
      CONTINUE;
    END IF;

    -- Each input put in its place, a given value or the default, and where it went.
    v_lists := jsonb_build_object('triggers', v_row.triggers, 'conditions', v_row.conditions, 'actions', v_row.actions);
    v_made := v_auto - 'use_blueprint';
    FOREACH v_listname IN ARRAY ARRAY['triggers', 'conditions', 'actions'] LOOP
      v_list := '[]'::jsonb;
      FOR j IN 0 .. jsonb_array_length(v_lists -> v_listname) - 1 LOOP
        v_item := '{}'::jsonb;
        FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(v_lists -> v_listname -> j) e LOOP
          v_marker := public.automation_input_marker(v_val);
          IF v_marker IS NOT NULL THEN
            v_val := coalesce(v_values -> v_marker,
                              (SELECT d -> 'default' FROM jsonb_array_elements(v_row.inputs) d WHERE d ->> 'input' = v_marker));
            v_paths := v_paths || jsonb_build_object(
              'from', public.automation_path(format('%s.%s[%s]', v_apath, v_listname, j), v_key),
              'to', public.automation_path(v_upath || '.input', v_marker),
              'blueprint', public.automation_path('$.blueprint.input', v_marker));
          END IF;
          v_item := v_item || jsonb_build_object(v_key, v_val);
        END LOOP;
        v_list := v_list || jsonb_build_array(v_item);
      END LOOP;
      IF v_listname <> 'conditions' OR jsonb_array_length(v_list) > 0 THEN
        v_made := v_made || jsonb_build_object(v_listname, v_list);
      END IF;
    END LOOP;
    v_out := v_out || jsonb_build_array(v_made);
    v_uses := v_uses || jsonb_build_object('index', i, 'blueprint_id', v_row.id, 'blueprint', v_row.key,
                                           'input', v_values, 'reasons', '[]'::jsonb, 'paths', v_paths);
  END LOOP;
  RETURN jsonb_build_object('document', v_out, 'uses', v_uses);
END
$$;

ALTER FUNCTION public.expand_automation_blueprints(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.expand_automation_blueprints(jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.expand_automation_blueprints(jsonb) TO authenticated;

COMMENT ON FUNCTION public.expand_automation_blueprints(jsonb) IS
  'A document of automations with each `use_blueprint` expanded into the blueprint''s triggers, conditions '
  'and actions, each `!input` given its value or its default: {document, uses}, each use {index, '
  'blueprint_id, blueprint, input, reasons, paths}. Reasons are the use''s own: a blueprint that is not '
  'there, an input it does not declare, a value its selector refuses, a required input left out, rows of '
  'its own. Writes nothing. Called by apply_automations() before the parse, and by the dashboard to try a '
  'use against history: a Shopfloor Manager or an Administrator (42501 otherwise) (0376).';

-- A reason the parse gave for an expanded automation, placed in the use: on the input whose value is at
-- its path, the rest of the path kept (a device of a list is the list's), or on `blueprint` with what it
-- says of the blueprint's own text. `blueprint_path` is where the reason is in the blueprint's file, for a
-- change of the blueprint to name it.
CREATE OR REPLACE FUNCTION public.automation_blueprint_reason(p_reason jsonb, p_use jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  WITH r AS (SELECT p_reason ->> 'path' AS path, format('$[%s]', p_use ->> 'index') AS apath)
  SELECT coalesce(
    (SELECT jsonb_build_object('path', (m ->> 'to') || substr(r.path, char_length(m ->> 'from') + 1),
                               'message', p_reason ->> 'message', 'blueprint_path', m ->> 'blueprint',
                               'blueprint_message', p_reason ->> 'message')
       FROM jsonb_array_elements(p_use -> 'paths') m
      WHERE r.path = m ->> 'from' OR starts_with(r.path, (m ->> 'from') || '.') OR starts_with(r.path, (m ->> 'from') || '[')
      ORDER BY char_length(m ->> 'from') DESC
      LIMIT 1),
    CASE WHEN starts_with(r.path, r.apath)
              AND substr(r.path, char_length(r.apath) + 1) ~ '^\.(triggers|conditions|actions)([.\[]|$)'
         THEN jsonb_build_object('path', r.apath || '.use_blueprint.blueprint',
                                 'message', format('In blueprint %s: %s', p_use ->> 'blueprint', p_reason ->> 'message'),
                                 'blueprint_path', '$' || substr(r.path, char_length(r.apath) + 1),
                                 'blueprint_message', p_reason ->> 'message') END,
    p_reason)
    FROM r;
$$;

ALTER FUNCTION public.automation_blueprint_reason(jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_blueprint_reason(jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_blueprint_reason(jsonb, jsonb) IS
  'A reason for an expanded automation, placed in its `use_blueprint`: on the input put at its path, or on '
  '`blueprint` for the blueprint''s own text, with `blueprint_path`, where it is in the blueprint''s file (0376).';

-- An automation's link as its document writes it, {blueprint, input}, or NULL for one written whole. A
-- device the automation was given that is archived or gone is left out, as its rows are, and so is an
-- input the blueprint no longer declares: what is written is what applies back.
CREATE OR REPLACE FUNCTION public.automation_blueprint_use(p_automation_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object('blueprint', b.key, 'input', coalesce((
    SELECT jsonb_object_agg(g.key, g.value)
      FROM (SELECT e.key,
                   CASE WHEN NOT d.decl -> 'selector' ? 'device' THEN e.value
                        WHEN jsonb_typeof(e.value) = 'array'
                          THEN (SELECT coalesce(jsonb_agg(x ORDER BY ord), '[]'::jsonb)
                                  FROM jsonb_array_elements(e.value) WITH ORDINALITY AS l(x, ord)
                                 WHERE EXISTS (SELECT 1 FROM public.devices dv WHERE dv.id::text = lower(x #>> '{}') AND NOT coalesce(dv.is_archived, false)))
                        WHEN EXISTS (SELECT 1 FROM public.devices dv WHERE dv.id::text = lower(e.value #>> '{}') AND NOT coalesce(dv.is_archived, false)) THEN e.value END AS value
              FROM jsonb_each(a.blueprint_inputs) e
              JOIN LATERAL (SELECT x AS decl FROM jsonb_array_elements(b.inputs) x WHERE x ->> 'input' = e.key) d ON true) g
     WHERE g.value IS NOT NULL AND g.value <> '[]'::jsonb), '{}'::jsonb))
    FROM public.automations a
    JOIN public.automation_blueprints b ON b.id = a.blueprint_id
   WHERE a.id = p_automation_id;
$$;

ALTER FUNCTION public.automation_blueprint_use(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_blueprint_use(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.automation_blueprint_use(uuid) TO authenticated;

COMMENT ON FUNCTION public.automation_blueprint_use(uuid) IS
  'An automation''s `use_blueprint` as its document writes it, {blueprint, input}, or NULL for one not made '
  'from a blueprint. A device that is archived or gone is left out, as its rows are, and so is an input '
  'the blueprint no longer declares. SECURITY INVOKER: every signed-in role reads automations, blueprints '
  'and devices (0376).';

-- -------------------------------------------------------------------------------------------------
-- 6. Applying a document
-- -------------------------------------------------------------------------------------------------
-- 0360's, with each automation made from a blueprint expanded before the parse. A refusal of the use
-- itself is the automation's, and one the parse gives its rows is placed on the input or the blueprint it
-- comes from. The link is part of what is compared, `use_blueprint` among the changes, and it is written
-- with the rows: an automation the document gives rows of its own keeps them and drops its link. The
-- blueprints a document names are held while it applies, so a change of one waits for it.
CREATE OR REPLACE FUNCTION public.apply_automations(p_doc jsonb, p_dry_run boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid       uuid := auth.uid();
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
  v_denied    jsonb;
  v_id        uuid;
  v_refused   boolean := false;
  v_row       jsonb;
  v_used      uuid[];
  v_match     uuid;
  v_use       jsonb;
  v_link      jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may apply automations.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();
  IF p_dry_run IS NULL THEN
    RAISE EXCEPTION 'p_dry_run is true to preview and false to apply.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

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
    ELSIF v_use IS NOT NULL THEN
      v_reasons := coalesce((SELECT jsonb_agg(public.automation_blueprint_reason(r, v_use) ORDER BY ord)
                               FROM jsonb_array_elements(v_reasons) WITH ORDINALITY AS e(r, ord)), '[]'::jsonb);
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
      'changes', v_changes, 'reasons', v_reasons, 'canon', v_canon, 'doc', v_new_doc,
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

  SELECT coalesce(jsonb_agg(w - 'canon' - 'doc' - 'blueprint_id' - 'inputs' ORDER BY ord), '[]'::jsonb) INTO v_out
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
  'whose row names its writers is refused to anyone else. An automation made from a blueprint '
  '(`use_blueprint`) is expanded first, keeps its link and inputs, and has a refusal placed on the input '
  'or the blueprint it comes from; one given rows of its own drops its link. A change writes one Audit '
  'Trail row; an unchanged automation writes none (0256, 0360, 0376).';

-- -------------------------------------------------------------------------------------------------
-- 7. The document of automations
-- -------------------------------------------------------------------------------------------------
-- 0293's, with an automation made from a blueprint written as `use_blueprint` and its rows beside the
-- document under `expanded`, by its id, for the list to read. The devices named are its rows' too.
CREATE OR REPLACE FUNCTION public.automations_document(p_keys text[] DEFAULT NULL::text[]) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH docs AS (
    SELECT a.key, public.automation_stored_document(a.id) AS doc,
           CASE WHEN a.blueprint_id IS NOT NULL THEN public.automation_blueprint_use(a.id) END AS use
      FROM public.automations a
     WHERE p_keys IS NULL OR a.key = ANY (p_keys)
  ), named AS (
    SELECT DISTINCT d.dev AS device_id
      FROM docs,
           LATERAL jsonb_array_elements(docs.doc -> 'triggers') t,
           LATERAL (SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(t -> 'device') = 'array'
                                                          THEN t -> 'device' ELSE jsonb_build_array(t -> 'device') END)) d(dev)
  )
  SELECT jsonb_build_object(
    'automations', coalesce((
      SELECT jsonb_agg(CASE WHEN docs.use IS NULL THEN docs.doc
                            ELSE (docs.doc - 'triggers' - 'conditions' - 'actions') || jsonb_build_object('use_blueprint', docs.use) END
                       ORDER BY docs.key)
        FROM docs), '[]'::jsonb),
    'expanded', coalesce((
      SELECT jsonb_object_agg(docs.key, jsonb_build_object('triggers', docs.doc -> 'triggers', 'actions', docs.doc -> 'actions')
                                        || CASE WHEN docs.doc ? 'conditions' THEN jsonb_build_object('conditions', docs.doc -> 'conditions')
                                                ELSE '{}'::jsonb END)
        FROM docs
       WHERE docs.use IS NOT NULL), '{}'::jsonb),
    'devices', coalesce((
      SELECT jsonb_object_agg(n.device_id, jsonb_build_object(
               'name', d.name,
               'place', CASE WHEN dl.location_source IN ('site_wide', 'followed_site') THEN 'Site-wide'
                             ELSE nullif(concat_ws(' · ', c.name, coalesce(ar.name, wide.name)), '') END))
        FROM named n
        JOIN public.devices d ON d.id = n.device_id::uuid
        LEFT JOIN public.device_locations dl ON dl.device_id = d.id
        LEFT JOIN public.cells c ON c.id = dl.effective_cell_id
        LEFT JOIN public.areas ar ON ar.id = c.area_id
        LEFT JOIN public.areas wide ON wide.id = dl.effective_area_id AND c.id IS NULL), '{}'::jsonb));
$$;
ALTER FUNCTION public.automations_document(text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automations_document(text[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.automations_document(text[]) TO authenticated;

COMMENT ON FUNCTION public.automations_document(text[]) IS
  'The automations as a document, {automations, expanded, devices}: each automation in the shape a file '
  'writes, ordered by key, one made from a blueprint as its `use_blueprint`, with its triggers, conditions '
  'and actions under `expanded` by its id; and the name and place of each device named. NULL keys for '
  'all of them (0256, 0293, 0376).';

-- -------------------------------------------------------------------------------------------------
-- 8. Saving, deleting and leaving a blueprint
-- -------------------------------------------------------------------------------------------------
-- A blueprint's three acts in the Audit Trail, under the transaction's causation id, so a change and
-- the automations it expanded again read as one.
CREATE OR REPLACE FUNCTION public.file_automation_blueprint_act(p_act text, p_blueprint_id uuid, p_old jsonb, p_new jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF p_act = 'created' THEN
    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
        causation_id, recorded_at
    ) VALUES (
        'automation_blueprints', p_blueprint_id, 'AUTOMATION_BLUEPRINT_CREATED', p_old, p_new,
        v_uid, public.audit_actor_source(), txid_current(), now()
    );
  ELSIF p_act = 'changed' THEN
    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
        causation_id, recorded_at
    ) VALUES (
        'automation_blueprints', p_blueprint_id, 'AUTOMATION_BLUEPRINT_CHANGED', p_old, p_new,
        v_uid, public.audit_actor_source(), txid_current(), now()
    );
  ELSIF p_act = 'deleted' THEN
    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
        causation_id, recorded_at
    ) VALUES (
        'automation_blueprints', p_blueprint_id, 'AUTOMATION_BLUEPRINT_DELETED', p_old, p_new,
        v_uid, public.audit_actor_source(), txid_current(), now()
    );
  ELSE
    RAISE EXCEPTION 'file_automation_blueprint_act: % is not a blueprint act', p_act USING ERRCODE = 'invalid_parameter_value';
  END IF;
END
$$;

ALTER FUNCTION public.file_automation_blueprint_act(text, uuid, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.file_automation_blueprint_act(text, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.file_automation_blueprint_act(text, uuid, jsonb, jsonb) IS
  'Writes a blueprint''s Audit Trail row: created, changed or deleted, each with its own literal INSERT, '
  'old and new the blueprint as automation_blueprint_document() writes it with its name (0376).';

-- What a blueprint's audit rows carry: the blueprint as it is kept, with its name for the trail.
CREATE OR REPLACE FUNCTION public.automation_blueprint_audit_identity(p_blueprint_id uuid, p_document jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE WHEN p_document IS NULL THEN NULL ELSE
    p_document || jsonb_build_object('blueprint_id', p_blueprint_id)
  END;
$$;

ALTER FUNCTION public.automation_blueprint_audit_identity(uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.automation_blueprint_audit_identity(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.automation_blueprint_audit_identity(uuid, jsonb) IS
  'What a blueprint''s audit rows carry: the blueprint as it is kept, with its name and blueprint_id (0376).';

-- Saves a file of one blueprint, or previews it. A changed blueprint expands every automation made from
-- it again through apply_automations(), in this transaction; the preview lists each with what changes,
-- and one the change leaves refused refuses the change, named with what it says. Nothing is kept from a
-- preview, nor from a refused change: the work is done in a block that is undone.
CREATE OR REPLACE FUNCTION public.apply_automation_blueprint(p_doc jsonb, p_dry_run boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  c_undo     CONSTANT text := 'AB376';
  v_uid      uuid := auth.uid();
  v_parsed   jsonb;
  v_canon    jsonb;
  v_existing public.automation_blueprints;
  v_old      jsonb;
  v_status   text;
  v_changes  jsonb := '[]'::jsonb;
  v_reasons  jsonb;
  v_id       uuid;
  v_uses_doc jsonb;
  v_applied  jsonb := '[]'::jsonb;
  v_uses     jsonb := '[]'::jsonb;
  v_refused  boolean := false;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may save a blueprint.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();
  IF p_dry_run IS NULL THEN
    RAISE EXCEPTION 'p_dry_run is true to preview and false to apply.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_parsed := public.automation_blueprint_parse(p_doc);
  v_canon := v_parsed -> 'canon';
  v_reasons := v_parsed -> 'reasons';
  IF v_canon IS NULL OR jsonb_typeof(v_canon) = 'null' THEN
    RETURN jsonb_build_array(jsonb_build_object('index', 0, 'key', v_parsed -> 'key', 'status', 'refused', 'id', NULL,
                                                'changes', '[]'::jsonb, 'reasons', v_reasons, 'uses', '[]'::jsonb));
  END IF;

  SELECT * INTO v_existing FROM public.automation_blueprints WHERE key = v_canon ->> 'key' FOR UPDATE;
  IF v_existing.id IS NULL THEN
    v_status := 'new';
  ELSE
    v_id := v_existing.id;
    v_old := public.automation_blueprint_document(v_id);
    IF v_old = v_canon THEN
      v_status := 'unchanged';
    ELSE
      v_status := 'changed';
      SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb) INTO v_changes
        FROM (SELECT jsonb_object_keys(v_canon) AS k UNION SELECT jsonb_object_keys(v_old)) c
       WHERE v_old -> c.k IS DISTINCT FROM v_canon -> c.k;
    END IF;
  END IF;

  IF v_status = 'changed' THEN
    -- The change and every automation made from it, expanded again, as one.
    BEGIN
      UPDATE public.automation_blueprints
         SET name = v_canon ->> 'name', description = v_canon ->> 'description', inputs = v_canon -> 'inputs',
             triggers = v_canon -> 'triggers', conditions = v_canon -> 'conditions', actions = v_canon -> 'actions',
             updated_at = now()
       WHERE id = v_id;
      SELECT coalesce(jsonb_agg((public.automation_stored_document(a.id) - 'triggers' - 'conditions' - 'actions')
                                || jsonb_build_object('use_blueprint', public.automation_blueprint_use(a.id)) ORDER BY a.key), '[]'::jsonb)
        INTO v_uses_doc
        FROM public.automations a
       WHERE a.blueprint_id = v_id;
      IF jsonb_array_length(v_uses_doc) > 0 THEN
        v_applied := public.apply_automations(v_uses_doc, p_dry_run);
        v_refused := EXISTS (SELECT 1 FROM jsonb_array_elements(v_applied) r WHERE r ->> 'status' = 'refused');
      END IF;
      IF p_dry_run OR v_refused THEN
        RAISE EXCEPTION USING ERRCODE = c_undo;
      END IF;
    EXCEPTION WHEN SQLSTATE 'AB376' THEN
      NULL;
    END;

    SELECT coalesce(jsonb_agg(jsonb_build_object('key', r ->> 'key', 'alias', d ->> 'alias', 'status', r ->> 'status',
                                                 'changes', r -> 'changes', 'reasons', r -> 'reasons') ORDER BY ord), '[]'::jsonb)
      INTO v_uses
      FROM jsonb_array_elements(v_applied) WITH ORDINALITY AS e(r, ord)
      JOIN LATERAL (SELECT x AS d FROM jsonb_array_elements(v_uses_doc) x WHERE x ->> 'id' = r ->> 'key') u ON true;
    IF v_refused THEN
      -- Each automation the change leaves refused, named, with what it says, where the blueprint says it.
      SELECT coalesce(jsonb_agg(public.automation_reason(
               coalesce(x ->> 'blueprint_path',
                        CASE WHEN x ->> 'path' ~ '^\$\[[0-9]+\]\.use_blueprint\.input\.'
                             THEN '$.blueprint.input.' || substring(x ->> 'path' FROM '^\$\[[0-9]+\]\.use_blueprint\.input\.(.*)$') END,
                        '$'),
               format('%s (%s): %s', u ->> 'alias', u ->> 'key', coalesce(x ->> 'blueprint_message', x ->> 'message')))
             ORDER BY u ->> 'key'), '[]'::jsonb)
        INTO v_reasons
        FROM jsonb_array_elements(v_uses) u, jsonb_array_elements(u -> 'reasons') x
       WHERE u ->> 'status' = 'refused';
      RETURN jsonb_build_array(jsonb_build_object('index', 0, 'key', v_canon ->> 'key', 'status', 'refused', 'id', v_id,
                                                  'changes', '[]'::jsonb, 'reasons', v_reasons, 'uses', v_uses));
    END IF;
    IF NOT p_dry_run THEN
      PERFORM public.file_automation_blueprint_act('changed', v_id,
        public.automation_blueprint_audit_identity(v_id, v_old), public.automation_blueprint_audit_identity(v_id, v_canon));
    END IF;
  ELSIF v_status = 'new' AND NOT p_dry_run THEN
    INSERT INTO public.automation_blueprints (key, name, description, inputs, triggers, conditions, actions)
    VALUES (v_canon ->> 'key', v_canon ->> 'name', v_canon ->> 'description', v_canon -> 'inputs',
            v_canon -> 'triggers', v_canon -> 'conditions', v_canon -> 'actions')
    RETURNING id INTO v_id;
    PERFORM public.file_automation_blueprint_act('created', v_id, NULL, public.automation_blueprint_audit_identity(v_id, v_canon));
  ELSIF v_status = 'unchanged' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('key', a.key, 'alias', a.alias, 'status', 'unchanged',
                                                 'changes', '[]'::jsonb, 'reasons', '[]'::jsonb) ORDER BY a.key), '[]'::jsonb)
      INTO v_uses
      FROM public.automations a
     WHERE a.blueprint_id = v_id;
  END IF;

  RETURN jsonb_build_array(jsonb_build_object('index', 0, 'key', v_canon ->> 'key', 'status', v_status, 'id', v_id,
                                              'changes', v_changes, 'reasons', '[]'::jsonb, 'uses', v_uses));
END
$$;

ALTER FUNCTION public.apply_automation_blueprint(jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_automation_blueprint(jsonb, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.apply_automation_blueprint(jsonb, boolean) TO authenticated;

COMMENT ON FUNCTION public.apply_automation_blueprint(jsonb, boolean) IS
  'Checks a file of one blueprint and saves it: a Shopfloor Manager or an Administrator (42501 '
  'otherwise). Answers one result, {index, key, status, id, changes, reasons, uses}, as apply_automations() '
  'does, with uses each automation made from it {key, alias, status, changes, reasons}. A changed '
  'blueprint expands every automation made from it again in the same transaction, under one causation '
  'id; one it leaves refused refuses the change, each reason named "<alias> (<id>): ..." and placed '
  'where the blueprint says it. With p_dry_run true, or any refusal, nothing is written (0376).';

-- Deletes a blueprint no automation is made from. While one is, the refusal names them.
CREATE OR REPLACE FUNCTION public.delete_automation_blueprint(p_key text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_row   public.automation_blueprints;
  v_users text[];
  v_doc   jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may delete a blueprint.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();

  SELECT * INTO v_row FROM public.automation_blueprints WHERE key = p_key FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM public.raise_not_found(format('There is no blueprint %s.', coalesce(quote_literal(p_key), 'NULL')));
  END IF;
  SELECT array_agg(format('%s (%s)', a.alias, a.key) ORDER BY a.key) INTO v_users
    FROM public.automations a WHERE a.blueprint_id = v_row.id;
  IF v_users IS NOT NULL THEN
    RAISE EXCEPTION '% % made from %: %. Detach %, or delete %, first.',
      cardinality(v_users), CASE WHEN cardinality(v_users) = 1 THEN 'automation is' ELSE 'automations are' END,
      v_row.key, public.automation_and_list(v_users),
      CASE WHEN cardinality(v_users) = 1 THEN 'it' ELSE 'them' END, CASE WHEN cardinality(v_users) = 1 THEN 'it' ELSE 'them' END
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  v_doc := public.automation_blueprint_document(v_row.id);
  DELETE FROM public.automation_blueprints WHERE id = v_row.id;
  PERFORM public.file_automation_blueprint_act('deleted', v_row.id, public.automation_blueprint_audit_identity(v_row.id, v_doc), NULL);
END
$$;

ALTER FUNCTION public.delete_automation_blueprint(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_automation_blueprint(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.delete_automation_blueprint(text) TO authenticated;

COMMENT ON FUNCTION public.delete_automation_blueprint(text) IS
  'Deletes the blueprint with this key: a Shopfloor Manager or an Administrator (42501 otherwise), on one '
  'that exists (404), that no automation is made from (23503, naming each). Writes one '
  'AUTOMATION_BLUEPRINT_DELETED row (0376).';

-- Keeps an automation's rows and drops its link to its blueprint: from then on it is written whole, and a
-- change of the blueprint leaves it alone.
CREATE OR REPLACE FUNCTION public.detach_automation_blueprint(p_key text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_row  public.automations;
  v_old  jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
    RAISE EXCEPTION 'Only a Shopfloor Manager or an Administrator may detach an automation from its blueprint.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();

  SELECT * INTO v_row FROM public.automations WHERE key = p_key FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM public.raise_not_found(format('There is no automation %s.', coalesce(quote_literal(p_key), 'NULL')));
  END IF;
  IF v_row.blueprint_id IS NULL THEN
    RAISE EXCEPTION 'Automation % is not made from a blueprint.', v_row.key USING ERRCODE = 'check_violation';
  END IF;
  v_old := public.automation_stored_document(v_row.id)
           || jsonb_build_object('use_blueprint', public.automation_blueprint_use(v_row.id));
  UPDATE public.automations SET blueprint_id = NULL, blueprint_inputs = NULL, updated_at = now() WHERE id = v_row.id;
  PERFORM public.file_automation_act('changed', v_row.id,
    public.automation_audit_identity(v_row.id, v_old, NULL),
    public.automation_audit_identity(v_row.id, public.automation_stored_document(v_row.id), NULL));
END
$$;

ALTER FUNCTION public.detach_automation_blueprint(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.detach_automation_blueprint(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.detach_automation_blueprint(text) TO authenticated;

COMMENT ON FUNCTION public.detach_automation_blueprint(text) IS
  'Drops the link of the automation with this key to its blueprint and keeps its rows: a Shopfloor '
  'Manager or an Administrator (42501 otherwise), on one that exists (404) and is made from a blueprint '
  '(23514). Writes one AUTOMATION_CHANGED row (0376).';

-- -------------------------------------------------------------------------------------------------
-- 9. Self-check
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.automation_blueprints'::regclass AND c.relrowsecurity) THEN
    RAISE EXCEPTION '0376: row security is off on automation_blueprints';
  END IF;
  IF has_table_privilege('anon', 'public.automation_blueprints', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.automation_blueprints', 'SELECT')
     OR has_table_privilege('authenticated', 'public.automation_blueprints', 'INSERT')
     OR has_table_privilege('authenticated', 'public.automation_blueprints', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.automation_blueprints', 'DELETE') THEN
    RAISE EXCEPTION '0376: authenticated does not read automation_blueprints, or may write it directly, or anon may read it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'automations_blueprint_id_fkey' AND confdeltype = 'r') THEN
    RAISE EXCEPTION '0376: an automation''s link to its blueprint does not hold the blueprint while it is used';
  END IF;

  FOREACH v_fn IN ARRAY ARRAY['public.apply_automations(jsonb, boolean)', 'public.apply_automation_blueprint(jsonb, boolean)',
                              'public.delete_automation_blueprint(text)', 'public.detach_automation_blueprint(text)',
                              'public.expand_automation_blueprints(jsonb)',
                              'public.file_automation_blueprint_act(text, uuid, jsonb, jsonb)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND p.prosecdef
                      AND p.proconfig @> ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0376: % is not SECURITY DEFINER with its search_path pinned', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0376: anon may execute %', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['public.automation_blueprint_parse(jsonb)', 'public.automation_blueprint_document(uuid)',
                              'public.automation_input_marker(jsonb)', 'public.automation_selector_check(jsonb, text)',
                              'public.automation_input_value(jsonb, jsonb, text)', 'public.automation_blueprint_reason(jsonb, jsonb)',
                              'public.describe_automation_type_selectors(text, jsonb)',
                              'public.file_automation_blueprint_act(text, uuid, jsonb, jsonb)',
                              'public.automation_blueprint_audit_identity(uuid, jsonb)'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0376: an API role may execute %', v_fn;
    END IF;
  END LOOP;

  -- apply_automations() is still 0360's, with the expansion before the parse.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.apply_automations(jsonb, boolean)'::regprocedure;
  IF position('PERFORM public.require_mfa();' IN v_src) = 0
     OR position('t.entity_id IS NOT DISTINCT FROM' IN v_src) = 0 OR position('t.metric_name IS NOT DISTINCT FROM' IN v_src) = 0
     OR position('public.expand_automation_blueprints(p_doc)' IN v_src) = 0
     OR position('public.automations_parse(v_expanded -> ''document'')' IN v_src) = 0 THEN
    RAISE EXCEPTION '0376: apply_automations() does not expand a blueprint''s automations before the parse';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.automations_document(text[])'::regprocedure;
  IF position('IN (''site_wide'', ''followed_site'')' IN v_src) = 0 OR position('public.automation_blueprint_use(a.id)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0376: automations_document() does not write an automation made from a blueprint as its use';
  END IF;

  -- The marker is {"!input": name} and nothing else, and a file that is not one blueprint is refused.
  IF public.automation_input_marker('{"!input": "limit"}'::jsonb) IS DISTINCT FROM 'limit'
     OR public.automation_input_marker('{"!input": "limit", "x": 1}'::jsonb) IS NOT NULL
     OR public.automation_input_marker('"limit"'::jsonb) IS NOT NULL THEN
    RAISE EXCEPTION '0376: automation_input_marker() does not read {"!input": name} alone';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.expand_automation_blueprints(jsonb)'::regprocedure;
  IF position('public.has_role(ARRAY[''Administrator'', ''Shopfloor_Manager''])' IN v_src) = 0 THEN
    RAISE EXCEPTION '0376: expand_automation_blueprints() does not ask for a Shopfloor Manager or an Administrator';
  END IF;
  IF jsonb_array_length(public.automation_blueprint_parse('[]'::jsonb) -> 'reasons') = 0 THEN
    RAISE EXCEPTION '0376: automation_blueprint_parse() does not refuse a file that is not one blueprint';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
