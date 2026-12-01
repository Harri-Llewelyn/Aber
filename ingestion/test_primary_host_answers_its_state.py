# suite:
#   lanes: unit
#   why: The daemon subscribes to its own Sparkplug STATE topic by name, beside spBv1.0/#, before its
#     birth, and answers a death delivered there live with the birth again at the will's timestamp,
#     as Sparkplug 3.0.0 and Eclipse's TCK require. Its own echo, a retained death from before the
#     session, a death while it stops and a payload that is not STATE change nothing, so no answer
#     loops; every other short topic is still dropped. A fake client; no broker.

"""
Unit tests for the primary host's answer on its own STATE topic (`primary_host.answer_state()`, and
`on_connect()` and `on_message()` in `ingestion.py`).

NO BROKER. What is guarded:

  * THE SUBSCRIPTION NAMES THE STATE TOPIC, in the same SUBSCRIBE as `spBv1.0/#` and before the
    birth is published (tck-id-host-topic-phid-birth-sub-required, tck-id-payloads-state-subscribe,
    tck-id-message-flow-phid-sparkplug-subscription).
  * A LIVE DEATH ON ITS OWN TOPIC IS ANSWERED with the birth, retained at QoS 1, carrying the will's
    timestamp (tck-id-message-flow-hid-sparkplug-state-message-delivered). An earlier connection's
    will that fires after this one connected is such a death.
  * NOTHING LOOPS AND NOTHING SAYS OFFLINE: the birth's own echo, the retained death the broker
    held before this session (the birth on connect replaces it), and a death while the daemon
    stops (its own shutdown certificate) are left alone. A payload that is not STATE is logged.
  * EVERY OTHER TOPIC OF THREE LEVELS OR FEWER IS STILL DROPPED by on_message() unread.
"""
import json
import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

INGESTION_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, INGESTION_DIR)

import ingestion  # noqa: E402
import primary_host  # noqa: E402

HOST_ID = "Check-Site"
TOPIC = "spBv1.0/STATE/Check-Site"
WILL_TS = 1_700_000_000_000


class FakeClient:
    """Records every publish and subscribe, in order, as a real paho client would send them."""

    def __init__(self):
        self.sent = []

    def subscribe(self, topic, qos=0):
        self.sent.append(("subscribe", topic, qos))

    def publish(self, topic, payload=None, qos=0, retain=False):
        self.sent.append(("publish", topic, json.loads(payload), qos, retain))

    def published(self):
        return [s for s in self.sent if s[0] == "publish"]


def state(online, timestamp=WILL_TS):
    return json.dumps({"online": online, "timestamp": timestamp}).encode()


def answer(client, payload, retained=False, stopping=False, timestamp_ms=WILL_TS):
    return primary_host.answer_state(client, payload, retained, timestamp_ms, stopping=stopping,
                                     host_id=HOST_ID)


class AnswerStateTests(unittest.TestCase):

    def test_a_live_death_is_answered_with_the_birth_at_the_wills_timestamp(self):
        client = FakeClient()
        self.assertTrue(answer(client, state(False, WILL_TS + 5_000)))
        self.assertEqual(client.published(),
                         [("publish", TOPIC, {"online": True, "timestamp": WILL_TS}, 1, True)])

    def test_the_answer_does_not_loop_on_its_own_echo(self):
        client = FakeClient()
        answer(client, state(False))
        _, _, birth, _, retained = client.published()[0]
        # The broker delivers the birth back on both subscriptions, live.
        for _ in range(2):
            self.assertFalse(answer(client, json.dumps(birth).encode(), retained=False))
        self.assertEqual(len(client.published()), 1)

    def test_a_death_delivered_twice_is_answered_twice_and_leaves_the_topic_online(self):
        client = FakeClient()
        answer(client, state(False))
        answer(client, state(False))
        self.assertEqual([p[2]["online"] for p in client.published()], [True, True])

    def test_the_retained_death_from_before_this_session_is_left_to_the_birth_on_connect(self):
        client = FakeClient()
        self.assertFalse(answer(client, state(False, WILL_TS - 60_000), retained=True))
        self.assertEqual(client.sent, [])

    def test_a_death_while_stopping_is_its_own_and_is_left_alone(self):
        client = FakeClient()
        self.assertFalse(answer(client, state(False, WILL_TS + 1), stopping=True))
        self.assertEqual(client.sent, [])

    def test_a_payload_that_is_not_state_is_logged_and_left_alone(self):
        for payload in (b"not json", b'{"online": "false", "timestamp": 1}', b"[]", b'"offline"',
                        b'{"timestamp": 1}', b"\xff\xfe"):
            client = FakeClient()
            with self.assertLogs("ingestion", level="WARNING") as logged:
                self.assertFalse(answer(client, payload))
            self.assertIn("not a STATE payload", logged.output[0])
            self.assertEqual(client.sent, [], payload)

    def test_an_empty_message_and_an_unregistered_will_are_left_alone(self):
        client = FakeClient()
        self.assertFalse(answer(client, b""))
        self.assertFalse(answer(client, state(False), timestamp_ms=None))
        self.assertEqual(client.sent, [])


class OnTheConnectionTests(unittest.TestCase):

    def setUp(self):
        # The host id is a default bound at import, empty in a test environment.
        patches = (
            mock.patch.object(ingestion, "_primary_host_topic", TOPIC),
            mock.patch.object(ingestion, "_primary_host_timestamp_ms", WILL_TS),
            mock.patch.object(primary_host.announce_online, "__defaults__", (HOST_ID,)),
            mock.patch.object(primary_host.answer_state, "__defaults__", (False, HOST_ID)),
        )
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def test_both_filters_are_one_subscribe_before_the_birth(self):
        client = FakeClient()
        ingestion.on_connect(client, None, {"session present": 0}, 0)
        self.assertEqual(client.sent[0], ("subscribe", [("spBv1.0/#", 1), (TOPIC, 1)], 0))
        self.assertEqual(client.sent[1], ("publish", TOPIC, {"online": True, "timestamp": WILL_TS}, 1, True))
        self.assertEqual(len(client.sent), 2)

    def message(self, topic, payload, retain=False):
        return SimpleNamespace(topic=topic, payload=payload, retain=retain)

    def test_a_death_on_its_own_topic_reaches_the_answer_and_nothing_else(self):
        client = FakeClient()
        with mock.patch.object(ingestion, "parse_sparkplug_payload") as parse:
            ingestion.on_message(client, None, self.message(TOPIC, state(False, WILL_TS + 1)))
        parse.assert_not_called()
        self.assertEqual(client.published(),
                         [("publish", TOPIC, {"online": True, "timestamp": WILL_TS}, 1, True)])

    def test_the_retained_flag_and_the_shutdown_reach_the_answer(self):
        client = FakeClient()
        ingestion.on_message(client, None, self.message(TOPIC, state(False), retain=True))
        with mock.patch.object(ingestion._shutdown_requested, "is_set", return_value=True):
            ingestion.on_message(client, None, self.message(TOPIC, state(False)))
        self.assertEqual(client.sent, [])

    def test_every_other_short_topic_is_still_dropped_unread(self):
        client = FakeClient()
        with mock.patch.object(ingestion, "parse_sparkplug_payload") as parse, \
                mock.patch.object(primary_host, "answer_state") as answered:
            for topic in ("spBv1.0/STATE/Another-Host", "spBv1.0/STATE", "spBv1.0/Aber/NBIRTH",
                          "uns/Aber/x"):
                ingestion.on_message(client, None, self.message(topic, state(False)))
        parse.assert_not_called()
        answered.assert_not_called()
        self.assertEqual(client.sent, [])


if __name__ == "__main__":
    unittest.main()
