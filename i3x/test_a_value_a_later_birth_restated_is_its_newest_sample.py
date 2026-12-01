# suite:
#   lanes: unit
#   why: After a restart, a metric the historian holds is filled with its newest DDATA sample, even
#     where a later DBIRTH restated it. The fill cannot order the two: a sample's time is the device's
#     clock, while ingestion stores a birth's values with the time the database wrote them, not the
#     birth's own. So the value is the older sample until the device publishes the metric again, as
#     i3x/README.md's Known limitations state. A birth this process hears after the restart is served
#     as it arrives. The suite also holds ingestion to the premise: its birth write sends no birth
#     time, and the day it does, the fill can take the newer of the two and the limit goes.

"""
After a restart, a value a later birth restated is the historian's newest sample.

    python i3x/test_a_value_a_later_birth_restated_is_its_newest_sample.py
"""
import ast
import json
import os
import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import i3x_service  # noqa: E402
import test_i3x_service as shared  # noqa: E402
from test_a_restart_keeps_what_a_device_stated_at_birth import (  # noqa: E402
    DEVICE, SPEED, Postgrest, _Restarted, birth, rows_for,
)

INGESTION = Path(__file__).resolve().parents[1] / "ingestion" / "ingestion.py"

# The device sent SPEED in a DDATA, then rebirthed with a new value and has not changed it since.
SAMPLED_AT = "2026-11-27T08:00:00+00:00"
REBORN_AT = "2026-11-28T10:00:00+00:00"


def restated():
    """The rows a restarted server reads: the older sample in the historian, the newer birth stored."""
    return rows_for([SPEED], [birth(SPEED, 900.0, at=REBORN_AT, datatype=10)],
                    telemetry=[(SPEED, 1200.0, SAMPLED_AT)])


class TestTheFillServesTheSample(_Restarted):
    def test_a_value_a_later_birth_restated_reads_as_the_older_ddata_sample(self):
        pg = Postgrest(restated())
        self.assertEqual(self.metric(pg, SPEED), (1200.0, "Good", "2026-11-27T08:00:00Z"))
        device = self.read(pg, DEVICE, maxDepth=0)[DEVICE]
        self.assertEqual((device["value"], device["quality"]), ({SPEED: 1200.0}, "Good"))
        # The historian holds every declared component, so no birth is read to compare with.
        self.assertEqual(pg.reads("asset_config"), [])

    def test_until_the_device_publishes_it_again(self):
        pg = Postgrest(restated())
        self.assertEqual(self.metric(pg, SPEED)[0], 1200.0)
        i3x_service.record_value(DEVICE, SPEED, 900.0, "2026-11-29T09:00:00Z")
        self.assertEqual(self.metric(pg, SPEED), (900.0, "Good", "2026-11-29T09:00:00Z"))

    def test_a_birth_heard_after_the_restart_is_served_as_it_arrived(self):
        # Its values reach the cache from the broker, and the fill never replaces a cached value.
        for table in (i3x_service._alias_map, i3x_service._alias_datatypes, i3x_service._name_datatypes):
            patched = mock.patch.dict(table, clear=True)
            patched.start()
            self.addCleanup(patched.stop)
        stated = int(datetime.fromisoformat("2026-11-29T09:00:00+00:00").timestamp() * 1000)
        body = {"timestamp": stated, "metrics": [{"name": SPEED, "datatype": 10, "value": 900.0}]}
        i3x_service.on_message(None, None, shared._Msg(
            f"spBv1.0/Aber/DBIRTH/gwy-1/{DEVICE}", json.dumps(body).encode("utf-8")))
        pg = Postgrest(restated())
        self.assertEqual(self.metric(pg, SPEED), (900.0, "Good", "2026-11-29T09:00:00Z"))
        self.assertEqual(pg.reads("telemetry_latest"), [])


class TestIngestionStoresNoBirthTime(unittest.TestCase):
    """
    The premise of the limit. Should ingestion store a birth's own time, the fill can take the newer
    of the historian's newest sample and the stored birth by the device's clock, and the README's
    limit goes with this test.
    """

    def _store_birth_parameters(self):
        for node in ast.parse(INGESTION.read_text(encoding="utf-8")).body:
            if isinstance(node, ast.FunctionDef) and node.name == "store_birth_parameters":
                return node
        self.fail("store_birth_parameters is not in ingestion.py")

    def test_the_birth_write_sends_the_values_and_no_time(self):
        function = self._store_birth_parameters()
        calls = [n for n in ast.walk(function) if isinstance(n, ast.Call)
                 and getattr(n.func, "attr", None) == "rpc" and n.args
                 and getattr(n.args[0], "value", None) == "ingest_store_birth_parameters"]
        self.assertEqual(len(calls), 1, "store_birth_parameters no longer makes one birth write")
        [arguments] = [a for a in calls[0].args[1:] if isinstance(a, ast.Dict)]
        self.assertEqual(
            {k.value for k in arguments.keys}, {"p_asset_id", "p_rows"},
            "ingestion's birth write now sends more than the values: if it is the birth's own time, "
            "make the fill take the newer of the sample and the birth, and drop the limit from "
            "i3x/README.md",
        )
        rows = [n.value for n in ast.walk(function) if isinstance(n, ast.Assign)
                and any(getattr(t, "id", None) == "row" for t in n.targets) and isinstance(n.value, ast.Dict)]
        self.assertEqual(len(rows), 1, "store_birth_parameters no longer builds one row per metric")
        self.assertEqual({k.value for k in rows[0].keys},
                         {"metric_name", "val_double", "val_string", "val_bool", "datatype"},
                         "a birth's stored row now carries more than its value and datatype")


if __name__ == "__main__":
    unittest.main()
