# suite:
#   lanes: db
#   why: 0370 -- a later release of a seeded vocabulary replaces the rows of the one before, and a replay of a
#     released block, its upsert or its UPDATE, writes none of them again: made-up releases of a companion
#     specification and of the MTConnect vocabulary (test-harness/fixtures/vocabulary-revision.sql), run as a
#     fresh boot and a second one, the real released blocks replayed over them, and the trigger's structure.

"""
A seeded vocabulary row takes a later release (0370).

    python supabase/migrations/test_a_seeded_vocabulary_row_takes_a_later_release.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

The fixture holds what the rule writes for made-up releases, each in a block of its own: a made-up companion
specification's three (2 drops Beta, adds Delta and says more of Alpha; 3 adds Epsilon), a later release of
Machinery, and two of the whole MTConnect vocabulary. scripts/lib/vocabulary-release.test.mjs holds the fixture
to the rule.

  * A fresh boot: the blocks in order leave the latest release's rows, and none of an earlier one's.
  * A second boot: the blocks again write no row, and bring back no dropped one.
  * The real released blocks (0002's OPC UA and MTConnect rows, 0300's, 0301's definitions) write nothing over a
    later release of their scope, and still write the scopes no release has replaced.
  * The trigger: an older release is skipped, an UPDATE that keeps a later release is skipped, one that raises
    the release is written, and a row of the first release is written as before.

EVERY TEST ROLLS BACK. A row is "not written" when its ctid and cmin are unchanged: inside one transaction an
UPDATE makes a new version of the row, so both move, where xmin would not.
"""
import os
import unittest
from pathlib import Path

import psycopg2

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

REPO = Path(__file__).resolve().parents[2]
MIGRATIONS = REPO / "supabase" / "migrations"
FIXTURE = (REPO / "test-harness" / "fixtures" / "vocabulary-revision.sql").read_text(encoding="utf-8").replace("\r\n", "\n")
SPEC = "OPC 99999 Fixture"
TABLES = ("opcua_vocabulary", "mtconnect_vocabulary", "iso22400_vocabulary", "qudt_quantity_kinds",
          "ashrae223_vocabulary", "vda5050_vocabulary")


def blocks():
    """Each made-up release's block, by its name, in the order the migrations would run them."""
    parts = [p for p in FIXTURE.split("-- >>> RELEASE ") if p.strip()]
    return {p.split("\n", 1)[0].strip(): p.split("\n", 1)[1] for p in parts}


def region(file, label):
    """The statements of a released block, as its migration holds them between its markers."""
    text = (MIGRATIONS / file).read_text(encoding="utf-8").replace("\r\n", "\n")
    begin = text.index(f"-- >>> BEGIN GENERATED {label}")
    return text[text.index("\n", begin) + 1:text.index(f"-- <<< END GENERATED {label}")]


BLOCKS = blocks()
# A specification's rows, or the whole MTConnect vocabulary's.
VERSIONS = {
    "opcua_vocabulary": "SELECT companion_spec || '/' || name, ctid::text, cmin::text FROM public.opcua_vocabulary"
                        " WHERE companion_spec = %s ORDER BY 1;",
    "mtconnect_vocabulary": "SELECT kind || '/' || name, ctid::text, cmin::text FROM public.mtconnect_vocabulary ORDER BY 1;",
}
RELEASED = {
    "0002 opcua": region("0002_seed_data.sql", "opcua_vocabulary_rows"),
    "0300 opcua": region("0300_the_opc_ua_vocabulary_seeds_more_of_what_its_nodesets_describe.sql", "opcua_vocabulary_rows"),
    "0002 mtconnect": region("0002_seed_data.sql", "mtconnect_vocabulary"),
    "0301 definitions": region("0301_an_mtconnect_concept_carries_its_own_definition.sql", "mtconnect_descriptions"),
}


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.vocabulary_row_as_released()') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0370 is not applied to this database")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def boot(self, *names):
        """Runs these made-up releases' blocks in order, as db-init runs their migrations."""
        for name in names:
            self.cur.execute(BLOCKS[name])

    def spec_rows(self, spec=SPEC):
        self.cur.execute("SELECT name, seed_release, description FROM public.opcua_vocabulary"
                         " WHERE companion_spec = %s ORDER BY name;", (spec,))
        return self.cur.fetchall()

    def versions(self, table, *params):
        """Each row's key and the version of it the table holds, to tell a row written from one left alone."""
        self.cur.execute(VERSIONS[table], params)
        return self.cur.fetchall()


class AFreshBoot(Base):
    def test_the_blocks_in_order_leave_the_latest_release_and_nothing_of_an_earlier_one(self):
        self.boot("opcua 1")
        self.assertEqual([(n, r) for n, r, _ in self.spec_rows()], [("Alpha", 1), ("Beta", 1), ("Gamma", 1)])
        self.boot("opcua 2", "opcua 3")
        rows = self.spec_rows()
        self.assertEqual([(n, r) for n, r, _ in rows], [("Alpha", 3), ("Delta", 3), ("Epsilon", 3), ("Gamma", 3)])
        self.assertEqual(rows[0][2], "The first point, measured along the axis.")

    def test_a_fix_on_its_own_takes_the_rows_of_the_release_before_it(self):
        self.boot("opcua 1", "opcua 2")
        self.assertEqual([(n, r) for n, r, _ in self.spec_rows()], [("Alpha", 2), ("Delta", 2), ("Gamma", 2)])

    def test_a_release_of_the_whole_vocabulary_replaces_every_row(self):
        self.boot("mtconnect 2")
        self.cur.execute("SELECT kind, name, seed_release, description FROM public.mtconnect_vocabulary ORDER BY kind, name;")
        self.assertEqual(self.cur.fetchall(), [
            ("DATA_ITEM_TYPE", "POSITION", 2, "A point along an axis, as a fixture of a later release says it."),
            ("UNIT", "MILLIMETER", 2, None),
        ])


class ASecondBoot(Base):
    def test_the_blocks_again_write_no_row_and_bring_back_no_dropped_one(self):
        self.boot("opcua 1", "opcua 2", "opcua 3")
        settled = self.versions("opcua_vocabulary", SPEC)
        self.boot("opcua 1", "opcua 2", "opcua 3")
        self.assertEqual(self.versions("opcua_vocabulary", SPEC), settled,
                         "no row was written again, and Beta did not come back")

    def test_a_released_block_or_an_earlier_fix_alone_writes_nothing_over_a_later_release(self):
        self.boot("opcua 1", "opcua 2", "opcua 3")
        settled = self.versions("opcua_vocabulary", SPEC)
        for name in ("opcua 1", "opcua 2"):
            with self.subTest(block=name):
                self.boot(name)
                self.assertEqual(self.versions("opcua_vocabulary", SPEC), settled)


class TheReleasedBlocks(Base):
    def test_0002_and_0300_write_nothing_over_a_later_release_of_machinery_and_still_write_the_others(self):
        self.boot("machinery 2")
        machinery = self.versions("opcua_vocabulary", "OPC 40001 Machinery")
        self.assertEqual([key for key, *_ in machinery], ["OPC 40001 Machinery/Manufacturer"])
        robotics = self.versions("opcua_vocabulary", "OPC 40010 Robotics")
        self.cur.execute(RELEASED["0002 opcua"])
        self.cur.execute(RELEASED["0300 opcua"])
        self.assertEqual(self.versions("opcua_vocabulary", "OPC 40001 Machinery"), machinery,
                         "the released blocks wrote no Machinery row and brought back none the release dropped")
        self.assertNotEqual(self.versions("opcua_vocabulary", "OPC 40010 Robotics"), robotics,
                            "a specification no release replaced is written by its released block as before")

    def test_0002_s_upsert_and_0301_s_update_write_nothing_over_a_later_mtconnect_release(self):
        self.boot("mtconnect 2", "mtconnect 3")
        settled = self.versions("mtconnect_vocabulary")
        self.assertEqual(len(settled), 3)
        self.cur.execute(RELEASED["0002 mtconnect"])
        self.cur.execute(RELEASED["0301 definitions"])
        self.assertEqual(self.versions("mtconnect_vocabulary"), settled,
                         "0002's 598 upserts and 0301's definitions wrote nothing, and brought back no dropped row")

    def test_with_no_later_release_a_released_block_writes_as_before(self):
        self.cur.execute("SELECT count(*), min(seed_release), max(seed_release) FROM public.mtconnect_vocabulary;")
        count, low, high = self.cur.fetchone()
        self.assertEqual((low, high), (1, 1), "every row a released block seeds is release 1")
        self.cur.execute("UPDATE public.mtconnect_vocabulary SET description = NULL WHERE kind = 'DATA_ITEM_TYPE' AND name = 'POSITION';")
        self.assertEqual(self.cur.rowcount, 1)
        self.cur.execute(RELEASED["0301 definitions"])
        self.cur.execute("SELECT description IS NOT NULL FROM public.mtconnect_vocabulary WHERE kind = 'DATA_ITEM_TYPE' AND name = 'POSITION';")
        self.assertIs(self.cur.fetchone()[0], True, "0301 puts a release-1 row's definition back, as it always has")
        self.cur.execute("SELECT count(*) FROM public.mtconnect_vocabulary;")
        self.assertEqual(self.cur.fetchone()[0], count)


class TheRule(Base):
    def test_a_row_of_an_older_release_is_skipped_and_one_of_the_held_release_is_written(self):
        self.boot("opcua 1", "opcua 2")
        insert = ("INSERT INTO public.opcua_vocabulary (name, companion_spec, node_id, semantic_id, seed_release)"
                  " VALUES (%s, %s, 'nsu=x;i=1', 'nsu=x;i=1', %s);")
        self.cur.execute(insert, ("Older", SPEC, 1))
        self.assertEqual(self.cur.rowcount, 0, "release 1 is older than the 2 the specification holds")
        self.cur.execute(insert, ("Held", SPEC, 2))
        self.assertEqual(self.cur.rowcount, 1)
        self.cur.execute(insert, ("Elsewhere", "OPC 99998 Another Fixture", 1))
        self.assertEqual(self.cur.rowcount, 1, "another specification's release is its own")

    def test_an_update_that_keeps_a_later_release_is_skipped_and_one_that_raises_it_is_written(self):
        self.boot("opcua 1", "opcua 2")
        self.cur.execute("UPDATE public.opcua_vocabulary SET description = 'put back' WHERE companion_spec = %s AND name = 'Alpha';", (SPEC,))
        self.assertEqual(self.cur.rowcount, 0, "an UPDATE that names no release is a released block's")
        self.cur.execute("UPDATE public.opcua_vocabulary SET seed_release = 1 WHERE companion_spec = %s AND name = 'Alpha';", (SPEC,))
        self.assertEqual(self.cur.rowcount, 0, "a release does not go back")
        self.cur.execute("UPDATE public.opcua_vocabulary SET description = 'a later fix', seed_release = 3"
                         " WHERE companion_spec = %s AND name = 'Alpha';", (SPEC,))
        self.assertEqual(self.cur.rowcount, 1)

    def test_each_table_has_the_column_and_the_trigger_and_no_api_role_runs_it(self):
        for table in TABLES:
            with self.subTest(table=table):
                self.cur.execute("SELECT data_type, is_nullable, column_default FROM information_schema.columns"
                                 " WHERE table_schema = 'public' AND table_name = %s AND column_name = 'seed_release';", (table,))
                self.assertEqual(self.cur.fetchone(), ("integer", "NO", "1"))
                self.cur.execute("SELECT t.tgtype & 23, t.tgenabled FROM pg_trigger t"
                                 " WHERE t.tgrelid = %s::regclass AND t.tgname = 'vocabulary_row_as_released';", (f"public.{table}",))
                self.assertEqual(self.cur.fetchone(), (23, "O"))
        for role in ("anon", "authenticated", "service_role"):
            with self.subTest(role=role):
                self.cur.execute("SELECT has_function_privilege(%s, 'public.vocabulary_row_as_released()', 'EXECUTE');", (role,))
                self.assertIs(self.cur.fetchone()[0], False)

    def test_the_views_over_the_vocabularies_leave_the_release_out(self):
        for view in ("concept_definitions", "concept_sources"):
            with self.subTest(view=view):
                self.cur.execute("SELECT count(*) FROM information_schema.columns"
                                 " WHERE table_schema = 'public' AND table_name = %s AND column_name = 'seed_release';", (view,))
                self.assertEqual(self.cur.fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
