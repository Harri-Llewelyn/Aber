# suite:
#   lanes: db
#   why: 0387 -- a backtest checks its draft once: backtest_automation() and apply_automations() share
#     apply_automations_canon(), which parses the document once and keeps what it would store, so a
#     backtest calls the parse once; apply_automations() answers what it did, with warnings and without
#     canon, to the same callers; the shared work is no API role's.

"""
A backtest checks its draft once (0387).

    python supabase/migrations/test_a_backtest_checks_its_draft_once.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no historian, so local tables stand in for the foreign telemetry_latest, telemetry_1m
and telemetry_1h inside the transaction, as the backtest's suite does. Every test rolls back.

What is held here:

  * Once. A backtest of a draft calls automations_parse() once and apply_automations_canon() once, and
    apply_automations() not at all, and tries what the save would store: the same occurrences as
    before. A draft with warnings alone is tried.
  * The contract. apply_automations() answers each automation's index, key, status, id, changes,
    reasons and warnings, and no canon, in a preview and an apply; it is refused to an Operator, and to
    a Shopfloor Manager without the second factor when the switch asks for it. A backtest is refused to
    the same people, and refuses what the save refuses with its reasons.
  * The shared work. apply_automations_canon() runs as its caller with its search_path pinned, and no
    API role may execute it.
"""
import json
import os
import unittest
from datetime import timedelta

import psycopg2
import psycopg2.errors
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

OPERATOR_ID = "a0d17387-0000-4000-8000-0000000387a1"
MANAGER_ID = "a0d17387-0000-4000-8000-0000000387a2"
PEOPLE = ((OPERATOR_ID, "Operator"), (MANAGER_ID, "Shopfloor_Manager"))
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
DEV_A = "a6d17387-1000-4000-8000-000000000001"
DEV_B = "b6d17387-1000-4000-8000-000000000002"
METRIC = "Test_0387/Spindle_Temperature"
RESULT_KEYS = {"index", "key", "status", "id", "changes", "reasons", "warnings"}


def automation(key="spindle", devices=(DEV_A, DEV_B), metric=METRIC):
    return {"id": key, "alias": "Spindle bearing hot", "enabled": True,
            "triggers": [{"trigger": "threshold", "device": list(devices), "metric": metric, "above": 80, "for": "2m"}],
            "actions": [{"action": "alert", "severity": "warning"}]}


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.apply_automations_canon(jsonb, boolean)') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0387 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@backtest-once.test"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        self.sparkplug = {}
        for device, name in ((DEV_A, "Test_0387_Lathe_3"), (DEV_B, "Test_0387_Lathe_4")):
            self.cur.execute("INSERT INTO public.devices (id, name, first_dbirth_at, last_birth_metrics)"
                             " VALUES (%s, %s, now() - interval '1 day', %s) RETURNING sparkplug_id;", (device, name, [METRIC]))
            self.sparkplug[device] = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10);", (METRIC,))
        self.cur.execute(
            "DROP FOREIGN TABLE timescale.telemetry_latest CASCADE;"
            "CREATE TABLE timescale.telemetry_latest ("
            ' "time" timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,'
            " val_double double precision, val_string text, val_bool boolean);")
        for rollup in ("telemetry_1m", "telemetry_1h"):
            self.cur.execute(
                f"DROP FOREIGN TABLE timescale.{rollup} CASCADE;"
                f"CREATE TABLE timescale.{rollup} (bucket timestamptz NOT NULL, asset_id text NOT NULL,"
                " metric_name text NOT NULL, sum_double double precision, n_double bigint, min_double double precision,"
                " max_double double precision, last_double double precision, last_string text, last_bool boolean,"
                " n_rows bigint);")
        # An hour back on a whole minute; DEV_A runs hot from its 10th minute to its 20th.
        self.cur.execute("SELECT date_trunc('minute', now()) - interval '1 hour';")
        self.t0 = self.cur.fetchone()[0]
        for device in (DEV_A, DEV_B):
            self.cur.execute(
                "INSERT INTO timescale.telemetry_1m (bucket, asset_id, metric_name, n_double, min_double, max_double, last_double)"
                " SELECT %s + make_interval(mins => m), %s, %s, 1, v, v, v"
                "   FROM generate_series(0, 40) m, LATERAL (SELECT CASE WHEN %s AND m BETWEEN 10 AND 19 THEN 90.0 ELSE 60.0 END) x(v);",
                (self.t0, self.sparkplug[device], METRIC, device == DEV_A))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def at(self, minutes):
        return self.t0 + timedelta(minutes=minutes)

    def owner(self):
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")

    def as_person(self, user_id, sql, args=(), aal="aal1"):
        self.cur.execute("SAVEPOINT as_person;")
        try:
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": "authenticated", "aal": aal}),))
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

    def apply(self, *documents, dry_run=False, user=MANAGER_ID):
        return self.as_person(user, "SELECT public.apply_automations(%s::jsonb, %s);",
                              (Json(list(documents)), dry_run))[0][0]

    def backtest(self, document, user=MANAGER_ID):
        return self.as_person(user, "SELECT public.backtest_automation(%s::jsonb, %s, %s);",
                              (Json([document]), self.at(1), self.at(40)))[0][0]

    def calls(self):
        self.cur.execute("SELECT f, coalesce(pg_stat_get_xact_function_calls(f::regprocedure::oid), 0)"
                         " FROM unnest(ARRAY['public.automations_parse(jsonb)', 'public.apply_automations_canon(jsonb, boolean)',"
                         "                   'public.apply_automations(jsonb, boolean)']) f;")
        return dict(self.cur.fetchall())


class Once(Base):
    def test_a_backtest_parses_its_draft_once(self):
        self.cur.execute("SET LOCAL track_functions = 'all';")
        before = self.calls()
        result = self.backtest(automation())
        after = self.calls()
        self.assertEqual(result["status"], "tried", result)
        self.assertEqual({f: after[f] - before[f] for f in after}, {
            "public.automations_parse(jsonb)": 1, "public.apply_automations_canon(jsonb, boolean)": 1,
            "public.apply_automations(jsonb, boolean)": 0})

    def test_it_tries_what_the_save_would_store(self):
        result = self.backtest(automation())
        self.assertEqual((result["series"], result["count"]), (2, 1), result)
        (occurrence,) = result["occurrences"]
        self.assertEqual((occurrence["device"], occurrence["value"]), (DEV_A, 90.0))

    def test_a_draft_with_warnings_alone_is_tried(self):
        silent = "c6d17387-1000-4000-8000-000000000003"
        self.cur.execute("INSERT INTO public.devices (id, name) VALUES (%s, 'Test_0387_Lathe_5');", (silent,))
        preview, = self.apply(automation(devices=(DEV_A, silent)), dry_run=True)
        self.assertEqual((preview["status"], len(preview["warnings"])), ("new", 1))
        self.assertEqual(self.backtest(automation(devices=(DEV_A, silent)))["status"], "tried")


class TheContract(Base):
    def test_apply_answers_what_it_did_and_no_canon(self):
        for dry_run in (True, False):
            with self.subTest(dry_run=dry_run):
                result, = self.apply(automation(), dry_run=dry_run)
                self.assertEqual(set(result), RESULT_KEYS)
                self.assertEqual(result["status"], "new")
        refused, = self.apply(automation("other", metric="Test_0387/Nothing_Has_This"), dry_run=True)
        self.assertEqual((refused["status"], set(refused)), ("refused", RESULT_KEYS))

    def test_the_same_people_are_refused_both(self):
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.apply(automation(), dry_run=True, user=OPERATOR_ID)
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.backtest(automation(), user=OPERATOR_ID)
        self.cur.execute("UPDATE public.system_settings SET value = 'true'::jsonb WHERE key = %s;", (SWITCH,))
        for call in (lambda: self.apply(automation(), dry_run=True), lambda: self.backtest(automation())):
            with self.assertRaises(psycopg2.Error) as caught:
                call()
            self.assertEqual(caught.exception.pgcode, "42501", str(caught.exception))
        result = self.as_person(MANAGER_ID, "SELECT public.backtest_automation(%s::jsonb, %s, %s);",
                                (Json([automation()]), self.at(1), self.at(40)), aal="aal2")[0][0]
        self.assertEqual(result["status"], "tried")

    def test_a_backtest_refuses_what_the_save_refuses_with_its_reasons(self):
        draft = automation(metric="Test_0387/Nothing_Has_This")
        saved, = self.apply(draft, dry_run=True)
        tried = self.backtest(draft)
        self.assertEqual((tried["status"], tried["reasons"]), ("refused", saved["reasons"]))


class TheSharedWork(Base):
    def test_it_runs_as_its_caller_pinned_and_no_api_role_may_execute_it(self):
        self.cur.execute("SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'public.apply_automations_canon(jsonb, boolean)'::regprocedure;")
        self.assertEqual(self.cur.fetchone(), (False, ["search_path=public"]))
        for role in ("anon", "authenticated", "service_role"):
            with self.subTest(role=role):
                self.cur.execute("SELECT has_function_privilege(%s, 'public.apply_automations_canon(jsonb, boolean)', 'EXECUTE');",
                                 (role,))
                self.assertFalse(self.cur.fetchone()[0])
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.as_person(MANAGER_ID, "SELECT public.apply_automations_canon(%s::jsonb, true);", (Json([automation()]),))


if __name__ == "__main__":
    unittest.main(verbosity=2)
