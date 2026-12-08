# suite:
#   lanes: db
#   why: 0360 -- a type is a row and the functions it names: the table refuses a row whose functions
#     are missing, of another shape or open to an API role; threshold and alert are registered, and
#     every registered type has a JSON Schema definition with its keys and a valid fixture. A second
#     trigger type planted by the test parses, stores, renders, re-applies unchanged, is read, fires
#     with its own words, keeps its state, resolves, and keeps its id on a re-upload with no device; a
#     planted condition holds a due pair back; a planted action runs after the alert, and a type its
#     row gives to Administrators is refused to a Shopfloor Manager. No core function is declared again.

"""
An automation type attaches in one place (0360).

    python supabase/migrations/test_an_automation_type_attaches_in_one_place.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no historian, so a local table stands in for the foreign telemetry_latest inside the
transaction, as the evaluator's suite does. Every test rolls back, so the types it plants never
outlive it.

What is held here:

  * The table of types. Every signed-in role reads it and none writes it. A row naming a function that
    is missing, that has another shape than its list's contract, or that an API role may execute is
    refused. `threshold` and `alert` are registered with their functions.
  * The guard. Every registered type has a definition in the JSON Schema the dashboard serves,
    titled with its name, in its list's `oneOf`, with the keys its row takes; and a valid fixture
    uses it.
  * A second trigger type, `test_equal`, planted here as a migration would add one: its functions and
    its row, and no core function declared again. It is parsed, stored with its settings, rendered
    back flat, re-applied unchanged, read, held, fired with its own words, resolved, and its state is
    kept between runs.
  * The three faults the core fixes, each through that type: the evaluator fires from the verdict a
    read keeps, not from a comparison it judges again; it keeps every type's state, not only
    threshold's; and a re-upload keeps the id and the open alert of a trigger that names no device.
  * A condition type, planted: a due pair whose condition fails waits, pending, and fires at the
    first run its condition passes.
  * An action type, planted: it runs after the alert, in the order of the list, with the pair it is
    for; and a type whose row names Administrators is refused to a Shopfloor Manager.
"""
import json
import os
import re
import unittest
from datetime import timedelta
from pathlib import Path

import psycopg2
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

REPO = Path(__file__).resolve().parents[2]
SCHEMA_PATH = REPO / "frontend" / "public" / "json-schema" / "automations.schema.json"
FIXTURES = REPO / "supabase" / "automations-fixtures"

ADMIN_ID = "a0d17360-0000-4000-8000-0000000360a1"
MANAGER_ID = "a0d17360-0000-4000-8000-0000000360a2"
PEOPLE = ((ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"))
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
DEV_A = "a3d17360-1000-4000-8000-000000000001"
DEV_B = "b3d17360-1000-4000-8000-000000000002"
METRIC = "Test_0360/Load"

# The functions the core is made of. Planting a type declares none of them again.
CORE = (
    "automations_parse(jsonb)", "apply_automations(jsonb, boolean)", "automation_document(jsonb)",
    "automation_stored_document(uuid)", "automation_readings(timestamp with time zone)",
    "automation_live_triggers(text)", "evaluate_automations(timestamp with time zone)",
    "machine_condition_readings()", "machine_condition_rows()",
)

# A second trigger type, as a migration would add it: its three functions, closed to the API roles,
# and its row. It fires while a metric's latest value equals a number, on a device or on every device.
EQUAL_TYPE = """
CREATE FUNCTION public.test_equal_trigger_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'reasons', (SELECT coalesce(jsonb_agg(r), '[]'::jsonb) FROM (
                  SELECT public.automation_reason(p_path || '.metric', '`metric` names the metric to compare.') AS r
                   WHERE coalesce(jsonb_typeof(p_item -> 'metric'), '') <> 'string'
                  UNION ALL
                  SELECT public.automation_reason(p_path || '.equals', '`equals` is the number it fires at.')
                   WHERE coalesce(jsonb_typeof(p_item -> 'equals'), '') <> 'number') x),
    'rows', CASE WHEN jsonb_typeof(p_context -> 'devices') = 'array'
                 THEN (SELECT coalesce(jsonb_agg(jsonb_build_object(
                         'device_position', d -> 'position', 'entity_id', d -> 'id', 'metric_name', p_item -> 'metric',
                         'settings', jsonb_build_object('equals', p_item -> 'equals'))), '[]'::jsonb)
                         FROM jsonb_array_elements(p_context -> 'devices') d)
                 ELSE jsonb_build_array(jsonb_build_object('metric_name', p_item -> 'metric',
                                                           'settings', jsonb_build_object('equals', p_item -> 'equals')))
            END);
$$;
CREATE FUNCTION public.test_equal_trigger_read(p_triggers jsonb, p_at timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision,
               observed_at timestamp with time zone, breached boolean, judged jsonb)
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT t.id, d.id, t.metric_name, l.val_double, l."time", l.val_double = (t.settings ->> 'equals')::double precision,
         jsonb_build_object('equals', t.settings -> 'equals')
    FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, settings jsonb)
    JOIN public.devices d ON d.id = t.entity_id OR (t.entity_id IS NULL AND NOT coalesce(d.is_archived, false))
    JOIN timescale.telemetry_latest l ON l.asset_id = d.sparkplug_id AND l.metric_name = t.metric_name
   WHERE l.val_double IS NOT NULL AND p_at IS NOT NULL;
$$;
CREATE FUNCTION public.test_equal_trigger_words(p_pairs jsonb)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, words text, "values" jsonb)
    LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT (p ->> 'trigger_id')::uuid, (p ->> 'entity_id')::uuid, p ->> 'metric_name',
         format('%s is %s, equal to %s', p ->> 'metric_name', p ->> 'value', p -> 'judged' ->> 'equals'),
         jsonb_build_object('value', p -> 'value', 'equals', p -> 'judged' -> 'equals')
    FROM jsonb_array_elements(p_pairs) p;
$$;
REVOKE ALL ON FUNCTION public.test_equal_trigger_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_equal_trigger_read(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_equal_trigger_words(jsonb) FROM PUBLIC, anon, authenticated, service_role;
SELECT public.register_automation_type('test_equal', 'triggers',
  p_keys => ARRAY['trigger', 'device', 'metric', 'equals', 'for'],
  p_parse => 'test_equal_trigger_parse', p_read => 'test_equal_trigger_read', p_words => 'test_equal_trigger_words',
  p_fires_from => 'read');
"""

# A condition type: a pair passes on the devices it names.
ON_DEVICE_TYPE = """
CREATE FUNCTION public.test_on_device_condition_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN jsonb_typeof(p_context -> 'devices') = 'array'
              THEN jsonb_build_object('reasons', '[]'::jsonb,
                                      'rows', jsonb_build_array(jsonb_build_object('settings', jsonb_build_object('device', p_item -> 'device'))))
              ELSE jsonb_build_object('reasons', jsonb_build_array(public.automation_reason(p_path || '.device', '`device` names the devices it passes on.')),
                                      'rows', '[]'::jsonb) END;
$$;
CREATE FUNCTION public.test_on_device_condition_check(p_pairs jsonb, p_at timestamp with time zone)
RETURNS TABLE (condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT p.condition_id, p.trigger_id, p.entity_id, p.metric_name
    FROM jsonb_to_recordset(p_pairs) AS p(condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text, settings jsonb)
   WHERE p_at IS NOT NULL
     AND p.entity_id::text IN (SELECT jsonb_array_elements_text(CASE jsonb_typeof(p.settings -> 'device')
                                                                  WHEN 'array' THEN p.settings -> 'device'
                                                                  ELSE jsonb_build_array(p.settings -> 'device') END));
$$;
REVOKE ALL ON FUNCTION public.test_on_device_condition_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_on_device_condition_check(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
SELECT public.register_automation_type('test_on_device', 'conditions', p_keys => ARRAY['condition', 'device'],
  p_parse => 'test_on_device_condition_parse', p_check => 'test_on_device_condition_check');
"""

# An action type: it writes a mark, and whether the alert of the pair was already firing.
MARK_TYPE = """
CREATE TABLE public.test_0360_marks (note text, trigger_id uuid, entity_id uuid, summary text, at timestamptz, after_alert boolean);
CREATE FUNCTION public.test_mark_action_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN jsonb_typeof(p_item -> 'note') = 'string'
              THEN jsonb_build_object('reasons', '[]'::jsonb,
                                      'rows', jsonb_build_array(jsonb_build_object('settings', jsonb_build_object('note', p_item -> 'note'))))
              ELSE jsonb_build_object('reasons', jsonb_build_array(public.automation_reason(p_path || '.note', '`note` is the words it marks.')),
                                      'rows', '[]'::jsonb) END;
$$;
CREATE FUNCTION public.test_mark_action_run(p_fired jsonb, p_at timestamp with time zone) RETURNS void
    LANGUAGE sql SET search_path TO 'public' AS $$
  INSERT INTO public.test_0360_marks (note, trigger_id, entity_id, summary, at, after_alert)
  SELECT f.settings ->> 'note', f.trigger_id, f.entity_id, f.summary, p_at,
         EXISTS (SELECT 1 FROM public.platform_alerts a
                  WHERE a.fingerprint = public.automation_alert_fingerprint(f.trigger_id, f.entity_id, f.metric_name)
                    AND a.status = 'firing')
    FROM jsonb_to_recordset(p_fired) AS f(trigger_id uuid, entity_id uuid, metric_name text, summary text, settings jsonb);
$$;
REVOKE ALL ON FUNCTION public.test_mark_action_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_mark_action_run(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
SELECT public.register_automation_type('test_mark', 'actions', p_keys => ARRAY['action', 'note'],
  p_parse => 'test_mark_action_parse', p_run => 'test_mark_action_run');
"""


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def equal_trigger(device=DEV_A, equals=5, **over):
    t = {"trigger": "test_equal", "device": device, "metric": METRIC, "equals": equals}
    t.update(over)
    return {k: v for k, v in t.items() if v is not None}


def automation(key="equal", triggers=None, actions=None, **over):
    a = {"id": key, "alias": "Load equal", "enabled": True,
         "triggers": [equal_trigger()] if triggers is None else triggers,
         "actions": actions or [{"action": "alert", "severity": "warning"}]}
    a.update(over)
    return a


class TypesBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.automation_types') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0360 is not applied to this database")
        # The evaluator's lock, so pg_cron's run does nothing while this transaction plants a type.
        self.cur.execute("SET LOCAL lock_timeout = '30s';"
                         "SELECT pg_advisory_xact_lock(hashtextextended('evaluate_automations', 0));"
                         "SET LOCAL lock_timeout = 0;")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@types.test"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        self.sparkplug = {}
        for device, name in ((DEV_A, "Test_0360_A"), (DEV_B, "Test_0360_B")):
            self.cur.execute("INSERT INTO public.devices (id, name) VALUES (%s, %s) RETURNING sparkplug_id;", (device, name))
            self.sparkplug[device] = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10);", (METRIC,))
        self.cur.execute("SELECT date_trunc('second', now()) - interval '1 hour';")
        self.t0 = self.cur.fetchone()[0]

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def owner(self):
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")

    def as_person(self, user_id, sql, args=()):
        self.cur.execute("SAVEPOINT as_person;")
        try:
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": "authenticated", "aal": "aal1"}),))
            self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT as_person;")
            raise
        finally:
            self.owner()
        self.cur.execute("RELEASE SAVEPOINT as_person;")
        return rows

    def apply(self, documents, dry_run=False, user=MANAGER_ID):
        return self.as_person(user, "SELECT public.apply_automations(%s::jsonb, %s);", (Json(documents), dry_run))[0][0]

    def document(self, keys=None):
        return self.as_person(MANAGER_ID, "SELECT public.automations_document(%s);", (keys,))[0][0]

    def stand_in(self):
        """A local table where the foreign telemetry_latest is, for this transaction."""
        self.owner()
        self.cur.execute(
            "DROP FOREIGN TABLE timescale.telemetry_latest CASCADE;"
            "CREATE TABLE timescale.telemetry_latest ("
            ' "time" timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,'
            " val_double double precision, val_string text, val_bool boolean);")

    def reading(self, value, device=DEV_A):
        self.owner()
        self.cur.execute("DELETE FROM timescale.telemetry_latest WHERE asset_id = %s AND metric_name = %s;",
                         (self.sparkplug[device], METRIC))
        self.cur.execute("INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                         " VALUES (%s, %s, %s, %s);", (self.t0, self.sparkplug[device], METRIC, value))

    def plant(self, *types):
        self.owner()
        for sql in types:
            self.cur.execute(sql)

    def core_sources(self):
        self.owner()
        self.cur.execute("SELECT p.oid::regprocedure::text, md5(p.prosrc) FROM pg_proc p"
                         " WHERE p.oid = ANY (%s::regprocedure[]) ORDER BY 1;", ([f"public.{c}" for c in CORE],))
        return self.cur.fetchall()

    def evaluate(self, seconds=0):
        self.owner()
        self.cur.execute("SELECT public.evaluate_automations(%s);", (self.t0 + timedelta(seconds=seconds),))
        return self.cur.fetchone()[0]

    def at(self, seconds):
        return self.t0 + timedelta(seconds=seconds)

    def trigger_ids(self, key="equal"):
        self.owner()
        self.cur.execute("SELECT t.id FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         " WHERE a.key = %s ORDER BY t.position, t.device_position;", (key,))
        return [r[0] for r in self.cur.fetchall()]

    def alerts(self, trigger_id, device=DEV_A):
        self.owner()
        self.cur.execute("SELECT status, starts_at, summary, \"values\", labels FROM public.platform_alerts"
                         " WHERE fingerprint = public.automation_alert_fingerprint(%s, %s, %s) ORDER BY starts_at;",
                         (trigger_id, device, METRIC))
        return self.cur.fetchall()

    def state(self, trigger_id, device=DEV_A):
        self.owner()
        self.cur.execute("SELECT pending_since, firing_since, breached, judged, comparison, threshold, last_value"
                         "  FROM public.automation_trigger_states WHERE trigger_id = %s AND entity_id = %s AND metric_name = %s;",
                         (trigger_id, device, METRIC))
        return self.cur.fetchone()


class TheTable(TypesBase):
    def test_every_role_reads_it_and_none_writes_it(self):
        for table in ("automation_types", "automation_conditions"):
            with self.subTest(table=table):
                self.cur.execute("SELECT has_table_privilege('anon', %s, 'SELECT'), has_table_privilege('authenticated', %s, 'SELECT'),"
                                 "       has_table_privilege('authenticated', %s, 'INSERT'), has_table_privilege('authenticated', %s, 'UPDATE')",
                                 (f"public.{table}",) * 4)
                self.assertEqual(self.cur.fetchone(), (False, True, False, False))
        rows = self.as_person(MANAGER_ID, "SELECT name, list FROM public.automation_types WHERE name IN ('threshold', 'alert') ORDER BY name;")
        self.assertEqual(rows, [("alert", "actions"), ("threshold", "triggers")])

    def test_threshold_and_alert_name_their_functions(self):
        self.cur.execute("SELECT name, keys, most, fires_from, parse_function, read_function, words_function, run_function"
                         "  FROM public.automation_types WHERE name IN ('threshold', 'alert') ORDER BY name;")
        self.assertEqual(self.cur.fetchall(), [
            ("alert", ["action", "severity"], 1, None, "alert_action_parse", None, None, "alert_action_run"),
            ("threshold", ["trigger", "device", "metric", "above", "below", "for"], None, "read",
             "threshold_trigger_parse", "threshold_trigger_read", "threshold_trigger_words", None)])

    def refused(self, sql):
        self.cur.execute("SAVEPOINT refused;")
        with self.assertRaises(psycopg2.Error) as caught:
            self.cur.execute(sql)
        self.cur.execute("ROLLBACK TO SAVEPOINT refused;")
        return caught.exception

    def test_a_row_whose_functions_are_missing_or_of_another_shape_or_open_is_refused(self):
        missing = self.refused("SELECT public.register_automation_type('test_missing', 'actions', ARRAY['action'], 'no_such_parse', p_run => 'no_such_run');")
        self.assertEqual(missing.pgcode, "42883")
        self.assertIn("no_such_parse", str(missing))
        # A read that answers other columns than the contract's.
        self.cur.execute("CREATE FUNCTION public.test_bad_read(p_triggers jsonb, p_at timestamptz) RETURNS TABLE (trigger_id uuid)"
                         " LANGUAGE sql AS $$ SELECT NULL::uuid $$;"
                         "REVOKE ALL ON FUNCTION public.test_bad_read(jsonb, timestamptz) FROM PUBLIC, anon, authenticated, service_role;")
        shape = self.refused("SELECT public.register_automation_type('test_bad', 'triggers', ARRAY['trigger'], 'threshold_trigger_parse',"
                             " p_read => 'test_bad_read', p_words => 'threshold_trigger_words', p_fires_from => 'read');")
        self.assertEqual(shape.pgcode, "42P13")
        # A function the API roles may execute, as a new one may by default.
        self.cur.execute("CREATE FUNCTION public.test_open_run(p_fired jsonb, p_at timestamptz) RETURNS void LANGUAGE sql AS $$ SELECT $$;")
        self.cur.execute("GRANT EXECUTE ON FUNCTION public.test_open_run(jsonb, timestamptz) TO authenticated;")
        opened = self.refused("SELECT public.register_automation_type('test_open', 'actions', ARRAY['action'], 'alert_action_parse',"
                              " p_run => 'test_open_run');")
        self.assertEqual(opened.pgcode, "42501")
        # A type whose keys do not start with its list's key, or that has no run for an action.
        self.refused("SELECT public.register_automation_type('test_keys', 'actions', ARRAY['trigger'], 'alert_action_parse', p_run => 'alert_action_run');")
        self.refused("SELECT public.register_automation_type('test_norun', 'actions', ARRAY['action'], 'alert_action_parse');")

    def test_every_registered_type_has_its_definition_its_keys_and_a_valid_fixture(self):
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        automation_def = schema["$defs"]["automation"]["properties"]
        valid = [json.loads(p.read_text(encoding="utf-8"))["document"] for p in sorted((FIXTURES / "valid").glob("*.json"))]
        self.cur.execute("SELECT name, list, keys FROM public.automation_types ORDER BY name;")
        types = self.cur.fetchall()
        self.assertGreaterEqual(len(types), 2)
        for name, list_name, keys in types:
            with self.subTest(type=name):
                refs = [b["$ref"].split("/")[-1] for b in automation_def[list_name].get("items", {}).get("oneOf", [])]
                defs = [schema["$defs"][r] for r in refs if schema["$defs"][r].get("title") == name]
                self.assertEqual(len(defs), 1, f"{list_name}'s oneOf has no definition titled {name}")
                self.assertEqual(sorted(defs[0]["properties"]), sorted(keys))
                self.assertEqual(defs[0]["properties"][keys[0]].get("const"), name)
                tell = keys[0]
                used = any(item.get(tell) == name for doc in valid for a in doc for item in a.get(list_name, []))
                self.assertTrue(used, f"no fixture in valid/ uses {name}")
        # And the other way: every definition in a list's oneOf is a registered type.
        registered = {name for name, _, _ in types}
        for list_name in ("triggers", "conditions", "actions"):
            for branch in automation_def[list_name].get("items", {}).get("oneOf", []):
                with self.subTest(definition=branch["$ref"]):
                    self.assertIn(schema["$defs"][branch["$ref"].split("/")[-1]]["title"], registered)


class ASecondTriggerType(TypesBase):
    def setUp(self):
        super().setUp()
        self.stand_in()
        self.before = self.core_sources()
        self.plant(EQUAL_TYPE)

    def test_planting_it_declares_no_core_function_again(self):
        self.assertEqual(len(self.before), len(CORE))
        self.assertEqual(self.core_sources(), self.before)

    def test_it_is_parsed_stored_rendered_and_reapplied_unchanged(self):
        results = self.apply([automation(triggers=[equal_trigger([DEV_A, DEV_B], equals=7.5, **{"for": "5m"}),
                                                    equal_trigger(None, equals=3)])])
        self.assertEqual([r["status"] for r in results], ["new"], results)
        self.owner()
        self.cur.execute("SELECT t.kind, t.entity_id::text, t.metric_name, t.comparison, t.threshold, t.hold_seconds, t.settings"
                         "  FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         " WHERE a.key = 'equal' ORDER BY t.position, t.device_position;")
        self.assertEqual(self.cur.fetchall(), [
            ("test_equal", DEV_A, METRIC, None, None, 300, {"equals": 7.5}),
            ("test_equal", DEV_B, METRIC, None, None, 300, {"equals": 7.5}),
            ("test_equal", None, METRIC, None, None, 0, {"equals": 3})])
        document = self.document(["equal"])
        self.assertEqual(document["automations"][0]["triggers"], [
            {"trigger": "test_equal", "device": [DEV_A, DEV_B], "metric": METRIC, "equals": 7.5, "for": "5m"},
            {"trigger": "test_equal", "metric": METRIC, "equals": 3}])
        again = self.apply(document["automations"], dry_run=True)
        self.assertEqual([r["status"] for r in again], ["unchanged"])

    def test_its_keys_are_its_own_and_its_parse_gives_its_reasons(self):
        results = self.apply([automation(triggers=[{"trigger": "test_equal", "device": DEV_A, "above": 4},
                                                   {"trigger": "nothing", "metric": METRIC}])], dry_run=True)
        reasons = {(r["path"], r["message"]) for r in results[0]["reasons"]}
        self.assertIn(("$[0].triggers[0].above", "`above` is not a key a test_equal trigger takes. Remove it."
                       " The keys are trigger, device, metric, equals and for."), reasons)
        self.assertIn(("$[0].triggers[0].metric", "`metric` names the metric to compare."), reasons)
        self.assertIn(("$[0].triggers[0].equals", "`equals` is the number it fires at."), reasons)
        # With two types, a trigger of neither is refused at its type alone.
        self.assertEqual([p for p, _ in reasons if p.startswith("$[0].triggers[1]")], ["$[0].triggers[1].trigger"])
        self.assertIn("This release has `frozen_value`, `stopped_reporting`, `test_equal` and `threshold`.", dict(reasons)["$[0].triggers[1].trigger"])

    def test_it_is_read_held_fired_with_its_words_and_resolved(self):
        self.apply([automation(triggers=[equal_trigger(**{"for": "2m"})])])
        t, = self.trigger_ids()
        self.reading(5)
        self.assertEqual(self.evaluate(0), 1)
        self.assertEqual(self.state(t)[:4], (self.at(0), None, True, {"equals": 5}))
        self.evaluate(60)
        self.assertEqual(self.alerts(t), [], "a minute short of its hold")
        self.evaluate(120)
        (status, starts, summary, values, labels), = self.alerts(t)
        self.assertEqual((status, starts), ("firing", self.at(120)))
        self.assertEqual(summary, f"Test_0360_A: {METRIC} is 5, equal to 5 for 2m")
        self.assertEqual(values, {"value": 5, "equals": 5})
        self.assertEqual(labels, {"severity": "warning", "entity_type": "device", "metric": METRIC,
                                  "automation": "equal", "trigger_id": str(t)})
        self.cur.execute("SELECT condition, subject, detail FROM public.machine_condition_rows() WHERE trigger_id = %s;", (t,))
        self.assertEqual(self.cur.fetchall(), [("test_equal", "Test_0360_A", f"{METRIC} is 5, equal to 5")])
        self.reading(6)
        self.evaluate(180)
        self.assertEqual([a[0] for a in self.alerts(t)], ["resolved"])
        self.assertEqual(self.state(t)[:3], (None, None, False))

    # -- the three faults -------------------------------------------------------------------------

    def test_the_evaluator_fires_from_the_verdict_the_read_keeps(self):
        """A type with no comparison and no threshold fires: nothing judges its breach again."""
        self.apply([automation()])
        t, = self.trigger_ids()
        self.reading(5)
        self.evaluate(0)
        self.assertEqual(self.state(t)[2:6], (True, {"equals": 5}, None, None))
        self.assertEqual([a[0] for a in self.alerts(t)], ["firing"])

    def test_the_evaluator_keeps_the_state_of_every_type(self):
        """Its state row lives from run to run, so its hold is served; a run that deleted it never fires."""
        self.apply([automation(triggers=[equal_trigger(**{"for": "5m"})])])
        t, = self.trigger_ids()
        self.reading(5)
        for seconds in (0, 60, 120, 180, 240):
            self.evaluate(seconds)
            self.assertEqual(self.state(t)[0], self.at(0), f"at {seconds} s the hold began at 0")
        self.evaluate(300)
        self.assertEqual([a[0] for a in self.alerts(t)], ["firing"])

    def test_a_reupload_keeps_a_trigger_with_no_device_and_its_open_alert(self):
        self.apply([automation(triggers=[equal_trigger(None)])])
        t, = self.trigger_ids()
        self.reading(5)
        self.evaluate(0)
        self.assertEqual([a[0] for a in self.alerts(t)], ["firing"])
        results = self.apply([automation(triggers=[equal_trigger(None)], alias="Load equal, renamed")])
        self.assertEqual([(r["status"], r["changes"]) for r in results], [("changed", ["alias"])])
        self.assertEqual(self.trigger_ids(), [t], "the same row, so the same fingerprint")
        self.assertEqual([a[0] for a in self.alerts(t)], ["firing"])
        # A new number is the same trigger too; another metric is not.
        self.apply([automation(triggers=[equal_trigger(None, equals=6)], alias="Load equal, renamed")])
        self.assertEqual(self.trigger_ids(), [t])

    def test_a_trigger_with_no_device_watches_every_device_and_lets_an_archived_one_go(self):
        self.apply([automation(triggers=[equal_trigger(None)])])
        t, = self.trigger_ids()
        self.reading(5, DEV_A)
        self.reading(5, DEV_B)
        self.assertEqual(self.evaluate(0), 2)
        self.assertEqual([a[0] for a in self.alerts(t, DEV_B)], ["firing"])
        self.as_person(MANAGER_ID, "UPDATE public.devices SET is_archived = true, archived_at = now() WHERE id = %s;", (DEV_B,))
        self.evaluate(60)
        self.assertIsNone(self.state(t, DEV_B), "an archived device's state goes")
        self.assertEqual([a[0] for a in self.alerts(t, DEV_B)], ["resolved"], "and its alert with it")
        self.assertEqual([a[0] for a in self.alerts(t, DEV_A)], ["firing"])


class AConditionType(TypesBase):
    def setUp(self):
        super().setUp()
        self.stand_in()
        self.plant(EQUAL_TYPE, ON_DEVICE_TYPE)

    def test_a_due_pair_whose_condition_fails_waits_pending(self):
        results = self.apply([automation(triggers=[equal_trigger(None)],
                                         conditions=[{"condition": "test_on_device", "device": DEV_A}])])
        self.assertEqual([r["status"] for r in results], ["new"], results)
        self.assertEqual(self.document(["equal"])["automations"][0]["conditions"],
                         [{"condition": "test_on_device", "device": DEV_A}])
        t, = self.trigger_ids()
        self.reading(5, DEV_A)
        self.reading(5, DEV_B)
        self.evaluate(0)
        self.assertEqual([a[0] for a in self.alerts(t, DEV_A)], ["firing"])
        self.assertEqual(self.alerts(t, DEV_B), [])
        self.assertEqual(self.state(t, DEV_B)[:2], (self.at(0), None), "held back, pending")
        # The condition passes for B once it names B, and B fires at the next run.
        self.apply([automation(triggers=[equal_trigger(None)],
                               conditions=[{"condition": "test_on_device", "device": [DEV_A, DEV_B]}])])
        self.evaluate(60)
        self.assertEqual([a[0] for a in self.alerts(t, DEV_B)], ["firing"])
        self.assertEqual(self.alerts(t, DEV_B)[0][1], self.at(60))

    def test_with_no_condition_type_the_list_is_refused_as_before(self):
        self.owner()
        self.cur.execute("DELETE FROM public.automation_types WHERE name = 'test_on_device';")
        results = self.apply([automation(conditions=[{"condition": "test_on_device", "device": DEV_A}])], dry_run=True)
        self.assertEqual([r["path"] for r in results[0]["reasons"]], ["$[0].conditions"])


class AnActionType(TypesBase):
    def setUp(self):
        super().setUp()
        self.stand_in()
        self.plant(EQUAL_TYPE, MARK_TYPE)

    def test_each_action_runs_in_the_order_of_its_list(self):
        self.apply([automation(actions=[{"action": "alert", "severity": "info"}, {"action": "test_mark", "note": "checked"}])])
        self.assertEqual(self.document(["equal"])["automations"][0]["actions"],
                         [{"action": "alert", "severity": "info"}, {"action": "test_mark", "note": "checked"}])
        t, = self.trigger_ids()
        self.reading(5)
        self.evaluate(0)
        self.cur.execute("SELECT note, trigger_id, entity_id::text, summary, at, after_alert FROM public.test_0360_marks;")
        self.assertEqual(self.cur.fetchall(), [("checked", t, DEV_A, f"Test_0360_A: {METRIC} is 5, equal to 5", self.at(0), True)])
        self.evaluate(60)
        self.cur.execute("SELECT count(*) FROM public.test_0360_marks;")
        self.assertEqual(self.cur.fetchone()[0], 1, "an action runs when the pair fires, not at each run it stays firing")

    def test_a_type_can_hold_one_at_most(self):
        results = self.apply([automation(actions=[{"action": "alert", "severity": "info"}, {"action": "alert", "severity": "warning"}])],
                             dry_run=True)
        self.assertEqual([(r["path"], r["message"]) for r in results[0]["reasons"]],
                         [("$[0].actions", "An automation takes at most one `alert` action.")])

    def test_a_type_its_row_gives_to_administrators_is_theirs_alone(self):
        self.owner()
        self.cur.execute("UPDATE public.automation_types SET writers = ARRAY['Administrator'] WHERE name = 'test_mark';")
        document = [automation(actions=[{"action": "alert", "severity": "info"}, {"action": "test_mark", "note": "x"}])]
        refused = self.apply(document, dry_run=True)
        self.assertEqual([r["status"] for r in refused], ["refused"])
        self.assertEqual(refused[0]["reasons"], [{"path": "$[0].actions[1].action",
                                                  "message": "Only an Administrator may write an automation with a `test_mark` action."}])
        self.assertEqual([r["status"] for r in self.apply(document, user=ADMIN_ID)], ["new"])
        # Unchanged, the file is the manager's to apply; changed, or without the action, it is not.
        self.assertEqual([r["status"] for r in self.apply(document, dry_run=True)], ["unchanged"])
        without = [automation(alias="Renamed")]
        self.assertEqual([r["status"] for r in self.apply(without, dry_run=True)], ["refused"])
        self.assertTrue(re.search("Administrator", self.apply(without, dry_run=True)[0]["reasons"][0]["message"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
