# suite:
#   lanes: db
#   why: 0385, 0386 -- devices_not_reporting() names a device never born, and a born one whose births say
#     nothing of the metric and that the historian holds no series of, asked of the historian once and
#     not at all when the births answer; a historian that cannot answer names none of those, and is
#     not asked again in that transaction. A
#     threshold, and a stopped_reporting trigger with a metric, warn of each such device at its path, a
#     blueprint's on its input; a file with warnings alone is applied, its preview carries them, and a
#     refusal elsewhere still writes nothing. A derived metric is checked for every device at once and
#     refused as before. The drawer's read names each device of a saved automation not reporting.

"""
A trigger warns of a device that has not reported its metric (0385, 0386).

    python supabase/migrations/test_a_trigger_warns_of_a_device_that_has_not_reported_its_metric.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no historian, so a local table stands in for the foreign telemetry_latest inside the
transaction, as the evaluator's suite does. Every test rolls back.

What is held here:

  * The check. Of five devices, the one never born and the born one with nothing of the metric are
    named; a last birth that declared it, a birth that stated a value of it, and a series in the
    historian each answer for theirs. The historian is asked once, by the born devices' wire ids, and
    not at all when the births answer for every device. A historian that cannot answer leaves those
    devices unnamed, and is not asked again in that transaction. No API role may execute it.
  * The save. A threshold warns at each such device's path, "<name> has not reported <metric>.", and a
    file with warnings and no reasons is applied; the preview carries the same warnings and writes
    nothing; a refused automation beside one with warnings writes nothing. A stopped_reporting trigger
    warns for its `metric`, and says nothing without one. A blueprint's warning is placed on its input.
    The result keeps its contract: no `canon`.
  * The derived check. A threshold on a derived metric asks device_derived_metrics() once for all the
    devices it names, and refuses and keeps what it did; it has no warning.
  * The drawer. automation_devices_not_reporting() names each device of a saved automation, with the
    measured metric it has not reported, for every role and no one without one; a device that reports
    is no longer named.
"""
import json
import os
import unittest

import psycopg2
import psycopg2.errors
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MANAGER_ID = "a0d17385-0000-4000-8000-0000000385a1"
OPERATOR_ID = "a0d17385-0000-4000-8000-0000000385a2"
PEOPLE = ((MANAGER_ID, "Shopfloor_Manager"), (OPERATOR_ID, "Operator"))
NO_ROLE_ID = "a0d17385-0000-4000-8000-0000000385a3"
# Written out, not formatted: the roles a caller is presented as.
SET_ROLE = {
    "authenticated": "SET LOCAL ROLE authenticated;",
    "anon": "SET LOCAL ROLE anon;",
}
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
NEVER = "a5d17385-1000-4000-8000-000000000001"
DECLARED = "b5d17385-1000-4000-8000-000000000002"
STATED = "c5d17385-1000-4000-8000-000000000003"
HEARD = "d5d17385-1000-4000-8000-000000000004"
SILENT = "e5d17385-1000-4000-8000-000000000005"
NAMES = {NEVER: "Test_0385_Lathe_1", DECLARED: "Test_0385_Lathe_2", STATED: "Test_0385_Lathe_3",
         HEARD: "Test_0385_Lathe_4", SILENT: "Test_0385_Lathe_5"}
TEMP = "Test_0385/Coolant_Temp"
OTHER = "Test_0385/Spindle_Load"
RATE = "Test_0385/Parts_Per_Hour"


def threshold(device, metric=TEMP):
    return {"trigger": "threshold", "device": device, "metric": metric, "above": 40}


def automation(key="coolant", triggers=None):
    return {"id": key, "alias": "Coolant hot", "enabled": True,
            "triggers": [threshold([NEVER, DECLARED, STATED, HEARD, SILENT])] if triggers is None else triggers,
            "actions": [{"action": "alert", "severity": "warning"}]}


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.devices_not_reporting(uuid[], text)') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0385 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@not-reported.test"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10), (%s, 10);", (TEMP, OTHER))
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, derivation) VALUES (%s, 10, %s);",
                         (RATE, Json({"kind": "counter_rate", "input": OTHER})))
        self.sparkplug = {}
        for device, name in NAMES.items():
            born = device != NEVER
            birth = [TEMP, OTHER] if device == DECLARED else [OTHER]
            self.cur.execute("INSERT INTO public.devices (id, name, first_dbirth_at, last_birth_metrics)"
                             " VALUES (%s, %s, CASE WHEN %s THEN now() - interval '1 day' END, %s) RETURNING sparkplug_id;",
                             (device, name, born, birth if born else None))
            self.sparkplug[device] = self.cur.fetchone()[0]
        # A birth that stated a value: ingestion keeps the last in asset_config.
        self.cur.execute("INSERT INTO public.asset_config (asset_id, metric_name, val_double, datatype, stated_at)"
                         " VALUES (%s, %s, 21.5, 10, now() - interval '1 day');", (self.sparkplug[STATED], TEMP))
        self.stand_in()
        self.cur.execute("INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                         " VALUES (now() - interval '1 hour', %s, %s, 22.0), (now(), %s, %s, 3.0);",
                         (self.sparkplug[HEARD], TEMP, self.sparkplug[SILENT], OTHER))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def stand_in(self):
        """A local table where the foreign telemetry_latest is, for this transaction."""
        self.owner()
        self.cur.execute(
            "DROP FOREIGN TABLE timescale.telemetry_latest CASCADE;"
            "CREATE TABLE timescale.telemetry_latest ("
            ' "time" timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,'
            " val_double double precision, val_string text, val_bool boolean);")

    def owner(self):
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")

    def as_person(self, user_id, sql, args=(), role="authenticated"):
        self.cur.execute("SAVEPOINT as_person;")
        try:
            claims = {"sub": user_id, "role": role, "aal": "aal1"} if user_id else {"role": role}
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(claims),))
            self.cur.execute(SET_ROLE[role])
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT as_person;")
            raise
        finally:
            self.owner()
        self.cur.execute("RELEASE SAVEPOINT as_person;")
        return rows

    def apply(self, *documents, dry_run=False):
        return self.as_person(MANAGER_ID, "SELECT public.apply_automations(%s::jsonb, %s);",
                              (Json(list(documents)), dry_run))[0][0]

    def not_reporting(self, devices, metric=TEMP):
        self.owner()
        self.cur.execute("SELECT device_id::text, device_name FROM public.devices_not_reporting(%s::uuid[], %s)"
                         " ORDER BY device_name;", (list(devices), metric))
        return self.cur.fetchall()

    def historian_reads(self):
        """How many times this transaction has scanned the stand-in, by any path."""
        self.cur.execute("SELECT coalesce(sum(seq_scan + coalesce(idx_scan, 0)), 0) FROM pg_stat_xact_user_tables"
                         " WHERE schemaname = 'timescale' AND relname = 'telemetry_latest';")
        return self.cur.fetchone()[0]

    def warning(self, device):
        return f"{NAMES[device]} has not reported {TEMP}."


class TheCheck(Base):
    def test_the_never_born_and_the_born_with_nothing_of_it_are_named(self):
        self.assertEqual(self.not_reporting(NAMES), [(NEVER, NAMES[NEVER]), (SILENT, NAMES[SILENT])])

    def test_each_source_answers_for_its_own_device(self):
        for device in (DECLARED, STATED, HEARD):
            with self.subTest(device=NAMES[device]):
                self.assertEqual(self.not_reporting([device]), [])
        # The metric each was born with is reported by all four born devices, and the one never born has none.
        self.assertEqual(self.not_reporting(NAMES, OTHER), [(NEVER, NAMES[NEVER])])

    def test_the_historian_is_asked_once_and_only_of_the_devices_the_births_leave_open(self):
        before = self.historian_reads()
        self.not_reporting(NAMES)
        self.assertEqual(self.historian_reads() - before, 1, "one read of the historian for every open device")
        before = self.historian_reads()
        self.assertEqual(self.not_reporting([NEVER, DECLARED, STATED]), [(NEVER, NAMES[NEVER])])
        self.assertEqual(self.historian_reads() - before, 0, "the births answer for every device, so it is not asked")

    def test_a_historian_that_cannot_answer_leaves_the_born_devices_unnamed(self):
        self.cur.execute(
            "DROP TABLE timescale.telemetry_latest;"
            "CREATE FUNCTION public.test_0385_historian_down() RETURNS TABLE (\"time\" timestamptz, asset_id text,"
            " metric_name text, val_double double precision) LANGUAGE plpgsql AS"
            " $$BEGIN RAISE EXCEPTION 'could not connect to the historian'; END$$;"
            "CREATE VIEW timescale.telemetry_latest AS SELECT * FROM public.test_0385_historian_down();")
        self.assertEqual(self.not_reporting(NAMES), [(NEVER, NAMES[NEVER])])
        # And the save goes on: the never-born device is warned of, and nothing is refused.
        result, = self.apply(automation(), dry_run=True)
        self.assertEqual((result["status"], result["reasons"]), ("new", []))
        self.assertEqual([w["message"] for w in result["warnings"]], [self.warning(NEVER)])

    def test_a_historian_that_failed_is_not_asked_again_in_the_transaction(self):
        # Each read counts itself in a sequence, which a failed read's rollback does not take back.
        self.cur.execute(
            "CREATE SEQUENCE public.test_0385_asked;"
            "DROP TABLE timescale.telemetry_latest;"
            "CREATE FUNCTION public.test_0385_historian_down() RETURNS TABLE (\"time\" timestamptz, asset_id text,"
            " metric_name text, val_double double precision) LANGUAGE plpgsql AS"
            " $$BEGIN PERFORM nextval('public.test_0385_asked'); RAISE EXCEPTION 'could not connect to the historian'; END$$;"
            "CREATE VIEW timescale.telemetry_latest AS SELECT * FROM public.test_0385_historian_down();")
        for _ in range(3):
            self.assertEqual(self.not_reporting(NAMES), [(NEVER, NAMES[NEVER])])
        self.cur.execute("SELECT last_value, current_setting('aber.historian_unreachable', true) FROM public.test_0385_asked;")
        self.assertEqual(self.cur.fetchone(), (1, "on"), "one failed read, and the transaction marked")

    def test_a_transaction_marked_unreachable_does_not_ask_the_historian(self):
        self.cur.execute("SELECT set_config('aber.historian_unreachable', 'on', true);")
        before = self.historian_reads()
        # The historian holds nothing of TEMP for the silent device, but is not asked, so it is not named.
        self.assertEqual(self.not_reporting(NAMES), [(NEVER, NAMES[NEVER])])
        self.assertEqual(self.historian_reads() - before, 0)

    def test_nothing_given_names_nothing(self):
        self.assertEqual(self.not_reporting([]), [])
        self.assertEqual(self.not_reporting(NAMES, None), [])

    def test_no_api_role_may_execute_it(self):
        for role in ("anon", "authenticated", "service_role"):
            with self.subTest(role=role):
                self.cur.execute("SELECT has_function_privilege(%s, 'public.devices_not_reporting(uuid[], text)', 'EXECUTE');",
                                 (role,))
                self.assertFalse(self.cur.fetchone()[0])


class TheSave(Base):
    def test_a_threshold_warns_at_each_device_that_has_not_reported_and_is_applied(self):
        result, = self.apply(automation())
        self.assertEqual((result["status"], result["reasons"]), ("new", []))
        self.assertEqual(result["warnings"], [
            {"path": "$[0].triggers[0].device[0]", "message": self.warning(NEVER)},
            {"path": "$[0].triggers[0].device[4]", "message": self.warning(SILENT)}])
        self.assertNotIn("canon", result, "apply_automations() keeps its contract")
        self.cur.execute("SELECT count(*) FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         " WHERE a.key = 'coolant' AND NOT t.is_archived;")
        self.assertEqual(self.cur.fetchone()[0], 5, "every device is kept, and watches the metric from its first reading")

    def test_one_device_is_warned_of_at_device_itself(self):
        result, = self.apply(automation(triggers=[threshold(SILENT)]), dry_run=True)
        self.assertEqual(result["warnings"], [{"path": "$[0].triggers[0].device", "message": self.warning(SILENT)}])

    def test_the_preview_carries_the_same_warnings_and_writes_nothing(self):
        preview, = self.apply(automation(), dry_run=True)
        self.cur.execute("SELECT count(*) FROM public.automations WHERE key = 'coolant';")
        self.assertEqual(self.cur.fetchone()[0], 0)
        applied, = self.apply(automation())
        self.assertEqual(preview["warnings"], applied["warnings"])
        self.assertEqual([preview["status"], applied["status"]], ["new", "new"])
        # Saved again, it is unchanged, and still says so.
        again, = self.apply(automation(), dry_run=True)
        self.assertEqual((again["status"], again["warnings"]), ("unchanged", applied["warnings"]))

    def test_a_refusal_beside_a_warning_writes_nothing(self):
        refused = automation("refused", triggers=[threshold(DECLARED, "Test_0385/Nothing_Has_This")])
        results = self.apply(automation(), refused)
        self.assertEqual([r["status"] for r in results], ["new", "refused"])
        self.assertEqual(len(results[0]["warnings"]), 2)
        self.cur.execute("SELECT count(*) FROM public.automations WHERE key IN ('coolant', 'refused');")
        self.assertEqual(self.cur.fetchone()[0], 0)

    def test_a_device_that_reports_has_no_warning(self):
        result, = self.apply(automation(triggers=[threshold([DECLARED, STATED, HEARD])]), dry_run=True)
        self.assertEqual((result["status"], result["warnings"]), ("new", []))

    def test_a_stopped_reporting_trigger_warns_for_its_metric_and_not_without_one(self):
        with_metric = automation("silent", triggers=[{"trigger": "stopped_reporting", "device": [DECLARED, SILENT], "metric": TEMP}])
        result, = self.apply(with_metric, dry_run=True)
        self.assertEqual((result["status"], result["reasons"]), ("new", []))
        self.assertEqual(result["warnings"], [{"path": "$[0].triggers[0].device[1]", "message": self.warning(SILENT)}])
        for trigger in ({"trigger": "stopped_reporting", "device": [NEVER, SILENT]}, {"trigger": "stopped_reporting"}):
            with self.subTest(trigger=trigger):
                result, = self.apply(automation("silent", triggers=[trigger]), dry_run=True)
                self.assertEqual((result["status"], result["warnings"]), ("new", []))

    def test_a_blueprints_warning_is_placed_on_its_input(self):
        blueprint = {
            "blueprint": {"id": "coolant-hot", "name": "Coolant hot", "description": "Warns when coolant runs hot.",
                          "input": {"machine": {"name": "Machine", "selector": {"device": {}}},
                                    "metric": {"name": "Temperature", "selector": {"metric": {"type": "number"}}}}},
            "triggers": [{"trigger": "threshold", "device": {"!input": "machine"}, "metric": {"!input": "metric"}, "above": 40}],
            "actions": [{"action": "alert", "severity": "warning"}]}
        saved = self.as_person(MANAGER_ID, "SELECT public.apply_automation_blueprint(%s::jsonb, false);", (Json(blueprint),))
        self.assertEqual(saved[0][0][0]["status"], "new", saved)
        use = {"id": "coolant-lathe-5", "alias": "Coolant hot on lathe 5",
               "use_blueprint": {"blueprint": "coolant-hot", "input": {"machine": SILENT, "metric": TEMP}}}
        result, = self.apply(use)
        self.assertEqual((result["status"], result["reasons"]), ("new", []))
        self.assertEqual([w["path"] for w in result["warnings"]], ["$[0].use_blueprint.input.machine"])
        self.assertIn(self.warning(SILENT), result["warnings"][0]["message"])


class TheDerivedCheck(Base):
    def setUp(self):
        super().setUp()
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES"
                         " ('Test_0385_Schema', %s, %s) RETURNING id;",
                         (Json({"type": "object", "properties": {OTHER: {}}}), [RATE]))
        schema = self.cur.fetchone()[0]
        for device in (DECLARED, STATED, HEARD):
            self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id) VALUES (%s, %s);", (device, schema))

    def test_every_device_is_asked_in_one_call_and_refused_as_before(self):
        self.cur.execute("SET LOCAL track_functions = 'all';")
        fn = "public.device_derived_metrics(uuid[])"
        self.cur.execute("SELECT coalesce(pg_stat_get_xact_function_calls(%s::regprocedure::oid), 0);", (fn,))
        start = self.cur.fetchone()[0]
        result, = self.apply(automation(triggers=[threshold(list(NAMES), RATE)]), dry_run=True)
        self.cur.execute("SELECT coalesce(pg_stat_get_xact_function_calls(%s::regprocedure::oid), 0);", (fn,))
        self.assertEqual(self.cur.fetchone()[0] - start, 1, "one call for the five devices")
        self.assertEqual(result["status"], "refused")
        self.assertEqual([r["path"] for r in result["reasons"]], ["$[0].triggers[0].device[0]", "$[0].triggers[0].device[4]"])
        self.assertEqual(result["reasons"][0]["message"],
                         f"{NAMES[NEVER]} has no schema, so it has no derived metric. Give it one that names `{RATE}`.")
        self.assertEqual(result["warnings"], [], "a derived metric is no device's to report")

    def test_what_the_automation_watches_already_stays(self):
        result, = self.apply(automation(triggers=[threshold([DECLARED, STATED], RATE)]))
        self.assertEqual(result["status"], "new")
        self.cur.execute("DELETE FROM public.device_submodels WHERE device_id = %s;", (STATED,))
        again, = self.apply(automation(triggers=[threshold([DECLARED, STATED], RATE)]), dry_run=True)
        self.assertEqual((again["status"], again["reasons"]), ("unchanged", []))
        other, = self.apply(automation("other", triggers=[threshold([DECLARED, STATED], RATE)]), dry_run=True)
        self.assertEqual([r["path"] for r in other["reasons"]], ["$[0].triggers[0].device[1]"])


class TheDrawer(Base):
    def drawer(self, automation_id, user=OPERATOR_ID, role="authenticated"):
        return self.as_person(user, "SELECT device_id::text, metric_name FROM public.automation_devices_not_reporting(%s)"
                                    " ORDER BY device_id;", (automation_id,), role=role)

    def test_it_names_each_device_not_reporting_its_measured_metric(self):
        triggers = [threshold([NEVER, DECLARED, SILENT]), threshold([HEARD, SILENT], OTHER), threshold([DECLARED], RATE)]
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES"
                         " ('Test_0385_Schema', %s, %s) RETURNING id;", (Json({"type": "object", "properties": {OTHER: {}}}), [RATE]))
        self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id) VALUES (%s, %s);",
                         (DECLARED, self.cur.fetchone()[0]))
        result, = self.apply(automation(triggers=triggers))
        self.assertEqual(result["status"], "new", result)
        self.assertEqual(self.drawer(result["id"]), [(NEVER, TEMP), (SILENT, TEMP)],
                         "Lathe 5 reports its load; Lathe 1 has never sent the load either, but nothing watches it there")
        # The device reports: it is no longer named.
        self.cur.execute("INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                         " VALUES (now(), %s, %s, 30.0);", (self.sparkplug[SILENT], TEMP))
        self.assertEqual(self.drawer(result["id"]), [(NEVER, TEMP)])

    def test_every_role_reads_it_and_no_one_without_one(self):
        result, = self.apply(automation())
        for user_id in (MANAGER_ID, OPERATOR_ID):
            self.assertEqual(len(self.drawer(result["id"], user_id)), 2)
        self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                         " VALUES (%s, 'no-role@not-reported.test', 'not-a-real-hash', now());", (NO_ROLE_ID,))
        for user_id, role in ((None, "anon"), (None, "authenticated"), (NO_ROLE_ID, "authenticated")):
            with self.subTest(user=user_id, role=role), self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                self.drawer(result["id"], user_id, role=role)

    def test_an_automation_without_devices_names_none(self):
        result, = self.apply(automation(triggers=[{"trigger": "stopped_reporting"}]))
        self.assertEqual(self.drawer(result["id"]), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
