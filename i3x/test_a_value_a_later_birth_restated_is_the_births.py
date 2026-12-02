# suite:
#   lanes: unit
#   why: After a restart, a metric the historian holds and the device's last DBIRTH declared is the
#     newer of its newest DDATA sample and its stored birth value, by the device's clock: ingestion
#     stores a birth with the time the device stated each value at, as it stores a sample. So a value
#     a later birth restated is the birth's, and a sample since the birth is the sample. A birth stored
#     before that time was kept is never the newer, as before. While the birth cannot be read, the
#     sample is served Good, as before, and a warning says the newer of the two was not chosen: a
#     transient failure must not make a good value Bad. A birth this process hears after the restart
#     is served as it arrives. The suite also holds ingestion to sending the time i3X reads.

"""
After a restart, a value a later birth restated is the birth's: the newer of the two is served.

    python i3x/test_a_value_a_later_birth_restated_is_the_births.py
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
    DEVICE, SERIAL, SPEED, Postgrest, _Restarted, birth, rows_for,
)

INGESTION = Path(__file__).resolve().parents[1] / "ingestion" / "ingestion.py"

# The device sent SPEED in a DDATA, then rebirthed with a new value and has not changed it since.
SAMPLED_AT = "2026-11-27T08:00:00+00:00"
REBORN_AT = "2026-11-28T10:00:00+00:00"
# When the database wrote that birth, by its own clock.
STORED_AT = "2026-11-28T10:00:02+00:00"


def stated(name, value, at, stored=STORED_AT, datatype=10):
    """An asset_config row ingestion stored from a birth that stated `value` at `at`."""
    return dict(birth(name, value, at=stored, datatype=datatype), stated_at=at)


def restated(**rows):
    """The rows a restarted server reads: the older sample in the historian, the newer birth stored."""
    return rows_for([SPEED], [stated(SPEED, 900.0, REBORN_AT)], telemetry=[(SPEED, 1200.0, SAMPLED_AT)],
                    **rows)


class TestTheNewerOfTheTwoIsServed(_Restarted):
    def test_a_value_a_later_birth_restated_is_the_births_at_the_time_the_device_stated_it(self):
        pg = Postgrest(restated())
        self.assertEqual(self.metric(pg, SPEED), (900.0, "Good", "2026-11-28T10:00:00Z"))
        device = self.read(pg, DEVICE, maxDepth=0)[DEVICE]
        self.assertEqual((device["value"], device["quality"]), ({SPEED: 900.0}, "Good"))

    def test_a_sample_since_the_birth_is_the_samples(self):
        pg = Postgrest(rows_for([SPEED], [stated(SPEED, 900.0, SAMPLED_AT)],
                                telemetry=[(SPEED, 1200.0, REBORN_AT)]))
        self.assertEqual(self.metric(pg, SPEED), (1200.0, "Good", "2026-11-28T10:00:00Z"))

    def test_the_newer_is_judged_by_the_devices_clock_not_the_databases(self):
        # The device's clock runs two hours behind the database's: by it, the sample came after the
        # birth, though the database stored the birth later than the sample's time.
        pg = Postgrest(rows_for([SPEED], [stated(SPEED, 900.0, "2026-11-28T09:00:00+00:00",
                                                 stored="2026-11-28T11:00:00+00:00")],
                                telemetry=[(SPEED, 1200.0, "2026-11-28T10:00:00+00:00")]))
        self.assertEqual(self.metric(pg, SPEED)[:2], (1200.0, "Good"))

    def test_a_birth_stated_at_the_samples_time_is_not_the_newer(self):
        pg = Postgrest(rows_for([SPEED], [stated(SPEED, 900.0, SAMPLED_AT)],
                                telemetry=[(SPEED, 1200.0, SAMPLED_AT)]))
        self.assertEqual(self.metric(pg, SPEED)[0], 1200.0)

    def test_a_birth_stored_before_its_time_was_kept_is_never_the_newer(self):
        # A row ingestion stored before it sent the device's time has only the database's.
        pg = Postgrest(rows_for([SPEED], [birth(SPEED, 900.0, at=STORED_AT, datatype=10)],
                                telemetry=[(SPEED, 1200.0, SAMPLED_AT)]))
        self.assertEqual(self.metric(pg, SPEED), (1200.0, "Good", "2026-11-27T08:00:00Z"))

    def test_a_newer_birth_value_a_later_birth_left_without_one_is_uncertain(self):
        # The later birth stored Machine/MODE and no SPEED, so it declared SPEED without a value.
        pg = Postgrest(rows_for([SPEED, "Machine/MODE"], [
            stated(SPEED, 900.0, REBORN_AT),
            stated("Machine/MODE", "AUTO", "2026-11-28T12:00:00+00:00", stored="2026-11-28T12:00:01+00:00",
                   datatype=12),
        ], telemetry=[(SPEED, 1200.0, SAMPLED_AT)]))
        self.assertEqual(self.metric(pg, SPEED)[:2], (900.0, "Uncertain"))

    def test_a_birth_value_only_the_birth_holds_is_at_the_time_the_device_stated_it(self):
        pg = Postgrest(rows_for(["Config/LIMIT"], [stated("Config/LIMIT", 42, REBORN_AT, datatype=3)]))
        self.assertEqual(self.metric(pg, "Config/LIMIT"), (42, "Good", "2026-11-28T10:00:00Z"))

    def test_until_the_device_publishes_it_again(self):
        pg = Postgrest(restated())
        self.assertEqual(self.metric(pg, SPEED)[0], 900.0)
        i3x_service.record_value(DEVICE, SPEED, 950.0, "2026-11-29T09:00:00Z")
        self.assertEqual(self.metric(pg, SPEED), (950.0, "Good", "2026-11-29T09:00:00Z"))


class TestWhatIsRead(_Restarted):
    def test_while_the_birth_cannot_be_read_the_sample_is_served_and_a_warning_says_why(self):
        # A transient failure must not make a good value Bad, and the sample is usually the newer.
        failing = Postgrest(restated(), failing=["asset_config"])
        with self.assertLogs(i3x_service.logger, "WARNING") as logged:
            self.assertEqual(self.metric(failing, SPEED), (1200.0, "Good", "2026-11-27T08:00:00Z"))
        self.assertTrue(any("could not be read from asset_config" in line and "newer of the two" in line
                            for line in logged.output), logged.output)

    def test_while_the_birth_cannot_be_read_what_only_the_birth_holds_is_bad_and_read_again(self):
        rows = rows_for([SPEED, SERIAL], [stated(SPEED, 900.0, REBORN_AT),
                                          stated(SERIAL, "SN-BIRTH", REBORN_AT, datatype=12)],
                        telemetry=[(SPEED, 1200.0, SAMPLED_AT)])
        with self.assertLogs(i3x_service.logger, "WARNING"):
            device = self.read(Postgrest(rows, failing=["asset_config"]), DEVICE, maxDepth=0)[DEVICE]
        self.assertEqual((device["value"], device["quality"]), ({SPEED: 1200.0}, "Uncertain"))
        self.assertEqual(self.metric(Postgrest(rows, failing=["asset_config"]), SERIAL)[:2], (None, "Bad"))
        self.assertEqual(self.metric(Postgrest(rows), SERIAL)[:2], ("SN-BIRTH", "Good"))

    def test_a_full_historian_read_takes_its_samples_and_weighs_no_birth(self):
        with mock.patch.object(i3x_service, "FILL_MAX_ROWS", 1):
            pg = Postgrest(restated())
            self.assertEqual(self.metric(pg, SPEED)[:2], (1200.0, "Good"))
            self.assertEqual(pg.reads("asset_config"), [])

    def test_no_birth_is_read_for_a_device_whose_last_birth_declared_nothing(self):
        pg = Postgrest(rows_for([], [stated(SPEED, 900.0, REBORN_AT)], modelled=[SPEED],
                                telemetry=[(SPEED, 1200.0, SAMPLED_AT)]))
        self.assertEqual(self.metric(pg, SPEED)[:2], (1200.0, "Good"))
        self.assertEqual(pg.reads("asset_config"), [])

    def test_a_birth_heard_after_the_restart_is_served_as_it_arrived(self):
        # Its values reach the cache from the broker, and the fill never replaces a cached value.
        for table in (i3x_service._alias_map, i3x_service._alias_datatypes, i3x_service._name_datatypes):
            patched = mock.patch.dict(table, clear=True)
            patched.start()
            self.addCleanup(patched.stop)
        heard = int(datetime.fromisoformat("2026-11-29T09:00:00+00:00").timestamp() * 1000)
        body = {"timestamp": heard, "metrics": [{"name": SPEED, "datatype": 10, "value": 950.0}]}
        i3x_service.on_message(None, None, shared._Msg(
            f"spBv1.0/Aber/DBIRTH/gwy-1/{DEVICE}", json.dumps(body).encode("utf-8")))
        pg = Postgrest(restated())
        self.assertEqual(self.metric(pg, SPEED), (950.0, "Good", "2026-11-29T09:00:00Z"))
        self.assertEqual(pg.reads("telemetry_latest"), [])


class TestIngestionSendsTheTime(unittest.TestCase):
    """The column the fill reads is the one ingestion's birth write sends, under the same name."""

    def test_each_row_of_the_birth_write_carries_the_time_the_device_stated_it_at(self):
        tree = ast.parse(INGESTION.read_text(encoding="utf-8"))
        [function] = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "store_birth_parameters"]
        rows = [n.value for n in ast.walk(function) if isinstance(n, ast.Assign)
                and any(getattr(t, "id", None) == "row" for t in n.targets) and isinstance(n.value, ast.Dict)]
        self.assertEqual(len(rows), 1, "store_birth_parameters no longer builds one row per metric")
        self.assertIn("stated_at", {k.value for k in rows[0].keys})
        self.assertIn("stated_at", i3x_service.BIRTH_COLUMNS.split(","))


if __name__ == "__main__":
    unittest.main()
