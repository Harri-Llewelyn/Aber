# suite:
#   lanes: db
#   why: 0378 -- a run looks each pair up in an object keyed by pair, trigger or fingerprint: with many
#     pairs breaching at once, at the runs that raise, confirm and resolve their alerts and where a
#     condition holds them back, no statement of the run compares the pairs with each other (auto_explain
#     counts the rows its filters threw away), even planned with loops alone, and the alerts are raised,
#     confirmed and resolved as before.
#     A backtest's bound counts each pair a fixed number of minutes beyond its window, and its refusal
#     says so and suggests what fits by the same count.

"""
A run grows with its pairs (0378).

    python supabase/migrations/test_a_run_grows_with_its_pairs.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no historian, so local tables stand in for the foreign telemetry_latest and rollups
inside the transaction, as the evaluator's and the backtest's suites do. Every test rolls back.

The work is counted, not timed. auto_explain, which the database image preloads, gives every statement
of a run its plan with the rows it threw away: by a join filter, and by a filter in a node run once for
each row of another. A statement that compares every pair with every other throws away about the pairs
squared; one that looks each pair up throws away none, or a few rows of a small table for each. Between
runs the pairs' states are analysed, as autovacuum would in the minute between, so the planner knows
them as a site's does: the run's instant, which no statistic has seen, is estimated at a row. The
devices and the metric are analysed before they are added, and the triggers before the automation is
saved, so the planner takes each for empty, as a site's can until autovacuum comes round: a statement
that joins one to another loops over one for each row of the other.

What is held here:

  * The work. At the run that raises the pairs' alerts, the run that confirms them and the run that
    resolves them, every statement of the run together throws away fewer than ten rows for each pair.
    So does a run where a condition holds every pair back.
  * Whatever the estimates. The same runs again, planned with hash joins, merge joins and index scans
    switched off, throw away as little: a join left anywhere in a run could only be planned as a loop
    over one set for each row of the other, so statistics that made the planner choose one would show.
  * The verdicts. Each pair's alert fires at the first run, is confirmed by the next and resolves at the
    one that finds it well, and a pair a condition holds back waits, pending, with no alert.
  * The backtest's bound. Each pair counts c_pair minutes beyond its window, so pairs that fit by their
    minutes alone may not. The refusal says so, and the devices and the window it suggests fit by the
    same count.
"""
import collections
import json
import os
import re
import unittest
from datetime import timedelta

import psycopg2
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MANAGER_ID = "a0d17378-0000-4000-8000-0000000378a2"
SWITCH = "security.require_mfa_for_managers"
METRIC = "Test_0378/Spindle_Temperature"
# Pairs enough that the pairs squared is far from the pairs: 300 squared is 90,000.
PAIRS = 300
# What a run may throw away for each pair it reads: a few rows of a small table, such as the types.
PER_PAIR = 10

# A condition type that passes no pair, so every pair due to fire is held back.
NEVER_TYPE = """
CREATE FUNCTION public.test_never_condition_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('reasons', '[]'::jsonb, 'rows', jsonb_build_array(jsonb_build_object('settings', '{}'::jsonb)));
$$;
CREATE FUNCTION public.test_never_condition_check(p_pairs jsonb, p_at timestamp with time zone)
RETURNS TABLE (condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT p.condition_id, p.trigger_id, p.entity_id, p.metric_name
    FROM jsonb_to_recordset(p_pairs) AS p(condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)
   WHERE p_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.test_never_condition_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_never_condition_check(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
SELECT public.register_automation_type('test_never', 'conditions', p_keys => ARRAY['condition'],
  p_parse => 'test_never_condition_parse', p_check => 'test_never_condition_check');
"""


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def removed_by_filters(node):
    """
    The rows a plan compared and threw away, over every loop of every node: what its join filters
    removed, and what a filter removed in a node run more than once, the inner side of a loop.
    """
    loops = max(node.get("Actual Loops", 1), 1)
    own = node.get("Rows Removed by Join Filter", 0) * loops
    if loops > 1:
        own += node.get("Rows Removed by Filter", 0) * loops
    return own + sum(removed_by_filters(child) for child in node.get("Plans", []))


class ManyPairs(unittest.TestCase):
    # A run planned with loops alone: what it costs where the estimates make the planner choose them.
    loops_alone = False

    def setUp(self):
        self.conn = get_connection()
        # Every plan of a run arrives as a notice; a deque keeps them all, where a list keeps 50.
        self.conn.notices = collections.deque()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.automation_hold(jsonb, jsonb, interval)') IS NOT NULL,"
                         "       current_setting('auto_explain.log_min_duration', true) IS NOT NULL;")
        held, explained = self.cur.fetchone()
        if not held:
            self.skipTest("0364 is not applied to this database")
        if not explained:
            self.skipTest("auto_explain is not loaded in this database, so a run's work cannot be counted")
        # The evaluator's lock, so pg_cron's run does nothing while this transaction runs its own.
        self.cur.execute("SET LOCAL lock_timeout = '30s';"
                         "SELECT pg_advisory_xact_lock(hashtextextended('evaluate_automations', 0));"
                         "SET LOCAL lock_timeout = 0;")
        self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                         " VALUES (%s, '78a2@pairs.test', 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;", (MANAGER_ID,))
        self.cur.execute("INSERT INTO public.user_roles (user_id, role_id)"
                         " SELECT %s, id FROM public.roles WHERE name = 'Shopfloor_Manager' ON CONFLICT DO NOTHING;", (MANAGER_ID,))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        # Statistics taken before the devices and the metric are added.
        self.cur.execute("ANALYZE public.devices, public.metric_catalog;")
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10);", (METRIC,))
        self.cur.execute("INSERT INTO public.areas (name) VALUES ('Test_0378_Machining') RETURNING id;")
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES ('Test_0378_Cell', %s) RETURNING id;", (area,))
        cell = self.cur.fetchone()[0]
        # Each id differs in its first block: a device's sparkplug_id is its uuid's first 21 hex characters.
        self.cur.execute("INSERT INTO public.devices (id, name, cell_id, location_scope)"
                         " SELECT (lpad(to_hex(n), 8, '0') || '-0378-4000-8000-000000000378')::uuid,"
                         "        format('Test_0378_%%s', lpad(n::text, 4, '0')), %s, 'cell'"
                         "   FROM generate_series(1, %s) n RETURNING id::text;", (cell, PAIRS))
        self.devices = sorted(r[0] for r in self.cur.fetchall())
        self.cur.execute("DROP FOREIGN TABLE timescale.telemetry_latest CASCADE;"
                         "CREATE TABLE timescale.telemetry_latest ("
                         ' "time" timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,'
                         " val_double double precision, val_string text, val_bool boolean);")
        self.cur.execute("SELECT date_trunc('minute', now()) - interval '1 hour';")
        self.t0 = self.cur.fetchone()[0]

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def owner(self):
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")

    def apply(self, conditions=()):
        # Statistics taken before the automation is saved, as a site's are until autovacuum comes round.
        self.cur.execute("ANALYZE public.automations, public.automation_triggers;")
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                         (json.dumps({"sub": MANAGER_ID, "role": "authenticated", "aal": "aal1"}),))
        self.cur.execute("SET LOCAL ROLE authenticated;")
        document = [{"id": "many", "alias": "Spindle hot", "conditions": list(conditions),
                     "triggers": [{"trigger": "threshold", "device": self.devices, "metric": METRIC, "above": 80}],
                     "actions": [{"action": "alert", "severity": "warning"}]}]
        self.cur.execute("SELECT public.apply_automations(%s::jsonb, false);", (Json(document),))
        results = self.cur.fetchone()[0]
        self.owner()
        self.assertEqual([r["status"] for r in results], ["new"], results)

    def readings(self, value, seconds):
        """Every device's newest reading, at an instant relative to t0."""
        self.owner()
        self.cur.execute("DELETE FROM timescale.telemetry_latest;"
                         "INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                         " SELECT %s, d.sparkplug_id, %s, %s FROM public.devices d WHERE d.id::text = ANY (%s);",
                         (self.at(seconds), METRIC, value, self.devices))

    def at(self, seconds):
        return self.t0 + timedelta(seconds=seconds)

    def evaluate(self, seconds):
        """One run, and the rows its join filters removed. Its states are analysed after, as a site's are."""
        self.owner()
        self.cur.execute("SET LOCAL auto_explain.log_min_duration = 0;"
                         "SET LOCAL auto_explain.log_nested_statements = on;"
                         "SET LOCAL auto_explain.log_analyze = on;"
                         "SET LOCAL auto_explain.log_timing = off;"
                         "SET LOCAL auto_explain.log_format = json;"
                         "SET LOCAL auto_explain.log_level = notice;")
        if self.loops_alone:
            self.cur.execute("SET LOCAL enable_hashjoin = off; SET LOCAL enable_mergejoin = off;"
                             "SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off;"
                             "SET LOCAL enable_bitmapscan = off;")
        self.conn.notices.clear()
        self.cur.execute("SELECT public.evaluate_automations(%s);", (self.at(seconds),))
        read = self.cur.fetchone()[0]
        self.cur.execute("SET LOCAL auto_explain.log_min_duration = -1;"
                         "RESET enable_hashjoin; RESET enable_mergejoin; RESET enable_indexscan;"
                         "RESET enable_indexonlyscan; RESET enable_bitmapscan;")
        plans = [json.loads(n.split("plan:", 1)[1]) for n in self.conn.notices if "plan:" in n]
        self.assertTrue(plans, "auto_explain gave no plan of the run")
        self.cur.execute("ANALYZE public.automation_trigger_states; ANALYZE public.platform_alerts;")
        return read, sum(removed_by_filters(p["Plan"]) for p in plans)

    def statuses(self):
        self.owner()
        self.cur.execute("SELECT a.status, a.last_confirmed_at, count(*) FROM public.platform_alerts a"
                         "  JOIN public.automation_triggers t ON a.fingerprint LIKE 'condition:' || t.id::text || ':%%'"
                         " GROUP BY 1, 2 ORDER BY 1, 2;")
        return self.cur.fetchall()

    def test_many_pairs_raise_confirm_and_resolve_without_comparing_each_with_each(self):
        self.raise_confirm_and_resolve()

    def test_pairs_a_condition_holds_back_wait_without_comparing_each_with_each(self):
        self.hold_back()

    def test_planned_with_loops_alone_a_run_still_compares_no_pair_with_another(self):
        self.loops_alone = True
        self.raise_confirm_and_resolve()

    def test_planned_with_loops_alone_a_run_that_holds_pairs_back_compares_none(self):
        self.loops_alone = True
        self.hold_back()

    def raise_confirm_and_resolve(self):
        self.apply()
        self.readings(50, -30)
        self.assertEqual(self.evaluate(0)[0], PAIRS)
        self.readings(90, 30)
        read, removed = self.evaluate(60)
        self.assertEqual(read, PAIRS)
        self.assertEqual(self.statuses(), [("firing", self.at(60), PAIRS)])
        self.assertLess(removed, PAIRS * PER_PAIR, "the run that raises compares the pairs with each other")
        read, removed = self.evaluate(120)
        self.assertEqual(self.statuses(), [("firing", self.at(120), PAIRS)])
        self.assertLess(removed, PAIRS * PER_PAIR, "the run that confirms compares the pairs with each other")
        self.readings(50, 150)
        read, removed = self.evaluate(180)
        self.assertEqual(self.statuses(), [("resolved", self.at(120), PAIRS)])
        self.assertLess(removed, PAIRS * PER_PAIR, "the run that resolves compares the pairs with each other")
        self.cur.execute("SELECT count(*) FROM public.automation_trigger_states"
                         " WHERE pending_since IS NULL AND firing_since IS NULL AND NOT breached;")
        self.assertEqual(self.cur.fetchone()[0], PAIRS)

    def hold_back(self):
        self.cur.execute(NEVER_TYPE)
        self.apply(conditions=[{"condition": "test_never"}])
        self.readings(50, -30)
        self.evaluate(0)
        self.readings(90, 30)
        read, removed = self.evaluate(60)
        self.assertEqual(self.statuses(), [])
        self.assertLess(removed, PAIRS * PER_PAIR, "the run that holds pairs back compares them with each other")
        self.cur.execute("SELECT pending_since, firing_since, count(*) FROM public.automation_trigger_states GROUP BY 1, 2;")
        self.assertEqual(self.cur.fetchall(), [(self.at(60), None, PAIRS)], "each waits, pending since the breach began")


class TheBacktestsBound(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT prosrc FROM pg_proc"
                         " WHERE oid = 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)'::regprocedure;")
        source = self.cur.fetchone()[0]
        pair = re.search(r"c_pair +CONSTANT integer := (\d+)", source)
        if not pair:
            self.skipTest("0378 is not applied to this database")
        self.pair = int(pair.group(1))
        self.most = int(re.search(r"c_most +CONSTANT bigint := (\d+)", source).group(1))
        self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                         " VALUES (%s, '78a2@pairs.test', 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;", (MANAGER_ID,))
        self.cur.execute("INSERT INTO public.user_roles (user_id, role_id)"
                         " SELECT %s, id FROM public.roles WHERE name = 'Shopfloor_Manager' ON CONFLICT DO NOTHING;", (MANAGER_ID,))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10);", (METRIC,))
        self.cur.execute("INSERT INTO public.areas (name) VALUES ('Test_0378_Machining') RETURNING id;")
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES ('Test_0378_Cell', %s) RETURNING id;", (area,))
        cell = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.devices (id, name, cell_id, location_scope)"
                         " SELECT (lpad(to_hex(n), 8, '0') || '-0378-4000-8000-000000000378')::uuid,"
                         "        format('Test_0378_%%s', lpad(n::text, 4, '0')), %s, 'cell'"
                         "   FROM generate_series(1, 3) n RETURNING id::text;", (cell,))
        self.devices = sorted(r[0] for r in self.cur.fetchall())
        self.cur.execute("DROP FOREIGN TABLE timescale.telemetry_latest CASCADE;"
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
        self.cur.execute("SELECT date_trunc('minute', now()) - interval '1 hour';")
        self.t0 = self.cur.fetchone()[0]

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def backtest(self, devices, minutes):
        """A threshold on these devices, tried over the `minutes` whole minutes up to t0."""
        document = [{"id": "many", "alias": "Spindle hot",
                     "triggers": [{"trigger": "threshold", "device": devices, "metric": METRIC, "above": 80}],
                     "actions": [{"action": "alert", "severity": "warning"}]}]
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                         (json.dumps({"sub": MANAGER_ID, "role": "authenticated", "aal": "aal1"}),))
        self.cur.execute("SET LOCAL ROLE authenticated;")
        self.cur.execute("SELECT public.backtest_automation(%s::jsonb, %s, %s);",
                         (Json(document), self.t0 - timedelta(minutes=minutes - 1), self.t0))
        result = self.cur.fetchone()[0]
        self.cur.execute("RESET ROLE;")
        return result

    def test_each_pair_counts_its_minutes_beyond_its_window(self):
        # Three pairs fit by their minutes alone, and not with each pair's own.
        minutes = self.most // 3 - self.pair // 2
        self.assertLessEqual(3 * minutes, self.most)
        result = self.backtest(self.devices, minutes)
        self.assertEqual(result["status"], "cannot_try", result)
        (reason,) = result["reasons"]
        self.assertEqual(reason["path"], "$[0].triggers")
        self.assertIn(f"{3 * (minutes + self.pair):,} pair-minutes, counting each pair {self.pair} minutes longer, "
                      f"and a backtest reads at most {self.most:,}", reason["message"])
        self.assertIn(f"Name at most {self.most // (minutes + self.pair)} of them over this window", reason["message"])
        self.assertIn(f"try a window of at most {(self.most - 3 * self.pair) // 3 // 1440} days", reason["message"])
        fits = self.backtest(self.devices[:2], minutes)
        self.assertEqual(fits["status"], "tried", "two devices over the same window fit")


if __name__ == "__main__":
    unittest.main(verbosity=2)
