# suite:
#   lanes: db
#   why: 0348 -- that audit_trail_page_ordered() reads the Audit Trail oldest first as well as newest
#     first: each page in its order, a cursor that goes on past the last event in that order without
#     repeating or skipping a row of a same-timestamp batch, the same filters and policies, and the
#     same totals and counts in either order; and that audit_trail_page() answers what the newest
#     first read answers, so the timeline reads as before.

"""
The Audit Trail reads a page oldest first too (0348).

    python supabase/migrations/test_the_audit_trail_reads_a_page_oldest_first_too.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here:

  * Oldest first, a page is the oldest events, in time order and in write order inside one
    transaction; newest first it is the newest, the other way round.
  * Walked a page at a time either way, every event comes once, a page boundary inside a batch of
    rows that share one recorded_at included. next_cursor is the last event on the page in its order,
    and null at the end.
  * The totals, the entities, the purged count and the counts are the same in either order and on
    every page: they are counted without the cursor.
  * The filters and the window choose the same events either way, and the caller's policies decide
    them: an Operator reads none.
  * audit_trail_page() answers exactly what audit_trail_page_ordered() newest first answers.

EVERY TEST ROLLS BACK. An audit row is permanent.
"""
import json
import os
import unittest

import psycopg2

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", os.getenv("DB_PORT", "54322"))
DB_NAME = os.getenv("SUPABASE_DB_NAME", os.getenv("DB_NAME", "postgres"))
DB_USER = os.getenv("SUPABASE_DB_USER", os.getenv("DB_USER", "postgres"))
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

ADMIN = "a0d17280-0000-4000-8000-0000000348a1"
OPERATOR = "a0d17280-0000-4000-8000-0000000348a2"

AREA = "a0d17280-0000-4000-8000-0000000348b1"
CELL = "a0d17280-0000-4000-8000-0000000348b2"
GONE_DEVICE = "a0d17280-0000-4000-8000-0000000348b3"
SUBJECTS = [AREA, CELL, GONE_DEVICE]
# The rows' hour: planting the live entities writes rows of their own, now, which it leaves out.
HOUR = ("2026-05-01 00:00:00+00", "2026-05-01 01:00:00+00")

# entity, entity_type, action, the minute it was written at. Minute 3 is one transaction of five rows,
# so a page of two starts and ends inside it.
ROWS = (
    (AREA, "areas", "INSERT", 0),
    (AREA, "areas", "UPDATE", 1),
    (CELL, "cells", "INSERT", 2),
    (AREA, "areas", "UPDATE", 3),
    (CELL, "cells", "UPDATE", 3),
    (CELL, "cells", "UPDATE", 3),
    (AREA, "areas", "UPDATE", 3),
    (CELL, "cells", "UPDATE", 3),
    (GONE_DEVICE, "devices", "INSERT", 4),
    (GONE_DEVICE, "devices", "DELETE", 5),
    (CELL, "cells", "UPDATE", 6),
)

ORDERED = (
    "SELECT public.audit_trail_page_ordered(p_entity_ids => %(ids)s::uuid[], p_include_purged => %(purged)s,"
    " p_entity_type => %(kinds)s::text[], p_action => %(actions)s::text[], p_class => %(classes)s::text[],"
    " p_limit => %(limit)s, p_counts => %(counts)s, p_since => %(since)s::timestamptz,"
    " p_until => %(until)s::timestamptz, p_cursor_recorded_at => %(cursor_at)s::timestamptz,"
    " p_cursor_id => %(cursor_id)s::bigint, p_oldest_first => %(oldest)s);"
)
PAGE = (
    "SELECT public.audit_trail_page(p_entity_ids => %(ids)s::uuid[], p_include_purged => %(purged)s,"
    " p_entity_type => %(kinds)s::text[], p_action => %(actions)s::text[], p_class => %(classes)s::text[],"
    " p_limit => %(limit)s, p_counts => %(counts)s, p_since => %(since)s::timestamptz,"
    " p_until => %(until)s::timestamptz, p_before_recorded_at => %(cursor_at)s::timestamptz,"
    " p_before_id => %(cursor_id)s::bigint);"
)


def get_connection():
    conn = psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD
    )
    conn.autocommit = False
    return conn


def order_key(event):
    return (event["recorded_at"], int(event["id"]))


class OldestFirst(unittest.TestCase):
    """Two people with roles, the live entities, and the rows, inside a transaction rolled back after."""

    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        try:
            self.cur.execute("SELECT to_regprocedure('public.audit_trail_page_ordered(integer, boolean, text[], text[],"
                             " uuid[], timestamp with time zone, timestamp with time zone, timestamp with time zone,"
                             " bigint, text, uuid[], text[], boolean, boolean)') IS NOT NULL;")
            if self.cur.fetchone() != (True,):
                self.skipTest("0348 is not applied to this database")
            self.plant()
        except unittest.SkipTest:
            self.conn.rollback()
            self.conn.close()
            raise
        except Exception:
            self.conn.rollback()
            self.conn.close()
            raise

    def plant(self):
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in ((ADMIN, "Administrator"), (OPERATOR, "Operator")):
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id}@oldest-first.test"),
            )
            self.cur.execute(
                "INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                " ON CONFLICT (user_id, role_id) DO NOTHING;",
                (user_id, roles[role]),
            )
        self.cur.execute("INSERT INTO public.areas (id, name) VALUES (%s, 'Oldest Hall');", (AREA,))
        self.cur.execute("INSERT INTO public.cells (id, name) VALUES (%s, 'Oldest Cell');", (CELL,))
        for entity, kind, action, minute in ROWS:
            self.cur.execute(
                "INSERT INTO public.audit_trail"
                "  (entity_type, entity_id, action, new_data, changed_by, actor_source, recorded_at)"
                " VALUES (%s, %s, %s, '{}'::jsonb, %s, 'user',"
                "         timestamptz '2026-05-01 00:00:00+00' + make_interval(mins => %s));",
                (kind, entity, action, ADMIN, minute),
            )

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def as_person(self, user_id, sql, args):
        """Run `sql` as PostgREST would for a token naming `user_id`. Returns the first column of the first row."""
        self.cur.execute("SAVEPOINT oldest_call;")
        try:
            self.cur.execute("SELECT set_config('role', 'authenticated', true);")
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": "authenticated"}),))
            self.cur.execute(sql, args)
            value = self.cur.fetchone()[0]
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT oldest_call;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT oldest_call;")
        return value

    def args(self, *, purged=True, kinds=None, actions=None, classes=None, limit=200, counts=True,
             window=HOUR, cursor=None, oldest=False):
        return {"ids": SUBJECTS, "purged": purged, "kinds": kinds, "actions": actions, "classes": classes,
                "limit": limit, "counts": counts, "since": window[0], "until": window[1],
                "cursor_at": (cursor or {}).get("recorded_at"), "cursor_id": (cursor or {}).get("id"),
                "oldest": oldest}

    def ordered(self, as_user=ADMIN, **kwargs):
        return self.as_person(as_user, ORDERED, self.args(**kwargs))

    def walk(self, *, oldest, limit):
        """Every page of the match, a page at a time: the events in the order read, and each page."""
        events, pages, cursor = [], [], None
        for _ in range(len(ROWS) + 2):
            page = self.ordered(oldest=oldest, limit=limit, cursor=cursor)
            pages.append(page)
            events.extend(page["events"])
            cursor = page["next_cursor"]
            if cursor is None:
                return events, pages
        self.fail("the cursor never reached the end")

    def test_oldest_first_is_the_newest_first_page_the_other_way_round(self):
        newest = self.ordered()["events"]
        oldest = self.ordered(oldest=True)["events"]
        self.assertEqual(len(oldest), len(ROWS))
        self.assertEqual([order_key(e) for e in oldest], sorted(order_key(e) for e in oldest))
        self.assertEqual([e["id"] for e in oldest], [e["id"] for e in reversed(newest)])
        # One transaction's rows, which share a time, in the order they were written.
        batch = [e for e in oldest if e["recorded_at"] == oldest[3]["recorded_at"]]
        self.assertEqual(len(batch), 5)
        self.assertEqual([int(e["id"]) for e in batch], sorted(int(e["id"]) for e in batch))

    def test_a_walk_either_way_reads_every_event_once_across_a_batch(self):
        everything = [e["id"] for e in self.ordered(oldest=True)["events"]]
        for oldest in (True, False):
            with self.subTest("oldest first" if oldest else "newest first"):
                events, pages = self.walk(oldest=oldest, limit=2)
                ids = [e["id"] for e in events]
                self.assertEqual(ids, everything if oldest else list(reversed(everything)))
                self.assertEqual(len(ids), len(set(ids)))
                for page in pages[:-1]:
                    # The last event on the page in its order, from which the next page goes on.
                    last = page["events"][-1]
                    self.assertEqual(page["next_cursor"], {"recorded_at": last["recorded_at"], "id": last["id"]})
                    self.assertTrue(page["truncated"])
                self.assertIsNone(pages[-1]["next_cursor"])

    def test_the_figures_are_the_same_in_either_order_and_on_every_page(self):
        newest = self.ordered()
        for oldest in (True, False):
            _, pages = self.walk(oldest=oldest, limit=3)
            for page in pages:
                for figure in ("total_matching", "matching_entities", "purged_assets", "counts"):
                    with self.subTest(oldest=oldest, figure=figure):
                        self.assertEqual(page[figure], newest[figure])
        self.assertEqual(newest["total_matching"], len(ROWS))
        self.assertEqual(newest["matching_entities"], 3)
        self.assertEqual(newest["purged_assets"], 1)

    def test_the_filters_and_the_window_choose_the_same_events_either_way(self):
        cases = {
            "kinds": dict(kinds=["cells"]),
            "actions": dict(actions=["UPDATE"]),
            "classes": dict(classes=["created"]),
            "window": dict(window=("2026-05-01 00:02:00+00", "2026-05-01 00:04:00+00")),
            "deleted hidden": dict(purged=False),
            "nothing matches": dict(actions=["EXPORTED"]),
        }
        for name, filters in cases.items():
            with self.subTest(name):
                newest = self.ordered(**filters)
                oldest = self.ordered(oldest=True, **filters)
                self.assertEqual([e["id"] for e in oldest["events"]], [e["id"] for e in reversed(newest["events"])])
                self.assertEqual(oldest["total_matching"], len(oldest["events"]))
        self.assertEqual(len(self.ordered(oldest=True, kinds=["cells"])["events"]), 5)
        self.assertEqual(len(self.ordered(oldest=True, purged=False)["events"]), len(ROWS) - 2)

    def test_the_callers_own_policies_decide_the_rows(self):
        nobody = self.ordered(as_user=OPERATOR, oldest=True)
        self.assertEqual(nobody["events"], [])
        self.assertEqual(nobody["total_matching"], 0)
        self.assertIsNone(nobody["next_cursor"])

    def test_audit_trail_page_answers_what_the_newest_first_read_answers(self):
        first = self.ordered(limit=4)
        self.assertEqual(self.as_person(ADMIN, PAGE, self.args(limit=4)), first)
        cursor = first["next_cursor"]
        self.assertIsNotNone(cursor)
        self.assertEqual(self.as_person(ADMIN, PAGE, self.args(limit=4, counts=False, cursor=cursor)),
                         self.ordered(limit=4, counts=False, cursor=cursor))

    def test_who_may_call_it(self):
        self.cur.execute(
            "SELECT has_function_privilege(r, 'public.audit_trail_page_ordered(integer, boolean, text[], text[], uuid[],"
            " timestamp with time zone, timestamp with time zone, timestamp with time zone, bigint, text, uuid[],"
            " text[], boolean, boolean)', 'EXECUTE') FROM unnest(ARRAY['authenticated', 'service_role', 'anon']) r;")
        self.assertEqual([r[0] for r in self.cur.fetchall()], [True, True, False])


if __name__ == "__main__":
    unittest.main(verbosity=2)
