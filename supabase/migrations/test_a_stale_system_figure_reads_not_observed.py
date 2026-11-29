# suite:
#   lanes: db
#   why: 0345's view of the System page's figures: a figure Prometheus evaluated within the last 3
#     minutes reads as the table holds it, and one older than that, or never written, reads NULL in
#     its value, its time and its detail, never the last value. Every signed-in user reads the view,
#     under the table's own policy; anon reads nothing and no role writes it. A replay keeps it.

"""
A stale System figure reads not observed (0345).

    python supabase/migrations/test_a_stale_system_figure_reads_not_observed.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here. directory_figures_fresh is directory_figures as the System page reads it: one row
per figure, with the same columns. A figure evaluated within the last 3 minutes reads as written,
so one missed run still reads. One evaluated longer ago, or never, reads NULL in value, observed_at
and detail, so a collector that has stopped reads not observed. The view runs as the reader: every
signed-in user reads it, a restriction on the table hides its rows in the view too, anon reads
nothing and no role writes it. Applying the migration again keeps the view and its grants.

The figures are written by hand as the table's owner, and the probe is held, so pg_cron's run of the
collector waits for the rollback. EVERY TEST ROLLS BACK.
"""
import json
import os
import unittest

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MIGRATION = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                         "0345_a_stale_system_figure_reads_not_observed.sql")

OPERATOR_ID = "a0d17070-0000-4000-8000-0000000345a1"
NO_ROLE_ID = "a0d17070-0000-4000-8000-0000000345a2"
ADMIN_ID = "a0d17070-0000-4000-8000-0000000345a3"

FIGURE = "messages_per_second"
DETAIL = {"by_msg_type": {"DDATA": 12, "NBIRTH": 0.25}}


class FreshFiguresBase(unittest.TestCase):
    def setUp(self):
        self.conn = psycopg2.connect(
            host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
        self.conn.autocommit = False
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.directory_figures_fresh') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0345 is not applied to this database")
        # pg_cron runs the collector every minute, and it reads its probe before it writes the
        # figures. Held until the rollback, the probe keeps that run from meeting the rows written here.
        self.cur.execute("SET LOCAL lock_timeout = '30s';"
                         "LOCK TABLE public.directory_figures_probe IN ACCESS EXCLUSIVE MODE;"
                         "SET LOCAL lock_timeout = 0;")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def observed(self, age, key=FIGURE, value=12.25, detail=DETAIL):
        """Write `key` as if Prometheus evaluated `value` `age` ago; `age=None` is a figure never written."""
        self.cur.execute(
            "UPDATE public.directory_figures SET value = %s, detail = %s::jsonb,"
            " observed_at = now() - %s::interval WHERE key = %s;",
            (None if age is None else value, None if age is None else json.dumps(detail), age, key))
        self.assertEqual(self.cur.rowcount, 1, f"directory_figures has no row for {key}")

    def seen(self, key=FIGURE):
        self.cur.execute(
            "SELECT value, observed_at IS NOT NULL, detail FROM public.directory_figures_fresh WHERE key = %s;", (key,))
        return self.cur.fetchone()

    # ---- people ------------------------------------------------------------------------------
    def person(self, user_id, role=None):
        self.cur.execute(
            "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
            " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
            (user_id, f"{user_id}@fresh-figures.test"))
        if role:
            self.cur.execute(
                "INSERT INTO public.user_roles (user_id, role_id)"
                " SELECT %s, id FROM public.roles WHERE name = %s ON CONFLICT DO NOTHING;", (user_id, role))

    def as_person(self, user_id, sql, args=(), role="authenticated"):
        """Run `sql` as PostgREST would for a token naming `user_id` (or as anon). A refusal rolls
        back to the savepoint, so the test can go on, and is raised."""
        self.cur.execute("SAVEPOINT fresh_figures_call;")
        try:
            self.cur.execute("SELECT set_config('role', %s, true);", (role,))
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": role}),))
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT fresh_figures_call;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT fresh_figures_call;")
        return rows


class Freshness(FreshFiguresBase):
    """A figure is observed for 3 minutes, never as its last value."""

    def test_a_figure_evaluated_this_minute_or_the_last_two_reads_as_written(self):
        for age in ("1 second", "90 seconds", "2 minutes 50 seconds"):
            with self.subTest(age=age):
                self.observed(age)
                self.assertEqual(self.seen(), (12.25, True, DETAIL))

    def test_a_figure_older_than_three_minutes_reads_not_observed_in_every_column(self):
        for age in ("3 minutes 10 seconds", "4 minutes", "2 days"):
            with self.subTest(age=age):
                self.observed(age)
                self.assertEqual(self.seen(), (None, False, None))

    def test_a_figure_never_written_reads_not_observed(self):
        self.observed(None)
        self.assertEqual(self.seen(), (None, False, None))

    def test_each_figure_is_judged_on_its_own_time(self):
        self.observed("30 seconds", key="readings_per_second", value=340.5, detail=None)
        self.observed("10 minutes")
        self.assertEqual(self.seen("readings_per_second"), (340.5, True, None))
        self.assertEqual(self.seen(), (None, False, None))

    def test_the_view_keeps_a_row_for_every_figure_with_the_table_s_columns(self):
        self.observed("1 hour")
        self.cur.execute("SELECT key FROM public.directory_figures EXCEPT SELECT key FROM public.directory_figures_fresh;")
        self.assertEqual(self.cur.fetchall(), [], "a figure has no row in the view, so the page could not say it is not observed")
        self.cur.execute(
            "SELECT attname, format_type(atttypid, atttypmod) FROM pg_attribute"
            " WHERE attrelid = %s::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum;",
            ("public.directory_figures_fresh",))
        self.assertEqual(self.cur.fetchall(), [
            ("key", "text"), ("value", "double precision"),
            ("observed_at", "timestamp with time zone"), ("detail", "jsonb"),
        ])

    def test_the_table_still_holds_the_last_value(self):
        """The view blanks what it reads; the collector's row is left as it was written."""
        self.observed("1 hour")
        self.cur.execute("SELECT value FROM public.directory_figures WHERE key = %s;", (FIGURE,))
        self.assertEqual(self.cur.fetchone()[0], 12.25)


class WhoReadsAndWrites(FreshFiguresBase):
    def setUp(self):
        super().setUp()
        self.person(OPERATOR_ID, "Operator")
        self.person(NO_ROLE_ID)
        self.person(ADMIN_ID, "Administrator")
        self.observed("10 seconds")

    def test_any_signed_in_user_reads_every_figure(self):
        self.cur.execute("SELECT key FROM public.directory_figures;")
        keys = {key for (key,) in self.cur.fetchall()}
        for user_id in (OPERATOR_ID, NO_ROLE_ID, ADMIN_ID):
            with self.subTest(user=user_id):
                rows = dict(self.as_person(user_id, "SELECT key, value FROM public.directory_figures_fresh;"))
                self.assertEqual(set(rows), keys)
                self.assertEqual(rows[FIGURE], 12.25)

    def test_the_rows_follow_the_table_s_own_policy(self):
        """The view runs as the reader, so a restriction on the table hides the row in the view too."""
        self.cur.execute(
            "CREATE POLICY fresh_figures_hide_one ON public.directory_figures AS RESTRICTIVE FOR SELECT"
            " TO authenticated USING (key <> %s);", (FIGURE,))
        keys = {key for (key,) in self.as_person(OPERATOR_ID, "SELECT key FROM public.directory_figures_fresh;")}
        self.assertNotIn(FIGURE, keys)
        self.assertIn("readings_per_second", keys)

    def test_no_role_writes_the_view(self):
        writes = (
            "UPDATE public.directory_figures_fresh SET key = key;",
            "INSERT INTO public.directory_figures_fresh (key) VALUES ('forged');",
            "DELETE FROM public.directory_figures_fresh;",
        )
        for role, user_id in (("authenticated", ADMIN_ID), ("service_role", ADMIN_ID), ("anon", NO_ROLE_ID)):
            for sql in writes:
                with self.subTest(role=role, sql=sql):
                    with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                        self.as_person(user_id, sql, role=role)
        self.assertEqual(self.seen()[0], 12.25)

    def test_anon_reads_nothing(self):
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.as_person(NO_ROLE_ID, "SELECT * FROM public.directory_figures_fresh;", role="anon")

    def test_it_runs_as_the_reader(self):
        self.cur.execute("SELECT reloptions FROM pg_class WHERE oid = 'public.directory_figures_fresh'::regclass;")
        self.assertIn("security_invoker=true", self.cur.fetchone()[0])


class AReplay(FreshFiguresBase):
    def test_a_replay_keeps_the_view_its_grants_and_its_rule(self):
        self.observed("10 seconds")
        self.observed("5 minutes", key="readings_per_second", value=340.5, detail=None)
        with open(MIGRATION, encoding="utf-8") as migration:
            self.cur.execute(migration.read())
        self.assertEqual(self.seen(), (12.25, True, DETAIL))
        self.assertEqual(self.seen("readings_per_second"), (None, False, None))
        self.cur.execute("SELECT has_table_privilege('authenticated', 'public.directory_figures_fresh', 'SELECT'),"
                         " has_table_privilege('anon', 'public.directory_figures_fresh', 'SELECT');")
        self.assertEqual(self.cur.fetchone(), (True, False))


if __name__ == "__main__":
    unittest.main(verbosity=2)
