# suite:
#   lanes: db
#   why: 0356 -- entity_directory lists a schema version a newer one replaced as archived, and a draft and
#     an active version as active, each with its status as its variant; find_entities() answers it as
#     archived by its whole id, its semantic id and its name, for every role that reads schemas; every
#     other row is the one 0321's body answers; and a replay leaves the view answering the same.

"""
An archived schema version is listed as archived (0356).

    python supabase/migrations/test_an_archived_schema_version_is_listed_as_archived.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here: a schema version's `state` in `entity_directory` follows its status, `archived` for
one a newer version replaced and `active` otherwise, and its `variant` is still its status. The search
reads the view, so it finds such a version as archived. Every other row of the view is the one `0321`'s
body answers: that body is read out of `0321` and declared as a temporary view to compare against, so
the one arm that changed is the only difference. A replay of the file leaves one view, answering the same.

EVERY TEST ROLLS BACK.
"""
import json
import os
import re
import unittest
import uuid

import psycopg2

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

HERE = os.path.dirname(os.path.abspath(__file__))
MIGRATION = os.path.join(HERE, "0356_an_archived_schema_version_is_listed_as_archived.sql")
EARLIER = os.path.join(HERE, "0321_every_entity_is_listed_and_found_by_any_id.sql")

ROLES = {
    "Administrator": "a0d17356-0000-4000-8000-0000000356a1",
    "Shopfloor_Manager": "a0d17356-0000-4000-8000-0000000356a2",
    "Operator": "a0d17356-0000-4000-8000-0000000356a3",
    "Auditor": "a0d17356-0000-4000-8000-0000000356a4",
}
COLUMNS = "kind, id, name, description, state, variant, second_ids, area_id, cell_id, gateway_id, device_id, page_id"


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def earlier_view():
    """0321's entity_directory, as a temporary view of its own: the body the file declared before."""
    with open(EARLIER, encoding="utf-8") as f:
        sql = f.read()
    found = re.search(r"CREATE OR REPLACE VIEW public\.entity_directory WITH \(security_invoker='true'\) AS\n(.*?);\n", sql, re.S)
    if not found:
        raise AssertionError(f"{EARLIER} declares no entity_directory")
    return "CREATE TEMP VIEW directory_0321 AS\n" + found.group(1) + ";"


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.addCleanup(self.conn.close)
        self.addCleanup(self.conn.rollback)
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT position('''archived''::text) THEN ''archived''::text' IN "
                         "pg_get_viewdef('public.entity_directory'::regclass)) > 0;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0356 is not applied to this database")
        for role, user_id in ROLES.items():
            self.cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s) ON CONFLICT (id) DO NOTHING;",
                             (user_id, f"entities-0356-{user_id[-2:]}@test.local"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) "
                             "SELECT %s, id FROM public.roles WHERE name = %s ON CONFLICT DO NOTHING;", (user_id, role))
        self.tag = uuid.uuid4().hex[:8]
        self.versions = {}
        for status in ("draft", "active", "archived"):
            self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, status, semantic_id) "
                             "VALUES (%s, '{}', 'draft', %s) RETURNING id::text;",
                             (f"Press_Schema_{status}_{self.tag}", f"urn:test:0356:{status}:{self.tag}"))
            self.versions[status] = self.cur.fetchone()[0]
            if status != "draft":
                self.cur.execute("UPDATE public.schemas SET status = %s WHERE id = %s;", (status, self.versions[status]))

    def select(self, sql, args=(), caller=None):
        """Rows as dicts, as the owner or as a signed-in caller."""
        self.cur.execute("SAVEPOINT read_0356;")
        try:
            if caller:
                self.cur.execute("SELECT set_config('role', 'authenticated', true);")
                self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                                 (json.dumps({"sub": caller, "role": "authenticated"}),))
            self.cur.execute(sql, args)
            columns = [d.name for d in self.cur.description]
            rows = [dict(zip(columns, r)) for r in self.cur.fetchall()]
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT read_0356;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT read_0356;")
        return rows

    def state_of(self, status, caller=None):
        rows = self.select("SELECT state, variant FROM public.entity_directory WHERE kind = 'schemas' AND id = %s;",
                           (self.versions[status],), caller)
        self.assertEqual(len(rows), 1, rows)
        return rows[0]["state"], rows[0]["variant"]


class AVersionsState(Base):
    def test_a_replaced_version_is_archived_and_the_others_are_active_each_with_its_status(self):
        for status, state in (("draft", "active"), ("active", "active"), ("archived", "archived")):
            with self.subTest(status=status):
                self.assertEqual(self.state_of(status), (state, status))

    def test_every_role_that_reads_schemas_reads_it_archived(self):
        for role, user_id in ROLES.items():
            with self.subTest(role=role):
                self.assertEqual(self.state_of("archived", user_id), ("archived", "archived"))

    def test_its_state_follows_its_status(self):
        # A status moves forward only: draft or active, then archived when a newer version is published.
        for status in ("draft", "active"):
            with self.subTest(status=status):
                self.cur.execute("UPDATE public.schemas SET status = 'archived' WHERE id = %s;", (self.versions[status],))
                self.assertEqual(self.state_of(status), ("archived", "archived"))


class TheSearch(Base):
    def test_finds_it_as_archived_by_its_whole_id_its_semantic_id_and_its_name(self):
        version = self.versions["archived"]
        for text in (version, f"urn:test:0356:archived:{self.tag}", f"Press_Schema_archived_{self.tag}"):
            with self.subTest(text=text):
                rows = self.select("SELECT kind, id, state FROM public.find_entities(%s);", (text,), ROLES["Operator"])
                self.assertIn({"kind": "schemas", "id": version, "state": "archived"}, rows)

    def test_a_kind_s_share_puts_what_is_in_service_first(self):
        # The three are named alike; the one of them kept is in service.
        rows = self.select("SELECT kind, id, state FROM public.find_entities(%s, 200, 1);", (f"_{self.tag}",), ROLES["Operator"])
        self.assertEqual([(r["kind"], r["state"]) for r in rows], [("schemas", "active")])
        self.assertIn(rows[0]["id"], (self.versions["draft"], self.versions["active"]))


class EveryOtherRow(Base):
    def test_is_the_one_0321_answers_and_the_replaced_versions_alone_differ(self):
        self.cur.execute(earlier_view())
        now = self.select(f"SELECT {COLUMNS} FROM public.entity_directory EXCEPT ALL SELECT {COLUMNS} FROM directory_0321;")
        before = self.select(f"SELECT {COLUMNS} FROM directory_0321 EXCEPT ALL SELECT {COLUMNS} FROM public.entity_directory;")
        archived = self.select("SELECT id::text AS id FROM public.schemas WHERE status = 'archived';")
        ids = sorted(r["id"] for r in archived)
        self.assertIn(self.versions["archived"], ids)
        self.assertEqual(sorted(r["id"] for r in now), ids)
        self.assertEqual(sorted(r["id"] for r in before), ids)
        self.assertEqual({(r["kind"], r["state"]) for r in now}, {("schemas", "archived")})
        self.assertEqual({(r["kind"], r["state"]) for r in before}, {("schemas", "active")})


class AReplay(Base):
    def test_leaves_one_view_answering_the_same(self):
        query = f"SELECT {COLUMNS} FROM public.entity_directory ORDER BY kind, id, state;"
        before = self.select(query)
        # Its transactions are this test's: a COMMIT in the file would keep what the test planted.
        with open(MIGRATION, encoding="utf-8") as sql:
            self.cur.execute(sql.read().replace("BEGIN;\n", "").replace("COMMIT;\n", ""))
        self.assertEqual(self.select(query), before)
        rows = self.select("SELECT count(*) AS n FROM pg_class WHERE relname = 'entity_directory' "
                           "AND relnamespace = 'public'::regnamespace;")
        self.assertEqual(rows[0]["n"], 1)


if __name__ == "__main__":
    unittest.main()
