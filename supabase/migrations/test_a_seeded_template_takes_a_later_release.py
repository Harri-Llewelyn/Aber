# suite:
#   lanes: db
#   why: 0354 -- a later release of a seeded template replaces the rows of the one before, and a replay of the
#     released block writes none of them again: the generator's own statements for a made-up template's three
#     releases (test-harness/fixtures/idta-template-revision.sql), run as a fresh boot and a second one, the
#     order idta_template_release() puts releases in, and the trigger's structure.

"""
A seeded template takes a later release (0354).

    python supabase/migrations/test_a_seeded_template_takes_a_later_release.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

The fixture holds what scripts/generate-idta-template.mjs writes for a made-up template's three releases, each in
a block of its own: 1.0.0 as a released migration seeds it, 1.0.1 (drops Serial, adds Label, says more of Name)
and 1.0.2 (adds Note) as later migrations would. scripts/lib/idta-template-revision.test.mjs holds the fixture to
the generator.

  * A fresh boot: the three blocks in order leave the latest release's rows, and none of an earlier one's.
  * A second boot: the three again write no row, so each row keeps its xmin, and bring back no dropped element.
  * A released block alone, or an earlier fix's, writes nothing over a later release.
  * A row of an older release is skipped whatever writes it; one of a version the rule cannot read is written.

EVERY TEST ROLLS BACK.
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
FIXTURE = (REPO / "test-harness" / "fixtures" / "idta-template-revision.sql").read_text(encoding="utf-8").replace("\r\n", "\n")
TEMPLATE_ID = "https://example.com/aber/fixture/0354/Template"
NAMEPLATE = "https://admin-shell.io/idta/nameplate/3/0/Nameplate"


def blocks():
    """Each release's block, by its version, in the order the migrations would run them."""
    parts = [p for p in FIXTURE.split("-- >>> RELEASE ") if p.strip()]
    return {p.split("\n", 1)[0].strip(): p.split("\n", 1)[1] for p in parts}


BLOCKS = blocks()
LATEST = {"Name": "The name the maker gives it.", "Address": None, "Address.Street": None, "Label": None, "Note": None}


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.idta_template_release(text)') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0354 is not applied to this database")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def boot(self, *versions):
        """Runs the blocks of these releases in order, as db-init runs their migrations; how many rows each wrote."""
        written = []
        for version in versions:
            # The two statements apart, so each one's row count is read: the fixture's text, cut where the DELETE starts.
            block = BLOCKS[version]
            at = block.find("\nDELETE FROM ")
            self.cur.execute(block if at < 0 else block[:at])
            count = self.cur.rowcount
            if at >= 0:
                self.cur.execute(block[at + 1:])
                count += self.cur.rowcount
            written.append(count)
        return written

    def rows(self):
        self.cur.execute("SELECT path, template_version, definition, ordinal, xmin::text FROM public.idta_template_elements"
                         " WHERE template_id = %s ORDER BY ordinal;", (TEMPLATE_ID,))
        return self.cur.fetchall()


class AFreshBoot(Base):
    def test_the_blocks_in_order_leave_the_latest_release_and_nothing_of_an_earlier_one(self):
        self.assertEqual(self.boot("1.0.0"), [4])
        self.assertEqual(self.boot("1.0.1", "1.0.2"), [4 + 1, 5])
        rows = self.rows()
        self.assertEqual({path: definition for path, _, definition, _, _ in rows}, LATEST)
        self.assertEqual({version for _, version, _, _, _ in rows}, {"1.0.2"})
        self.assertEqual([path for path, *_ in rows], ["Name", "Address", "Address.Street", "Label", "Note"])

    def test_a_fix_on_its_own_takes_the_rows_of_the_release_before_it(self):
        self.boot("1.0.0", "1.0.1")
        self.assertEqual([(path, version) for path, version, *_ in self.rows()],
                         [("Name", "1.0.1"), ("Address", "1.0.1"), ("Address.Street", "1.0.1"), ("Label", "1.0.1")])


class ASecondBoot(Base):
    def test_the_blocks_again_write_no_row_and_bring_back_no_dropped_element(self):
        self.boot("1.0.0", "1.0.1", "1.0.2")
        settled = self.rows()
        self.assertEqual(self.boot("1.0.0", "1.0.1", "1.0.2"), [0, 0, 0])
        self.assertEqual(self.rows(), settled, "every row keeps its xmin: none was written again")

    def test_a_released_block_or_an_earlier_fix_alone_writes_nothing_over_a_later_release(self):
        self.boot("1.0.0", "1.0.1", "1.0.2")
        settled = self.rows()
        self.assertEqual(self.boot("1.0.0"), [0])
        self.assertEqual(self.boot("1.0.1"), [0], "the earlier fix's DELETE takes no row of a later release")
        self.assertEqual(self.rows(), settled)


class TheRule(Base):
    def test_releases_are_put_in_order_by_their_numbers(self):
        for earlier, later in (("1.0.9", "1.0.10"), ("1.9.9", "2"), ("1.0", "1.0.0"), ("3.0.3", "3.1")):
            with self.subTest(earlier=earlier, later=later):
                self.cur.execute("SELECT public.idta_template_release(%s) < public.idta_template_release(%s);", (earlier, later))
                self.assertIs(self.cur.fetchone()[0], True)
        self.cur.execute("SELECT public.idta_template_release('1.0-rc1'), public.idta_template_release('');")
        self.assertEqual(self.cur.fetchone(), (None, None))

    def test_a_row_of_an_older_release_is_skipped_and_one_the_rule_cannot_read_is_written(self):
        self.cur.execute("SELECT count(*), min(template_version) FROM public.idta_template_elements WHERE template_id = %s;", (NAMEPLATE,))
        held = self.cur.fetchone()
        insert = ("INSERT INTO public.idta_template_elements (template_id, template_name, template_number, template_version,"
                  " path, parent_path, ordinal, id_short, model_type) VALUES (%s, 'Digital Nameplate', 'IDTA 02006', %s, %s, NULL, 99, %s, 'Property');")
        self.cur.execute(insert, (NAMEPLATE, "3.0.2", "AnOlderElement", "AnOlderElement"))
        self.assertEqual(self.cur.rowcount, 0, "3.0.2 is older than the 3.0.3 the table holds")
        self.cur.execute("UPDATE public.idta_template_elements SET template_version = '3.0.1', definition = 'older'"
                         " WHERE template_id = %s AND path = 'SerialNumber';", (NAMEPLATE,))
        self.assertEqual(self.cur.rowcount, 0)
        self.cur.execute(insert, (NAMEPLATE, "draft", "AnUnreadableOne", "AnUnreadableOne"))
        self.assertEqual(self.cur.rowcount, 1, "a version the rule cannot read decides nothing")
        self.cur.execute("SELECT count(*), min(template_version) FROM public.idta_template_elements"
                         " WHERE template_id = %s AND template_version <> 'draft';", (NAMEPLATE,))
        self.assertEqual(self.cur.fetchone(), held)

    def test_the_trigger_is_before_each_row_and_belongs_to_no_api_role(self):
        self.cur.execute("SELECT t.tgtype & 23, t.tgenabled FROM pg_trigger t"
                         " WHERE t.tgrelid = 'public.idta_template_elements'::regclass AND t.tgname = 'idta_template_element_as_released';")
        self.assertEqual(self.cur.fetchone(), (23, "O"))
        for fn in ("public.idta_template_element_as_released()", "public.idta_template_release(text)"):
            for role in ("anon", "authenticated", "service_role"):
                with self.subTest(fn=fn, role=role):
                    self.cur.execute("SELECT has_function_privilege(%s, %s, 'EXECUTE');", (role, fn))
                    self.assertIs(self.cur.fetchone()[0], False)


if __name__ == "__main__":
    unittest.main()
