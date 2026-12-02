# suite:
#   lanes: unit
#   why: After a restart, a metric a device states only at its DBIRTH keeps its value. Ingestion keeps
#     a birth's values in asset_config, not the historian, so the fill reads asset_config as the caller
#     for each component the device's last DBIRTH declared, at the time the device stated it, else the
#     time it was stored. The metric and the device's Nameplate then match the AAS shell, which reads the
#     same row. A birth value is Good only while the birth is shown current: the historian's raw
#     samples begin before it, so a DDATA since would be there, and it is the device's newest stored
#     birth. Otherwise it is Uncertain, until the device publishes the metric again. Nothing is taken
#     from a birth while the historian cannot be read. The reads are held to real columns by the fake
#     test_i3x_service uses.

"""
After a restart, i3X keeps what a device stated only at its birth.

    python i3x/test_a_restart_keeps_what_a_device_stated_at_birth.py
"""
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import address_space as A  # noqa: E402
import i3x_service  # noqa: E402
import test_i3x_service as shared  # noqa: E402
from subscriptions import SubscriptionError  # noqa: E402

DEVICE = "dev-birth"
SERIAL = "Identification/SerialNumber"
SPEED = "Spindle/SPEED"
BIRTH_AT = "2026-11-27T10:00:00+00:00"
# Where the historian's raw samples begin: before the birth, so a DDATA since it would be held.
RAW_FROM = "2026-11-20T00:00:00+00:00"


def birth(name, value, at=BIRTH_AT, datatype=12):
    """An asset_config row, in the column ingestion writes the value to."""
    row = {"asset_id": DEVICE, "metric_name": name, "val_double": None, "val_string": None,
           "val_bool": None, "datatype": datatype, "updated_at": at}
    column = ("val_bool" if isinstance(value, bool) else
              "val_double" if isinstance(value, (int, float)) else "val_string")
    row[column] = float(value) if column == "val_double" else value
    return row


def rows_for(declared, births=(), telemetry=(), raw_from=RAW_FROM, status="ONLINE", recorded=None,
             modelled=()):
    """One device whose last DBIRTH declared `declared`, with these stored births and samples."""
    rows = {
        "devices": [{"id": "d-birth", "sparkplug_id": DEVICE, "name": "Press", "gateway_id": None,
                     "cell_id": None, "status": status, "last_birth_metrics": list(declared)}],
        "device_locations": [],
        "schemas": [],
        "metric_catalog": [{"name": SERIAL, "datatype": 12, "deprecated": False,
                            "semantic_id": A.NAMEPLATE_PUBLISHED_UNDER["SerialNumber"]}],
        "metric_semantic_id_crosswalk": [],
        "device_nameplate": ([dict(recorded, device_id="d-birth", updated_at="2026-11-01T09:00:00+00:00")]
                             if recorded else []),
        "asset_config": list(births),
        "telemetry_latest": [{"asset_id": DEVICE, "metric_name": name, "time": at, "val_double": value}
                             for name, value, at in telemetry],
        "telemetry_horizons": [{"relation": "telemetry", "oldest": raw_from},
                               {"relation": "telemetry_1h", "oldest": "2026-01-01T00:00:00+00:00"}],
    }
    if modelled:
        rows["schemas"] = [{"id": "s-birth", "schema_name": "Press",
                            "schema_definition": {"properties": {name: {} for name in modelled}}}]
        rows["device_schemas"] = [{"device_id": "d-birth", "schema_id": "s-birth"}]
    return rows


class Postgrest(shared.ColumnCheckingPostgrest):
    """The fake test_i3x_service uses, in which a relation named in `failing` fails its read."""

    def __init__(self, rows, failing=()):
        super().__init__(rows)
        self.failing = set(failing)

    def get(self, relation, params=None):
        if relation in self.failing:
            self.calls.append((relation, dict(params or {})))
            raise SubscriptionError(502, "Bad Gateway", f"Upstream read failed (503): {relation}")
        return super().get(relation, params)

    def reads(self, relation):
        return [params for name, params in self.calls if name == relation]


class _Restarted(unittest.TestCase):
    """Each test starts as a restarted server does: an empty value cache, and nothing filled."""

    def setUp(self):
        i3x_service._values.clear()
        i3x_service._liveness_clear()
        filled = mock.patch.object(i3x_service, "_filled", set())
        filled.start()
        self.addCleanup(filled.stop)
        self.addCleanup(i3x_service._values.clear)
        self.addCleanup(i3x_service._liveness_clear)

    def read(self, pg, *element_ids, **body):
        i3x_service._space_cache_clear()
        req = shared.FakeRequest(body={"elementIds": list(element_ids), **body}, pg=pg)
        i3x_service.h_objects_value(req)
        return {item["elementId"]: item["result"] for item in req.result}

    def metric(self, pg, name):
        eid = A.metric_element_id(DEVICE, name)
        result = self.read(pg, eid)[eid]
        return result["value"], result["quality"], result["timestamp"]


class TestABirthValueIsKept(_Restarted):
    def test_a_metric_published_only_at_birth_has_its_birth_value_at_the_births_time(self):
        pg = Postgrest(rows_for([SERIAL, SPEED], [birth(SERIAL, "SN-BIRTH"), birth(SPEED, 900.0)],
                                telemetry=[(SPEED, 1200.0, "2026-11-28T08:00:00+00:00")]))
        self.assertEqual(self.metric(pg, SERIAL), ("SN-BIRTH", "Good", "2026-11-27T10:00:00Z"))
        # The historian's sample is the newer of the two: a birth stored with no time of the
        # device's is never newer than a sample.
        self.assertEqual(self.metric(pg, SPEED), (1200.0, "Good", "2026-11-28T08:00:00Z"))
        device = self.read(pg, DEVICE, maxDepth=0)[DEVICE]
        self.assertEqual((device["value"], device["quality"]), ({SERIAL: "SN-BIRTH", SPEED: 1200.0}, "Good"))

    def test_the_nameplate_has_the_shells_value_straight_after_a_restart(self):
        # The shell reads the same asset_config row, so both nameplates of the device say SN-BIRTH.
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")], recorded={"serial_number": "SN-RECORDED"}))
        plate = A.nameplate_element_id(DEVICE)
        result = self.read(pg, plate)[plate]
        self.assertEqual((result["value"]["SerialNumber"], result["quality"], result["timestamp"]),
                         ("SN-BIRTH", "Good", "2026-11-27T10:00:00Z"))

    def test_an_integer_is_served_as_an_integer(self):
        pg = Postgrest(rows_for(["Config/LIMIT"], [birth("Config/LIMIT", 42, datatype=3)]))
        value, quality, _ = self.metric(pg, "Config/LIMIT")
        self.assertEqual((value, type(value), quality), (42, int, "Good"))

    def test_an_offline_devices_birth_value_is_uncertain_as_any_held_value_is(self):
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")], status="OFFLINE"))
        self.assertEqual(self.metric(pg, SERIAL)[:2], ("SN-BIRTH", "Uncertain"))

    def test_only_a_component_the_last_birth_declared_is_filled(self):
        # Old/PARAM is modelled, so a component, but the last DBIRTH no longer declared it.
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH"), birth("Old/PARAM", "stale")],
                                modelled=["Old/PARAM"]))
        self.assertEqual(self.metric(pg, "Old/PARAM")[:2], (None, "GoodNoData"))
        self.assertEqual(self.metric(pg, SERIAL)[:2], ("SN-BIRTH", "Good"))


class TestABirthValueIsGoodOnlyWhileItIsCurrent(_Restarted):
    def test_a_birth_older_than_the_historians_raw_samples_is_uncertain(self):
        # A DDATA that changed it since may have aged out of the historian.
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")], raw_from="2026-11-28T00:00:00+00:00"))
        self.assertEqual(self.metric(pg, SERIAL)[:2], ("SN-BIRTH", "Uncertain"))
        self.assertEqual(self.read(pg, DEVICE, maxDepth=0)[DEVICE]["quality"], "Uncertain")
        # The Nameplate is not held to it, as the shell's is not: it gives the shell's value.
        plate = A.nameplate_element_id(DEVICE)
        self.assertEqual(self.read(pg, plate)[plate]["quality"], "Good")

    def test_with_no_raw_samples_held_a_birth_value_is_uncertain(self):
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")], raw_from=None))
        self.assertEqual(self.metric(pg, SERIAL)[:2], ("SN-BIRTH", "Uncertain"))

    def test_where_the_horizons_cannot_be_read_a_birth_value_is_uncertain(self):
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")]), failing=["telemetry_horizons"])
        self.assertEqual(self.metric(pg, SERIAL)[:2], ("SN-BIRTH", "Uncertain"))

    def test_a_row_an_older_birth_left_is_uncertain(self):
        # The newer birth stored Machine/MODE and not the serial number, so it declared that without a value.
        pg = Postgrest(rows_for([SERIAL, "Machine/MODE"], [
            birth(SERIAL, "SN-OLDER"), birth("Machine/MODE", "AUTO", at="2026-11-28T06:00:00+00:00"),
        ]))
        self.assertEqual(self.metric(pg, SERIAL)[:2], ("SN-OLDER", "Uncertain"))
        self.assertEqual(self.metric(pg, "Machine/MODE")[:2], ("AUTO", "Good"))

    def test_a_ddata_replaces_a_birth_value_and_its_doubt(self):
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")], raw_from=None))
        self.assertEqual(self.metric(pg, SERIAL)[1], "Uncertain")
        i3x_service.record_value(DEVICE, SERIAL, "SN-PUBLISHED", "2026-11-29T09:00:00Z")
        self.assertEqual(self.metric(pg, SERIAL), ("SN-PUBLISHED", "Good", "2026-11-29T09:00:00Z"))


class TestTheBirthsAreRead(_Restarted):
    def test_once_as_the_caller_after_a_complete_historian_read(self):
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")]))
        self.read(pg, DEVICE)
        [params] = pg.reads("asset_config")
        self.assertEqual((params["asset_id"], params["limit"]), (f"in.({DEVICE})", str(i3x_service.FILL_MAX_ROWS)))
        self.assertEqual(params["select"], i3x_service.BIRTH_COLUMNS)
        self.read(pg, DEVICE)
        self.assertEqual(len(pg.reads("asset_config")), 1, "a filled device was read again")

    def test_even_when_the_historian_holds_every_declared_component(self):
        # A later birth may have restated a sample's value, so the birth is weighed against it.
        pg = Postgrest(rows_for([SPEED], [birth(SPEED, 900.0)],
                                telemetry=[(SPEED, 1200.0, "2026-11-28T08:00:00+00:00")]))
        self.read(pg, DEVICE)
        self.assertEqual(len(pg.reads("asset_config")), 1)

    def test_nothing_is_taken_from_a_birth_while_the_historian_cannot_be_read(self):
        pg = Postgrest(rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")]), failing=["telemetry_latest"])
        self.assertEqual(self.metric(pg, SERIAL)[:2], (None, "Bad"))
        self.assertEqual(pg.reads("asset_config"), [])

    def test_a_failed_read_makes_what_is_missing_bad_and_is_tried_again(self):
        rows = rows_for([SERIAL], [birth(SERIAL, "SN-BIRTH")])
        self.assertEqual(self.metric(Postgrest(rows, failing=["asset_config"]), SERIAL)[:2], (None, "Bad"))
        self.assertEqual(self.metric(Postgrest(rows), SERIAL)[:2], ("SN-BIRTH", "Good"))

    def test_a_full_read_fills_nothing_and_is_read_again(self):
        rows = rows_for([SERIAL, SPEED], [birth(SERIAL, "SN-BIRTH"), birth(SPEED, 900.0)])
        with mock.patch.object(i3x_service, "FILL_MAX_ROWS", 2):
            first = Postgrest(rows)
            self.assertEqual(self.metric(first, SERIAL)[:2], (None, "GoodNoData"))
            self.assertEqual(len(first.reads("asset_config")), 1)
            self.read(first, DEVICE)
            self.assertEqual(len(first.reads("asset_config")), 2)


if __name__ == "__main__":
    unittest.main()
