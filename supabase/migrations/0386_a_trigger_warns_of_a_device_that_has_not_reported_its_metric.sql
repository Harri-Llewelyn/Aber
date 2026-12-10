-- 0386: A trigger warns of a device that has not reported its metric.
--
-- A threshold on a metric a device has never sent was saved and watched nothing, and nothing said so
-- (#1919). A blueprint makes it easy: one metric for a list of machines, some of which lack it. It is
-- not refused: a device may be added before it reports, and an automation written for a machine before
-- it is commissioned. It is a warning.
--
--   * threshold_trigger_parse() and stopped_reporting_trigger_parse() (for its optional `metric`) give
--     `warnings` beside `reasons`: for each device named that has not reported a measured metric, as
--     devices_not_reporting() (0385) answers, "Lathe 3 has not reported Coolant/Temp." at the device's
--     path. Each asks once for all the devices a trigger names.
--   * threshold_trigger_parse() checks a derived metric for all the devices it names at once, in one
--     call of device_derived_metrics() and one query of the automation's triggers, where it asked once
--     for each device (#1920). What it refuses is as it was.
--   * automations_parse() collects each item's warnings beside its reasons. A warning refuses nothing;
--     apply_automations() (0387) answers them.
--
-- Reasoning: supabase/README.md, "A trigger warns of a device that has not reported its metric (0385)".
-- Idempotent.
--
-- Redefines public.threshold_trigger_parse: 0386 warns of a device that has not reported a measured
--   metric, and checks a derived one for every device at once; 0360's asked device by device
-- Redefines public.stopped_reporting_trigger_parse: 0386 warns of a device that has not reported the
--   metric it names; 0372's said nothing
-- Redefines public.automations_parse: 0386 collects each type's warnings beside its reasons

-- -------------------------------------------------------------------------------------------------
-- 1. The `threshold` trigger
-- -------------------------------------------------------------------------------------------------
-- 0360's, with the devices checked at once and the warning. The keys only threshold has: `metric` a
-- number in the catalogue, exactly one of `above` and `below`, and `device` required. The core has
-- checked the type, the keys it takes, `for` and each device; p_context.devices is what it kept, each
-- {id, path, position}, or null when `device` is left out. A threshold on a derived metric is for a
-- device that has it, unless the automation watches it already (0336). One on a measured metric warns
-- of each device that has not reported it. One row per device kept. VOLATILE, as devices_not_reporting()
-- is: it marks a historian that failed for the rest of the transaction (0385).
CREATE OR REPLACE FUNCTION public.threshold_trigger_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE plpgsql VOLATILE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_reasons   jsonb := '[]'::jsonb;
  v_warnings  jsonb := '[]'::jsonb;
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
  v_ids       uuid[];
  -- The devices given that have a derived metric, or that the automation watches it on already; and
  -- those that have not reported a measured one, with their names. Each keyed by device id.
  v_has       jsonb := '{}'::jsonb;
  v_silent    jsonb := '{}'::jsonb;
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

  -- device: required, and each one has a derived metric it is given, all of them asked at once. A
  -- measured metric a device has not reported is a warning on it: the trigger is kept, and watches it
  -- from the first reading.
  IF jsonb_typeof(p_context -> 'devices') IS DISTINCT FROM 'array' THEN
    v_reasons := v_reasons || public.automation_reason(p_path || '.device',
      '`device` is the id of the device to watch, or a list of ids. Copy them from the Devices page.');
  ELSE
    v_ids := ARRAY(SELECT (d ->> 'id')::uuid FROM jsonb_array_elements(p_context -> 'devices') d);
    IF v_metric IS NOT NULL AND v_derived THEN
      SELECT coalesce(jsonb_object_agg(x.device_id, true), '{}'::jsonb) INTO v_has
        FROM public.device_derived_metrics(v_ids) x
       WHERE x.metric_name = v_metric;
      SELECT v_has || coalesce(jsonb_object_agg(t.entity_id, true), '{}'::jsonb) INTO v_has
        FROM public.automation_triggers t
       WHERE t.automation_id = (SELECT a.id FROM public.automations a WHERE a.key = p_context ->> 'automation')
         AND NOT t.is_archived AND t.entity_id = ANY (v_ids) AND t.metric_name = v_metric;
    ELSIF v_metric IS NOT NULL THEN
      SELECT coalesce(jsonb_object_agg(n.device_id, n.device_name), '{}'::jsonb) INTO v_silent
        FROM public.devices_not_reporting(v_ids, v_metric) n;
    END IF;
    FOR v_dev IN SELECT d FROM jsonb_array_elements(p_context -> 'devices') d LOOP
      IF v_metric IS NOT NULL AND v_derived AND NOT v_has ? (v_dev ->> 'id') THEN
        v_reasons := v_reasons || public.automation_reason(
          v_dev ->> 'path', public.device_lacks_derived_metric_words((v_dev ->> 'id')::uuid, v_metric));
      ELSE
        IF v_silent ? (v_dev ->> 'id') THEN
          v_warnings := v_warnings || public.automation_reason(v_dev ->> 'path',
            format('%s has not reported %s.', v_silent ->> (v_dev ->> 'id'), v_metric));
        END IF;
        v_rows := v_rows || jsonb_build_object(
          'device_position', v_dev -> 'position', 'entity_id', v_dev -> 'id', 'metric_name', v_metric,
          'comparison', v_cmp, 'threshold', to_jsonb(v_threshold));
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('reasons', v_reasons, 'warnings', v_warnings,
                            'rows', CASE WHEN jsonb_array_length(v_reasons) = 0 THEN v_rows ELSE '[]'::jsonb END);
END
$$;

ALTER FUNCTION public.threshold_trigger_parse(jsonb, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.threshold_trigger_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.threshold_trigger_parse(jsonb, text, jsonb) IS
  'The `threshold` trigger''s own keys, after the core''s: a numeric catalogue metric, `above` or `below`, '
  'and a device each row is for, which has a derived metric unless the automation watches it already, '
  'every device checked at once. A device that has not reported a measured metric '
  '(devices_not_reporting()) is a warning, not a reason. {reasons, warnings, rows}, one row per device. '
  'Called by automations_parse() (0256, 0336, 0360, 0386).';

-- -------------------------------------------------------------------------------------------------
-- 2. The `stopped_reporting` trigger
-- -------------------------------------------------------------------------------------------------
-- 0372's, with the warning. The core has checked the type, the keys it takes and each device in
-- `device`. `metric` is one catalogue metric a device can send, so not a derived one; `intervals` a
-- whole number from 2 to 100, kept in settings unless it is the default. A device named that has not
-- reported the metric is warned of. One row per device kept, or one with no device. VOLATILE, as
-- devices_not_reporting() is (0385).
CREATE OR REPLACE FUNCTION public.stopped_reporting_trigger_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE plpgsql VOLATILE
    SET search_path TO 'public'
    AS $$
DECLARE
  c_intervals CONSTANT integer := 3;
  c_least     CONSTANT integer := 2;
  c_most      CONSTANT integer := 100;
  v_reasons   jsonb := '[]'::jsonb;
  v_warnings  jsonb := '[]'::jsonb;
  v_rows      jsonb := '[]'::jsonb;
  v_settings  jsonb := '{}'::jsonb;
  v_val       jsonb;
  v_metric    text;
  v_derived   boolean;
  v_num       numeric;
  -- The devices given that have not reported the metric, with their names, keyed by device id.
  v_silent    jsonb := '{}'::jsonb;
BEGIN
  IF p_item ? 'metric' THEN
    v_val := p_item -> 'metric';
    IF jsonb_typeof(v_val) <> 'string' THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.metric',
        '`metric` is the catalogue name of one metric, such as Spindle/LOAD. Leave it out to watch every metric a device declares.');
    ELSE
      v_metric := v_val #>> '{}';
      SELECT m.derivation IS NOT NULL INTO v_derived FROM public.metric_catalog m WHERE m.name = v_metric;
      IF v_derived IS NULL THEN
        v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
          '`%s` is not in the metric catalogue. Register it on the Metrics page first.', v_metric));
        v_metric := NULL;
      ELSIF v_derived THEN
        v_reasons := v_reasons || public.automation_reason(p_path || '.metric', format(
          '`%s` is derived: Aber computes it, and no device sends it. Name one of its inputs.', v_metric));
        v_metric := NULL;
      END IF;
    END IF;
  END IF;

  IF p_item ? 'intervals' THEN
    v_val := p_item -> 'intervals';
    IF jsonb_typeof(v_val) = 'number' THEN
      v_num := (v_val #>> '{}')::numeric;
    END IF;
    IF v_num IS NULL OR v_num <> trunc(v_num) OR v_num NOT BETWEEN c_least AND c_most THEN
      v_reasons := v_reasons || public.automation_reason(p_path || '.intervals', format(
        '`intervals` is how many of its device''s intervals a metric may send nothing for: a whole number from %s to %s.',
        c_least, c_most));
    ELSIF v_num <> c_intervals THEN
      v_settings := jsonb_build_object('intervals', v_num::integer);
    END IF;
  END IF;

  IF jsonb_typeof(p_context -> 'devices') = 'array' THEN
    -- A device that has not reported the metric it names is a warning on it: the pair is kept.
    IF v_metric IS NOT NULL THEN
      SELECT coalesce(jsonb_object_agg(n.device_id, n.device_name), '{}'::jsonb) INTO v_silent
        FROM public.devices_not_reporting(ARRAY(SELECT (d ->> 'id')::uuid FROM jsonb_array_elements(p_context -> 'devices') d),
                                          v_metric) n;
      SELECT coalesce(jsonb_agg(public.automation_reason(e.d ->> 'path',
               format('%s has not reported %s.', v_silent ->> (e.d ->> 'id'), v_metric)) ORDER BY e.ord), '[]'::jsonb)
        INTO v_warnings
        FROM jsonb_array_elements(p_context -> 'devices') WITH ORDINALITY AS e(d, ord)
       WHERE v_silent ? (e.d ->> 'id');
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('device_position', d -> 'position', 'entity_id', d -> 'id',
                                                 'metric_name', v_metric, 'settings', v_settings)), '[]'::jsonb)
      INTO v_rows
      FROM jsonb_array_elements(p_context -> 'devices') d;
  ELSE
    v_rows := jsonb_build_array(jsonb_build_object('metric_name', v_metric, 'settings', v_settings));
  END IF;

  RETURN jsonb_build_object('reasons', v_reasons, 'warnings', v_warnings,
                            'rows', CASE WHEN jsonb_array_length(v_reasons) = 0 THEN v_rows ELSE '[]'::jsonb END);
END
$$;

ALTER FUNCTION public.stopped_reporting_trigger_parse(jsonb, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stopped_reporting_trigger_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.stopped_reporting_trigger_parse(jsonb, text, jsonb) IS
  'The `stopped_reporting` trigger''s own keys, after the core''s: an optional catalogue `metric` that is '
  'not derived, and an optional whole number of `intervals` from 2 to 100, kept in settings unless it is '
  '3, the default. A device it names that has not reported the metric (devices_not_reporting()) is a '
  'warning. {reasons, warnings, rows}: one row per device, or one with no device. Called by '
  'automations_parse() (0372, 0386).';

-- -------------------------------------------------------------------------------------------------
-- 3. Checking a document
-- -------------------------------------------------------------------------------------------------
-- 0360's, with each type's warnings collected beside its reasons. Reads the catalogue, the devices and
-- the types, and the historian through devices_not_reporting(), and writes nothing. A file is bounded:
-- 500 automations, 100 triggers each, 500 devices a trigger and 10,000 devices in all. For each
-- automation, in order: {index, key, reasons, warnings, canon, kinds}. `canon` is the automation as it
-- would be stored, with every value typed and every default made explicit, and null when there is any
-- reason to refuse it. A warning does not make it null. `kinds` is each item's type and the path of its
-- type key. Every reason and warning is collected, so a person fixes a file in one pass.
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
  v_warnings jsonb;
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
    v_warnings := '[]'::jsonb;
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
        v_warnings := v_warnings || coalesce(v_made -> 'warnings', '[]'::jsonb);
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
      'index', i, 'key', v_id, 'reasons', v_reasons, 'warnings', v_warnings, 'kinds', v_kinds,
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
  'Checks a document of automations and writes nothing: for each, {index, key, reasons, warnings, canon, kinds}. '
  'canon is the automation as it would be stored, typed and with its defaults explicit, and null when '
  'there is any reason to refuse it. Every reason is collected, each with a JSON path. Checks an '
  'automation''s keys, its lists, each item''s type and the keys the type takes, `device` and a '
  'trigger''s `for`, and calls each type''s parse function by name for the rest. Called by '
  'apply_automations(). A type''s parse may give warnings beside its reasons: what is kept but may not '
  'do what it says, such as a device that has not reported the metric. They refuse nothing (0256, 0336, '
  '0360, 0386).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.threshold_trigger_parse(jsonb, text, jsonb)',
                              'public.stopped_reporting_trigger_parse(jsonb, text, jsonb)',
                              'public.automations_parse(jsonb)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure AND NOT p.prosecdef
                      AND p.proconfig = ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0386: % is not SECURITY INVOKER with its search_path pinned to public', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0386: an API role may execute %', v_fn;
    END IF;
  END LOOP;
  -- A threshold asks once for all its devices: one call of each check, none device by device.
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.threshold_trigger_parse(jsonb, text, jsonb)'::regprocedure;
  IF regexp_count(v_src, 'public\.device_derived_metrics\(') <> 1 OR position('public.device_derived_metrics(v_ids)' IN v_src) = 0
     OR regexp_count(v_src, 'public\.automation_triggers') <> 1 OR position('t.entity_id = ANY (v_ids)' IN v_src) = 0
     OR regexp_count(v_src, 'public\.devices_not_reporting\(') <> 1
     OR position('''warnings'', v_warnings' IN v_src) = 0 THEN
    RAISE EXCEPTION '0386: threshold_trigger_parse() does not check its devices at once and warn of those that have not reported';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.stopped_reporting_trigger_parse(jsonb, text, jsonb)'::regprocedure;
  IF regexp_count(v_src, 'public\.devices_not_reporting\(') <> 1 OR position('''warnings'', v_warnings' IN v_src) = 0 THEN
    RAISE EXCEPTION '0386: stopped_reporting_trigger_parse() does not warn of a device that has not reported its metric';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = 'public.automations_parse(jsonb)'::regprocedure;
  IF position('v_warnings := v_warnings || coalesce(v_made -> ''warnings'', ''[]''::jsonb);' IN v_src) = 0
     OR position('''warnings'', v_warnings' IN v_src) = 0 THEN
    RAISE EXCEPTION '0386: automations_parse() does not collect each type''s warnings';
  END IF;
  -- A file needs only its type to switch a stopped_reporting trigger on, and it warns of nothing then.
  IF public.stopped_reporting_trigger_parse('{"trigger": "stopped_reporting"}'::jsonb, '$[0].triggers[0]', '{"devices": null}'::jsonb)
     <> '{"reasons": [], "warnings": [], "rows": [{"metric_name": null, "settings": {}}]}'::jsonb THEN
    RAISE EXCEPTION '0386: a stopped_reporting trigger with no keys of its own is not one site-wide row';
  END IF;
END
$check$;
