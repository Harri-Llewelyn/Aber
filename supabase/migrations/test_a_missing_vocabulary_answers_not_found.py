# suite:
#   lanes: db
#   why: 0357 -- remove_site_vocabulary() and set_site_vocabulary_sharing() answer an id no imported vocabulary
#     holds through raise_not_found() (SQLSTATE PGRST, code P0002, status 404), one removed already included;
#     the Administrator gate still answers first; a held vocabulary is removed or shared as before; and a
#     replay of the file leaves the same answers.

"""
A missing imported vocabulary answers not found (0357).

    python supabase/migrations/test_a_missing_vocabulary_answers_not_found.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here: each function answers a missing id as `raise_not_found()` raises it, which PostgREST
answers 404 with code P0002 and the message (supabase/README.md, "Saying \"not found\""). A caller that is
not PostgREST sees SQLSTATE PGRST, with that body as the message and the status as the detail. A person
who is not an Administrator is refused before the lookup, so no answer tells them an id is missing. A held
vocabulary is removed, or shared, with the answer and the Audit Trail row it had before.

EVERY TEST ROLLS BACK.
"""
import hashlib
import json
import os
import unittest
import uuid
from pathlib import Path

import psycopg2

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MIGRATION = Path(__file__).resolve().parent / "0357_a_missing_vocabulary_answers_not_found.sql"

ADMIN_ID = "a0d17357-0000-4000-8000-0000000357a1"
MANAGER_ID = "a0d17357-0000-4000-8000-0000000357a2"
PEOPLE = ((ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"))
SWITCH = "security.require_mfa_for_managers"

T = "Test_0357"
REMOVE = "SELECT public.remove_site_vocabulary(%s);"
SHARE = "SELECT public.set_site_vocabulary_sharing(%s, true);"
GONE_ALREADY = "No imported vocabulary has that id. It may have been removed already."
GONE = "No imported vocabulary has that id. It may have been removed."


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
        self.cur.execute("SELECT position('raise_not_found' IN prosrc) > 0 FROM pg_proc"
                         " WHERE oid = to_regprocedure('public.remove_site_vocabulary(uuid)');")
        applied = self.cur.fetchone()
        if not applied or not applied[0]:
            self.skipTest("0357 is not applied to this database")
        for user_id, role in PEOPLE:
            self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                             " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                             (user_id, self.email(user_id)))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id)"
                             " SELECT %s, id FROM public.roles WHERE name = %s ON CONFLICT DO NOTHING;", (user_id, role))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))

    @staticmethod
    def email(user_id):
        return f"{user_id[-4:]}@missing-vocabulary.test"

    def planted(self, n=1):
        """A vocabulary with one concept, written as the owner; its id."""
        self.cur.execute(
            "INSERT INTO public.site_vocabularies (name, source_format, kind, sha256, imported_by)"
            " VALUES (%s, 'aas-json', 'site_own', %s, %s) RETURNING id::text;",
            (f"{T} file {n}", hashlib.sha256(f"0357-{n}".encode()).hexdigest(), ADMIN_ID))
        vocabulary = self.cur.fetchone()[0]
        self.cur.execute(
            "INSERT INTO public.site_vocabulary_concepts (vocabulary_id, semantic_id, semantic_id_type, preferred_name)"
            " VALUES (%s, %s, 'IRI', %s);", (vocabulary, f"https://example.test/0357/{n}/Concept", f"Concept {n}"))
        return vocabulary

    def as_person(self, user_id, sql, args=()):
        """Run `sql` as PostgREST would for a person's token. A refusal rolls back to the savepoint, so
        the test can go on, and is raised."""
        self.cur.execute("SAVEPOINT missing_vocabulary_call;")
        try:
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": "authenticated", "aal": "aal1",
                                          "email": self.email(user_id)}),))
            self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute(sql, args)
            rows = self.cur.fetchall()
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT missing_vocabulary_call;")
            raise
        finally:
            self.cur.execute("RESET ROLE;")
            self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT missing_vocabulary_call;")
        return rows[0][0]

    def refused(self, sqlstate, user_id, sql, args=()):
        with self.assertRaises(psycopg2.Error) as caught:
            self.as_person(user_id, sql, args)
        self.assertEqual(caught.exception.pgcode, sqlstate, caught.exception.pgerror)
        return caught.exception.diag

    def assertNotFound(self, sql, vocabulary, message):
        """The answer PostgREST turns into 404: SQLSTATE PGRST, its body as the message, its status as the detail."""
        diag = self.refused("PGRST", ADMIN_ID, sql, (vocabulary,))
        self.assertEqual(json.loads(diag.message_primary),
                         {"code": "P0002", "message": message, "details": None, "hint": None})
        self.assertEqual(json.loads(diag.message_detail), {"status": 404, "headers": {}})

    def trail(self, vocabulary):
        self.cur.execute("SELECT action, changed_by::text FROM public.audit_trail"
                         " WHERE entity_type = 'site_vocabularies' AND entity_id = %s ORDER BY id;", (vocabulary,))
        return self.cur.fetchall()


class Missing(Base):
    def test_removing_an_id_no_vocabulary_holds_answers_404(self):
        self.assertNotFound(REMOVE, str(uuid.uuid4()), GONE_ALREADY)

    def test_sharing_an_id_no_vocabulary_holds_answers_404(self):
        self.assertNotFound(SHARE, str(uuid.uuid4()), GONE)

    def test_a_vocabulary_removed_already_answers_404_to_both(self):
        vocabulary = self.planted()
        self.as_person(ADMIN_ID, REMOVE, (vocabulary,))
        self.assertNotFound(REMOVE, vocabulary, GONE_ALREADY)
        self.assertNotFound(SHARE, vocabulary, GONE)
        self.assertEqual(self.trail(vocabulary), [("SITE_VOCABULARY_REMOVED", ADMIN_ID)])

    def test_who_may_not_act_is_refused_before_the_lookup(self):
        for sql in (REMOVE, SHARE):
            with self.subTest(sql=sql):
                self.refused("42501", MANAGER_ID, sql, (str(uuid.uuid4()),))


class Held(Base):
    def test_a_held_vocabulary_is_removed_as_before(self):
        vocabulary = self.planted()
        answer = self.as_person(ADMIN_ID, REMOVE, (vocabulary,))
        self.assertEqual(answer, {"id": vocabulary, "name": f"{T} file 1", "concepts": 1, "metrics_linked": 0})
        self.cur.execute("SELECT count(*) FROM public.site_vocabularies WHERE id = %s;", (vocabulary,))
        self.assertEqual(self.cur.fetchone(), (0,))
        self.cur.execute("SELECT count(*) FROM public.site_vocabulary_concepts WHERE vocabulary_id = %s;", (vocabulary,))
        self.assertEqual(self.cur.fetchone(), (0,))
        self.assertEqual(self.trail(vocabulary), [("SITE_VOCABULARY_REMOVED", ADMIN_ID)])

    def test_a_held_vocabulary_is_shared_as_before(self):
        vocabulary = self.planted()
        answer = self.as_person(ADMIN_ID, SHARE, (vocabulary,))
        self.assertEqual(answer, {"id": vocabulary, "name": f"{T} file 1", "definitions_shareable": True})
        self.as_person(ADMIN_ID, SHARE, (vocabulary,))
        self.assertEqual(self.trail(vocabulary), [("SITE_VOCABULARY_SHARING_CHANGED", ADMIN_ID)])


class Replay(Base):
    def test_a_replay_leaves_the_same_answers(self):
        self.cur.execute("SELECT oid::regprocedure::text, prosrc, proowner::regrole::text FROM pg_proc"
                         " WHERE proname IN ('remove_site_vocabulary', 'set_site_vocabulary_sharing') ORDER BY 1;")
        before = self.cur.fetchall()
        self.assertEqual(len(before), 2)
        text = MIGRATION.read_text(encoding="utf-8")
        self.assertNotIn("\r", text)
        # Its transaction is this test's: a COMMIT in the file would keep what the test planted.
        self.cur.execute(text.replace("BEGIN;\n", "").replace("COMMIT;\n", ""))
        self.cur.execute("SELECT oid::regprocedure::text, prosrc, proowner::regrole::text FROM pg_proc"
                         " WHERE proname IN ('remove_site_vocabulary', 'set_site_vocabulary_sharing') ORDER BY 1;")
        self.assertEqual(self.cur.fetchall(), before)
        self.assertNotFound(REMOVE, str(uuid.uuid4()), GONE_ALREADY)
        self.assertNotFound(SHARE, str(uuid.uuid4()), GONE)


if __name__ == "__main__":
    unittest.main()
