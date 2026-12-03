# suite:
#   lanes: db
#   why: 0363. A capture's manifest lists the names an edge node published about itself in
#     node_metric_names, beside metric_names, so the Capture page can list a third-party gateway's own
#     metrics apart. Holds that capped_capture_manifest() caps each list on its own with its count, a
#     manifest from before the list is capped as it was, a recording is stored that way, and a second
#     boot.

"""
A capture records the gateway's own metric names apart (0363).

    python supabase/migrations/test_a_capture_records_gateway_metric_names_apart.py

Requires the Supabase database (54322 by default) and the schema the chain declares.

  * capped_capture_manifest() keeps the first 50 of metric_names and of node_metric_names, each in
    order, with its true count beside it (metric_name_count, node_metric_name_count).
  * A manifest without node_metric_names, as a capture stored before 0363 has, is capped as before and
    gains no count for it. A node_metric_names that is not an array is left as it is.
  * The recorder's finalise stores what it returns, both lists capped.
  * The column's comment names the list, and the function is STABLE, pinned and closed to anon.

Every test rolls back.
"""
import glob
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
MIGRATION = glob.glob(os.path.join(HERE, "0363_*.sql"))[0]

INGESTION = "b0000000-0000-4000-8000-000000000002"


def get_connection():
    conn = psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD
    )
    conn.autocommit = False
    return conn


def migration_text():
    """The file, without the transaction it states for itself, which would commit the test's."""
    with open(MIGRATION, "r", encoding="utf-8") as handle:
        return re.sub(r"(?m)^(BEGIN|COMMIT);\s*$", "", handle.read())


def names(prefix, count):
    return [f"{prefix}{i:03d}" for i in range(count)]


class Base(unittest.TestCase):
    """One transaction per test, then a rollback."""

    @classmethod
    def setUpClass(cls):
        conn = get_connection()
        try:
            cur = conn.cursor()
            cur.execute("SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.capped_capture_manifest(jsonb)');")
            row = cur.fetchone()
            if row is None or "node_metric_names" not in row[0]:
                raise unittest.SkipTest(f"{os.path.basename(MIGRATION)} has not been applied")
        finally:
            conn.rollback()
            conn.close()

    def setUp(self):
        self.conn = get_connection()
        self.addCleanup(self.conn.close)
        self.addCleanup(self.conn.rollback)
        self.cur = self.conn.cursor()

    def capped(self, manifest):
        self.cur.execute("SELECT public.capped_capture_manifest(%s::jsonb);", (json.dumps(manifest),))
        return self.cur.fetchone()[0]


class EachListIsCappedOnItsOwn(Base):
    def test_fifty_names_or_fewer_are_kept_and_counted(self):
        for count in (0, 1, 50):
            with self.subTest(names=count):
                node = names("Gateway_", count)
                every = (node + ["Spindle/Speed"])[:50]
                self.assertEqual(self.capped({"metric_names": every, "node_metric_names": node}),
                                 {"metric_names": every, "metric_name_count": len(every),
                                  "node_metric_names": node, "node_metric_name_count": count})

    def test_more_than_fifty_keeps_the_first_fifty_in_order_and_the_true_count(self):
        node, device = names("Gateway_", 60), names("Device_", 90)
        capped = self.capped({"metric_names": node + device, "node_metric_names": node, "device_ids": ["dev1"]})
        self.assertEqual((capped["metric_names"], capped["metric_name_count"]), (node[:50], 150))
        self.assertEqual((capped["node_metric_names"], capped["node_metric_name_count"]), (node[:50], 60))
        self.assertEqual(capped["device_ids"], ["dev1"], "capping the lists dropped the rest of the manifest")

    def test_a_long_list_of_device_names_does_not_cut_the_gateways(self):
        node = names("Gateway_", 3)
        capped = self.capped({"metric_names": names("Device_", 70) + node, "node_metric_names": node})
        self.assertEqual(capped["metric_name_count"], 73)
        self.assertEqual((capped["node_metric_names"], capped["node_metric_name_count"]), (node, 3))


class AManifestFromBefore(Base):
    def test_one_without_the_list_is_capped_as_before(self):
        listed = names("M", 137)
        capped = self.capped({"metric_names": listed, "birth_captured": True})
        self.assertEqual(capped, {"metric_names": listed[:50], "metric_name_count": 137, "birth_captured": True})

    def test_a_list_that_is_not_an_array_is_left_as_it_is(self):
        for value in ("Uptime_s", None, {"a": 1}):
            with self.subTest(value=value):
                capped = self.capped({"metric_names": ["A"], "node_metric_names": value})
                self.assertEqual(capped, {"metric_names": ["A"], "metric_name_count": 1, "node_metric_names": value})

    def test_a_node_list_without_metric_names_is_still_capped(self):
        node = names("Gateway_", 51)
        self.assertEqual(self.capped({"node_metric_names": node}),
                         {"node_metric_names": node[:50], "node_metric_name_count": 51})

    def test_anything_but_an_object_is_still_empty(self):
        for manifest in ([], "names", 7):
            with self.subTest(manifest=manifest):
                self.assertEqual(self.capped(manifest), {})


class ARecordingIsStoredCapped(Base):
    def test_the_finalise_stores_both_lists_capped(self):
        # One capture at a time: nothing else in flight.
        self.cur.execute("UPDATE public.capture_jobs SET status = 'FAILED', finished_at = now()"
                         " WHERE status IN ('PENDING', 'RECORDING');")
        gateway = str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO public.gateways (id, name, location_scope, deployment) VALUES (%s, %s, 'cell', 'remote')"
            " RETURNING sparkplug_id;", (gateway, f"Test_0363_GW_{gateway[:8]}"))
        wire = self.cur.fetchone()[0]
        job = str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO public.capture_jobs (id, subject_kind, gateway_id, sparkplug_group, edge_node_id,"
            " subject_sparkplug_id, storage_path, status, created_at, started_at)"
            " VALUES (%s, 'gateway', %s, 'Aber', %s, %s, %s, 'RECORDING', now() - interval '2 minutes',"
            " now() - interval '1 minute');", (job, gateway, wire, wire, f"{wire}/{job}.json"))
        node = names("Gateway_", 55)
        manifest = {"metric_names": node + ["Spindle/Speed"], "node_metric_names": node, "device_ids": []}

        self.cur.execute("SET LOCAL ROLE authenticated;")
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                         (json.dumps({"sub": INGESTION, "role": "authenticated"}),))
        self.cur.execute("SELECT public.ingest_finalise_capture(%s, 4096, 12, %s::jsonb);", (job, json.dumps(manifest)))
        capture = self.cur.fetchone()[0]
        self.cur.execute("RESET ROLE;")

        self.cur.execute("SELECT manifest FROM public.captures WHERE id = %s;", (capture,))
        stored = self.cur.fetchone()[0]
        self.assertEqual((stored["metric_names"], stored["metric_name_count"]), (node[:50], 56))
        self.assertEqual((stored["node_metric_names"], stored["node_metric_name_count"]), (node[:50], 55))


class TheDeclarations(Base):
    def test_the_columns_comment_names_the_list(self):
        self.cur.execute("SELECT col_description('public.captures'::regclass, attnum) FROM pg_attribute"
                         " WHERE attrelid = 'public.captures'::regclass AND attname = 'manifest';")
        comment = self.cur.fetchone()[0]
        self.assertIn("metric_names (the machine's metrics", comment)
        self.assertIn("node_metric_names (those of metric_names an edge node published about itself, in an NBIRTH, NDATA or NDEATH", comment)

    def test_it_is_one_stable_pinned_function_anon_may_not_call(self):
        self.cur.execute("SELECT provolatile, prosecdef, proconfig, has_function_privilege('anon', oid, 'EXECUTE')"
                         " FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'capped_capture_manifest';")
        self.assertEqual(self.cur.fetchall(), [("s", False, ["search_path=public"], False)])

    def test_a_second_boot_changes_nothing_and_says_nothing(self):
        manifest = {"metric_names": names("M", 60), "node_metric_names": names("M", 52)}
        before = self.capped(manifest)
        del self.conn.notices[:]
        self.cur.execute(migration_text())
        self.assertEqual(self.capped(manifest), before)
        self.assertEqual(list(self.conn.notices), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
