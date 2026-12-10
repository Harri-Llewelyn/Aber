"""
Eclipse's Sparkplug TCK against the gateway appliance's flows: the Edge Node profile, driven over MQTT.

    python test-harness/sparkplug_tck_edge.py render DIR --broker HOST:PORT --host-id ID [--aliases] [--batch-s S]
    python test-harness/sparkplug_tck_edge.py run --broker HOST:PORT --host-id ID --editor URL
        [--tests NAME,...] [--transcript FILE] [--budget S]

`render` writes a Node-RED user directory into DIR from forge/gateway-platform/appliance/: its
flows.template.json with every placeholder filled as bootstrap.mjs fills it, the gateway.env that
docker-compose.yml's node-red service sources (the TCK's host id as the primary host), the
deployed.json the heartbeat reports, and a settings.js of the driver's. --broker is the TCK's HiveMQ
as the edge node reaches it. Two things differ from an enrolled appliance, and neither is in a node
whose messages the TCK judges: the broker node connects without TLS, because the TCK's listener is
plain MQTT, and the editor has no login and may stop and start the flows (`runtimeState`), because
the driver does both through it. The appliance's image runs DIR as its /data, with the compose
file's command. --aliases and --batch-s set store and forward's METRIC_ALIASES and BATCH_S, which
are off in the template; `run` reads them back from the editor, and with aliases on the alias
statements must pass.

`run` drives the profile's seven tests against that Node-RED: --broker is the same HiveMQ as the
driver reaches it, and --editor that Node-RED's editor. Each test is started with NEW_TEST edge on
SPARKPLUG_TCK/TEST_CONTROL. Where a test watches the edge node CONNECT, its session is started again
after NEW_TEST: the flows are stopped and started through the editor, which is what a deploy does
on an appliance, and stopping them is how a test sees the node leave. In MultipleBrokerTest they
start once the test has put its host online, as the test counts only a STATE subscription made
after that. Where a test waits for a
device's birth or data, the driver presses the flow's own inject for the example machine's reading;
for an NDATA, the heartbeat's. test-harness/README.md, "The Edge Node profile", runs one by hand.

The run holds what was measured, as sparkplug_tck.py does: every assertion a test reports must PASS,
except those EXPECTED names, which must report what is recorded there, or one of the results recorded
for a race. Anything else fails the run, a recorded one that now passes included, so the fix that
makes it pass moves EXPECTED too.
"""
import argparse
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity; the session and the verdict are its

REPO = Path(__file__).resolve().parent.parent
APPLIANCE = REPO / "forge" / "gateway-platform" / "appliance"
TEMPLATE = APPLIANCE / "flows.template.json"
BOOTSTRAP = APPLIANCE / "bootstrap.mjs"

# The flow's nodes the driver acts through, by id.
TAB = "aber-tab"  # its flow context holds store and forward's session, `sf`
BROKER_NODE = "aber-broker"
READING = "aber-device-birth"  # "SEND A DEVICE READING (click me)"
HEARTBEAT = "aber-data-tick"  # "every 30s — NDATA"
DEVICE_FUNCTION = "aber-device-fn"  # names the example machine, DEVICE_ID
STORE_AND_FORWARD = "aber-sf"  # its constants METRIC_ALIASES and BATCH_S are the link's settings

# The ids the edge node publishes as. On an appliance they come from its enrolment.
DEFAULT_IDS = {"group": "AberTCK", "edge": "TckAppliance"}
GATEWAY_NAME = "Sparkplug TCK"
DATA_DIR = "/data"

# The edge node connects to one broker. MultipleBrokerTest's second is a port where nothing
# listens, as sparkplug_tck.py's is for the host profile.
NO_SECOND_BROKER = tck.NO_SECOND_BROKER

# Seconds after which no further test starts. The seven take under a minute.
RUN_BUDGET_S = 300

# In this order, whatever --tests names: MultipleBrokerTest last. Its constructor schedules each step
# of the test seconds apart, and those still run once its second broker has refused the TCK and
# ended it: for about seven seconds its host application goes offline and online again, and it is
# left online. A test started then is judged against that, so none is (EdgeRun.host_offline_first()).
TESTS = ("SessionEstablishmentTest", "SessionTerminationTest", "SendDataTest", "SendComplexDataTest",
         "ReceiveCommandTest", "PrimaryHostTest", "MultipleBrokerTest")

MAYBE = "MAYBE"  # the TCK's verdict on a SHOULD that is not met

# Why an assertion is not executed, or not met, against these flows. Each is recorded in EXPECTED.
MQTT311 = ("the broker node connects with MQTT 3.1.1 (protocolVersion 4), so the 3.1.1 statement is tested "
           "and the MQTT 5 one is not")
ONE_BROKER = ("the appliance connects to one broker; MultipleBrokerTest's second is NO_SECOND_BROKER, so "
              "the statements about a node that walks between servers are not exercised")
WALK_RACE = (f"{ONE_BROKER}. Which of the two it reports is a race: the TCK ends the test when the second "
             "broker refuses its host, and takes that host offline as it does; store and forward answers "
             "with its NDEATH, as it should, and an NDEATH that reaches the TCK before the test has closed "
             "fails -walk")
NO_DDEATH = ("the flows publish no DDEATH: a device is the readings a flow sends, with no connection of its "
             "own to lose, and the node's NDEATH ends every device's session with its own")


def optional(what, group):
    return (f"store and forward sends no {what}: every metric is a name, a timestamp and one value, with "
            f"its datatype in a birth, so the optional {group} group is not run, and the TCK user guide asks "
            "for a group in full only once one is")


NO_ALIASES = ("store and forward sends aliases only with METRIC_ALIASES on, and the template has it off, so "
              "the optional aliases group is not run; `render --aliases` turns it on, and then it passes")
NO_TEMPLATES = optional("templates", "templates")
NO_DATASETS = optional("datasets", "datasets")

# What the flows do not meet, {test: (assertion, ...)}, each recorded in EXPECTED as a FAIL (a MUST)
# or a MAYBE (a SHOULD) with its reason. forge/gateway-platform/appliance/README.md and
# test-harness/README.md name each by its tck-id.
FINDINGS = {}

# {test: {assertion: (result, why)}}: what each test reports that is not PASS, as measured. A race
# records each result it can give, as a tuple (sparkplug_tck.recorded()); it is not a finding.
EXPECTED = {
    "SessionEstablishmentTest": {
        "payloads-alias-uniqueness": (tck.NOT_EXECUTED, NO_ALIASES),
        "principles-persistence-clean-session-50": (tck.NOT_EXECUTED, MQTT311),
    },
    "SessionTerminationTest": {
        "payloads-ndeath-will-message-publisher-disconnect-mqtt50": (tck.NOT_EXECUTED, MQTT311),
        **{assertion: (tck.NOT_EXECUTED, NO_DDEATH) for assertion in (
            "operational-behavior-device-ddeath", "payloads-ddeath-seq", "payloads-ddeath-seq-inc",
            "payloads-ddeath-seq-number", "payloads-ddeath-timestamp", "topics-ddeath-mqtt",
            "topics-ddeath-seq-num", "topics-ddeath-topic",
        )},
    },
    "SendDataTest": {
        f"payloads-template-{name}": (tck.NOT_EXECUTED, NO_TEMPLATES) for name in (
            "definition-members", "definition-nbirth", "definition-parameters",
            "definition-parameters-default", "definition-ref", "instance-members", "instance-members-birth",
            "instance-members-data", "instance-parameters", "instance-ref",
        )
    },
    "SendComplexDataTest": {
        **{f"payloads-dataset-{name}": (tck.NOT_EXECUTED, NO_DATASETS) for name in (
            "column-num-headers", "column-size", "parameter-type-req", "types-def", "types-num",
            "types-type", "types-value",
        )},
        "payloads-template-dataset-value": (tck.NOT_EXECUTED, NO_DATASETS),
        **{f"payloads-template-{name}": (tck.NOT_EXECUTED, NO_TEMPLATES) for name in (
            "definition-is-definition", "definition-ref", "instance-is-definition", "instance-ref",
            "is-definition", "is-definition-definition", "is-definition-instance", "parameter-name-required",
            "parameter-name-type", "parameter-type-req", "parameter-type-value", "parameter-value",
            "parameter-value-type", "ref-definition", "ref-instance", "version",
        )},
    },
    "MultipleBrokerTest": {
        "operational-behavior-primary-application-state-with-multiple-servers-single-server": (
            tck.NOT_EXECUTED, ONE_BROKER),
        "operational-behavior-primary-application-state-with-multiple-servers-walk": (
            (tck.NOT_EXECUTED, tck.FAIL), WALK_RACE),
    },
}


# With METRIC_ALIASES on, the births declare aliases and SessionEstablishmentTest judges them.
ALIASED = {"SessionEstablishmentTest": ("payloads-alias-uniqueness",)}


def expected_for(aliases):
    """EXPECTED for flows rendered with METRIC_ALIASES `aliases`: with them on, ALIASED must pass."""
    if not aliases:
        return EXPECTED
    return {test: {assertion: recorded for assertion, recorded in found.items()
                   if assertion not in ALIASED.get(test, ())} for test, found in EXPECTED.items()}


# -------------------------------------------------------------------------------------------------
# The user directory the appliance's image runs
# -------------------------------------------------------------------------------------------------
def placeholders(bootstrap_text):
    """The placeholders bootstrap.mjs fills, in its order: each `.replaceAll('__NAME__', ...)`."""
    return re.findall(r"replaceAll\('(__[A-Z0-9_]+__)'", bootstrap_text)


def device_id(flows):
    """The example machine's id, as the flow's reading names it."""
    func = next(node for node in flows if node.get("id") == DEVICE_FUNCTION)["func"]
    return re.search(r"const DEVICE_ID = '([^']+)';", func).group(1)


def values(broker_host, broker_port, ids):
    """{placeholder: value}, each as bootstrap.mjs fills it from an enrolment."""
    return {
        "__MQTT_HOST__": broker_host,
        "__MQTT_TLS_PORT__": str(broker_port),
        "__SPARKPLUG_ID__": ids["edge"],
        "__SPARKPLUG_GROUP__": ids["group"],
        "__GATEWAY_NAME__": GATEWAY_NAME,
        "__CA_FILE__": f"{DATA_DIR}/certs/ca.crt",
        "__DEPLOYED_FILE__": f"{DATA_DIR}/gitops/deployed.json",
        "__CA_JSON_FILE__": f"{DATA_DIR}/certs/ca.json",
    }


def link_settings(flows):
    """{name: value} of store and forward's METRIC_ALIASES and BATCH_S, as the flows set them."""
    func = next(node for node in flows if node.get("id") == STORE_AND_FORWARD)["func"]
    found = {name: re.search(rf"^const {name} = ([^;]+);$", func, re.M) for name in ("METRIC_ALIASES", "BATCH_S")}
    return {name: match.group(1) if match else None for name, match in found.items()}


def set_link(flows, settings):
    """Store and forward's link settings, {name: value as JavaScript}, in place of the template's."""
    node = next(node for node in flows if node.get("id") == STORE_AND_FORWARD)
    for name, value in settings.items():
        func, count = re.subn(rf"^const {name} = [^;]+;$", f"const {name} = {value};", node["func"], flags=re.M)
        if count != 1:
            raise ValueError(f"store and forward has no single `const {name} = ...;` to set")
        node["func"] = func


def render_flows(template_text, bootstrap_text, broker_host, broker_port, ids, settings=None):
    """
    flows.json as text: the template with bootstrap.mjs's placeholders filled, in its order, and the
    broker node's TLS turned off. Every placeholder bootstrap fills must have a value here, and none
    may be left over. `settings` sets store and forward's link settings ({"METRIC_ALIASES": "true"}).
    """
    filled = values(broker_host, broker_port, ids)
    names = placeholders(bootstrap_text)
    missing = [name for name in names if name not in filled]
    if not names or missing:
        raise ValueError(f"bootstrap.mjs fills {missing or 'no placeholder'} that render() has no value for")
    text = template_text
    for name in names:
        text = text.replace(name, filled[name])
    leftover = sorted(set(re.findall(r"__[A-Z0-9_]+__", text)))
    if leftover:
        raise ValueError(f"flows.template.json still holds {leftover} after bootstrap.mjs's placeholders")
    flows = json.loads(text)
    broker = next(node for node in flows if node.get("id") == BROKER_NODE)
    # Plain MQTT: the TCK's listener has no TLS. The connection's node only; nothing it sends changes.
    broker.update({"usetls": False, "tls": ""})
    set_link(flows, settings or {})
    return json.dumps(flows, indent=4, ensure_ascii=False) + "\n"


SETTINGS = """/**
 * Written by test-harness/sparkplug_tck_edge.py for the TCK's Edge Node profile. An enrolled
 * appliance's settings.js is bootstrap.mjs's, with a login on the editor: this one has none, and lets
 * the driver stop and start the flows through it. Its port is published on 127.0.0.1 only. Its
 * broker node retries as an appliance's does.
 */
module.exports = {
    flowFile: 'flows.json',
    uiPort: process.env.PORT || 1880,
    runtimeState: { enabled: true, ui: false },
    functionGlobalContext: {},
    mqttReconnectTime: __MQTT_RECONNECT_TIME__,
    logging: { console: { level: 'info', metrics: false, audit: false } },
    telemetry: { enabled: false, updateNotification: false },
};
"""


def reconnect_time(bootstrap_text):
    """mqttReconnectTime in the settings.js bootstrap.mjs writes: how long a broker node waits to retry."""
    found = re.search(r"^\s*mqttReconnectTime: (\d+),", bootstrap_text, re.M)
    if not found:
        raise ValueError("bootstrap.mjs's settings.js sets no mqttReconnectTime")
    return int(found.group(1))


def render(into, broker_host, broker_port, host_id, ids, template=TEMPLATE, bootstrap=BOOTSTRAP, settings=None):
    """Write the user directory into `into`; the paths written, in order."""
    root = Path(into)
    bootstrap_text = Path(bootstrap).read_text(encoding="utf-8")
    flows = render_flows(Path(template).read_text(encoding="utf-8"), bootstrap_text,
                         broker_host, broker_port, ids, settings)
    deployed = {
        "revision": None, "branch": None, "flow_sha256": hashlib.sha256(flows.encode("utf-8")).hexdigest(),
        "deployed_at": datetime.now(timezone.utc).isoformat(), "source": "sparkplug-tck",
    }
    env = "".join(f"export {name}='{value}'\n" for name, value in (
        ("GATEWAY_MQTT_HOST", broker_host), ("GATEWAY_MQTT_TLS_PORT", broker_port),
        ("GATEWAY_SPARKPLUG_ID", ids["edge"]), ("GATEWAY_SPARKPLUG_GROUP", ids["group"]),
        ("GATEWAY_PRIMARY_HOST_ID", host_id), ("GATEWAY_AGENT_VERSION", "sparkplug-tck"),
    ))
    files = {
        "flows.json": flows,
        "settings.js": SETTINGS.replace("__MQTT_RECONNECT_TIME__", str(reconnect_time(bootstrap_text))),
        "gateway.env": env,
        "gitops/deployed.json": json.dumps(deployed, indent=2) + "\n",
    }
    written = []
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
        written.append(path)
    # The image runs as its node-red user (1000), and Node-RED writes beside these files.
    for path in [root, *root.rglob("*")]:
        path.chmod(0o777 if path.is_dir() else 0o666)
    return written


# -------------------------------------------------------------------------------------------------
# The Node-RED under test, through its editor
# -------------------------------------------------------------------------------------------------
class EditorError(RuntimeError):
    """A call to the editor's admin API failed."""


class Editor:
    """The flows' runtime, stopped and started, an inject pressed, and store and forward's session read."""

    def __init__(self, base, request=None):
        self.base = base.rstrip("/")
        self.request = request or self._request

    def _request(self, method, path, payload=None):
        body = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(self.base + path, data=body, method=method,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as response:  # noqa: S310 -- the editor's URL, given
                text = response.read().decode("utf-8")
                is_json = response.headers.get_content_type() == "application/json"
        except (urllib.error.URLError, OSError) as err:
            raise EditorError(f"{method} {path}: {err}") from err
        # An inject answers "OK" as text.
        return json.loads(text) if is_json and text.strip() else text

    def state(self, wanted):
        """Stop or start every flow, as a full deploy does; the state the runtime reports."""
        answer = self.request("POST", "/flows/state", {"state": wanted})
        if not answer or answer.get("state") != wanted:
            raise EditorError(f"the flows did not {wanted}: {answer}")
        return answer["state"]

    def inject(self, node):
        self.request("POST", f"/inject/{node}")

    def flows(self):
        """The flows the runtime has, as deployed."""
        answer = self.request("GET", "/flows")
        return answer.get("flows", []) if isinstance(answer, dict) else answer or []

    def session(self):
        """Store and forward's session, `sf` in the tab's flow context, or {} before it has run."""
        stores = self.request("GET", f"/context/flow/{TAB}") or {}
        for keys in stores.values():
            if isinstance(keys, dict) and "sf" in keys:
                try:
                    return json.loads(keys["sf"]["msg"])
                except (KeyError, TypeError, ValueError):
                    return {}
        return {}

    def ready(self, timeout=60):
        """Wait for the editor to answer, as Node-RED does once its flows have started."""
        deadline = time.time() + timeout
        while True:
            try:
                return self.request("GET", "/flows/state")
            except EditorError:
                if time.time() >= deadline:
                    raise
                time.sleep(1)


# -------------------------------------------------------------------------------------------------
# The seven tests
# -------------------------------------------------------------------------------------------------
def driver_client_id(others, counts=range(2, 65)):
    """
    The first `aber-tck-edge-driver-<n>` on another HiveMQ executor than each of `others`, for every
    count where they leave one free. The TCK's tests connect its host application, client id
    `Sparkplug_TCK_<host id>` (and PrimaryHostTest's `..._WRONG`), from the task that handles the
    driver's NEW_TEST: sharing an executor, the two deadlock (sparkplug_tck.py, EDGE_CLIENT_ID).
    """
    def clear(n, count):
        taken = {tck.hivemq_executor(other, count) for other in others}
        return len(taken) >= count or tck.hivemq_executor(f"aber-tck-edge-driver-{n}", count) not in taken
    n = 0
    while not all(clear(n, count) for count in counts):
        n += 1
    return f"aber-tck-edge-driver-{n}"


def tck_clients(host_id):
    """The client ids the TCK's host application connects as, from inside a test's constructor."""
    return (f"Sparkplug_TCK_{host_id}", f"Sparkplug_TCK_{host_id}_WRONG")


class EdgeRun(tck.Run):
    """One run of the Edge Node profile: the broker session, the editor, and the ids the tests take."""

    PROFILE = "edge"
    WAIT_S = 30  # for a message the edge node was asked for
    DEVICE_WAIT_S = 3  # for a DBIRTH that follows the NBIRTH unasked

    def __init__(self, broker, editor, ids):
        super().__init__(broker, None, None, ids)
        self.editor = editor
        self.root = f"spBv1.0/{ids['group']}"
        broker.client.subscribe(f"{self.root}/#", qos=0)

    # What the edge node publishes --------------------------------------------------------------------
    def topic(self, kind, device=False):
        return f"{self.root}/{kind}/{self.ids['edge']}" + (f"/{self.ids['device']}" if device else "")

    def wait_for(self, kind, since, device=False, timeout=None):
        """The inbox index after the first `kind` message from index `since`, or None."""
        topic = self.topic(kind, device)
        index, _ = self.broker.inbox.wait(lambda t, _p, _r: t == topic, since, timeout or self.WAIT_S)
        return None if index is None else index + 1

    def expect(self, kind, since, device=False, timeout=None):
        at = self.wait_for(kind, since, device, timeout)
        if at is None:
            raise RuntimeError(f"the edge node published no {self.topic(kind, device)} within "
                               f"{timeout or self.WAIT_S} s; store and forward's session: {self.brief()}")
        return at

    def exchange(self, since, since_time):
        """sparkplug_tck.Run's, with each message the edge node published shown by its size: it is protobuf."""
        root = self.root + "/"
        got = [(at, "<-", topic, f"(Sparkplug B, {len(payload)} bytes)" if topic.startswith(root)
                else payload.decode("utf-8", "replace")) for at, topic, payload, _ in self.broker.inbox.since(since)]
        sent = [(at, "->", topic, text) for at, topic, text in self.sent if at >= since_time]
        return sorted(got + sent, key=lambda line: line[0])

    def brief(self):
        try:
            sf = self.editor.session()
        except EditorError as err:
            return f"unreadable ({err})"
        return {key: sf.get(key) for key in ("conn", "birthed", "host", "bdSeq")}

    # The edge node's session ------------------------------------------------------------------------
    def stop_edge(self):
        """
        Stop the flows. Connected, the broker node publishes the NDEATH and then disconnects; the
        driver waits for that NDEATH, so the disconnect cannot land inside the next test.
        """
        connected = self.editor.session().get("conn") == "connected"
        since = self.broker.inbox.mark()
        self.editor.state("stop")
        if connected:
            self.wait_for("NDEATH", since, timeout=10)

    def start_edge(self):
        self.editor.state("start")

    def connected(self, timeout=WAIT_S):
        """Wait until store and forward's session is connected to the broker."""
        deadline = time.time() + timeout
        while self.editor.session().get("conn") != "connected":
            if time.time() >= deadline:
                raise RuntimeError(f"the edge node did not connect within {timeout} s: {self.brief()}")
            time.sleep(0.5)

    def births(self, since):
        """
        The NBIRTH, and then the device's DBIRTH: store and forward births a device it has read once
        already right after the NBIRTH, and one it has not on its first reading, which the driver sends.
        """
        at = self.expect("NBIRTH", since)
        found = self.wait_for("DBIRTH", at, device=True, timeout=self.DEVICE_WAIT_S)
        if found is None:
            self.editor.inject(READING)
            found = self.expect("DBIRTH", at, device=True)
        return found

    def data(self, since):
        """A DDATA, from the example machine's next reading, and an NDATA, from the heartbeat."""
        self.editor.inject(READING)
        self.expect("DDATA", since, device=True)
        self.editor.inject(HEARTBEAT)
        self.expect("NDATA", since)

    def host_offline_first(self):
        """
        Refuse to start a test while the TCK's host application is online, by the last STATE the
        driver saw. A test whose host is online already takes it as its own and skips what it would
        have watched: ReceiveCommandTest sends the rebirth before the edge node is there to get it.
        """
        state = None
        for payload in self.broker.inbox.texts(self.broker.state_topic, 0):
            state = tck.state_of(payload) or state
        if state and state[0]:
            raise RuntimeError(f"the TCK's host application '{self.broker.host_id}' is online before the test "
                               "starts: an earlier MultipleBrokerTest leaves it so (TESTS says why); start the "
                               "TCK's broker afresh")

    def tck_host_online(self, since, timeout=None):
        """Wait for the TCK's host application to say online on its STATE topic, from inbox index `since`."""
        index, _ = self.broker.inbox.wait(
            lambda topic, payload, _r: topic == self.broker.state_topic
            and (tck.state_of(payload) or (False,))[0], since, timeout or self.WAIT_S)
        if index is None:
            raise RuntimeError(f"the TCK's host application '{self.broker.host_id}' did not come online within "
                               f"{timeout or self.WAIT_S} s")

    def begin(self, test, *params, after_host_online=False):
        """
        NEW_TEST, then the edge node's session started again, as the test watches it connect; with
        `after_host_online`, once the test has put its host application online.
        """
        self.host_offline_first()
        self.stop_edge()
        self.new_test(test, *params)
        if after_host_online:
            self.tck_host_online(self.mark)
        since = self.broker.inbox.mark()
        self.start_edge()
        return since

    def params(self):
        return self.broker.host_id, self.ids["group"], self.ids["edge"], self.ids["device"]

    # Each test ------------------------------------------------------------------------------------
    def SessionEstablishmentTest(self):
        since = self.begin("SessionEstablishmentTest", *self.params())
        self.births(since)
        return self.result(30)

    def SessionTerminationTest(self):
        since = self.begin("SessionTerminationTest", *self.params())
        self.births(since)
        self.stop_edge()
        return self.result(30)

    def SendDataTest(self):
        since = self.begin("SendDataTest", *self.params())
        self.data(self.births(since))
        return self.result(30)

    def SendComplexDataTest(self):
        # It ends itself only once every assertion has a result, which these flows' data cannot
        # give (EXPECTED says why), so the driver ends it once the data has been sent.
        since = self.begin("SendComplexDataTest", *self.params())
        self.data(self.births(since))
        return self.end_now()

    def ReceiveCommandTest(self):
        # After the DBIRTH the TCK sends Node Control/Rebirth, waits for the births again, and then
        # disconnects the edge node from the broker, which ends the test.
        since = self.begin("ReceiveCommandTest", *self.params())
        self.births(since)
        return self.result(60)

    def PrimaryHostTest(self):
        # The edge node is connected and waiting for its host before the test starts: the test moves
        # STATE through wrong ids, offline and stale timestamps, and judges what the node publishes.
        self.host_offline_first()
        self.stop_edge()
        self.start_edge()
        self.connected()
        self.new_test("PrimaryHostTest", *self.params())
        return self.result(60)

    def MultipleBrokerTest(self):
        # The test counts a SUBSCRIBE to its host's STATE only once it has put that host online, a
        # second after NEW_TEST, and a node started at once has subscribed by then. So the driver
        # starts the node after the host is online, as the test's own steps expect.
        since = self.begin("MultipleBrokerTest", *self.params(), NO_SECOND_BROKER, after_host_online=True)
        self.births(since)
        return self.result(60)


def ordered(names):
    """The tests named, in TESTS's order."""
    return [test for test in TESTS if test in names]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    sub = parser.add_subparsers(dest="action", required=True)
    make = sub.add_parser("render", help="write the Node-RED user directory the appliance's image runs")
    make.add_argument("into", help="the directory to write, mounted as the container's /data")
    make.add_argument("--broker", required=True, help="HOST:PORT of the TCK's HiveMQ, as the edge node reaches it")
    make.add_argument("--host-id", required=True, help="the primary host's id, the TCK's")
    make.add_argument("--aliases", action="store_true", help="render with store and forward's METRIC_ALIASES on")
    make.add_argument("--batch-s", type=int, default=0, help="render with this batching window, BATCH_S")
    go = sub.add_parser("run", help="drive the Edge Node tests against that Node-RED")
    go.add_argument("--broker", required=True, help="HOST:PORT of the TCK's HiveMQ, as the driver reaches it")
    go.add_argument("--host-id", required=True, help="the primary host's id, as rendered")
    go.add_argument("--editor", required=True, help="the URL of the Node-RED's editor")
    go.add_argument("--tests", default=",".join(TESTS), help="which tests, comma-separated")
    go.add_argument("--transcript", help="a file to append each test's exchange with the TCK to")
    go.add_argument("--budget", type=int, default=RUN_BUDGET_S, help="seconds after which no further test starts")
    args = parser.parse_args(argv)

    template = json.loads(TEMPLATE.read_text(encoding="utf-8"))
    ids = dict(DEFAULT_IDS, device=device_id(template))
    host, _, port = args.broker.rpartition(":")

    if args.action == "render":
        settings = {"METRIC_ALIASES": "true"} if args.aliases else {}
        if args.batch_s:
            settings["BATCH_S"] = str(args.batch_s)
        for path in render(args.into, host, port, args.host_id, ids, settings=settings):
            print(f"wrote {path}")
        return 0

    named = [t for t in args.tests.split(",") if t]
    unknown = [t for t in named if t not in TESTS]
    if unknown:
        print(f"unknown test(s) {unknown}")
        return 2
    tests = ordered(named)

    editor = Editor(args.editor)
    editor.ready()
    link = link_settings(editor.flows())
    client_id = driver_client_id(tck_clients(args.host_id))
    print(f"TCK {tck.TCK_VERSION} on {args.broker}; host '{args.host_id}'; edge node "
          f"{ids['group']}/{ids['edge']}, device {ids['device']}; the driver is '{client_id}'; "
          f"METRIC_ALIASES {link['METRIC_ALIASES']}, BATCH_S {link['BATCH_S']}")
    broker = tck.Broker(host, int(port), args.host_id, client_id)
    # The host's retained STATE, if the broker holds one, before the first test reads it.
    broker.inbox.wait(lambda topic, _p, _r: topic == broker.state_topic, 0, 2)
    try:
        problems, _ = tck.run_tests(EdgeRun(broker, editor, ids), tests, args.budget,
                                    tck.Transcript(args.transcript) if args.transcript else None,
                                    expected_for(link["METRIC_ALIASES"] == "true"))
    finally:
        broker.close()

    if problems:
        print("\nFAILED:")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print(f"\nSparkplug TCK {tck.TCK_VERSION}, Edge Node profile: as recorded.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
