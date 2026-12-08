# suite:
#   lanes: db
#   why: 0366 -- that list_app_people() names, for an Administrator alone, the first few people who
#     allow each app not removed, newest approval first as the app's drawer lists them, with their
#     email and display name, and that list_apps() still counts them all.

"""
Apps names the people who allow each app (0366).

    python supabase/migrations/test_apps_names_the_people_who_allow_each_app.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here: list_app_people(p_most) answers an Administrator, for every app not removed, the
first p_most people whose approval is in force, newest first and in app_approvals()'s order, each
with their email and display name. A revoked approval and a removed app are left out, and an app
nobody allows has no row. list_apps()'s people_allowing counts every one of them, so the table can
say how many more there are. Every other role, and a caller with none, is refused; so is a p_most
outside 1 to 50.

EVERY TEST ROLLS BACK.
"""
import json
import os
import unittest
from datetime import datetime, timedelta, timezone

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

ADMIN_ID = "a0d36600-0000-4000-8000-0000000366a1"
MANAGER_ID = "a0d36600-0000-4000-8000-0000000366a2"
OPERATOR_ID = "a0d36600-0000-4000-8000-0000000366a3"
AUDITOR_ID = "a0d36600-0000-4000-8000-0000000366a4"
NO_ROLE_ID = "a0d36600-0000-4000-8000-0000000366a5"
PEOPLE = [f"a0d36600-0000-4000-8000-0000000366b{n}" for n in range(1, 9)]

REPORTS = "a0d36600-0000-4000-8000-0000000366c1"   # allowed by eight people, one revoked
DASHBOARD = "a0d36600-0000-4000-8000-0000000366c2"  # allowed by one
UNUSED = "a0d36600-0000-4000-8000-0000000366c3"     # allowed by nobody
GONE = "a0d36600-0000-4000-8000-0000000366c4"       # removed, with an approval left
APPS = [REPORTS, DASHBOARD, UNUSED, GONE]

NOW = datetime(2026, 12, 7, 9, 0, tzinfo=timezone.utc)
COLUMNS = ["client_id", "user_id", "email", "display_name"]


def email_of(user_id):
    return f"{user_id}@apps.test"


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class AppPeopleBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.list_app_people(integer)'), to_regclass('auth.oauth_consents');")
        if None in self.cur.fetchone():
            self.skipTest("0366 or the GoTrue fixture's auth.oauth_consents is not in this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        callers = [(ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"), (OPERATOR_ID, "Operator"),
                   (AUDITOR_ID, "Auditor"), (NO_ROLE_ID, None)]
        for user_id, role in callers + [(p, "Operator") for p in PEOPLE]:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, email_of(user_id)),
            )
            if role:
                self.cur.execute(
                    "INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                    " ON CONFLICT (user_id, role_id) DO NOTHING;",
                    (user_id, roles[role]),
                )
        # Every other person has a display name; the rest are named by their address.
        for n, user_id in enumerate(PEOPLE[::2], start=1):
            self.cur.execute(
                "INSERT INTO public.person_profiles (user_id, display_name) VALUES (%s, %s)"
                " ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name;",
                (user_id, f"Person {n}"),
            )
        for app_id, name, removed in [(REPORTS, "Shift Reports", None), (DASHBOARD, "Line Dashboard", None),
                                      (UNUSED, "Unused Tool", None), (GONE, "Old Tool", NOW - timedelta(days=30))]:
            self.cur.execute(
                "INSERT INTO auth.oauth_clients"
                " (id, registration_type, client_name, redirect_uris, grant_types, client_uri,"
                "  client_secret_hash, created_at, deleted_at)"
                " VALUES (%s, 'manual', %s, 'https://app.test/cb', 'authorization_code,refresh_token',"
                "  'https://app.test', 'a-hash', %s, %s)"
                " ON CONFLICT (id) DO UPDATE SET client_name = EXCLUDED.client_name, deleted_at = EXCLUDED.deleted_at;",
                (app_id, name, NOW - timedelta(days=60), removed),
            )
        self.cur.execute("DELETE FROM auth.oauth_consents WHERE client_id = ANY(%s::uuid[]);", (APPS,))
        # PEOPLE[0] approved Shift Reports most recently, PEOPLE[7] longest ago; PEOPLE[1] revoked theirs.
        for n, user_id in enumerate(PEOPLE):
            self.consent(user_id, REPORTS, NOW - timedelta(hours=n + 1), NOW if n == 1 else None)
        self.consent(PEOPLE[3], DASHBOARD, NOW - timedelta(days=2))
        self.consent(PEOPLE[0], GONE, NOW - timedelta(days=40))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def consent(self, user_id, app_id, granted, revoked=None):
        self.cur.execute(
            "INSERT INTO auth.oauth_consents (user_id, client_id, scopes, granted_at, revoked_at)"
            " VALUES (%s, %s, 'openid email profile', %s, %s);",
            (user_id, app_id, granted, revoked),
        )

    def call(self, user_id, sql, args=()):
        """Run `sql` as PostgREST would for a token naming `user_id`. A refusal rolls back to the
        savepoint, so the test can go on, and is raised."""
        self.cur.execute("SAVEPOINT app_people_call;")
        try:
            self.cur.execute("SELECT set_config('role', 'authenticated', true);")
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": "authenticated"}),))
            self.cur.execute(sql, args)
            rows = self.cur.fetchall()
            self.columns = [d.name for d in self.cur.description]
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT app_people_call;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT app_people_call;")
        return rows

    def people(self, most, caller=ADMIN_ID):
        rows = self.call(caller, "SELECT * FROM public.list_app_people(%s);", (most,))
        by_app = {}
        for row in rows:
            entry = dict(zip(self.columns, row))
            if str(entry["client_id"]) in APPS:
                by_app.setdefault(str(entry["client_id"]), []).append(entry)
        return by_app


class AnAdministratorReadsThem(AppPeopleBase):
    def test_the_first_few_of_each_app_newest_first_with_their_address_and_name(self):
        shown = self.people(3)
        self.assertEqual(self.columns, COLUMNS)
        # The revoked approval (PEOPLE[1]) is left out, so the newest three in force are 0, 2 and 3.
        self.assertEqual([str(p["user_id"]) for p in shown[REPORTS]], [PEOPLE[0], PEOPLE[2], PEOPLE[3]])
        self.assertEqual([p["email"] for p in shown[REPORTS]], [email_of(p) for p in (PEOPLE[0], PEOPLE[2], PEOPLE[3])])
        self.assertEqual([p["display_name"] for p in shown[REPORTS]], ["Person 1", "Person 2", None])
        self.assertEqual([str(p["user_id"]) for p in shown[DASHBOARD]], [PEOPLE[3]])

    def test_an_app_nobody_allows_and_a_removed_app_have_no_row(self):
        shown = self.people(6)
        self.assertNotIn(UNUSED, shown)
        self.assertNotIn(GONE, shown)

    def test_its_order_is_the_drawers_and_list_apps_counts_them_all(self):
        shown = self.people(50)
        drawer = self.call(ADMIN_ID, "SELECT user_id FROM public.app_approvals(%s);", (REPORTS,))
        self.assertEqual([str(p["user_id"]) for p in shown[REPORTS]], [str(r[0]) for r in drawer])
        counts = {str(r[0]): r[1] for r in self.call(ADMIN_ID, "SELECT id, people_allowing FROM public.list_apps();")}
        self.assertEqual(counts[REPORTS], len(shown[REPORTS]))
        self.assertEqual(counts[REPORTS], 7)
        cut = self.people(2)
        self.assertEqual(len(cut[REPORTS]), 2)
        self.assertEqual(counts[REPORTS] - len(cut[REPORTS]), 5, "and 5 more")


class NobodyElseReadsThem(AppPeopleBase):
    def test_every_other_role_and_no_role_is_refused(self):
        for caller in (MANAGER_ID, OPERATOR_ID, AUDITOR_ID, NO_ROLE_ID):
            with self.subTest(caller=caller), self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                self.people(3, caller)

    def test_a_count_outside_one_to_fifty_is_refused(self):
        for most in (None, 0, -1, 51):
            with self.subTest(most=most), self.assertRaises(psycopg2.errors.InvalidParameterValue):
                self.people(most)

    def test_anon_and_service_role_may_not_call_it(self):
        for role in ("anon", "service_role"):
            self.cur.execute("SELECT has_function_privilege(%s, 'public.list_app_people(integer)', 'EXECUTE');", (role,))
            self.assertFalse(self.cur.fetchone()[0], role)
        self.cur.execute("SELECT has_function_privilege('authenticated', 'public.list_app_people(integer)', 'EXECUTE');")
        self.assertTrue(self.cur.fetchone()[0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
