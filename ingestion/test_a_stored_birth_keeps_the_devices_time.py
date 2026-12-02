# suite:
#   lanes: unit
#   why: A DBIRTH's values are stored in asset_config with the time the device stated each one at,
#     so a reader can order a stored birth against the historian's samples by one clock. The time is
#     the metric's own timestamp, else the payload's, else the time the birth arrived: the time
#     process_ddata() writes a sample of the same metric at. A timestamp no datetime holds falls back
#     to the payload's rather than stopping the birth. The gate still takes the asset once, and
#     updated_at is the database's.

"""
store_birth_parameters() sends each value with the time the device stated it at (0359).

    python ingestion/test_a_stored_birth_keeps_the_devices_time.py
"""
import os
import sys
import unittest
from datetime import datetime, timezone
from unittest.mock import MagicMock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from test_telemetry_batching import NOW_MS, BatchingTestCase, Metric, Payload  # noqa: E402

import ingestion  # noqa: E402


def at(ms):
    return datetime.fromtimestamp(ms / 1000.0, timezone.utc)


class StoredBirth(BatchingTestCase):
    def setUp(self):
        super().setUp()
        self._client = ingestion.supabase_client
        ingestion.supabase_client = MagicMock()
        self.addCleanup(setattr, ingestion, "supabase_client", self._client)

    def store(self, payload):
        ingestion.store_birth_parameters(self.device["sparkplug_id"], payload)
        [call] = [c for c in ingestion.supabase_client.rpc.call_args_list
                  if c[0][0] == "ingest_store_birth_parameters"]
        return call[0][1]

    def stated(self, payload):
        return {row["metric_name"]: datetime.fromisoformat(row["stated_at"])
                for row in self.store(payload)["p_rows"]}


class TheTimeIsTheDevices(StoredBirth):
    def test_each_metric_is_stated_at_its_own_timestamp(self):
        stated = self.stated(Payload([Metric("Config/LIMIT", double=40.0, timestamp=NOW_MS - 5000),
                                      Metric("Config/MODE", string="AUTO", timestamp=NOW_MS - 3000)],
                                     timestamp=NOW_MS))
        self.assertEqual(stated, {"Config/LIMIT": at(NOW_MS - 5000), "Config/MODE": at(NOW_MS - 3000)})

    def test_a_metric_without_one_takes_the_payloads(self):
        stated = self.stated(Payload([Metric("Config/LIMIT", double=40.0)], timestamp=NOW_MS - 2000))
        self.assertEqual(stated, {"Config/LIMIT": at(NOW_MS - 2000)})

    def test_a_payload_without_one_is_stated_at_its_arrival(self):
        before = datetime.now(timezone.utc)
        stated = self.stated(Payload([Metric("Config/LIMIT", double=40.0)], timestamp=0))
        self.assertTrue(before <= stated["Config/LIMIT"] <= datetime.now(timezone.utc))

    def test_a_timestamp_no_datetime_holds_takes_the_payloads_and_the_birth_is_stored(self):
        stated = self.stated(Payload([Metric("Config/LIMIT", double=40.0, timestamp=2 ** 63),
                                      Metric("Config/MODE", string="AUTO")], timestamp=NOW_MS))
        self.assertEqual(stated, {"Config/LIMIT": at(NOW_MS), "Config/MODE": at(NOW_MS)})

    def test_it_is_the_time_a_ddata_sample_of_the_same_metric_is_written_at(self):
        payload = Payload([Metric("Config/LIMIT", double=40.0, timestamp=NOW_MS - 5000),
                           Metric("Config/MODE", string="AUTO")], timestamp=NOW_MS - 1000)
        self.ingest(payload)
        sampled = {row[2]: row[0] for row in self.rows()}
        self.assertEqual(set(sampled), {"Config/LIMIT", "Config/MODE"})
        self.assertEqual(self.stated(payload), sampled)


class TheGateKeepsItsShape(StoredBirth):
    def test_the_asset_is_an_argument_and_the_stored_time_is_the_databases(self):
        args = self.store(Payload([Metric("Config/LIMIT", double=40.0, timestamp=NOW_MS)]))
        self.assertEqual(set(args), {"p_asset_id", "p_rows"})
        self.assertEqual(args["p_asset_id"], self.device["sparkplug_id"])
        [row] = args["p_rows"]
        self.assertEqual(row, {"metric_name": "Config/LIMIT", "val_double": 40.0, "val_string": None,
                               "val_bool": None, "datatype": None, "stated_at": at(NOW_MS).isoformat()})

    def test_a_metric_with_no_value_is_still_left_out(self):
        args_rows = self.store(Payload([Metric("Config/LIMIT", double=40.0), Metric("Config/EMPTY")]))["p_rows"]
        self.assertEqual([row["metric_name"] for row in args_rows], ["Config/LIMIT"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
