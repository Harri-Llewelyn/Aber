# suite:
#   lanes: unit
#   why: A capture's manifest lists the names an edge node published about itself (NBIRTH, NDATA,
#     NDEATH) in node_metric_names, beside metric_names, so the Capture page lists a third-party
#     gateway's own metrics apart from its devices'. metric_names keeps every name, so an older reader
#     reads it as before.

"""
The capture worker's manifest records the gateway's own metric names apart (0363).

    python ingestion/test_a_capture_records_gateway_metric_names_apart.py

  * A name from a node-level message (NBIRTH, NDATA, NDEATH) is in node_metric_names; one from a
    device-level message is not. Both stay in metric_names, in first-seen order.
  * Plumbing and identity are left out of both, and a name is listed once however often it comes.

The engine and its fixtures are test_capture_worker.py's, which loads the real protobuf module.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from test_capture_worker import DEV, GROUP, GWY, capture_worker, job, wire  # noqa: E402

NBIRTH = "spBv1.0/%s/NBIRTH/%s" % (GROUP, GWY)
NDATA = "spBv1.0/%s/NDATA/%s" % (GROUP, GWY)
NDEATH = "spBv1.0/%s/NDEATH/%s" % (GROUP, GWY)
DBIRTH = "spBv1.0/%s/DBIRTH/%s/%s" % (GROUP, GWY, DEV)
DDATA = "spBv1.0/%s/DDATA/%s/%s" % (GROUP, GWY, DEV)


def manifest(*messages):
    j = job()
    for topic, metrics in messages:
        j.append(topic, wire(metrics=metrics), topic.split("/")[2])
    return capture_worker._manifest(j)


class TheGatewaysOwnNames(unittest.TestCase):
    def test_a_node_metric_and_a_device_metric_land_in_their_lists(self):
        m = manifest((NBIRTH, (("Uptime_s", 1.0),)), (DBIRTH, (("Spindle/Speed", 2.0),)))
        self.assertEqual(m["node_metric_names"], ["Uptime_s"])
        self.assertEqual(m["metric_names"], ["Uptime_s", "Spindle/Speed"])

    def test_each_node_level_type_counts(self):
        m = manifest((NBIRTH, (("Cpu_Temp", 1.0),)), (NDATA, (("Queue_Depth", 2.0),)),
                     (NDEATH, (("Last_Words", 3.0),)), (DDATA, (("Pressure", 4.0),)))
        self.assertEqual(m["node_metric_names"], ["Cpu_Temp", "Queue_Depth", "Last_Words"])
        self.assertEqual(m["metric_names"], ["Cpu_Temp", "Queue_Depth", "Last_Words", "Pressure"])

    def test_a_name_both_publish_is_in_both_lists_once(self):
        m = manifest((DDATA, (("Temperature", 1.0),)), (NDATA, (("Temperature", 2.0),)),
                     (NDATA, (("Temperature", 3.0),)))
        self.assertEqual((m["metric_names"], m["node_metric_names"]), (["Temperature"], ["Temperature"]))

    def test_plumbing_and_identity_are_left_out_of_both(self):
        m = manifest((NBIRTH, (("bdSeq", 0.0), ("Node Control/Rebirth", 0.0), ("Asset_ID", 0.0),
                               ("Gateway_Status", 1.0))))
        self.assertEqual((m["metric_names"], m["node_metric_names"]), (["Gateway_Status"], ["Gateway_Status"]))

    def test_a_capture_of_devices_alone_has_an_empty_list(self):
        m = manifest((DBIRTH, (("Spindle/Speed", 2.0),)))
        self.assertEqual(m["node_metric_names"], [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
