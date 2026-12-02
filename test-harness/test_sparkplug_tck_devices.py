# suite:
#   lanes: unit
#   why: The Sparkplug TCK driver answers the prompt after the edge node's death, every device of
#     the edge node offline, as it answers the one device's: each device reads OFFLINE and its change
#     to OFFLINE is recorded during the test. A device already OFFLINE before the test, with no change
#     recorded, fails the answer, so the assertion cannot pass without ingestion having taken the
#     devices offline. Runs without a broker, on test_sparkplug_tck.py's fakes.

"""
sparkplug_tck.py holds every device of the gateway to the one device's rule after the NDEATH.

    python test-harness/test_sparkplug_tck_devices.py
"""
import os
import sys
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity
from test_sparkplug_tck import PROMPT, RESULT_TEXT, FakeBroker, FakeIngestion, FakeStack, iso  # noqa: E402

OTHER_DEVICE = "6f000000-0000-4000-8000-000000000002"


class DevicesStack(FakeStack):
    """
    The driver's gateway with devices of its own, each with the time the audit trail recorded its
    change to OFFLINE (None for none), as went_offline() reads it. The gateway's record is FakeStack's.
    """

    def __init__(self, devices, **kwargs):
        super().__init__(heartbeat=iso(time.time()), **kwargs)
        self.rows = devices  # {uuid: (status, offline_at)}
        self.asked = []

    def devices(self):
        return [{"id": uuid, "status": status} for uuid, (status, _) in self.rows.items()]

    def went_offline(self, uuid, since):
        if uuid == self.GATEWAY_UUID:
            return super().went_offline(uuid, since)
        self.asked.append((uuid, since))
        at = self.rows[uuid][1]
        return at is not None and at >= since


class TestEveryDeviceOfTheEdgeNode(unittest.TestCase):

    def setUp(self):
        self.started = time.time() - 30

    def evidence(self, devices):
        stack = DevicesStack(devices)
        ok, why = tck.evidence(stack, "devices", self.started, time.time(), timeout=0)
        return ok, why, stack

    def test_a_device_offline_before_the_test_with_no_change_recorded_fails(self):
        ok, why, _ = self.evidence({tck.Stack.DEVICE_UUID: ("OFFLINE", None)})
        self.assertFalse(ok)
        self.assertIn(tck.Stack.DEVICE_UUID, why)

    def test_a_change_recorded_before_the_test_began_fails_too(self):
        ok, _, _ = self.evidence({tck.Stack.DEVICE_UUID: ("OFFLINE", self.started - 60)})
        self.assertFalse(ok)

    def test_a_device_that_went_offline_during_the_test_passes(self):
        ok, why, stack = self.evidence({tck.Stack.DEVICE_UUID: ("OFFLINE", self.started + 5)})
        self.assertTrue(ok, why)
        self.assertEqual(stack.asked, [(tck.Stack.DEVICE_UUID, self.started - 2)])

    def test_a_change_within_the_two_clocks_skew_of_the_start_passes(self):
        ok, why, _ = self.evidence({tck.Stack.DEVICE_UUID: ("OFFLINE", self.started - 1)})
        self.assertTrue(ok, why)

    def test_one_device_offline_before_the_test_fails_the_whole_gateway(self):
        ok, why, stack = self.evidence({tck.Stack.DEVICE_UUID: ("OFFLINE", self.started + 5),
                                        OTHER_DEVICE: ("OFFLINE", None)})
        self.assertFalse(ok)
        self.assertIn(OTHER_DEVICE, why)
        self.assertNotIn(tck.Stack.DEVICE_UUID, why)
        self.assertEqual({uuid for uuid, _ in stack.asked}, {tck.Stack.DEVICE_UUID, OTHER_DEVICE})

    def test_every_device_that_went_offline_during_the_test_passes(self):
        ok, why, _ = self.evidence({tck.Stack.DEVICE_UUID: ("OFFLINE", self.started + 5),
                                    OTHER_DEVICE: ("OFFLINE", self.started + 6)})
        self.assertTrue(ok, why)
        self.assertIn("2 device(s)", why)

    def test_a_device_still_online_fails_whatever_was_recorded(self):
        ok, why, _ = self.evidence({tck.Stack.DEVICE_UUID: ("ONLINE", self.started + 5)})
        self.assertFalse(ok)
        self.assertIn("ONLINE", why)

    def test_a_gateway_with_no_device_fails(self):
        ok, why, _ = self.evidence({})
        self.assertFalse(ok)
        self.assertIn("no device", why)


class TestThePromptsAfterTheEdgeNodesDeath(unittest.TestCase):

    def test_a_device_offline_before_the_test_fails_only_the_every_device_prompts(self):
        prompts = [(PROMPT, f"Immediately after receiving an {death} ... {words} ...".encode())
                   for death, words, _ in tck.EDGE_SESSION_PROMPTS]
        broker = FakeBroker({(tck.TEST_CONTROL, "NEW_TEST"): prompts + [(tck.RESULT, RESULT_TEXT)]})
        stack = DevicesStack({tck.Stack.DEVICE_UUID: ("OFFLINE", time.time() + 5),
                              OTHER_DEVICE: ("OFFLINE", None)})
        run = tck.Run(broker, FakeIngestion(broker), stack, {"group": "G", "edge": "E", "device": "D"})
        with mock.patch.object(tck, "wait_until", lambda check, timeout, step=0.5: check()):
            run.EdgeSessionTerminationTest()
        replies = [text for topic, text in broker.sent if topic == tck.CONSOLE_REPLY]
        self.assertEqual(replies, ["PASS"] * 4 + ["FAIL"] * 2)


if __name__ == "__main__":
    unittest.main()
