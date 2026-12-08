# suite:
#   lanes: stack
#   why: The last hours before a stop longer than the refresh policies reach back reach every
#     rollup when the historian returns: refresh_requested_rollups() records the hours a policy
#     never reached and refreshes them. Without it telemetry_1h keeps a gap the raw readings do not.

"""
A stop of the historian longer than the rollups' refresh policies reach back (25 hours) leaves the
hours before it in raw telemetry and in no rollup: the policies' last runs had not yet materialised
them, and their next runs start too late to reach them. refresh_requested_rollups() compares each
policy's last successful run with the last one it saw (rollup_policy_runs) and records each hour
holding a reading between them in rollup_refresh_requests, then refreshes it in every rollup.

    python timescaledb/test_a_long_stop_is_rolled_up.py

RUNS AGAINST THE HISTORIAN (port 5433), like the other suites here, as the superuser (DB_PASSWORD).
Each test that writes plants readings for an asset of its own and removes the readings, their
buckets and the asset afterwards. It pauses the job, and the device and state rollups' backfills,
while it runs, and puts their schedules and rollup_policy_runs back as it found them.

A STOP IS PLANTED, NOT WAITED FOR. The clock cannot be moved, so the stop is put in the past: the
readings sit in the hour before an instant more than 25 hours before the policies' last runs, and
rollup_policy_runs says the job last saw each policy run at that instant. So at least one policy
must have run, which every running stack's have within five minutes.

THE GAP NEEDS A WATERMARK PAST THE STOP, as in test_rollup_refresh.py: each test first
materialises an anchor reading two hours old, so a real-time rollup does not serve the stop's hour
from raw. A refresh retries a concurrent policy's refusal for up to a minute, as there.
"""
import os
import re
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg2

DB_HOST = os.getenv("TS_TEST_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("TS_TEST_PORT", "5433")
DB_NAME = os.getenv("DB_NAME", "postgres")
DB_USER = os.getenv("DB_USER", "postgres")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")

AGGREGATES = Path(__file__).resolve().parent / "aggregates.sql"
# Every rollup with a refresh policy, parents first, as refresh_requested_rollups() names them.
ROLLUPS = ("telemetry_1m", "telemetry_5m", "telemetry_1h", "telemetry_device_5m", "telemetry_device_1h",
           "telemetry_state_1m", "telemetry_state_5m", "telemetry_state_1h")
QUALIFIED = ["public." + view for view in ROLLUPS]
NUMBER, FLAG = "_long_stop_probe", "_long_stop_flag"
# A reading of each a minute, from the stop's hour to the minute before the stop.
MINUTES = 21
# Both metrics count in the series and device rollups; the flag alone in the state ones.
EXPECTED = {view: MINUTES if view.startswith("telemetry_state_") else 2 * MINUTES for view in ROLLUPS}
REFRESH_WAIT = timedelta(seconds=60)
REFRESH_RETRY_EVERY = 1.0


def connect(user, password):
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=user, password=password)
    # refresh_continuous_aggregate() and run_job() refuse to run inside a transaction block.
    conn.autocommit = True
    return conn


def hour_of(at):
    return at.replace(minute=0, second=0, microsecond=0)


class LongStop(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        if not DB_PASSWORD:
            raise unittest.SkipTest("DB_PASSWORD is unset; run this through `npm run dev:test`.")
        cls.conn = connect(DB_USER, DB_PASSWORD)
        rows = cls.query_cls(
            "SELECT job_id FROM timescaledb_information.jobs "
            "WHERE proc_schema = 'public' AND proc_name = 'refresh_requested_rollups'")
        cls.job = rows[0][0] if rows else None

    @classmethod
    def tearDownClass(cls):
        conn = getattr(cls, "conn", None)
        if conn is not None:
            conn.close()

    @classmethod
    def query_cls(cls, sql, *args):
        with cls.conn.cursor() as cur:
            cur.execute(sql, args or None)
            return cur.fetchall() if cur.description else []

    def query(self, sql, *args):
        return self.query_cls(sql, *args)

    def refresh(self, view, start, end):
        """Refreshes [start, end) in view, waiting out a policy's refresh of the same window."""
        deadline = time.monotonic() + REFRESH_WAIT.total_seconds()
        while True:
            try:
                self.query("CALL refresh_continuous_aggregate(%s, %s, %s)", view, start, end)
                return
            except psycopg2.errors.LockNotAvailable as refused:
                if time.monotonic() >= deadline:
                    raise AssertionError(f"a concurrent refresh held {view} for {REFRESH_WAIT.total_seconds():.0f} s. {refused}") from refused
                time.sleep(REFRESH_RETRY_EVERY)

    def pause_the_job(self):
        """Pauses the job, and the two backfills that could fill the stop's hour on a young stack, for
        the test, and puts their schedules and what the job has seen back afterwards."""
        self.assertIsNotNone(self.job, "refresh_requested_rollups is not scheduled as a job")
        jobs = self.query(
            "SELECT job_id, scheduled FROM timescaledb_information.jobs WHERE proc_schema = 'public' "
            "AND proc_name IN ('refresh_requested_rollups', 'backfill_device_rollups', 'backfill_state_rollups')")
        seen = self.query("SELECT view_name, last_success FROM rollup_policy_runs")
        for job, _ in jobs:
            self.query("SELECT alter_job(%s, scheduled => false)", job)

        def put_back():
            self.query("DELETE FROM rollup_policy_runs")
            for view, last_success in seen:
                self.query("INSERT INTO rollup_policy_runs (view_name, last_success) VALUES (%s, %s)", view, last_success)
            for job, scheduled in jobs:
                self.query("SELECT alter_job(%s, scheduled => %s)", job, scheduled)
        self.addCleanup(put_back)

    def last_runs(self):
        """Each refresh policy's last successful run, for the policies that have run."""
        return dict(self.query(
            "SELECT format('%%I.%%I', j.hypertable_schema, j.hypertable_name), s.last_successful_finish "
            "  FROM timescaledb_information.jobs j "
            "  JOIN timescaledb_information.job_stats s ON s.job_id = j.job_id "
            " WHERE j.proc_name = 'policy_refresh_continuous_aggregate' "
            "   AND s.last_successful_finish > '-infinity'"))

    def saw_a_policy_run_at(self, view, at):
        self.query("INSERT INTO rollup_policy_runs (view_name, last_success) VALUES (%s, %s) "
                   "ON CONFLICT (view_name) DO UPDATE SET last_success = EXCLUDED.last_success", view, at)

    def plant_a_stop(self):
        """Readings in the hour before a stop the policies' next runs no longer reach, and an anchor."""
        runs = self.last_runs()
        if not runs:
            self.skipTest("no refresh policy has run yet, so there is no next run to have missed the stop")
        # Each policy's next run reaches back to at least its last run less 25 hours: two hours below.
        self.stop_hour = hour_of(min(runs.values()) - timedelta(hours=25)) - timedelta(hours=1)
        self.stop = self.stop_hour + timedelta(minutes=MINUTES)
        self.anchor = hour_of(datetime.now(timezone.utc)) - timedelta(hours=2)
        self.asset = "test-long-stop-" + uuid.uuid4().hex[:12]
        self.query("INSERT INTO assets (asset_id, asset_name) VALUES (%s, %s)", self.asset, self.asset)
        self.addCleanup(self.remove_asset)
        self.query(
            "INSERT INTO telemetry (time, asset_id, metric_name, val_double, val_bool) "
            "SELECT t, %s, m, CASE WHEN m = %s THEN 1.0 END, CASE WHEN m = %s THEN true END "
            "  FROM generate_series(%s::timestamptz, %s::timestamptz - interval '1 minute', interval '1 minute') t, "
            "       unnest(ARRAY[%s, %s]) m",
            self.asset, NUMBER, FLAG, self.stop_hour, self.stop, NUMBER, FLAG)
        self.query("INSERT INTO telemetry (time, asset_id, metric_name, val_double) VALUES (%s, %s, %s, 1.0)",
                   self.anchor + timedelta(minutes=30), self.asset, NUMBER)
        for view in ROLLUPS:
            self.refresh(view, self.anchor, self.anchor + timedelta(hours=1))

    def remove_asset(self):
        self.query("DELETE FROM telemetry WHERE asset_id = %s", self.asset)
        self.query("DELETE FROM rollup_refresh_requests WHERE window_start = %s AND window_end = %s",
                   self.stop_hour, self.stop_hour + timedelta(hours=1))
        # The deletion invalidates both hours; refreshing them removes the asset's buckets.
        for start in (self.stop_hour, self.anchor):
            for view in ROLLUPS:
                self.refresh(view, start, start + timedelta(hours=1))
        self.query("DELETE FROM assets WHERE asset_id = %s", self.asset)

    def in_rollups(self):
        return {view: self.query(
            f"SELECT coalesce(sum(n_rows), 0)::int FROM {view} WHERE asset_id = %s AND bucket >= %s AND bucket < %s",
            self.asset, self.stop_hour, self.stop_hour + timedelta(hours=1))[0][0] for view in ROLLUPS}

    def test_the_hour_before_a_long_stop_reaches_every_rollup(self):
        self.pause_the_job()
        self.plant_a_stop()
        self.assertEqual(self.in_rollups(), {view: 0 for view in ROLLUPS},
                         "the policies alone already reach the stop's hour; nothing to test")
        # As the job saw them before the stop: each policy's last run a minute before it.
        seen_before = self.stop - timedelta(minutes=1)
        for view in QUALIFIED:
            self.saw_a_policy_run_at(view, seen_before)
        ran = self.last_runs()
        self.query("CALL run_job(%s)", self.job)
        self.assertEqual(self.in_rollups(), EXPECTED)
        self.assertEqual(self.query(
            "SELECT count(*) FROM rollup_refresh_requests WHERE window_start = %s", self.stop_hour),
            [(0,)], "the stop's hour outlived its refresh")
        seen = dict(self.query("SELECT view_name, last_success FROM rollup_policy_runs"))
        for view, at in ran.items():
            if view in QUALIFIED:
                self.assertGreaterEqual(seen[view], at, f"the job did not keep {view}'s last run")

    def test_a_stop_shorter_than_the_reach_records_nothing(self):
        self.pause_the_job()
        runs = self.last_runs()
        if not runs:
            self.skipTest("no refresh policy has run yet")
        # Twenty hours: every policy's next run still reached back past where the last one ended.
        for view, at in runs.items():
            if view in QUALIFIED:
                self.saw_a_policy_run_at(view, at - timedelta(hours=20))
        self.assertEqual(self.query("SELECT record_missed_rollup_hours(%s)", QUALIFIED), [(0,)])

    def test_a_policy_seen_for_the_first_time_records_nothing(self):
        self.pause_the_job()
        if not self.last_runs():
            self.skipTest("no refresh policy has run yet")
        self.query("DELETE FROM rollup_policy_runs")
        self.assertEqual(self.query("SELECT record_missed_rollup_hours(%s)", QUALIFIED), [(0,)])
        self.assertTrue(self.query("SELECT count(*) > 0 FROM rollup_policy_runs")[0][0],
                        "the job kept no policy's last run")

    def test_a_second_load_leaves_the_job_and_what_it_has_seen(self):
        source = AGGREGATES.read_text(encoding="utf-8")
        statements = re.findall(r"^CREATE TABLE IF NOT EXISTS public\.rollup_policy_runs \(.*?\n\);", source, re.S | re.M)
        statements += re.findall(r"^CREATE OR REPLACE FUNCTION public\.record_missed_rollup_hours\(.*?\nEND \$fn\$;", source, re.S | re.M)
        statements += re.findall(r"^CREATE OR REPLACE PROCEDURE public\.refresh_requested_rollups\(.*?\nEND \$proc\$;", source, re.S | re.M)
        statements += [s for s in re.findall(r"^DO \$\$\n.*?\nEND \$\$;", source, re.S | re.M) if "'refresh_requested_rollups'" in s]
        self.assertEqual(len(statements), 4, "aggregates.sql's statements for the job changed shape")
        before_job = self.job_row()
        before_seen = dict(self.query("SELECT view_name, last_success FROM rollup_policy_runs"))
        for statement in statements:
            self.query(statement)
        self.assertEqual(self.job_row(), before_job)
        after_seen = dict(self.query("SELECT view_name, last_success FROM rollup_policy_runs"))
        # The job may run meanwhile and move a policy's last run on, never back.
        self.assertEqual(sorted(after_seen), sorted(before_seen))
        for view, at in before_seen.items():
            self.assertGreaterEqual(after_seen[view], at, f"a second load moved {view}'s last run back")

    def job_row(self):
        return self.query(
            "SELECT job_id, schedule_interval, scheduled FROM timescaledb_information.jobs "
            "WHERE proc_schema = 'public' AND proc_name = 'refresh_requested_rollups'")


if __name__ == "__main__":
    import sys
    result = unittest.main(verbosity=2, exit=False).result
    sys.exit(0 if result is not None and result.wasSuccessful() else 1)
