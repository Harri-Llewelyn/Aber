# suite:
#   lanes: unit
#   why: The verdict CI states about ingestion against Eclipse's Sparkplug TCK, read from the TCK's
#     own summaries. An assertion that is not PASS must fail the run unless EXPECTED records it, and a
#     recorded one that now passes must fail it too, so the record moves with the fix. The console
#     prompts are answered from the stack's record in the TCK's order, the rebirth is asked for
#     through the API, and the release is unpacked only when both sums match. Runs without a broker.

"""
sparkplug_tck.py judges the TCK's summaries and drives its prompts as the README states.

    python test-harness/test_sparkplug_tck.py
"""
import hashlib
import io
import os
import sys
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity

# A summary as SPARKPLUG_TCK/RESULT carries it, measured with TCK 3.0.0 on 2026-11-30.
SUMMARY = """2026-11-30 14:41:10.123 Summary Test Results for Host SessionTermination
Monitor:topic-structure: PASS;
host-topic-phid-death-payload-timestamp-disconnect-clean: NOT EXECUTED;
operational-behavior-host-application-termination: PASS;
OVERALL: PASS but INCOMPLETE;
"""


class TestTheSummary(unittest.TestCase):

    def test_a_summary_reads_as_name_assertions_and_overall(self):
        name, results, overall = tck.parse_summary(SUMMARY)
        self.assertEqual(name, "Host SessionTermination")
        self.assertEqual(overall, "PASS but INCOMPLETE")
        self.assertEqual(results, {
            "Monitor:topic-structure": "PASS",
            "host-topic-phid-death-payload-timestamp-disconnect-clean": "NOT EXECUTED",
            "operational-behavior-host-application-termination": "PASS",
        })

    def test_a_failure_keeps_its_statement(self):
        text = ("payloads-state-subscribe: FAIL [tck-id-payloads-state-subscribe] After establishing an "
                "MQTT connection: the host MUST subscribe. (STATE topic filter is missing);\nOVERALL: FAIL;")
        _, results, _ = tck.parse_summary(text)
        self.assertTrue(results["payloads-state-subscribe"].startswith("FAIL [tck-id-payloads-state-subscribe]"))
        self.assertEqual(tck.verdict(results["payloads-state-subscribe"]), "FAIL")

    def test_a_test_the_tck_could_not_start_reports_only_an_overall(self):
        self.assertEqual(tck.parse_summary("OVERALL: NOT EXECUTED"), (None, {}, "NOT EXECUTED"))


class TestTheVerdict(unittest.TestCase):
    EXPECTED = {"T": {"a": (tck.NOT_EXECUTED, "one run exercises one of two"),
                      "b": (tck.FAIL, "a recorded finding")}}

    def judge(self, results):
        return tck.judge("T", results, self.EXPECTED)

    def test_what_was_recorded_is_as_recorded(self):
        problems, lines = self.judge({"a": "NOT EXECUTED", "b": "FAIL [tck-id-b] MUST", "c": "PASS"})
        self.assertEqual(problems, [])
        self.assertIn("T: 1 of 3 assertions pass", lines)
        self.assertIn("  not executed, as recorded: a -- one run exercises one of two", lines)

    def test_an_assertion_nothing_records_must_pass(self):
        for result in ("FAIL [tck-id-c] MUST", "NOT EXECUTED", "MAYBE [tck-id-c] SHOULD"):
            problems, _ = self.judge({"a": "NOT EXECUTED", "b": "FAIL x", "c": result})
            self.assertEqual(problems, [f"T: c: {result}"])

    def test_a_recorded_assertion_that_now_passes_fails_the_run(self):
        problems, _ = self.judge({"a": "NOT EXECUTED", "b": "PASS"})
        self.assertEqual(len(problems), 1)
        self.assertIn("b is recorded as FAIL (a recorded finding) and reported PASS", problems[0])
        self.assertIn("move EXPECTED with it", problems[0])

    def test_a_recorded_assertion_the_tck_did_not_report_fails_the_run(self):
        problems, _ = self.judge({"b": "FAIL x"})
        self.assertEqual(problems, ["T: a is recorded as NOT EXECUTED (one run exercises one of two) "
                                    "and was not reported"])

    def test_a_test_that_reported_nothing_fails_the_run(self):
        self.assertEqual(tck.judge("T", {}, {})[0], ["T: the TCK reported no assertion"])

    def test_every_recorded_assertion_is_a_fail_or_a_not_executed_with_its_reason(self):
        for test, recorded in tck.EXPECTED.items():
            self.assertIn(test, tck.TESTS)
            for assertion, (result, why) in recorded.items():
                self.assertIn(result, (tck.FAIL, tck.NOT_EXECUTED), assertion)
                self.assertTrue(why, assertion)
                self.assertFalse(assertion.startswith("tck-id-"), assertion)

    def test_every_recorded_failure_is_a_finding_the_readmes_name(self):
        failing = {(test, assertion) for test, recorded in tck.EXPECTED.items()
                   for assertion, (result, _) in recorded.items() if result == tck.FAIL}
        found = {(test, assertion) for test, names in tck.FINDINGS.items() for assertion in names}
        self.assertEqual(failing, found)

    def test_the_commands_ingestion_does_not_send_are_every_dcmd_assertion(self):
        recorded = set(tck.EXPECTED["SendCommandTest"])
        self.assertEqual(len(recorded), 11)
        self.assertTrue(all("dcmd" in assertion for assertion in recorded))
        self.assertFalse(any("ncmd" in assertion for assertion in recorded))


def archive(members, inner_members):
    """A release zip holding an extension zip, as {name: bytes}."""
    inner = io.BytesIO()
    with zipfile.ZipFile(inner, "w") as z:
        for name, data in inner_members.items():
            z.writestr(name, data)
    outer = io.BytesIO()
    with zipfile.ZipFile(outer, "w") as z:
        z.writestr(tck.EXTENSION_MEMBER, inner.getvalue())
        for name, data in members.items():
            z.writestr(name, data)
    return outer.getvalue(), inner.getvalue()


class TestTheRelease(unittest.TestCase):

    def pinned(self, outer, inner):
        return mock.patch.multiple(tck, TCK_SHA256=hashlib.sha256(outer).hexdigest(),
                                   EXTENSION_SHA256=hashlib.sha256(inner).hexdigest())

    def test_the_extension_unpacks_when_both_sums_match(self):
        outer, inner = archive({"SparkplugTCK/report.py": b""},
                               {"sparkplug-tck/hivemq-extension.xml": b"<x/>", "sparkplug-tck/a.jar": b"jar"})
        with tempfile.TemporaryDirectory() as into, self.pinned(outer, inner):
            folder = tck.unpack(outer, into)
            self.assertEqual(folder, Path(into).resolve() / "sparkplug-tck")
            self.assertEqual((folder / "a.jar").read_bytes(), b"jar")

    def test_a_release_whose_sum_differs_is_refused_before_anything_is_written(self):
        outer, inner = archive({}, {"sparkplug-tck/a.jar": b"jar"})
        with tempfile.TemporaryDirectory() as into:
            with mock.patch.object(tck, "EXTENSION_SHA256", hashlib.sha256(inner).hexdigest()), \
                    self.assertRaisesRegex(ValueError, "not TCK_SHA256"):
                tck.unpack(outer, into)
            with mock.patch.object(tck, "TCK_SHA256", hashlib.sha256(outer).hexdigest()), \
                    self.assertRaisesRegex(ValueError, "not EXTENSION_SHA256"):
                tck.unpack(outer, into)
            self.assertEqual(os.listdir(into), [])

    def test_a_member_that_would_land_outside_the_folder_stops_the_unpack(self):
        outer, inner = archive({}, {"../escaped.jar": b"jar"})
        with tempfile.TemporaryDirectory() as into, self.pinned(outer, inner), \
                self.assertRaisesRegex(ValueError, "outside"):
            tck.unpack(outer, into)


class FakeStack:
    """The stack's record of the driver's gateway and device, as the prompts' evidence reads it."""
    GATEWAY_UUID = tck.Stack.GATEWAY_UUID
    DEVICE_UUID = tck.Stack.DEVICE_UUID

    def __init__(self, device="OFFLINE", gateway="OFFLINE", heartbeat=None, offline=True):
        self.device_status = device
        self.gateway_status = gateway
        self.heartbeat = heartbeat
        self.offline = offline
        self.rebirths = 0

    def devices(self):
        return [{"id": self.DEVICE_UUID, "status": self.device_status}]

    def gateway(self):
        return {"status": self.gateway_status, "last_heartbeat": self.heartbeat}

    def went_offline(self, uuid, since):
        return self.offline

    def request_rebirth(self):
        self.rebirths += 1


def iso(at):
    return time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(at))


class TestTheEvidence(unittest.TestCase):

    def answer(self, stack, subject, prompted_at=None):
        now = time.time()
        return tck.evidence(stack, subject, now - 10, prompted_at or now, timeout=0)[0]

    def test_a_device_passes_only_offline_with_its_change_recorded_during_the_test(self):
        self.assertTrue(self.answer(FakeStack(), "device"))
        self.assertFalse(self.answer(FakeStack(device="ONLINE"), "device"))
        self.assertFalse(self.answer(FakeStack(offline=False), "device"))

    def test_a_gateway_passes_only_offline_at_the_hosts_time_of_the_death(self):
        now = time.time()
        self.assertTrue(self.answer(FakeStack(heartbeat=iso(now)), "gateway", now))
        self.assertFalse(self.answer(FakeStack(heartbeat=iso(now - 60)), "gateway", now))
        self.assertFalse(self.answer(FakeStack(gateway="ONLINE", heartbeat=iso(now)), "gateway", now))
        self.assertFalse(self.answer(FakeStack(heartbeat=None), "gateway", now))

    def test_the_devices_pass_only_when_every_one_reads_offline(self):
        self.assertTrue(self.answer(FakeStack(), "devices"))
        self.assertFalse(self.answer(FakeStack(device="ONLINE"), "devices"))


class FakeBroker:
    """The TCK's side of the topics: what each NEW_TEST, reply and END_TEST brings back."""

    def __init__(self, script):
        self.host_id = "AberTCK"
        self.state_topic = "spBv1.0/STATE/AberTCK"
        self.inbox = tck.Inbox()
        self.script = script
        self.sent = []

    def publish(self, topic, text):
        self.sent.append((topic, text))
        for topic_out, payload in self.script.pop((topic, text.split(" ")[0]), []):
            self.inbox.add(topic_out, payload)


class FakeIngestion:
    def __init__(self, broker):
        self.broker = broker
        self.process = None

    def start(self):
        self.process = object()
        self.broker.inbox.add(self.broker.state_topic, b'{"online":true,"timestamp":1}')

    def stop(self):
        self.process = None

    def tail(self, n=40):
        return []


PROMPT = tck.CONSOLE_PROMPT
RESULT_TEXT = b"Summary Test Results for X\nOVERALL: PASS;"


class TestThePrompts(unittest.TestCase):

    def run_test(self, test, script, stack):
        broker = FakeBroker(script)
        run = tck.Run(broker, FakeIngestion(broker), stack, {"group": "G", "edge": "E", "device": "D"})
        with mock.patch.object(tck, "wait_until", lambda check, timeout, step=0.5: check()):
            text = getattr(run, test)()
        return broker.sent, text, run.notes

    def test_each_death_prompt_is_answered_from_the_record_in_the_tcks_order(self):
        prompts = [(PROMPT, f"Immediately after receiving an {death} ... {words} ...".encode())
                   for death, words, _ in (
                       ("DDEATH", "Sparkplug Device associated with the Edge Node as offline", None),
                       ("DDEATH", "Sparkplug Device DBIRTH messages as STALE", None),
                       ("NDEATH", "mark the Edge Node as offline", None),
                       ("NDEATH", "previous NBIRTH as STALE", None),
                       ("NDEATH", "Sparkplug Devices associated with the Edge Node as offline", None),
                       ("NDEATH", "Sparkplug Devices associated with the Edge Node as offline", None))]
        script = {(tck.TEST_CONTROL, "NEW_TEST"): prompts + [(tck.RESULT, RESULT_TEXT)]}
        stack = FakeStack(heartbeat=iso(time.time()))
        sent, text, _ = self.run_test("EdgeSessionTerminationTest", script, stack)
        self.assertEqual(sent[0], (tck.TEST_CONTROL, "NEW_TEST host EdgeSessionTerminationTest AberTCK G E D"))
        self.assertEqual([t for topic, t in sent if topic == tck.CONSOLE_REPLY], ["PASS"] * 6)
        self.assertIn("OVERALL: PASS", text)

    def test_a_device_still_online_is_answered_fail(self):
        script = {(tck.TEST_CONTROL, "NEW_TEST"): [
            (PROMPT, b"Immediately after receiving an DDEATH ... Sparkplug Device associated with the Edge "
                     b"Node as offline ..."),
            (tck.RESULT, RESULT_TEXT)]}
        sent, _, notes = self.run_test("EdgeSessionTerminationTest", script, FakeStack(device="ONLINE"))
        self.assertEqual([t for topic, t in sent if topic == tck.CONSOLE_REPLY], ["FAIL"])
        self.assertTrue(any(note.startswith("FAIL:") for note in notes))

    def test_the_rebirth_is_asked_for_through_the_api_and_the_metric_commands_end_the_test(self):
        script = {
            (tck.TEST_CONTROL, "NEW_TEST"): [(PROMPT, b"Send an edge rebirth to edge node E")],
            (tck.TEST_CONTROL, "END_TEST"): [(tck.RESULT, RESULT_TEXT)],
        }
        stack = FakeStack()
        original = stack.request_rebirth

        def rebirth():
            original()
            broker.inbox.add(PROMPT, b"Send an edge command to edge node E to update a metric value")
        stack.request_rebirth = rebirth
        broker = FakeBroker(script)
        run = tck.Run(broker, FakeIngestion(broker), stack, {"group": "G", "edge": "E", "device": "D"})
        text = run.SendCommandTest()
        self.assertEqual(stack.rebirths, 1)
        self.assertEqual(broker.sent[-1], (tck.TEST_CONTROL, "END_TEST"))
        self.assertIn("OVERALL", text)
        self.assertNotIn(tck.CONSOLE_REPLY, [topic for topic, _ in broker.sent])


class TestTheBrokersExecutors(unittest.TestCase):
    """HiveMQ's extension task executor for a client id, and the driver's id chosen to avoid the edge node's."""

    def test_xxh64_is_the_reference_function(self):
        self.assertEqual(tck.xxh64(b""), 0xEF46DB3751D8E999)
        self.assertEqual(tck.xxh64(b"abc"), 0x44BC2CF5AD770999)
        self.assertEqual(tck.xxh64(b"Nobody inspects the spammish repetition"), 0xFBCEA83C8A378BF1)

    def test_the_executors_measured_are_the_ones_it_gives(self):
        # CI's broker, four executors: the old driver id and CI's edge node both on executor 1, the one
        # a thread dump of the deadlock showed. A laptop's sixteen: 9 and 13, which never deadlocked.
        edge = tck.EDGE_CLIENT_ID.format(group="Aber", edge="gwy5f0000000000400080000")
        self.assertEqual((tck.hivemq_executor("aber-tck-driver", 4), tck.hivemq_executor(edge, 4)), (1, 1))
        self.assertEqual(tck.hivemq_executor("aber-tck-driver", 16), 9)
        self.assertEqual(tck.hivemq_executor(tck.EDGE_CLIENT_ID.format(**tck.DEFAULT_IDS), 16), 13)

    def test_the_driver_never_shares_the_edge_nodes_executor(self):
        for ids in (tck.DEFAULT_IDS, {"group": "Aber", "edge": "gwy5f0000000000400080000"},
                    {"group": "Site-B", "edge": "gwy123"}):
            edge = tck.EDGE_CLIENT_ID.format(**ids)
            driver = tck.driver_client_id(edge)
            self.assertTrue(driver.startswith("aber-tck-driver-"))
            for count in range(2, 65):
                self.assertNotEqual(tck.hivemq_executor(driver, count), tck.hivemq_executor(edge, count),
                                    (driver, edge, count))


class TestTheRunStopsEarly(unittest.TestCase):

    def run_tests(self, script, tests, budget=None):
        broker = FakeBroker(script)
        run = tck.Run(broker, FakeIngestion(broker), FakeStack(), {"group": "G", "edge": "E", "device": "D"})
        run.END_WAIT_S = 0
        wait = tck.Run.result
        with mock.patch.object(tck.Run, "result", lambda self, timeout: wait(self, 0)):
            return tck.run_tests(run, tests, budget)[0], broker

    def test_a_tck_that_answers_nothing_more_stops_the_run(self):
        problems, broker = self.run_tests({}, ["MultipleBrokerTest", "SessionEstablishmentTest"])
        self.assertIn("MultipleBrokerTest: the TCK sent no result, even after END_TEST; "
                      "not run after it: SessionEstablishmentTest", problems)
        self.assertEqual([t for _, t in broker.sent if t.startswith("NEW_TEST")],
                         ["NEW_TEST host MultipleBrokerTest AberTCK tcp://127.0.0.1:1"])

    def test_no_test_starts_once_the_budget_is_spent(self):
        problems, broker = self.run_tests({}, ["SessionEstablishmentTest", "MultipleBrokerTest"], budget=-1)
        self.assertEqual(problems, ["not run, the run's -1 s spent: SessionEstablishmentTest, MultipleBrokerTest"])
        self.assertEqual(broker.sent, [])


class TestTheBrokerSession(unittest.TestCase):

    def test_it_disconnects_before_it_stops_the_loop(self):
        broker = tck.Broker.__new__(tck.Broker)
        broker.client = mock.MagicMock()
        broker.close()
        self.assertEqual([c[0] for c in broker.client.method_calls], ["disconnect", "loop_stop"])


class TestTheCommandLine(unittest.TestCase):

    def test_the_tests_that_read_the_stack_refuse_to_run_without_it(self):
        with mock.patch("builtins.print") as said:
            code = tck.main(["run", "--broker", "b:1", "--host-id", "H", "--", "python", "x.py"])
        self.assertEqual(code, 2)
        self.assertIn("EdgeSessionTerminationTest, SendCommandTest need --api", said.call_args[0][0])

    def test_the_instance_command_is_required(self):
        with mock.patch("builtins.print"):
            self.assertEqual(tck.main(["run", "--broker", "b:1", "--host-id", "H",
                                       "--tests", "SessionEstablishmentTest"]), 2)


if __name__ == "__main__":
    unittest.main()
