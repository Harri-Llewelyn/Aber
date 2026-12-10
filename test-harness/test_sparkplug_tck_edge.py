# suite:
#   lanes: unit
#   why: The Edge Node profile must judge the appliance's flows as an appliance runs them: every
#     placeholder bootstrap.mjs fills filled, every node but the broker connection's left as rendered,
#     store and forward's primary host taken from gateway.env as on an appliance. The driver acts
#     through the flow's own injects and reads the session it relies on, and its verdict holds what
#     was measured, each finding recorded with its reason. Runs without a broker or Node-RED.

"""
sparkplug_tck_edge.py renders the appliance's flows, drives Node-RED and reads the TCK's verdict, as
its docstring states.

    python test-harness/test_sparkplug_tck_edge.py
"""
import hashlib
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity
import sparkplug_tck_edge as edge  # noqa: E402

IDS = dict(edge.DEFAULT_IDS, device="press-01")

# Summaries as SPARKPLUG_TCK/RESULT carries them, measured with TCK 3.0.0 on HiveMQ CE 2026.5 against
# the appliance's flows in nodered/node-red:5.0.9: ReceiveCommand on 2026-12-08, Multiple Broker on
# 2026-12-10, shortened to the statements the driver records and two that pass.
RECEIVE_COMMAND = """2026-12-08 13:06:44.286 Summary Test Results for Edge ReceiveCommand
Monitor:case-sensitivity-sparkplug-ids: PASS;
Monitor:message-flow-edge-node-birth-publish-will-message-payload-bdSeq: PASS;
Monitor:topics-nbirth-bdseq-increment: PASS;
operational-behavior-data-commands-rebirth-action-1: PASS;
operational-behavior-data-commands-rebirth-action-2: PASS;
operational-behavior-data-commands-rebirth-action-3: PASS;
payloads-ndeath-will-message: PASS;
OVERALL: PASS;
"""
MULTIPLE_BROKER = """2026-12-10 07:55:15.489 Summary Test Results for Edge Multiple Broker
Monitor:topic-structure-namespace-duplicate-device-id-across-edge-node: PASS;
operational-behavior-primary-application-state-with-multiple-servers-state-subs: PASS;
operational-behavior-primary-application-state-with-multiple-servers-single-server: NOT EXECUTED;
operational-behavior-primary-application-state-with-multiple-servers-walk: NOT EXECUTED;
operational-behavior-edge-node-birth-sequence-wait: PASS;
Monitor:payloads-state-will-message-payload: PASS;
OVERALL: PASS but INCOMPLETE;
"""
WALK = "operational-behavior-primary-application-state-with-multiple-servers-walk"
# The same test as CI reported it on 2026-12-09 (run 48317805482): the node's NDEATH, in answer to the
# TCK taking its host offline as the test ended, reached the TCK before the test had closed.
MULTIPLE_BROKER_RACED = MULTIPLE_BROKER.replace(
    f"{WALK}: NOT EXECUTED;",
    f"{WALK}: FAIL [tck-id-{WALK}] If the Primary Host Application is offline as denoted via the STATE MQTT "
    "Message, the Edge Node MUST terminate its session with this MQTT Server and move to the next available "
    "MQTT Server that is available. (org.eclipse.sparkplug.tck.test.edge.MultipleBrokerTest.publish("
    "MultipleBrokerTest.java:427));")


def template():
    return edge.TEMPLATE.read_text(encoding="utf-8")


def bootstrap():
    return edge.BOOTSTRAP.read_text(encoding="utf-8")


def node(flows, node_id):
    return next(n for n in flows if n.get("id") == node_id)


class TestTheFlowsItRenders(unittest.TestCase):

    def setUp(self):
        self.flows = json.loads(edge.render_flows(template(), bootstrap(), "tck-broker", "1883", IDS))

    def test_every_placeholder_bootstrap_fills_is_filled_and_none_is_left(self):
        names = edge.placeholders(bootstrap())
        self.assertIn("__MQTT_HOST__", names)
        self.assertIn("__SPARKPLUG_ID__", names)
        self.assertEqual(sorted(names), sorted(edge.values("h", "1", IDS)))
        self.assertNotRegex(json.dumps(self.flows), r"__[A-Z0-9_]+__")

    def test_every_node_but_the_broker_connection_is_the_template_as_bootstrap_fills_it(self):
        filled = template()
        for name, value in edge.values("tck-broker", "1883", IDS).items():
            filled = filled.replace(name, value)
        expected = json.loads(filled)
        self.assertEqual([n["id"] for n in self.flows], [n["id"] for n in expected])
        for got, want in zip(self.flows, expected):
            if got["id"] == edge.BROKER_NODE:
                differs = {key for key in set(got) | set(want) if got.get(key) != want.get(key)}
                self.assertEqual(differs, {"usetls", "tls"})
            else:
                self.assertEqual(got, want, got["id"])

    def test_the_broker_node_connects_to_the_tcks_broker_without_tls(self):
        broker = node(self.flows, edge.BROKER_NODE)
        self.assertEqual((broker["broker"], broker["port"], broker["usetls"], broker["tls"]),
                         ("tck-broker", "1883", False, ""))
        self.assertEqual(broker["clientid"], IDS["edge"])

    def test_a_placeholder_bootstrap_fills_that_render_does_not_know_stops_it(self):
        with self.assertRaisesRegex(ValueError, "__NEW_ONE__"):
            edge.render_flows(template(), bootstrap() + "\n.replaceAll('__NEW_ONE__', x)", "h", "1", IDS)

    def test_a_placeholder_left_in_the_template_stops_it(self):
        with self.assertRaisesRegex(ValueError, "__STRAY__"):
            edge.render_flows(template().replace("Aber broker CA", "__STRAY__"), bootstrap(), "h", "1", IDS)

    def test_the_nodes_the_driver_acts_through_are_the_ones_it_names(self):
        flows = json.loads(template())
        self.assertEqual(node(flows, edge.TAB)["type"], "tab")
        reading = node(flows, edge.READING)
        self.assertEqual(reading["type"], "inject")
        self.assertEqual(reading["wires"], [[edge.DEVICE_FUNCTION]])
        heartbeat = node(flows, edge.HEARTBEAT)
        self.assertEqual((heartbeat["type"], heartbeat["payload"]), ("inject", "NDATA"))
        self.assertEqual(edge.device_id(flows), "press-01")

    def test_store_and_forward_takes_its_primary_host_and_keeps_the_session_the_driver_reads(self):
        func = node(json.loads(template()), "aber-sf")["func"]
        self.assertIn("env.get('GATEWAY_PRIMARY_HOST_ID')", func)
        self.assertIn("sf.conn = 'connected'", func)
        self.assertIn("flow.set('sf', sf)", func)


class TestTheUserDirectory(unittest.TestCase):

    def test_it_holds_the_flows_their_record_the_environment_and_the_settings(self):
        with tempfile.TemporaryDirectory() as into:
            written = edge.render(into, "tck-broker", "1883", "AberTCK", IDS)
            root = Path(into)
            self.assertEqual([p.relative_to(root).as_posix() for p in written],
                             ["flows.json", "settings.js", "gateway.env", "gitops/deployed.json"])
            flows = (root / "flows.json").read_bytes()
            deployed = json.loads((root / "gitops" / "deployed.json").read_text(encoding="utf-8"))
            self.assertEqual(deployed["flow_sha256"], hashlib.sha256(flows).hexdigest())
            env = (root / "gateway.env").read_text(encoding="utf-8")
            self.assertIn("export GATEWAY_PRIMARY_HOST_ID='AberTCK'\n", env)
            self.assertIn(f"export GATEWAY_SPARKPLUG_ID='{IDS['edge']}'\n", env)
            settings = (root / "settings.js").read_text(encoding="utf-8")
            self.assertIn("runtimeState: { enabled: true", settings)
            self.assertNotIn("adminAuth", settings)

    def test_its_broker_node_retries_as_an_appliances_does(self):
        bootstrap = edge.BOOTSTRAP.read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as into:
            edge.render(into, "tck-broker", "1883", "AberTCK", IDS)
            settings = (Path(into) / "settings.js").read_text(encoding="utf-8")
        self.assertIn(f"    mqttReconnectTime: {edge.reconnect_time(bootstrap)},\n", settings)
        self.assertNotIn("__", settings)

    def test_a_bootstrap_without_mqtt_reconnect_time_stops_it(self):
        with self.assertRaisesRegex(ValueError, "mqttReconnectTime"):
            edge.reconnect_time("module.exports = { flowFile: 'flows.json' };")

    def test_the_compose_service_sources_the_same_environment_file(self):
        compose = (edge.APPLIANCE / "docker-compose.yml").read_text(encoding="utf-8")
        self.assertIn(". /data/gateway.env", compose)


class FakeEditor:
    """The editor's admin API, as far as the driver calls it."""

    def __init__(self, sf=None, state="start"):
        self.sf = sf or {}
        self.state = state
        self.calls = []

    def request(self, method, path, payload=None):
        self.calls.append((method, path, payload))
        if path == "/flows/state" and method == "POST":
            return {"state": payload["state"]}
        if path == "/flows/state":
            return {"state": self.state}
        if path.startswith("/context/flow/"):
            return {"memory": {"sf": {"msg": json.dumps(self.sf), "format": "Object"}}}
        return "OK"


class TestTheEditor(unittest.TestCase):

    def test_it_reads_store_and_forwards_session_from_the_tabs_flow_context(self):
        fake = FakeEditor({"conn": "connected", "birthed": True})
        session = edge.Editor("http://nr:1880", request=fake.request).session()
        self.assertEqual(session["conn"], "connected")
        self.assertEqual(fake.calls[-1][1], f"/context/flow/{edge.TAB}")

    def test_a_session_not_yet_written_reads_as_none(self):
        self.assertEqual(edge.Editor("http://nr", request=lambda *_a, **_k: {}).session(), {})

    def test_the_flows_are_stopped_and_started_as_a_whole(self):
        fake = FakeEditor()
        editor = edge.Editor("http://nr", request=fake.request)
        self.assertEqual(editor.state("stop"), "stop")
        self.assertEqual(fake.calls[-1], ("POST", "/flows/state", {"state": "stop"}))

    def test_a_runtime_that_did_not_change_state_stops_the_test(self):
        editor = edge.Editor("http://nr", request=lambda *_a, **_k: {"state": "start"})
        with self.assertRaises(edge.EditorError):
            editor.state("stop")


class FakeClient:
    def subscribe(self, *_a, **_k):
        pass


class FakeBroker:
    def __init__(self):
        self.host_id = "AberTCK"
        self.state_topic = f"spBv1.0/STATE/{self.host_id}"
        self.inbox = tck.Inbox()
        self.client = FakeClient()
        self.published = []

    def publish(self, topic, text):
        self.published.append((topic, text))


class TestTheRun(unittest.TestCase):

    def setUp(self):
        self.broker = FakeBroker()
        self.fake = FakeEditor({"conn": "connected"})
        self.run = edge.EdgeRun(self.broker, edge.Editor("http://nr", request=self.fake.request), IDS)
        self.run.WAIT_S = 1
        self.run.DEVICE_WAIT_S = 0.1

    def injects(self):
        return [path for _m, path, _p in self.fake.calls if path.startswith("/inject/")]

    def test_a_test_starts_with_new_test_edge_and_its_parameters(self):
        self.run.new_test("SendDataTest", *self.run.params())
        self.assertEqual(self.broker.published[-1],
                         (tck.TEST_CONTROL, "NEW_TEST edge SendDataTest AberTCK AberTCK TckAppliance press-01"))

    def test_a_device_birthed_with_the_node_is_not_sent_a_reading(self):
        self.broker.inbox.add("spBv1.0/AberTCK/NBIRTH/TckAppliance", b"")
        self.broker.inbox.add("spBv1.0/AberTCK/DBIRTH/TckAppliance/press-01", b"")
        self.run.births(0)
        self.assertEqual(self.injects(), [])

    def test_a_device_not_yet_read_is_sent_its_first_reading(self):
        def request(method, path, payload=None):
            if path == f"/inject/{edge.READING}":
                self.broker.inbox.add("spBv1.0/AberTCK/DBIRTH/TckAppliance/press-01", b"")
            return self.fake.request(method, path, payload)
        self.run.editor = edge.Editor("http://nr", request=request)
        self.broker.inbox.add("spBv1.0/AberTCK/NBIRTH/TckAppliance", b"")
        self.run.births(0)
        self.assertEqual(self.injects(), [f"/inject/{edge.READING}"])

    def test_no_nbirth_fails_the_test_with_the_session_it_was_in(self):
        with self.assertRaisesRegex(RuntimeError, "NBIRTH.*'conn': 'connected'"):
            self.run.births(0)

    def test_a_test_does_not_start_while_the_tcks_host_is_still_online(self):
        self.broker.inbox.add(self.broker.state_topic, b'{"online":true,"timestamp":1}', True)
        with self.assertRaisesRegex(RuntimeError, "online before the test starts"):
            self.run.begin("SendDataTest", *self.run.params())
        self.assertEqual(self.broker.published, [])

    def test_multiple_broker_starts_the_node_once_the_tcks_host_is_online(self):
        self.fake.sf = {}
        started = []

        def publish(topic, text):
            self.broker.published.append((topic, text))
            if text.startswith("NEW_TEST"):
                self.broker.inbox.add(self.broker.state_topic, b'{"online":true,"timestamp":2}', True)

        def request(method, path, payload=None):
            if payload == {"state": "start"}:
                started.append(self.broker.inbox.mark())
            return self.fake.request(method, path, payload)
        self.broker.publish = publish
        self.run.editor = edge.Editor("http://nr", request=request)
        self.run.begin("MultipleBrokerTest", *self.run.params(), edge.NO_SECOND_BROKER, after_host_online=True)
        online = self.broker.inbox.wait(lambda t, _p, _r: t == self.broker.state_topic, 0, 0)[0]
        self.assertEqual(len(started), 1)
        self.assertGreater(started[0], online)

    def test_a_host_that_never_comes_online_starts_no_node(self):
        self.fake.sf = {}
        with self.assertRaisesRegex(RuntimeError, "did not come online"):
            self.run.begin("MultipleBrokerTest", *self.run.params(), edge.NO_SECOND_BROKER, after_host_online=True)
        self.assertNotIn(("POST", "/flows/state", {"state": "start"}), self.fake.calls)

    def test_a_host_that_went_offline_lets_it_start(self):
        self.broker.inbox.add(self.broker.state_topic, b'{"online":true,"timestamp":1}')
        self.broker.inbox.add(self.broker.state_topic, b'{"online":false,"timestamp":1}')
        self.run.host_offline_first()

    def test_the_transcript_shows_the_edge_nodes_protobuf_by_its_size(self):
        self.broker.inbox.add("spBv1.0/AberTCK/NBIRTH/TckAppliance", b"\x08\xff\x01")
        self.broker.inbox.add(tck.LOG, b"Edge TckAppliance is now online")
        lines = [text for _at, _way, _topic, text in self.run.exchange(0, 0)]
        self.assertEqual(lines, ["(Sparkplug B, 3 bytes)", "Edge TckAppliance is now online"])


class TestTheVerdict(unittest.TestCase):

    def test_a_measured_pass_is_as_recorded(self):
        name, results, overall = tck.parse_summary(RECEIVE_COMMAND)
        self.assertEqual((name, overall), ("Edge ReceiveCommand", "PASS"))
        self.assertEqual(tck.judge("ReceiveCommandTest", results, edge.EXPECTED)[0], [])

    def test_a_measured_run_with_results_not_executed_is_as_recorded(self):
        _, results, _ = tck.parse_summary(MULTIPLE_BROKER)
        problems, lines = tck.judge("MultipleBrokerTest", results, edge.EXPECTED)
        self.assertEqual(problems, [])
        self.assertTrue(any(line.startswith("  not executed, as recorded: operational-behavior-primary-application-"
                                            "state-with-multiple-servers-single-server") for line in lines))

    def test_a_recorded_result_that_now_passes_fails_the_run_until_expected_moves(self):
        _, results, _ = tck.parse_summary(MULTIPLE_BROKER)
        results["operational-behavior-primary-application-state-with-multiple-servers-single-server"] = tck.PASS
        problems, _ = tck.judge("MultipleBrokerTest", results, edge.EXPECTED)
        self.assertEqual(len(problems), 1)
        self.assertIn("move EXPECTED with it", problems[0])

    def test_a_statement_about_the_hosts_state_that_fails_fails_the_run(self):
        # Both pass since the flow subscribes to its primary host's own STATE topic.
        for test, assertion in (
                ("SessionEstablishmentTest", "message-flow-edge-node-birth-publish-phid-wait"),
                ("MultipleBrokerTest", "operational-behavior-primary-application-state-with-multiple-servers-state-subs")):
            self.assertNotIn(assertion, edge.EXPECTED.get(test, {}))
            self.assertNotIn(assertion, edge.FINDINGS.get(test, ()))
        _, results, _ = tck.parse_summary(MULTIPLE_BROKER)
        results["operational-behavior-primary-application-state-with-multiple-servers-state-subs"] = "FAIL [x] MUST"
        problems, _ = tck.judge("MultipleBrokerTest", results, edge.EXPECTED)
        self.assertEqual(len(problems), 1)

    def test_walk_is_as_recorded_whichever_way_the_race_goes(self):
        for summary, got, other in ((MULTIPLE_BROKER, "not executed", "fail"),
                                    (MULTIPLE_BROKER_RACED, "fail", "not executed")):
            _, results, _ = tck.parse_summary(summary)
            problems, lines = tck.judge("MultipleBrokerTest", results, edge.EXPECTED)
            self.assertEqual(problems, [])
            self.assertTrue(any(line.startswith(f"  {got}, as recorded (or {other}): {WALK} -- ")
                                for line in lines), lines)

    def test_walk_reporting_a_pass_fails_the_run(self):
        _, results, _ = tck.parse_summary(MULTIPLE_BROKER)
        results[WALK] = tck.PASS
        problems, _ = tck.judge("MultipleBrokerTest", results, edge.EXPECTED)
        self.assertEqual(len(problems), 1)
        self.assertIn(f"{WALK} is recorded as NOT EXECUTED or FAIL (", problems[0])

    def test_walk_is_the_one_race_and_says_why(self):
        races = {(test, assertion): why for test, found in edge.EXPECTED.items()
                 for assertion, (result, why) in found.items() if not isinstance(result, str)}
        self.assertEqual(list(races), [("MultipleBrokerTest", WALK)])
        self.assertEqual(edge.EXPECTED["MultipleBrokerTest"][WALK][0], (tck.NOT_EXECUTED, tck.FAIL))
        self.assertIn("NDEATH", races["MultipleBrokerTest", WALK])

    def test_the_host_profiles_record_does_not_judge_the_edge_tests(self):
        # Three test names are the same in both profiles, so the edge run passes its own EXPECTED.
        _, results, _ = tck.parse_summary(MULTIPLE_BROKER)
        self.assertNotEqual(tck.judge("MultipleBrokerTest", results)[0], [])

    def test_every_finding_is_recorded_as_a_fail_or_a_maybe_and_every_one_of_those_is_a_finding(self):
        # A race that can also be not executed is not a finding.
        recorded = {(test, assertion) for test, found in edge.EXPECTED.items()
                    for assertion, (result, _why) in found.items()
                    if set(tck.recorded(result)) <= {tck.FAIL, edge.MAYBE}}
        findings = {(test, assertion) for test, found in edge.FINDINGS.items() for assertion in found}
        self.assertEqual(recorded, findings)

    def test_every_recorded_result_has_a_reason_and_names_a_test_of_the_profile(self):
        for test, found in edge.EXPECTED.items():
            self.assertIn(test, edge.TESTS)
            for assertion, (result, why) in found.items():
                for one in tck.recorded(result):
                    self.assertIn(one, (tck.FAIL, edge.MAYBE, tck.NOT_EXECUTED), assertion)
                self.assertGreater(len(why), 40, assertion)

    def test_no_optional_group_is_part_run_by_a_recorded_result(self):
        # A group the flows do not send is recorded as not executed throughout, never as a pass.
        for test, found in edge.EXPECTED.items():
            for assertion, (result, why) in found.items():
                if re.search(r"-(template|dataset)-|-alias-uniqueness", assertion):
                    self.assertEqual(tck.recorded(result), (tck.NOT_EXECUTED,), f"{test}: {assertion}")
                    self.assertIn("optional", why)


class TestARecordOfMoreThanOneResult(unittest.TestCase):
    EXPECTED = {"T": {"race": ((tck.NOT_EXECUTED, tck.FAIL), "a race"),
                      "one": (tck.NOT_EXECUTED, "one result")}}

    def judge(self, results):
        return tck.judge("T", results, self.EXPECTED)

    def test_recorded_reads_one_result_or_a_tuple(self):
        self.assertEqual(tck.recorded(tck.FAIL), (tck.FAIL,))
        self.assertEqual(tck.recorded((tck.NOT_EXECUTED, tck.FAIL)), (tck.NOT_EXECUTED, tck.FAIL))

    def test_each_result_it_names_is_as_recorded_and_says_which_came(self):
        for result, line in (("NOT EXECUTED", "  not executed, as recorded (or fail): race -- a race"),
                             ("FAIL [tck-id-race] MUST", "  fail, as recorded (or not executed): race -- a race")):
            problems, lines = self.judge({"race": result, "one": "NOT EXECUTED"})
            self.assertEqual(problems, [])
            self.assertIn(line, lines)

    def test_a_result_it_does_not_name_fails_the_run(self):
        for result in ("PASS", "MAYBE [tck-id-race] SHOULD"):
            problems, _ = self.judge({"race": result, "one": "NOT EXECUTED"})
            self.assertEqual(problems, [f"T: race is recorded as NOT EXECUTED or FAIL (a race) and reported {result}; "
                                        "if that is the fix, move EXPECTED with it"])

    def test_one_not_reported_fails_the_run_naming_both(self):
        problems, _ = self.judge({"one": "NOT EXECUTED"})
        self.assertEqual(problems, ["T: race is recorded as NOT EXECUTED or FAIL (a race) and was not reported"])

    def test_an_entry_of_one_result_is_judged_as_before(self):
        problems, lines = self.judge({"race": "FAIL x", "one": "NOT EXECUTED"})
        self.assertEqual(problems, [])
        self.assertIn("  not executed, as recorded: one -- one result", lines)
        problems, _ = self.judge({"race": "FAIL x", "one": "FAIL y"})
        self.assertEqual(problems, ["T: one is recorded as NOT EXECUTED (one result) and reported FAIL y; "
                                    "if that is the fix, move EXPECTED with it"])


class TestTheDriversOwnClientId(unittest.TestCase):

    def test_it_shares_no_executor_with_the_tcks_host_where_one_is_free(self):
        others = edge.tck_clients("AberTCK")
        client = edge.driver_client_id(others)
        for count in range(2, 65):
            taken = {tck.hivemq_executor(other, count) for other in others}
            if len(taken) < count:
                self.assertNotIn(tck.hivemq_executor(client, count), taken, count)

    def test_the_tcks_host_connects_as_its_id_and_its_wrong_twin(self):
        self.assertEqual(edge.tck_clients("H"), ("Sparkplug_TCK_H", "Sparkplug_TCK_H_WRONG"))


class TestTheTestsItRuns(unittest.TestCase):

    def test_all_seven_and_multiple_broker_last(self):
        self.assertEqual(len(edge.TESTS), 7)
        self.assertEqual(edge.TESTS[-1], "MultipleBrokerTest")
        self.assertEqual(edge.ordered(["MultipleBrokerTest", "SendDataTest"]), ["SendDataTest", "MultipleBrokerTest"])

    def test_each_has_a_method_on_the_run(self):
        for test in edge.TESTS:
            self.assertTrue(callable(getattr(edge.EdgeRun, test)), test)


if __name__ == "__main__":
    unittest.main()
