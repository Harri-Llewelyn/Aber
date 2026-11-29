# suite:
#   lanes: unit
#   why: A device's i3X Nameplate resolves each field as its AAS shell's Digital Nameplate does: what
#     the device publishes under the field's OPC 40001 Machinery id first, the recorded value after,
#     then the SERIAL_NUMBER or Controller/FIRMWARE metric by name, and a value of spaces is none.
#     test-harness/fixtures/nameplate-fields.json holds the two to one answer, case by case. A device
#     that publishes a field with nothing recorded has a Nameplate, which reads its metrics' current
#     values and fills them from telemetry_latest after a restart. While a metric that would answer a
#     field first has no value there, as one published only at birth has none, it is Uncertain. The
#     reads are held to real columns by the fake test_i3x_service uses.

"""
A device's i3X Nameplate takes what the device publishes first, as its shell does.

    python i3x/test_a_nameplate_takes_what_the_device_publishes_first.py
"""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import address_space as A  # noqa: E402
import i3x_service  # noqa: E402
import test_i3x_service as shared  # noqa: E402
from subscriptions import SubscriptionError  # noqa: E402

CONTRACT = json.loads(
    (Path(__file__).resolve().parents[1] / "test-harness" / "fixtures" / "nameplate-fields.json")
    .read_text(encoding="utf-8")
)

DEVICE = "dev-plate"
PLATE_ID = A.nameplate_element_id(DEVICE)
FIELDS = [name for name, _ in A.NAMEPLATE_FIELDS]
SERIAL = A.NAMEPLATE_PUBLISHED_UNDER["SerialNumber"]
SAVED_AT = "2026-11-20T09:30:00+00:00"
PUBLISHED_AT = "2026-11-28T14:00:00Z"


def rows_for(catalog, published, recorded):
    """One device that declared `published` at its last DBIRTH, with these catalog and nameplate rows."""
    return {
        "devices": [{"id": "d-plate", "sparkplug_id": DEVICE, "name": "Press", "gateway_id": None,
                     "cell_id": None, "status": "ONLINE", "last_birth_metrics": list(published)}],
        "device_locations": [],
        "schemas": [],
        "metric_catalog": [{"name": m["name"], "semantic_id": m["semantic_id"], "datatype": 12,
                            "deprecated": False} for m in catalog],
        "metric_semantic_id_crosswalk": [
            {"metric_name": m["name"], "semantic_id": further, "held_as": "supplemental"}
            for m in catalog for further in m["further_ids"]
        ],
        "device_nameplate": [dict(recorded, device_id="d-plate", updated_at=SAVED_AT)] if recorded else [],
    }


class _Values(unittest.TestCase):
    """Each test starts with an empty value cache and nothing filled from the historian."""

    def setUp(self):
        i3x_service._values.clear()
        i3x_service._space_cache_clear()
        filled = mock.patch.object(i3x_service, "_filled", set())
        filled.start()
        self.addCleanup(filled.stop)
        self.addCleanup(i3x_service._values.clear)

    def publish(self, published, at=PUBLISHED_AT):
        for name, value in published.items():
            i3x_service.record_value(DEVICE, name, value, at)

    def read(self, pg, *element_ids, **body):
        # Every fake answers as one bearer, so a space cached from another's rows would be served.
        i3x_service._space_cache_clear()
        req = shared.FakeRequest(body={"elementIds": list(element_ids), **body}, pg=pg)
        i3x_service.h_objects_value(req)
        return req.result

    def objects(self, pg):
        return i3x_service._build_objects(i3x_service._read_address_space(pg))


class TestTheNameplateIsTheShells(_Values):
    def test_every_case_of_the_contract(self):
        self.assertGreaterEqual(len(CONTRACT["cases"]), 10, "the contract lost its cases")
        for case in CONTRACT["cases"]:
            with self.subTest(case=case["name"]):
                i3x_service._values.clear()
                self.assertEqual(set(case["expected"]) - set(FIELDS), set())
                self.publish(case["published"])
                pg = shared.ColumnCheckingPostgrest(
                    rows_for(case["catalog"], case["published"], case["recorded"])
                )
                [result] = self.read(pg, PLATE_ID)
                # A device whose nameplate holds nothing has none, or one with no value, as its shell
                # has none.
                value = (result["result"]["value"] if result["success"] else None) or {}
                self.assertEqual({f: value.get(f) for f in FIELDS},
                                 {f: case["expected"].get(f) for f in FIELDS})
                if case["expected"]:
                    self.assertTrue(result["success"], "a shell with a nameplate has an i3X Nameplate")

    def test_the_ids_are_the_shells(self):
        # Mirror check 187 holds these to shell.ts; the contract reaches every one of them.
        named = {i for case in CONTRACT["cases"] for m in case["catalog"]
                 for i in [m["semantic_id"], *m["further_ids"]]}
        self.assertEqual(set(A.NAMEPLATE_PUBLISHED_UNDER.values()) - named, set())


class TestADeviceThatPublishesHasANameplate(_Values):
    CATALOG = [{"name": "Identification/SerialNumber", "semantic_id": SERIAL, "further_ids": []}]

    def test_with_nothing_recorded_it_is_a_component_of_its_device(self):
        pg = shared.ColumnCheckingPostgrest(rows_for(self.CATALOG, ["Identification/SerialNumber"], None))
        objects = self.objects(pg)
        self.assertIn(PLATE_ID, objects[DEVICE]["metadata"]["relationships"]["HasComponent"])
        self.assertEqual(objects[PLATE_ID]["parentId"], DEVICE)
        types = i3x_service._build_types(i3x_service._read_address_space(pg))
        self.assertIn(A.NAMEPLATE_TYPE_ID, {t["elementId"] for t in types})

    def test_a_device_that_declares_no_field_and_records_none_has_none(self):
        pg = shared.ColumnCheckingPostgrest(rows_for(self.CATALOG, ["Spindle/SPEED"], None))
        objects = self.objects(pg)
        self.assertNotIn(PLATE_ID, objects)
        types = i3x_service._build_types(i3x_service._read_address_space(pg))
        self.assertNotIn(A.NAMEPLATE_TYPE_ID, {t["elementId"] for t in types})

    def test_its_time_is_the_newest_value_that_answers(self):
        self.publish({"Identification/SerialNumber": "SN-PUBLISHED"})
        pg = shared.ColumnCheckingPostgrest(rows_for(
            self.CATALOG, ["Identification/SerialNumber"], {"manufacturer_name": "Acme Machine Tools"}
        ))
        [result] = self.read(pg, PLATE_ID)
        self.assertEqual((result["result"]["quality"], result["result"]["timestamp"]), ("Good", PUBLISHED_AT))
        # A published value the recorded one overrides is not its time.
        i3x_service._values.clear()
        self.publish({"Identification/SerialNumber": "  "}, at="2026-11-29T08:00:00Z")
        [result] = self.read(pg, PLATE_ID)
        self.assertEqual((result["result"]["quality"], result["result"]["timestamp"]),
                         ("Good", "2026-11-20T09:30:00Z"))

    def test_with_no_value_yet_it_is_null_and_good_no_data(self):
        pg = shared.ColumnCheckingPostgrest(rows_for(self.CATALOG, ["Identification/SerialNumber"], None))
        self.publish({"Identification/SerialNumber": "   "})
        [result] = self.read(pg, PLATE_ID)
        self.assertEqual((result["result"]["value"], result["result"]["quality"]), (None, "GoodNoData"))

    def test_it_is_good_whatever_its_devices_state(self):
        self.publish({"Identification/SerialNumber": "SN-PUBLISHED"})
        rows = rows_for(self.CATALOG, ["Identification/SerialNumber"], None)
        rows["devices"][0].update(status="OFFLINE", is_quarantined=True)
        [plate, metric] = self.read(shared.ColumnCheckingPostgrest(rows), PLATE_ID,
                                    A.metric_element_id(DEVICE, "Identification/SerialNumber"))
        self.assertEqual((plate["result"]["quality"], plate["result"]["value"]["SerialNumber"]),
                         ("Good", "SN-PUBLISHED"))
        # The metric itself is held to its device's state; the Nameplate, like the shell's, is not.
        self.assertNotEqual(metric["result"]["quality"], "Good")

    def test_it_is_in_its_devices_components(self):
        self.publish({"Identification/SerialNumber": "SN-PUBLISHED"})
        pg = shared.ColumnCheckingPostgrest(rows_for(self.CATALOG, ["Identification/SerialNumber"], None))
        [device] = self.read(pg, DEVICE, maxDepth=0)
        self.assertEqual(device["result"]["components"][PLATE_ID]["value"]["SerialNumber"], "SN-PUBLISHED")


class TestItReadsTheValuesItsMetricsServe(_Values):
    CATALOG = TestADeviceThatPublishesHasANameplate.CATALOG
    STORED = {"asset_id": DEVICE, "metric_name": "Identification/SerialNumber",
              "time": "2026-11-27T10:00:00+00:00", "val_string": "SN-STORED"}

    def test_after_a_restart_reading_it_fills_its_device_from_the_historian(self):
        rows = rows_for(self.CATALOG, ["Identification/SerialNumber"], {"serial_number": "SN-RECORDED"})
        rows["telemetry_latest"] = [self.STORED]
        pg = shared.ColumnCheckingPostgrest(rows)
        [result] = self.read(pg, PLATE_ID)
        self.assertEqual(result["result"]["value"]["SerialNumber"], "SN-STORED")
        self.assertEqual(result["result"]["timestamp"], "2026-11-27T10:00:00Z")
        reads = [params for relation, params in pg.calls if relation == "telemetry_latest"]
        self.assertEqual([params["asset_id"] for params in reads], [f"in.({DEVICE})"])

    def test_a_value_published_only_at_birth_is_uncertain_until_it_is_published_again(self):
        # Ingestion writes a DBIRTH's values to asset_config, not the historian, so after a restart
        # the metric has no value here, and the recorded one may not be what the device says.
        rows = rows_for(self.CATALOG, ["Identification/SerialNumber"], {"serial_number": "SN-RECORDED"})
        pg = shared.ColumnCheckingPostgrest(rows)
        [result] = self.read(pg, PLATE_ID)
        self.assertEqual((result["result"]["quality"], result["result"]["value"]["SerialNumber"]),
                         ("Uncertain", "SN-RECORDED"))
        self.publish({"Identification/SerialNumber": "SN-PUBLISHED"})
        [result] = self.read(pg, PLATE_ID)
        self.assertEqual((result["result"]["quality"], result["result"]["value"]["SerialNumber"]),
                         ("Good", "SN-PUBLISHED"))
        # With nothing recorded it has no value, as the metric has none.
        i3x_service._values.clear()
        [result] = self.read(shared.ColumnCheckingPostgrest(
            rows_for(self.CATALOG, ["Identification/SerialNumber"], None)), PLATE_ID)
        self.assertEqual((result["result"]["value"], result["result"]["quality"]), (None, "GoodNoData"))

    def test_a_declared_metric_that_answers_after_the_recorded_value_casts_no_doubt(self):
        rows = rows_for([], ["SERIAL_NUMBER"], {"serial_number": "SN-RECORDED"})
        [result] = self.read(shared.ColumnCheckingPostgrest(rows), PLATE_ID)
        self.assertEqual((result["result"]["quality"], result["result"]["value"]["SerialNumber"]),
                         ("Good", "SN-RECORDED"))

    def test_where_the_historian_cannot_be_read_it_is_uncertain(self):
        class Failing(shared.ColumnCheckingPostgrest):
            def get(self, relation, params=None):
                if relation == "telemetry_latest":
                    raise SubscriptionError(502, "Bad Gateway", "Upstream read failed (503)")
                return super().get(relation, params)

        rows = rows_for(self.CATALOG, ["Identification/SerialNumber"], {"serial_number": "SN-RECORDED"})
        [result] = self.read(Failing(rows), PLATE_ID)
        # The recorded value may be one the device's own would have answered before.
        self.assertEqual((result["result"]["quality"], result["result"]["value"]["SerialNumber"]),
                         ("Uncertain", "SN-RECORDED"))
        [result] = self.read(Failing(rows_for(self.CATALOG, ["Identification/SerialNumber"], None)), PLATE_ID)
        self.assertEqual(result["result"]["quality"], "Bad")

    def test_the_further_ids_are_read_for_the_machinery_ids_alone(self):
        pg = shared.ColumnCheckingPostgrest(rows_for(self.CATALOG, [], None))
        i3x_service._read_address_space(pg)
        [params] = [params for relation, params in pg.calls if relation == "metric_semantic_id_crosswalk"]
        self.assertEqual(params["held_as"], "eq.supplemental")
        # Quoted, as PostgREST asks of a value holding `.` or `:`.
        quoted = ",".join(f'"{i}"' for i in A.NAMEPLATE_PUBLISHED_UNDER.values())
        self.assertEqual(params["semantic_id"], f"in.({quoted})")


class TestAPublishedValueIsWrittenAsTheShellWritesIt(unittest.TestCase):
    def test_each_kind_of_value(self):
        for value, text in [("SN-1", "SN-1"), (12345, "12345"), (2019.0, "2019"), (4.5, "4.5"),
                            (True, "true"), (False, "false"), ("  ", None), (None, None),
                            ({"rows": []}, None), (b"SN", None)]:
            with self.subTest(value=value):
                self.assertEqual(A._published_text(value), text)


if __name__ == "__main__":
    unittest.main()
