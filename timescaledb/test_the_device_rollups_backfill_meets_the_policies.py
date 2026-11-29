# suite:
#   lanes: stack
#   why: backfill_device_rollups()'s first chunk must reach the hour its refresh policies skip: a
#     policy refreshes whole buckets only, so it passes over the hour it starts inside, 25 hours
#     back. A chunk that ends at that hour leaves it uncounted in both device rollups, and History's
#     Overview shows it as no readings while telemetry_device_coverage reports it counted.

"""
The device rollups' backfill meets their refresh policies (aggregates.sql). The policies refresh
the last 25 hours, whole buckets only, so the first bucket they count is the first after
now() - 25 hours. backfill_device_rollups()'s first chunk ends at the hour holding now() - 24 hours,
an hour inside their reach, so the hour holding now() - 25 hours is counted in telemetry_device_5m
and telemetry_device_1h, as backfill_state_rollups() counts it in the state rollups.

    python timescaledb/test_the_device_rollups_backfill_meets_the_policies.py

RUNS AGAINST THE HISTORIAN (port 5433), like the other suites here, as the superuser (DB_PASSWORD).
It plants readings for an asset of its own in the two hours before the first chunk's end, rolls them
up into the device rollups' sources as their policies would, and removes the readings, their buckets
and the asset afterwards. It pauses the backfill job and puts its progress rows back as it found
them.

A POLICY MAY HOLD A ROLLUP. TimescaleDB refuses a refresh that overlaps one in progress instead of
waiting for it, so each refresh here retries that refusal for up to a minute, as
test_state_rollups.py does.
"""
import os
import time
import unittest
import uuid
from datetime import timedelta

import psycopg2

DB_HOST = os.getenv("TS_TEST_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("TS_TEST_PORT", "5433")
DB_NAME = os.getenv("DB_NAME", "postgres")
DB_USER = os.getenv("DB_USER", "postgres")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")

# Each device rollup's chunk, as device_rollup_backfill seeds it.
CHUNK = {"telemetry_device_5m": timedelta(hours=6), "telemetry_device_1h": timedelta(days=7)}
SOURCE = {"telemetry_device_5m": "telemetry_1m", "telemetry_device_1h": "telemetry_1h"}
# The series rollups, parents first: what the device rollups are built from.
SERIES = ("telemetry_1m", "telemetry_5m", "telemetry_1h")
REFRESH_WAIT = timedelta(seconds=60)
REFRESH_RETRY_EVERY = 1.0


def connect():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    # refresh_continuous_aggregate() and run_job() refuse to run inside a transaction block.
    conn.autocommit = True
    return conn


class TheDeviceRollupsBackfillMeetsThePolicies(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        if not DB_PASSWORD:
            raise unittest.SkipTest("DB_PASSWORD is unset; run this through `npm run dev:test`.")
        cls.conn = connect()

    @classmethod
    def tearDownClass(cls):
        conn = getattr(cls, "conn", None)
        if conn is not None:
            conn.close()

    def query(self, sql, *args):
        with self.conn.cursor() as cur:
            cur.execute(sql, args or None)
            return cur.fetchall() if cur.description else []

    def retrying(self, sql, *args):
        """Runs a refresh, waiting out a policy's refresh of the same rollup."""
        deadline = time.monotonic() + REFRESH_WAIT.total_seconds()
        while True:
            try:
                return self.query(sql, *args)
            except psycopg2.errors.LockNotAvailable as refused:
                if time.monotonic() >= deadline:
                    raise AssertionError(f"a concurrent refresh held it for {REFRESH_WAIT.total_seconds():.0f} s. {refused}") from refused
                time.sleep(REFRESH_RETRY_EVERY)

    def refresh(self, start, end, views):
        for view in views:
            self.retrying("CALL refresh_continuous_aggregate(%s, %s, %s)", view, start, end)

    def plant(self, *stamps):
        """An asset of the test's own with one reading at each time, removed after."""
        asset = "test-device-backfill-" + uuid.uuid4().hex[:12]
        self.query("INSERT INTO assets (asset_id, asset_name) VALUES (%s, %s)", asset, asset)
        for at in stamps:
            self.query("INSERT INTO telemetry (time, asset_id, metric_name, val_double) VALUES (%s, %s, 'Temp', 21.5)",
                       at, asset)
        start = min(stamps).replace(minute=0, second=0, microsecond=0)
        end = max(stamps).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)

        def remove():
            self.query("DELETE FROM telemetry WHERE asset_id = %s", asset)
            # The deletion invalidates the hours; refreshing them in every rollup removes the asset's buckets.
            self.refresh(start, end, SERIES + tuple(CHUNK))
            self.query("DELETE FROM assets WHERE asset_id = %s", asset)
        self.addCleanup(remove)
        # Rolled up into the device rollups' sources, as the series rollups' policies have them.
        self.refresh(start, end, SERIES)
        return asset

    def buckets(self, view, asset):
        return [r[0] for r in self.query(f"SELECT bucket FROM {view} WHERE asset_id = %s ORDER BY bucket", asset)]

    def test_the_first_chunk_counts_the_hour_the_policies_start_inside(self):
        jobs = self.query("SELECT job_id, schedule_interval FROM timescaledb_information.jobs"
                          " WHERE proc_schema = 'public' AND proc_name = 'backfill_device_rollups'")
        self.assertEqual([r[1] for r in jobs], [timedelta(minutes=2)], "backfill_device_rollups is not scheduled once")
        job = jobs[0][0]
        saved = self.query("SELECT view_name, chunk, reached, done, chunk_ms, updated_at FROM public.device_rollup_backfill"
                           " ORDER BY view_name")
        self.assertEqual({r[0]: r[1] for r in saved}, CHUNK)
        # Paused, and its progress put back afterwards, so the stack's own backfill carries on as it was.
        self.query("SELECT alter_job(%s, scheduled => false)", job)
        self.addCleanup(self.query, "SELECT alter_job(%s, scheduled => true)", job)
        for row in saved:
            self.addCleanup(self.query, "UPDATE public.device_rollup_backfill SET chunk = %s, reached = %s, done = %s,"
                            " chunk_ms = %s, updated_at = %s WHERE view_name = %s", *row[1:], row[0])
        upto = self.query("SELECT time_bucket('1 hour', now() - interval '24 hours')")[0][0]
        # One reading in the hour before the first chunk's end, which holds now() - 25 hours and which
        # the policies' first whole bucket passes over, and one an hour further back, beyond their reach.
        asset = self.plant(upto - timedelta(minutes=55), upto - timedelta(hours=2, minutes=-10))
        self.query("UPDATE public.device_rollup_backfill SET reached = NULL, done = false")
        self.retrying("CALL run_job(%s)", job)
        if self.query("SELECT time_bucket('1 hour', now() - interval '24 hours')")[0][0] != upto:
            self.skipTest("an hour turned while the backfill ran; its first chunk moved with it")

        self.assertEqual(self.buckets("telemetry_device_1h", asset), [upto - timedelta(hours=2), upto - timedelta(hours=1)])
        self.assertEqual(self.buckets("telemetry_device_5m", asset),
                         [upto - timedelta(hours=2, minutes=-10), upto - timedelta(minutes=55)])
        progress = {r[0]: r[1:] for r in self.query("SELECT view_name, reached, done FROM public.device_rollup_backfill")}
        for view, chunk in CHUNK.items():
            with self.subTest(rollup=view):
                oldest = self.query("SELECT time_bucket('1 hour', oldest) FROM public.telemetry_horizons"
                                    " WHERE relation = %s", SOURCE[view])[0][0]
                reached, done = progress[view]
                self.assertEqual(reached, max(upto - chunk, oldest))
                self.assertEqual(done, reached == oldest)


if __name__ == "__main__":
    unittest.main(verbosity=2)
