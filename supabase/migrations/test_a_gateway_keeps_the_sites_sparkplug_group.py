# suite:
#   lanes: db
#   why: 0358 -- a gateway keeps the site's Sparkplug group. A gateway created under any other group, and a
#     change to one, are refused for every role that can write the row (an Administrator, a Shopfloor
#     Manager, service_role and the owner), naming the gateway, the group asked for and the site's, and
#     nothing is written; a new gateway that names the site's group or none lands under it; a write that
#     sends the group the row has, or leaves it out, passes; a gateway under another group is brought back
#     to the site's, once, with one audit row, and is moved nowhere else; and a replay changes nothing.

"""
A gateway keeps the site's Sparkplug group (0358).

    python supabase/migrations/test_a_gateway_keeps_the_sites_sparkplug_group.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here: refuse_a_gateway_outside_the_sites_group() refuses an INSERT that names, and an UPDATE
that changes gateways.sparkplug_group to, anything but the site's group (sparkplug_group_default()),
whoever runs it: the dashboard's POST and PATCH as an Administrator or a Shopfloor Manager, service_role
and the owner alike. The refusal is check_violation, as the table's other guards are, and says what was
asked and what the site's group is. A gateway under another group is planted as a site that changed its
group leaves one: created while the site's group was that one, which is then set back. It is brought back
to the site's group as a person would through the API.

EVERY TEST ROLLS BACK.
"""
import json
import os
import unittest
import uuid
from pathlib import Path

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MIGRATION = Path(__file__).resolve().parent / "0358_a_gateway_keeps_the_sites_sparkplug_group.sql"

ROLES = {
    "Administrator": "a0d17358-0000-4000-8000-0000000358a1",
    "Shopfloor_Manager": "a0d17358-0000-4000-8000-0000000358a2",
    "Operator": "a0d17358-0000-4000-8000-0000000358a3",
}
ELSEWHERE = "Plant-B"
THIRD = "Plant-C"


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.addCleanup(self.conn.close)
        self.addCleanup(self.conn.rollback)
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.refuse_a_gateway_outside_the_sites_group()') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0358 is not applied to this database")
        for role, user_id in ROLES.items():
            self.cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s) ON CONFLICT (id) DO NOTHING;",
                             (user_id, f"group-0358-{user_id[-2:]}@test.local"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) "
                             "SELECT %s, id FROM public.roles WHERE name = %s ON CONFLICT DO NOTHING;", (user_id, role))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb"
                         " WHERE key = 'security.require_mfa_for_managers';")
        self.cur.execute("SELECT public.sparkplug_group_default();")
        self.site = self.cur.fetchone()[0]

    def gateway(self, group=None):
        """A Host gateway, under the site's group unless `group` names another; its id. One under another
        group is created while the site's group is that one, which is then set back: the one way such a
        row comes to be since 0358, left behind when a site changes its group."""
        gid = str(uuid.uuid4())
        if group:
            self.site_group(group)
        self.cur.execute("INSERT INTO public.gateways (id, name, deployment) VALUES (%s, %s, 'host');",
                         (gid, f"Test_0358_{gid[:8]}"))
        if group:
            self.site_group(self.site)
        return gid

    def site_group(self, group):
        """The site's group made `group`, past its read-only guard, as the owner."""
        self.cur.execute("UPDATE public.system_settings SET read_only = false WHERE key = 'sparkplug.group_id';")
        self.cur.execute("UPDATE public.system_settings SET value = to_jsonb(%s::text) WHERE key = 'sparkplug.group_id';",
                         (group,))
        self.cur.execute("UPDATE public.system_settings SET read_only = true WHERE key = 'sparkplug.group_id';")

    def create(self, who, group):
        """A gateway created by `who` naming `group`, or none; the rows it wrote, as run_as() answers."""
        gid = str(uuid.uuid4())
        if group is None:
            sql, args = "INSERT INTO public.gateways (id, name) VALUES (%s, %s);", (gid, f"Test_0358_{gid[:8]}")
        else:
            sql, args = ("INSERT INTO public.gateways (id, name, sparkplug_group) VALUES (%s, %s, %s);",
                         (gid, f"Test_0358_{gid[:8]}", group))
        return gid, self.run_as(who, sql, args)

    def run_as(self, who, sql, args=()):
        """One statement as `who`: a role's name (service_role, the owner) or a person's id, as PostgREST
        runs it. A refusal rolls back to the savepoint and is raised; otherwise the rows it changed."""
        self.cur.execute("SAVEPOINT group_call;")
        try:
            if who == "service_role":
                self.cur.execute("SET LOCAL ROLE service_role;")
            elif who != "owner":
                self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                                 (json.dumps({"sub": who, "role": "authenticated", "aal": "aal1"}),))
                self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute(sql, args)
            changed = self.cur.rowcount
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT group_call;")
            raise
        finally:
            self.cur.execute("RESET ROLE;")
            self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT group_call;")
        return changed

    def set_group(self, who, gid, group):
        return self.run_as(who, "UPDATE public.gateways SET sparkplug_group = %s WHERE id = %s;", (group, gid))

    def group_of(self, gid):
        self.cur.execute("SELECT sparkplug_group FROM public.gateways WHERE id = %s;", (gid,))
        return self.cur.fetchone()[0]

    def updates(self, gid):
        self.cur.execute("SELECT old_data ->> 'sparkplug_group', new_data ->> 'sparkplug_group', changed_by::text"
                         "  FROM public.audit_trail WHERE entity_type = 'gateways' AND action = 'UPDATE'"
                         "   AND entity_id = %s ORDER BY id;", (gid,))
        return self.cur.fetchall()

    def assertRefused(self, who, gid, group):
        with self.assertRaises(psycopg2.errors.CheckViolation) as caught:
            self.set_group(who, gid, group)
        return caught.exception.diag


class AnotherGroup(Base):
    def test_every_role_that_can_write_the_row_is_refused_and_nothing_moves(self):
        gid = self.gateway()
        for who in (ROLES["Administrator"], ROLES["Shopfloor_Manager"], "service_role", "owner"):
            with self.subTest(who=who):
                self.assertRefused(who, gid, ELSEWHERE)
                self.assertEqual(self.group_of(gid), self.site)
        self.assertEqual(self.updates(gid), [])

    def test_the_refusal_names_the_gateway_the_group_asked_for_and_the_sites(self):
        gid = self.gateway()
        diag = self.assertRefused(ROLES["Shopfloor_Manager"], gid, ELSEWHERE)
        self.assertEqual(diag.message_primary,
                         f'the Sparkplug group of gateway "Test_0358_{gid[:8]}" cannot be changed to "{ELSEWHERE}". '
                         f'Every gateway on this site publishes under the site\'s group, "{self.site}".')
        self.assertEqual(diag.message_hint,
                         f'Leave sparkplug_group out of the change. A gateway under another group may be set back to "{self.site}".')

    def test_a_role_that_may_not_edit_a_gateway_changes_no_row_and_is_not_told_more(self):
        gid = self.gateway()
        self.assertEqual(self.set_group(ROLES["Operator"], gid, ELSEWHERE), 0)
        self.assertEqual(self.group_of(gid), self.site)


class ANewGateway(Base):
    def test_one_created_under_another_group_is_refused_for_every_role_and_nothing_is_written(self):
        for who in (ROLES["Administrator"], ROLES["Shopfloor_Manager"], "service_role", "owner"):
            with self.subTest(who=who):
                with self.assertRaises(psycopg2.errors.CheckViolation):
                    self.create(who, ELSEWHERE)
                self.cur.execute("SELECT count(*) FROM public.gateways WHERE name LIKE 'Test_0358_%%'"
                                 "   AND sparkplug_group = %s;", (ELSEWHERE,))
                self.assertEqual(self.cur.fetchone(), (0,))

    def test_the_refusal_names_the_gateway_the_group_asked_for_and_the_sites(self):
        with self.assertRaises(psycopg2.errors.CheckViolation) as caught:
            self.run_as(ROLES["Shopfloor_Manager"],
                        "INSERT INTO public.gateways (name, sparkplug_group) VALUES ('Test_0358_new', %s);", (ELSEWHERE,))
        self.assertEqual(caught.exception.diag.message_primary,
                         f'gateway "Test_0358_new" cannot be created under the Sparkplug group "{ELSEWHERE}". '
                         f'Every gateway on this site publishes under the site\'s group, "{self.site}".')
        self.assertEqual(caught.exception.diag.message_hint,
                         f'Leave sparkplug_group out of the new gateway: it takes "{self.site}".')

    def test_one_that_names_the_sites_group_or_none_lands_under_it(self):
        for group in (self.site, None):
            with self.subTest(group=group):
                gid, written = self.create(ROLES["Shopfloor_Manager"], group)
                self.assertEqual(written, 1)
                self.assertEqual(self.group_of(gid), self.site)


class TheGroupItHas(Base):
    def test_a_write_that_sends_the_group_the_row_has_passes(self):
        gid = self.gateway()
        self.assertEqual(self.run_as(ROLES["Shopfloor_Manager"],
                                     "UPDATE public.gateways SET name = 'Test_0358_renamed', sparkplug_group = %s WHERE id = %s;",
                                     (self.site, gid)), 1)
        self.assertEqual(self.group_of(gid), self.site)

    def test_a_write_that_leaves_the_group_out_runs_no_guard(self):
        elsewhere = self.gateway(ELSEWHERE)
        self.assertEqual(self.run_as(ROLES["Shopfloor_Manager"],
                                     "UPDATE public.gateways SET description = 'still under another group' WHERE id = %s;",
                                     (elsewhere,)), 1)
        self.assertEqual(self.group_of(elsewhere), ELSEWHERE)


class BackToTheSite(Base):
    def test_a_gateway_under_another_group_is_brought_back_once_with_one_audit_row(self):
        gid = self.gateway(ELSEWHERE)
        self.assertEqual(self.set_group(ROLES["Administrator"], gid, self.site), 1)
        self.assertEqual(self.group_of(gid), self.site)
        self.assertEqual(self.updates(gid), [(ELSEWHERE, self.site, ROLES["Administrator"])])
        # Back where it belongs, it stays.
        self.assertRefused(ROLES["Administrator"], gid, ELSEWHERE)

    def test_a_gateway_under_another_group_is_moved_nowhere_else(self):
        gid = self.gateway(ELSEWHERE)
        for who in (ROLES["Shopfloor_Manager"], "owner"):
            with self.subTest(who=who):
                self.assertRefused(who, gid, THIRD)
        self.assertEqual(self.group_of(gid), ELSEWHERE)

    def test_the_owner_brings_one_back_as_the_upgrade_guide_says(self):
        gid = self.gateway(ELSEWHERE)
        self.assertEqual(self.run_as("owner", "UPDATE public.gateways SET sparkplug_group = public.sparkplug_group_default()"
                                              " WHERE sparkplug_group <> public.sparkplug_group_default() AND id = %s;",
                                     (gid,)), 1)
        self.assertEqual(self.group_of(gid), self.site)


class Replay(Base):
    def test_a_replay_leaves_one_trigger_and_the_same_refusal(self):
        query = ("SELECT t.tgname, pg_get_triggerdef(t.oid), p.prosrc FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid"
                 " WHERE t.tgrelid = 'public.gateways'::regclass AND t.tgfoid ="
                 " 'public.refuse_a_gateway_outside_the_sites_group()'::regprocedure;")
        self.cur.execute(query)
        before = self.cur.fetchall()
        self.assertEqual(len(before), 1)
        text = MIGRATION.read_text(encoding="utf-8")
        self.assertNotIn("\r", text)
        self.cur.execute(text)
        self.cur.execute(query)
        self.assertEqual(self.cur.fetchall(), before)
        self.assertRefused(ROLES["Shopfloor_Manager"], self.gateway(), ELSEWHERE)
        with self.assertRaises(psycopg2.errors.CheckViolation):
            self.create(ROLES["Shopfloor_Manager"], ELSEWHERE)


if __name__ == "__main__":
    unittest.main()
