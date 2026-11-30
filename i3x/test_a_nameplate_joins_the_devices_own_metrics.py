# suite:
#   lanes: unit
#   why: Each device's i3X Nameplate answers a field from the metrics its own last DBIRTH declared, as
#     its AAS shell does. On a site with two kinds of machine whose serial numbers are catalogued under
#     one OPC 40001 Machinery id, each device answers from the metric it declares, in one read. A
#     metric carrying the id as its own answers before one carrying it as a further id only on a device
#     that declares it. The reads are held to real columns by the fake test_i3x_service uses.

"""
A device's i3X Nameplate joins its own declared metrics, not the whole catalog's first.

    python i3x/test_a_nameplate_joins_the_devices_own_metrics.py
"""
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import address_space as A  # noqa: E402
import i3x_service  # noqa: E402
import test_i3x_service as shared  # noqa: E402

SERIAL = A.NAMEPLATE_PUBLISHED_UNDER["SerialNumber"]
AT = "2026-11-29T09:00:00Z"


def device(n, declared):
    return {"id": f"d-{n}", "sparkplug_id": f"dev-{n}", "name": f"Machine {n}", "gateway_id": None,
            "cell_id": None, "status": "ONLINE", "last_birth_metrics": list(declared)}


def site(devices, catalog, further=()):
    """`catalog`: (name, own id); `further`: (name, further id)."""
    return shared.ColumnCheckingPostgrest({
        "devices": devices,
        "device_locations": [],
        "schemas": [],
        "metric_catalog": [{"name": name, "semantic_id": own, "datatype": 12, "deprecated": False}
                           for name, own in catalog],
        "metric_semantic_id_crosswalk": [{"metric_name": name, "semantic_id": i, "held_as": "supplemental"}
                                         for name, i in further],
        "device_nameplate": [],
    })


class _Values(unittest.TestCase):
    def setUp(self):
        i3x_service._values.clear()
        i3x_service._space_cache_clear()
        filled = mock.patch.object(i3x_service, "_filled", set())
        filled.start()
        self.addCleanup(filled.stop)
        self.addCleanup(i3x_service._values.clear)

    def serials(self, pg, *sids):
        i3x_service._space_cache_clear()
        req = shared.FakeRequest(body={"elementIds": [A.nameplate_element_id(s) for s in sids]}, pg=pg)
        i3x_service.h_objects_value(req)
        return [(r["result"]["value"] or {}).get("SerialNumber") if r["success"] else None
                for r in req.result]


class TestEachDeviceAnswersFromItsOwnMetrics(_Values):
    def test_two_kinds_of_machine_each_answer_from_the_metric_they_declare(self):
        i3x_service.record_value("dev-1", "DeviceIdentification/SerialNumber", "SN-FIRST-KIND", AT)
        i3x_service.record_value("dev-2", "Identification/SerialNumber", "SN-SECOND-KIND", AT)
        pg = site(
            [device(1, ["DeviceIdentification/SerialNumber"]), device(2, ["Identification/SerialNumber"])],
            [("DeviceIdentification/SerialNumber", SERIAL), ("Identification/SerialNumber", SERIAL)],
        )
        self.assertEqual(self.serials(pg, "dev-1", "dev-2"), ["SN-FIRST-KIND", "SN-SECOND-KIND"])

    def test_an_own_id_answers_before_a_further_id_only_on_a_device_that_declares_it(self):
        i3x_service.record_value("dev-1", "Machine/Serial", "SN-FURTHER-1", AT)
        i3x_service.record_value("dev-1", "Plc/SerialNumber", "SN-OWN-1", AT)
        i3x_service.record_value("dev-2", "Machine/Serial", "SN-FURTHER-2", AT)
        pg = site(
            [device(1, ["Machine/Serial", "Plc/SerialNumber"]), device(2, ["Machine/Serial"])],
            [("Machine/Serial", "https://example.org/concepts/serial"), ("Plc/SerialNumber", SERIAL)],
            further=[("Machine/Serial", SERIAL)],
        )
        self.assertEqual(self.serials(pg, "dev-1", "dev-2"), ["SN-OWN-1", "SN-FURTHER-2"])

    def test_a_device_that_declares_no_metric_carrying_the_id_has_no_nameplate(self):
        pg = site(
            [device(1, ["Identification/SerialNumber"]), device(2, ["Spindle/SPEED"])],
            [("Identification/SerialNumber", SERIAL)],
        )
        objects = i3x_service._build_objects(i3x_service._read_address_space(pg))
        self.assertIn(A.nameplate_element_id("dev-1"), objects)
        self.assertNotIn(A.nameplate_element_id("dev-2"), objects)


class TestTheCandidatesAreRankedOnceForTheSite(unittest.TestCase):
    def test_own_ids_then_further_ids_each_in_code_unit_order(self):
        candidates = A.nameplate_candidates(
            [{"name": "axis/Serial", "semantic_id": SERIAL}, {"name": "Spindle/Serial", "semantic_id": SERIAL},
             {"name": "B/Serial", "semantic_id": "https://example.org/b"},
             {"name": "A/Serial", "semantic_id": "https://example.org/a"},
             {"name": "NoOwnId/Serial", "semantic_id": None}],
            [{"metric_name": n, "semantic_id": SERIAL} for n in ("B/Serial", "NoOwnId/Serial", "A/Serial")],
        )
        self.assertEqual(candidates, {"SerialNumber": ("Spindle/Serial", "axis/Serial", "A/Serial", "B/Serial")})
        self.assertEqual(A.nameplate_answering_metrics(candidates, ["B/Serial", "axis/Serial"]),
                         {"SerialNumber": "axis/Serial"})
        self.assertEqual(A.nameplate_answering_metrics(candidates, ["B/Serial", "NoOwnId/Serial"]),
                         {"SerialNumber": "B/Serial"})
        self.assertEqual(A.nameplate_answering_metrics(candidates, ["NoOwnId/Serial"]), {})


if __name__ == "__main__":
    unittest.main()
