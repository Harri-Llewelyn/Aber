# suite:
#   lanes: unit
#   why: The broker CI's TCK step judges must be the one Aber ships: the repository's mosquitto.conf
#     unchanged but for one appended listener that admits anonymous clients, its roles with a group for
#     them confined to single-level topics, on the image the chart pins. The verdict is read from the
#     TCK's own summary: every one of the four assertions reported and PASS, a shipped listener that
#     admits an anonymous client a failure. Runs without a broker.

"""
sparkplug_tck_broker.py builds the broker it judges, and reads the TCK's verdict, as its docstring states.

    python test-harness/test_sparkplug_tck_broker.py
"""
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity
import sparkplug_tck_broker as profile  # noqa: E402

# A summary as SPARKPLUG_TCK/RESULT carries it, measured with TCK 3.0.0 against eclipse-mosquitto
# 2.1.2-alpine on 2026-12-02.
SUMMARY = """2026-12-02 16:03:12.975 Summary Test Results for Broker Sparkplug Compliant
conformance-mqtt-qos0: PASS;
conformance-mqtt-qos1: PASS;
conformance-mqtt-retained: PASS;
conformance-mqtt-will-messages: PASS;
OVERALL: PASS;
"""
# The same broker without the TCK's group: the shipped plugin's defaultACLAccess denies its clients.
DENIED = """2026-12-02 16:05:55.311 Summary Test Results for Broker Sparkplug Compliant
conformance-mqtt-qos0: FAIL [tck-id-conformance-mqtt-qos0] A Sparkplug conformant MQTT Server MUST support publish and subscribe on QoS 0 (org.eclipse.sparkplug.tck.test.broker.CompliantBrokerTest.checkCompliance(CompliantBrokerTest.java:119));
conformance-mqtt-qos1: PASS;
conformance-mqtt-retained: PASS;
conformance-mqtt-will-messages: PASS;
OVERALL: FAIL;
"""


def settings(text):
    """mosquitto.conf's settings, one tuple of words per line, comments and blank lines left out."""
    return [tuple(line.split()) for line in text.splitlines() if line.strip() and not line.lstrip().startswith("#")]


class TestTheBrokerItJudges(unittest.TestCase):

    def setUp(self):
        self.shipped = profile.CONF.read_text(encoding="utf-8")
        self.conf = profile.broker_conf(self.shipped)

    def test_the_shipped_conf_is_kept_byte_for_byte(self):
        self.assertTrue(self.conf.startswith(self.shipped))

    def test_one_listener_is_appended_and_only_it_admits_an_anonymous_client(self):
        added = settings(self.conf)[len(settings(self.shipped)):]
        self.assertEqual(added, [("listener", str(profile.TCK_LISTENER), "0.0.0.0"),
                                 ("listener_allow_anonymous", "true")])
        self.assertIn(("allow_anonymous", "false"), settings(self.conf))
        self.assertNotIn(("allow_anonymous", "true"), settings(self.conf))
        self.assertFalse(any(words[0] == "per_listener_settings" for words in settings(self.conf)))

    def test_the_tck_listener_is_none_of_the_shipped_ones(self):
        shipped = {words[1] for words in settings(self.shipped) if words[0] == "listener"}
        self.assertNotIn(str(profile.TCK_LISTENER), shipped | {"8883"})

    def test_the_document_carries_the_repositorys_roles_and_default_access(self):
        policy = json.loads(profile.ROLES.read_text(encoding="utf-8"))
        document = profile.dynsec_document(policy)
        self.assertEqual(document["defaultACLAccess"], policy["defaultACLAccess"])
        self.assertEqual([r["rolename"] for r in document["roles"]],
                         [r["rolename"] for r in policy["roles"]] + [profile.TCK_GROUP])
        for role, source in zip(document["roles"], policy["roles"]):
            self.assertEqual(role["acls"], [{k: v for k, v in acl.items() if k != "why"} for acl in source["acls"]])
        self.assertEqual(document["clients"], [])

    def test_the_tcks_group_is_the_anonymous_one_and_reaches_single_level_topics_alone(self):
        document = profile.dynsec_document(json.loads(profile.ROLES.read_text(encoding="utf-8")))
        self.assertEqual(document["anonymousGroup"], profile.TCK_GROUP)
        group = next(g for g in document["groups"] if g["groupname"] == profile.TCK_GROUP)
        self.assertEqual(group["roles"], [{"rolename": profile.TCK_GROUP}])
        role = next(r for r in document["roles"] if r["rolename"] == profile.TCK_GROUP)
        self.assertEqual({acl["topic"] for acl in role["acls"]}, {"+"})
        self.assertEqual(sorted(acl["acltype"] for acl in role["acls"]),
                         ["publishClientReceive", "publishClientSend", "subscribePattern"])

    def test_no_role_the_repository_holds_is_the_tcks(self):
        policy = json.loads(profile.ROLES.read_text(encoding="utf-8"))
        self.assertNotIn(profile.TCK_GROUP, [r["rolename"] for r in policy["roles"]])

    def test_the_image_is_the_one_the_chart_pins(self):
        values = profile.VALUES.read_text(encoding="utf-8")
        image = profile.mosquitto_image(values)
        self.assertTrue(re.fullmatch(r"eclipse-mosquitto:[\w.-]+", image), image)
        self.assertIn(f'tag: "{image.split(":", 1)[1]}"', values)
        with self.assertRaises(ValueError):
            profile.mosquitto_image("mosquitto:\n  image:\n    repository: other\n")

    def test_prepare_writes_both_files_with_unix_line_ends(self):
        with tempfile.TemporaryDirectory() as into:
            image = profile.prepare(into)
            conf = (Path(into) / "mosquitto.conf").read_bytes()
            document = json.loads((Path(into) / "dynamic-security.json").read_text(encoding="utf-8"))
        self.assertTrue(image.startswith("eclipse-mosquitto:"))
        self.assertNotIn(b"\r\n", conf)
        self.assertEqual(document["anonymousGroup"], profile.TCK_GROUP)


class TestTheListeners(unittest.TestCase):

    def check(self, shipped, anonymous):
        answers = {("s", 1): shipped, ("a", 2): anonymous}
        return profile.listeners(("s", 1), ("a", 2), probe=lambda host, port: answers[(host, port)])

    def test_a_refusing_shipped_listener_and_an_admitting_tck_one_are_right(self):
        self.assertEqual(self.check(5, 0), [])

    def test_a_shipped_listener_that_admits_an_anonymous_client_fails_the_run(self):
        self.assertEqual(self.check(0, 0), ["the shipped listener s:1 admits an anonymous client, "
                                            "so the run would not judge the broker Aber ships"])

    def test_a_listener_that_does_not_answer_or_a_tck_one_that_refuses_fails_it(self):
        self.assertEqual(self.check(None, 5), ["the shipped listener s:1 did not answer",
                                               "the TCK's listener a:2 refused an anonymous client (CONNACK 5)"])
        self.assertEqual(self.check(5, None), ["the TCK's listener a:2 did not answer"])


class TestTheVerdict(unittest.TestCase):

    def test_the_measured_summary_passes(self):
        _, results, _ = tck.parse_summary(SUMMARY)
        problems, lines = profile.judge("CompliantBrokerTest", results)
        self.assertEqual(problems, [])
        self.assertEqual(lines, ["CompliantBrokerTest: 4 of 4 assertions pass"])

    def test_every_assertion_must_pass(self):
        _, results, _ = tck.parse_summary(DENIED)
        problems, _ = profile.judge("CompliantBrokerTest", results)
        self.assertEqual(len(problems), 1)
        self.assertTrue(problems[0].startswith("CompliantBrokerTest: conformance-mqtt-qos0: FAIL [tck-id-"))
        for result in ("NOT EXECUTED", "MAYBE [x] SHOULD"):
            problems, _ = profile.judge("CompliantBrokerTest", {**dict.fromkeys(profile.ASSERTIONS, "PASS"),
                                                                "conformance-mqtt-retained": result})
            self.assertEqual(problems, [f"CompliantBrokerTest: conformance-mqtt-retained: {result}"])

    def test_an_assertion_the_tck_did_not_report_fails_the_run(self):
        results = dict.fromkeys(profile.ASSERTIONS[:3], "PASS")
        problems, _ = profile.judge("CompliantBrokerTest", results)
        self.assertEqual(problems, ["CompliantBrokerTest: conformance-mqtt-will-messages was not reported"])

    def test_a_test_that_reported_nothing_fails_the_run(self):
        self.assertEqual(profile.judge("CompliantBrokerTest", {})[0], ["CompliantBrokerTest: the TCK reported no assertion"])

    def test_the_assertions_are_the_four_tck_ids_without_their_prefix(self):
        self.assertEqual(len(profile.ASSERTIONS), 4)
        self.assertTrue(all(a.startswith("conformance-mqtt-") for a in profile.ASSERTIONS))
        self.assertEqual(profile.EXPECTED, {"CompliantBrokerTest": {}})


class ScriptedBroker:
    """The TCK's side of the topics: what NEW_TEST and END_TEST bring back."""

    def __init__(self, on_new_test=(), on_end_test=()):
        self.inbox = tck.Inbox()
        self.sent = []
        self.replies = {"NEW_TEST": list(on_new_test), "END_TEST": list(on_end_test)}

    def publish(self, topic, text):
        self.sent.append((topic, text))
        for topic_out, payload in self.replies[text.split(" ")[0]]:
            self.inbox.add(topic_out, payload)


class TestTheRun(unittest.TestCase):

    def test_it_names_the_broker_profile_and_the_target(self):
        broker = ScriptedBroker(on_new_test=[(tck.RESULT, SUMMARY.encode())])
        with mock.patch("builtins.print"):
            problems, lines = profile.compliant(broker, ("sparkplug-tck-mosquitto", 1885), wait=1, end_wait=1)
        self.assertEqual(broker.sent, [(tck.TEST_CONTROL, "NEW_TEST broker CompliantBrokerTest sparkplug-tck-mosquitto 1885")])
        self.assertEqual(problems, [])
        self.assertEqual(lines, ["CompliantBrokerTest: 4 of 4 assertions pass"])

    def test_a_test_that_does_not_end_is_ended_and_judged(self):
        broker = ScriptedBroker(on_end_test=[(tck.RESULT, DENIED.encode())])
        with mock.patch("builtins.print"):
            problems, _ = profile.compliant(broker, ("h", 1), wait=0.1, end_wait=1)
        self.assertEqual(broker.sent[-1], (tck.TEST_CONTROL, "END_TEST"))
        self.assertEqual(len(problems), 1)

    def test_a_tck_that_never_answers_fails_with_its_log(self):
        broker = ScriptedBroker(on_new_test=[(tck.LOG, b"Not enough parameters")])
        with mock.patch("builtins.print"):
            problems, _ = profile.compliant(broker, ("h", 1), wait=0.1, end_wait=0.1)
        self.assertEqual(problems, ["CompliantBrokerTest: the TCK sent no result, even after END_TEST",
                                    "CompliantBrokerTest: TCK log: Not enough parameters"])

    def test_the_aware_test_is_recorded_as_not_applicable_with_its_reason(self):
        self.assertEqual(list(profile.NOT_APPLICABLE), ["AwareBrokerTest"])
        self.assertIn("$sparkplug/certificates/", profile.NOT_APPLICABLE["AwareBrokerTest"])
        self.assertIn("optional", profile.NOT_APPLICABLE["AwareBrokerTest"])

    def test_a_shipped_listener_that_admits_stops_the_run_before_the_tck(self):
        with mock.patch.object(profile, "connack", side_effect=[0, 0]), \
                mock.patch.object(tck, "Broker") as session, mock.patch("builtins.print"):
            code = profile.main(["run", "--tck", "127.0.0.1:1", "--target", "m:1885",
                                 "--shipped", "127.0.0.1:2", "--anonymous", "127.0.0.1:3"])
        self.assertEqual(code, 1)
        session.assert_not_called()


if __name__ == "__main__":
    unittest.main()
