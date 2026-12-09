"""
Eclipse's Sparkplug TCK against ingestion: the Host Application profile, driven over MQTT.

    python test-harness/sparkplug_tck.py unpack ZIP DIR
    python test-harness/sparkplug_tck.py run --broker HOST:PORT --host-id ID
        [--api URL --apikey KEY --token TOKEN] [--tests NAME,...] [--log FILE] [--transcript FILE]
        -- python ingestion/ingestion.py

`unpack` checks the TCK release (ZIP, downloaded from TCK_URL) and its HiveMQ extension against the
SHA-256 sums below, and unpacks the extension into DIR/sparkplug-tck, the folder HiveMQ CE
(HIVEMQ_IMAGE) loads it from. test-harness/README.md, "The Sparkplug TCK", runs one by hand.

`run` drives the six Host Application tests. The command after `--` starts an ingestion instance
on the TCK's broker: the driver starts and stops it as each test needs, with MQTT_HOST, MQTT_PORT
and PRIMARY_HOST_ID set from --broker and --host-id. It publishes NEW_TEST and END_TEST on
SPARKPLUG_TCK/TEST_CONTROL, answers SPARKPLUG_TCK/CONSOLE_PROMPT from what the instance did, and
reads each test's summary from SPARKPLUG_TCK/RESULT. EdgeSessionTermination and SendCommand need the
stack the instance writes to (--api, --apikey and an Administrator's --token): the driver makes its
own gateway and device there, asks for the rebirth through the API, and reads their status back.
A test that asks nothing within the wait for its first prompt has tested nothing: the driver ends
it and starts it once more (test-harness/README.md says why). --transcript keeps each test's
exchange with the TCK, for CI to upload when a test fails or is started once more.

The run holds what was measured: every assertion a test reports must PASS, except those EXPECTED
names, which must report exactly what is recorded there. Anything else fails the run, a recorded
one that now passes included, so the fix that makes it pass moves EXPECTED with it.
"""
import argparse
import hashlib
import io
import json
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.parse
import zipfile
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import aas_fixture  # noqa: E402  -- after sys.path, by necessity; its _request() is the API call

TCK_VERSION = "3.0.0"
# The TCK's published binary. github.com/eclipse-sparkplug/sparkplug publishes tags and no release
# assets; Eclipse's download server holds the release the project's README points to.
TCK_URL = "https://download.eclipse.org/sparkplug/3.0.0/Eclipse-Sparkplug-TCK-3.0.0.zip"
TCK_SHA256 = "a70b2c2f00d67ac714eadd5ac50f6241e0efa26036d95ca8ec667d491021b86b"
EXTENSION_MEMBER = "SparkplugTCK/hivemq-extension/sparkplug-tck-3.0.0.zip"
EXTENSION_SHA256 = "92b9d7177f2f5a4af7390679218a23633e1dd71c89ef7d39fac62a687c2959c2"
# The broker the extension runs inside. Its allow-all extension admits every client, so the
# instance's MQTT_USER and MQTT_PASSWORD are placeholders.
HIVEMQ_IMAGE = "hivemq/hivemq-ce:2026.5@sha256:bac6d4d1d815bffe4bc9a7fca8d06ea12b32d34f84ef2f1851ff4548560ee67b"

TEST_CONTROL = "SPARKPLUG_TCK/TEST_CONTROL"
RESULT = "SPARKPLUG_TCK/RESULT"
CONSOLE_PROMPT = "SPARKPLUG_TCK/CONSOLE_PROMPT"
CONSOLE_REPLY = "SPARKPLUG_TCK/CONSOLE_REPLY"
LOG = "SPARKPLUG_TCK/LOG"

PASS, FAIL, NOT_EXECUTED = "PASS", "FAIL", "NOT EXECUTED"

# MultipleBrokerTest connects a client of its own to the host's second broker. Ingestion connects
# to one, so this names a port where nothing listens: that client is refused, and the assertion
# that reads through it is not executed.
NO_SECOND_BROKER = "tcp://127.0.0.1:1"
# MessageOrderingTest's Reorder Timeout, in milliseconds. Ingestion has no such setting: it asks
# for a rebirth on the first gap. The test's second gap, which a host waiting out the timeout would
# not ask about, gets no request only because REBIRTH_REQUEST_INTERVAL_SECONDS (300 s by default)
# holds it back, so the instance runs with that default.
REORDER_TIMEOUT_MS = 5000

# The ids the simulated edge node takes without a stack. With one, the driver's own gateway and
# device give them.
DEFAULT_IDS = {"group": "AberTCK", "edge": "TckEdgeNode", "device": "TckDevice"}

# Seconds after which no further test starts. The six take under a minute against a broker alone
# and about two against the stack; CI's step timeout allows this, one more test at its longest
# (about four minutes), the setup and the teardown.
RUN_BUDGET_S = 300

TESTS = ("SessionEstablishmentTest", "SessionTerminationTest", "MultipleBrokerTest",
         "EdgeSessionTerminationTest", "MessageOrderingTest", "SendCommandTest")
NEEDS_STACK = ("EdgeSessionTerminationTest", "SendCommandTest")

MQTT5 = "ingestion connects with MQTT 5, so -clean-session-50 is tested and this 3.1.1 one is not"
NO_DISCONNECT = ("ingestion publishes its death and exits with no DISCONNECT (ingestion/README.md), so "
                 "the statement for a host that sends one is not exercised")
ONE_BROKER = "ingestion connects to one broker; MultipleBrokerTest's second is NO_SECOND_BROKER"
NO_DCMD = ("ingestion sends no DCMD: its one command is the rebirth NCMD, and a write path to the "
           "edge is #311 (decided 2026-10-20)")

# What ingestion fails, {test: (assertion, ...)}, each recorded in EXPECTED as a FAIL with its reason.
# ingestion/README.md and test-harness/README.md name each by its tck-id, and the harness README's
# table says "Fails" for a test listed here and "Passes" for the others (drift check 685).
FINDINGS = {}

# {test: {assertion: (result, why)}}: what each test reports that is not PASS, as measured. Where a
# race decides the result, `result` is a tuple of each it can be (recorded()).
EXPECTED = {
    "SessionEstablishmentTest": {
        "message-flow-phid-sparkplug-clean-session-311": (NOT_EXECUTED, MQTT5),
    },
    "SessionTerminationTest": {
        "host-topic-phid-death-payload-timestamp-disconnect-clean": (NOT_EXECUTED, NO_DISCONNECT),
    },
    "SendCommandTest": {
        f"{area}-{name}": (NOT_EXECUTED, NO_DCMD) for area, name in (
            ("operational-behavior-data-commands", "dcmd-verb"),
            ("operational-behavior-data-commands", "dcmd-metric-name"),
            ("operational-behavior-data-commands", "dcmd-metric-value"),
            ("topics", "dcmd-mqtt"), ("topics", "dcmd-timestamp"), ("topics", "dcmd-payload"),
            ("topics", "dcmd-topic"), ("payloads", "dcmd-qos"), ("payloads", "dcmd-retain"),
            ("payloads", "dcmd-timestamp"), ("payloads", "dcmd-seq"),
        )
    },
    "MultipleBrokerTest": {
        "operational-behavior-host-application-multi-server-timestamp": (NOT_EXECUTED, ONE_BROKER),
    },
}


# -------------------------------------------------------------------------------------------------
# Unpacking the TCK
# -------------------------------------------------------------------------------------------------
def sha256(data):
    return hashlib.sha256(data).hexdigest()


def unpack(archive, into):
    """
    The extension folder from the release's bytes, written under `into`. Both sums and every
    member's path are checked before anything is written: one that would land outside `into` stops it.
    """
    if sha256(archive) != TCK_SHA256:
        raise ValueError(f"the TCK release's SHA-256 is {sha256(archive)}, not TCK_SHA256")
    extension = zipfile.ZipFile(io.BytesIO(archive)).read(EXTENSION_MEMBER)
    if sha256(extension) != EXTENSION_SHA256:
        raise ValueError(f"{EXTENSION_MEMBER}'s SHA-256 is {sha256(extension)}, not EXTENSION_SHA256")
    root = Path(into).resolve()
    with zipfile.ZipFile(io.BytesIO(extension)) as inner:
        members = [(member, (root / member.filename).resolve()) for member in inner.infolist()]
        for member, target in members:
            if target != root and root not in target.parents:
                raise ValueError(f"{member.filename} would unpack outside {root}")
        for member, target in members:
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(inner.read(member))
    return root / "sparkplug-tck"


# -------------------------------------------------------------------------------------------------
# What a test reports
# -------------------------------------------------------------------------------------------------
def parse_summary(text):
    """
    (test name, {assertion: result}, overall) from one SPARKPLUG_TCK/RESULT message. The result is
    PASS, NOT EXECUTED, or FAIL (or MAYBE, a SHOULD unmet) followed by the statement. The monitor's
    assertions keep their `Monitor:` prefix. A test the TCK could not start reports only an OVERALL.
    """
    name, results, overall = None, {}, None
    for line in text.splitlines():
        line = line.strip().rstrip(";")
        if not line:
            continue
        marker = line.find("Summary Test Results for ")
        if marker >= 0:
            name = line[marker + len("Summary Test Results for "):].strip()
            continue
        key, sep, value = line.partition(": ")
        if not sep:
            continue
        if key == "OVERALL":
            overall = value.strip()
        else:
            results[key.strip()] = value.strip()
    return name, results, overall


def verdict(result):
    """PASS, NOT EXECUTED, or the first word of anything else (FAIL, MAYBE)."""
    if result in (PASS, NOT_EXECUTED):
        return result
    return result.split(" ", 1)[0]


def recorded(want):
    """The results an EXPECTED entry accepts: its one result, or each of a tuple of them."""
    return (want,) if isinstance(want, str) else tuple(want)


def judge(test, results, expected=None):
    """
    (problems, lines) for one test's {assertion: result}. Each problem is a reason the run fails:
    an assertion that is not PASS and not as EXPECTED records it, or one EXPECTED names that
    reported something else or nothing.
    """
    expected = (EXPECTED if expected is None else expected).get(test, {})
    problems, lines = [], []
    if not results:
        return [f"{test}: the TCK reported no assertion"], lines
    passed = sum(1 for result in results.values() if result == PASS)
    lines.append(f"{test}: {passed} of {len(results)} assertions pass")
    for assertion, result in sorted(results.items()):
        got = verdict(result)
        want, why = expected.get(assertion, (PASS, None))
        wanted = recorded(want)
        if got in wanted:
            if why:
                others = " or ".join(w.lower() for w in wanted if w != got)
                also = f" (or {others})" if others else ""
                lines.append(f"  {got.lower()}, as recorded{also}: {assertion} -- {why}")
        elif wanted == (PASS,):
            problems.append(f"{test}: {assertion}: {result}")
        else:
            problems.append(f"{test}: {assertion} is recorded as {' or '.join(wanted)} ({why}) and reported "
                            f"{result}; if that is the fix, move EXPECTED with it")
    for assertion, (want, why) in sorted(expected.items()):
        if assertion not in results:
            problems.append(f"{test}: {assertion} is recorded as {' or '.join(recorded(want))} ({why}) "
                            "and was not reported")
    return problems, lines


# -------------------------------------------------------------------------------------------------
# The broker session
# -------------------------------------------------------------------------------------------------
class Inbox:
    """Every message the driver is subscribed to, in arrival order, with a wait on a predicate."""

    def __init__(self):
        self.items = []
        self.lock = threading.Condition()

    def add(self, topic, payload, retained=False):
        with self.lock:
            self.items.append((time.time(), topic, payload, retained))
            self.lock.notify_all()

    def mark(self):
        with self.lock:
            return len(self.items)

    def wait(self, predicate, since, timeout):
        """
        (index, (time, topic, payload, retained)) of the first message from index `since` that
        matches, or (None, None).
        """
        deadline = time.time() + timeout
        with self.lock:
            while True:
                for index in range(since, len(self.items)):
                    if predicate(*self.items[index][1:]):
                        return index, self.items[index]
                left = deadline - time.time()
                if left <= 0:
                    return None, None
                self.lock.wait(left)

    def texts(self, topic, since):
        with self.lock:
            return [payload.decode("utf-8", "replace") for _, t, payload, _ in self.items[since:] if t == topic]

    def since(self, index):
        with self.lock:
            return list(self.items[index:])


def state_of(payload):
    """(online, timestamp) from a STATE payload, or None."""
    try:
        state = json.loads(payload)
        return bool(state["online"]), int(state["timestamp"])
    except (ValueError, KeyError, TypeError):
        return None


# HiveMQ runs a client's extension tasks on one of its executors, one for each CPU it sees, chosen by
# BucketUtils.getBucket(): |XXH64 of the client id's UTF-16LE chars % count|, in Java's signed
# arithmetic. EdgeSessionTerminationTest's constructor connects the TCK's own edge node, client id
# EDGE_CLIENT_ID, from the task that handles the driver's NEW_TEST, and that connect waits for tasks
# of the edge node's. Sharing an executor, the two deadlock the broker, which then answers no client
# whose tasks fall there. So the driver takes an id whose executor differs for every count to 64.
EDGE_CLIENT_ID = "Sparkplug TCK {group} {edge}"
_M64 = (1 << 64) - 1
_P1, _P2, _P3, _P4, _P5 = (0x9E3779B185EBCA87, 0xC2B2AE3D27D4EB4F, 0x165667B19E3779F9,
                           0x85EBCA77C2B2AE63, 0x27D4EB2F165667C5)


def _rotl(x, r):
    return ((x << r) | (x >> (64 - r))) & _M64


def _round(acc, lane):
    return (_rotl((acc + lane * _P2) & _M64, 31) * _P1) & _M64


def xxh64(data, seed=0):
    """XXH64 of `data`, as zero-allocation-hashing's LongHashFunction.xx() computes it."""
    n, p = len(data), 0

    def lane(at, width=8):
        return int.from_bytes(data[at:at + width], "little")
    if n >= 32:
        acc = [(seed + _P1 + _P2) & _M64, (seed + _P2) & _M64, seed, (seed - _P1) & _M64]
        while p + 32 <= n:
            acc = [_round(acc[i], lane(p + 8 * i)) for i in range(4)]
            p += 32
        h = (_rotl(acc[0], 1) + _rotl(acc[1], 7) + _rotl(acc[2], 12) + _rotl(acc[3], 18)) & _M64
        for value in acc:
            h = (((h ^ _round(0, value)) * _P1) + _P4) & _M64
    else:
        h = (seed + _P5) & _M64
    h = (h + n) & _M64
    while p + 8 <= n:
        h = ((_rotl(h ^ _round(0, lane(p)), 27) * _P1) + _P4) & _M64
        p += 8
    if p + 4 <= n:
        h = ((_rotl(h ^ ((lane(p, 4) * _P1) & _M64), 23) * _P2) + _P3) & _M64
        p += 4
    while p < n:
        h = (_rotl(h ^ ((data[p] * _P5) & _M64), 11) * _P1) & _M64
        p += 1
    h ^= h >> 33
    h = (h * _P2) & _M64
    h ^= h >> 29
    h = (h * _P3) & _M64
    return h ^ (h >> 32)


def hivemq_executor(client_id, count):
    """The extension task executor HiveMQ gives `client_id` when it has `count` of them."""
    signed = xxh64(client_id.encode("utf-16-le"))
    signed -= (1 << 64) if signed >= 1 << 63 else 0
    return abs(signed) % count


def driver_client_id(edge_client_id, counts=range(2, 65)):
    """The first `aber-tck-driver-<n>` on another executor than `edge_client_id`, for every count."""
    n = 0
    while any(hivemq_executor(f"aber-tck-driver-{n}", c) == hivemq_executor(edge_client_id, c) for c in counts):
        n += 1
    return f"aber-tck-driver-{n}"


class TckSilent(RuntimeError):
    """The TCK sent no result even after END_TEST: it answers nothing more, so no later test can run."""


class Stalled(RuntimeError):
    """A test asked nothing within the wait for its first prompt and was ended; `text` is its summary."""

    def __init__(self, text):
        super().__init__("the test asked nothing")
        self.text = text


class Broker:
    """The driver's own session with the TCK's broker."""

    def __init__(self, host, port, host_id, client_id):
        import paho.mqtt.client as mqtt

        self.host_id = host_id
        self.state_topic = f"spBv1.0/STATE/{host_id}"
        self.inbox = Inbox()
        self.client = mqtt.Client(client_id=client_id, clean_session=True)
        self.client.on_message = lambda _c, _u, msg: self.inbox.add(msg.topic, msg.payload, msg.retain)
        self.client.connect(host, port, 30)
        self.client.loop_start()
        for topic in (RESULT, CONSOLE_PROMPT, LOG, self.state_topic):
            self.client.subscribe(topic, qos=1)

    def publish(self, topic, text):
        self.client.publish(topic, text.encode(), qos=1).wait_for_publish(timeout=10)

    def close(self):
        """
        DISCONNECT first: paho's loop does not stop while a QoS 1 publish awaits its PUBACK, and a
        broker that stopped answering never sends it.
        """
        self.client.disconnect()
        self.client.loop_stop()


# -------------------------------------------------------------------------------------------------
# The ingestion instance under test
# -------------------------------------------------------------------------------------------------
class Ingestion:
    """The command after `--`, started and stopped as each test needs. Its output is kept."""

    def __init__(self, command, env, log_path=None):
        self.command = command
        self.env = env
        self.process = None
        self.lines = deque(maxlen=200)
        self.log = open(log_path, "a", encoding="utf-8") if log_path else None  # noqa: SIM115

    def start(self):
        self.stop()
        self.process = subprocess.Popen(self.command, env=self.env, stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT)
        threading.Thread(target=self._read, args=(self.process,), daemon=True).start()

    def _read(self, process):
        for raw in process.stdout:
            line = raw.decode("utf-8", "replace")
            self.lines.append(line.rstrip())
            if self.log:
                self.log.write(line)
                self.log.flush()

    def stop(self, timeout=40):
        """SIGTERM, as a rollout stops the pod: the instance publishes its death and exits."""
        if self.process is None:
            return
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
            try:
                self.process.wait(timeout)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.process = None

    def tail(self, n=40):
        return list(self.lines)[-n:]


# -------------------------------------------------------------------------------------------------
# The stack the instance writes to
# -------------------------------------------------------------------------------------------------
class StackError(RuntimeError):
    """A read or write through the API failed."""


class Stack:
    """
    The driver's gateway and device, provisioned through the API at pinned ids, and what the stack
    says about them. Pinned, so a run that dies before teardown is repaired by the next one rather
    than refused on the primary key. The ids are the generated `sparkplug_id`s of the rows, so the
    simulated edge node publishes as them.
    """

    GATEWAY_UUID = "5f000000-0000-4000-8000-000000000001"
    DEVICE_UUID = "6f000000-0000-4000-8000-000000000001"
    CELL_NAME = "Sparkplug TCK Cell"
    GATEWAY_NAME = "Sparkplug_TCK_Gateway"
    DEVICE_NAME = "Sparkplug_TCK_Device"

    def __init__(self, base, apikey, token, request=None):
        self.base = base.rstrip("/")
        self.apikey = apikey
        self.token = token
        self.request = request or self._request

    def _request(self, method, path, payload=None, headers=None):
        """One PostgREST call, as the AAS fixture makes its own."""
        try:
            return aas_fixture._request(self.base, self.token, self.apikey, method, path, payload, headers)
        except (aas_fixture.FixtureError, OSError) as err:
            raise StackError(f"{method} {path}: {err}") from err

    def _upsert(self, table, row, on_conflict):
        return self.request("POST", f"/{table}?on_conflict={on_conflict}", row,
                            {"Prefer": "resolution=merge-duplicates,return=representation"})

    def provision(self):
        """{"group", "edge", "device"}: the ids the simulated edge node takes."""
        cells = self._upsert("cells", {"name": self.CELL_NAME}, "name")
        cell_id = cells[0]["id"] if cells else None
        gateway = self._upsert("gateways", {
            "id": self.GATEWAY_UUID, "name": self.GATEWAY_NAME, "cell_id": cell_id,
            "status": "OFFLINE", "deployment": "host",
        }, "id")[0]
        device = self._upsert("devices", {
            "id": self.DEVICE_UUID, "name": self.DEVICE_NAME, "gateway_id": self.GATEWAY_UUID,
            "status": "OFFLINE", "is_quarantined": False, "cell_id": cell_id, "location_scope": "cell",
        }, "id")[0]
        return {"group": gateway["sparkplug_group"], "edge": gateway["sparkplug_id"],
                "device": device["sparkplug_id"]}

    def teardown(self):
        """
        Remove what provision() made and what the births wrote. Best effort. The gateway's rebirth
        requests go with it (ON DELETE CASCADE).
        """
        device_sid = "dev" + self.DEVICE_UUID.replace("-", "")[:21]
        for path in (
            f"/asset_config?asset_id=eq.{device_sid}",
            f"/devices?id=eq.{self.DEVICE_UUID}",
            f"/gateways?id=eq.{self.GATEWAY_UUID}",
            f"/cells?name=eq.{urllib.parse.quote(self.CELL_NAME)}",
        ):
            try:
                self.request("DELETE", path)
            except StackError as err:
                print(f"  teardown: {err}")

    def request_rebirth(self):
        """Request Rebirth, as the gateway's drawer asks for it. One already waiting is enough."""
        try:
            self.request("POST", "/rpc/request_gateway_rebirth", {"p_gateway_id": self.GATEWAY_UUID})
        except StackError as err:
            if "already waiting" not in str(err):
                raise

    def gateway(self):
        rows = self.request("GET", f"/gateways?id=eq.{self.GATEWAY_UUID}&select=status,last_heartbeat")
        return rows[0] if rows else {}

    def devices(self):
        """Every device of the gateway, the driver's own included."""
        return self.request("GET", f"/devices?gateway_id=eq.{self.GATEWAY_UUID}&select=id,status") or []

    def went_offline(self, uuid, since):
        """Whether the audit trail holds a change of this row to OFFLINE recorded at or after `since`."""
        stamp = datetime.fromtimestamp(since, tz=timezone.utc).isoformat()
        rows = self.request("GET", f"/audit_trail?entity_id=eq.{uuid}"
                            f"&recorded_at=gte.{urllib.parse.quote(stamp)}"
                            "&select=recorded_at,status:new_data->>status")
        return any((row.get("status") or "").upper() == "OFFLINE" for row in rows or [])


# -------------------------------------------------------------------------------------------------
# The console prompts, answered from what the stack recorded
# -------------------------------------------------------------------------------------------------
# What EdgeSessionTerminationTest asks, in order, and what answers it. Aber holds no staleness per
# metric: a metric's value is held, and Uncertain, while its device or gateway is OFFLINE
# (i3x/address_space.py, value_quality()). So a "tags stale" prompt is answered by the status
# its "offline" twin reads. The TCK words the last prompt as the one before it.
EDGE_SESSION_PROMPTS = (
    ("after receiving an DDEATH", "Sparkplug Device associated with the Edge Node as offline", "device"),
    ("after receiving an DDEATH", "Sparkplug Device DBIRTH messages as STALE", "device"),
    ("after receiving an NDEATH", "mark the Edge Node as offline", "gateway"),
    ("after receiving an NDEATH", "previous NBIRTH as STALE", "gateway"),
    ("after receiving an NDEATH", "Sparkplug Devices associated with the Edge Node as offline", "devices"),
    ("after receiving an NDEATH", "Sparkplug Devices associated with the Edge Node as offline", "devices"),
)


def wait_until(check, timeout, step=0.5):
    """check()'s first truthy answer within `timeout` seconds, else its last answer."""
    deadline = time.time() + timeout
    while True:
        answer = check()
        if answer or time.time() >= deadline:
            return answer
        time.sleep(step)


def evidence(stack, subject, since, prompted_at, timeout=10):
    """
    (answer, why) for one EdgeSessionTermination prompt. `since` is when the test started, and
    `prompted_at` when the TCK announced the death the prompt is about. Clocks are the stack's and
    the driver's, 2 s apart at most.

    device:   the device reads OFFLINE, and the audit trail records its change to OFFLINE during
              the test, so a device the DBIRTH did not set ONLINE cannot pass. The record holds no
              time from the DDEATH payload, so the prompt's "using the timestamp in the DDEATH
              payload" is not judged here.
    gateway:  the gateway reads OFFLINE, its change is recorded during the test, and its
              last_heartbeat, the host's clock at the NDEATH, is no earlier than the prompt less 5 s.
    devices:  every device of the gateway is held to device's rule: it reads OFFLINE, and its change
              to OFFLINE is recorded during the test, so one already OFFLINE before it cannot pass.
    """
    if subject == "device":
        def dead():
            rows = [row for row in stack.devices() if row.get("id") == stack.DEVICE_UUID]
            return (bool(rows) and rows[0].get("status") == "OFFLINE"
                    and stack.went_offline(stack.DEVICE_UUID, since - 2))
        ok = wait_until(dead, timeout)
        return ok, ("the device reads OFFLINE, changed during the test" if ok else
                    "the device does not read OFFLINE, or no change to OFFLINE is recorded during the test")
    if subject == "gateway":
        def dead():
            row = stack.gateway()
            heartbeat = row.get("last_heartbeat")
            at = datetime.fromisoformat(heartbeat).timestamp() if heartbeat else 0
            return (row.get("status") == "OFFLINE" and at >= prompted_at - 5
                    and stack.went_offline(stack.GATEWAY_UUID, since - 2))
        ok = wait_until(dead, timeout)
        return ok, ("the gateway reads OFFLINE, at the host's time of the NDEATH" if ok else
                    "the gateway does not read OFFLINE, or not at the host's time of the NDEATH")
    rows, unproven = [], []

    def dead():
        rows[:] = stack.devices()
        unproven[:] = [row for row in rows if row.get("status") != "OFFLINE"
                       or not stack.went_offline(row.get("id"), since - 2)]
        return bool(rows) and not unproven
    ok = wait_until(dead, timeout)
    if ok:
        return ok, f"{len(rows)} device(s) of the gateway, each OFFLINE and changed during the test"
    return ok, ("not every device of the gateway reads OFFLINE with its change to OFFLINE recorded "
                f"during the test: {unproven or 'the gateway has no device'}")


# -------------------------------------------------------------------------------------------------
# The six tests
# -------------------------------------------------------------------------------------------------
class Run:
    """One run: the broker session, the instance, the stack if any, and the ids the tests take."""

    PROFILE = "host"  # NEW_TEST's profile; sparkplug_tck_edge.py's runs are "edge"
    END_WAIT_S = 20  # for the summary after END_TEST
    # Between a test that asked nothing and its second start, so that the stack's record of the
    # first (its edge node's NDEATH at END_TEST) falls before evidence()'s window, which reaches 2 s
    # back from NEW_TEST.
    RETRY_PAUSE_S = 5

    def __init__(self, broker, ingestion, stack, ids):
        self.broker = broker
        self.ingestion = ingestion
        self.stack = stack
        self.ids = ids
        self.started = 0.0
        self.mark = 0
        self.notes = []
        self.sent = []  # (time, topic, text) of each message the driver published

    # The instance ---------------------------------------------------------------------------------
    def host_offline(self):
        """
        Stop the instance, and wait for the broker to publish its will: then the broker has closed
        the session, so its disconnect cannot land inside the next test.
        """
        if self.ingestion.process is None:
            return
        since = self.broker.inbox.mark()
        birth = self.last_birth()
        self.ingestion.stop()
        if birth is not None:
            self.broker.inbox.wait(
                lambda topic, payload, _r: topic == self.broker.state_topic
                and state_of(payload) == (False, birth), since, 10)

    def last_birth(self):
        """The timestamp of the last online STATE the instance published, or None."""
        found = None
        for payload in self.broker.inbox.texts(self.broker.state_topic, 0):
            state = state_of(payload)
            if state and state[0]:
                found = state[1]
        return found

    def host_online(self, timeout=60):
        """Start the instance and wait for its online STATE."""
        since = self.broker.inbox.mark()
        self.ingestion.start()
        index, _ = self.broker.inbox.wait(
            lambda topic, payload, _r: topic == self.broker.state_topic
            and (state_of(payload) or (False,))[0], since, timeout)
        if index is None:
            raise RuntimeError("the instance published no online STATE within "
                               f"{timeout} s:\n    " + "\n    ".join(self.ingestion.tail()))

    # The TCK --------------------------------------------------------------------------------------
    def send(self, topic, text):
        self.sent.append((time.time(), topic, text))
        self.broker.publish(topic, text)

    def new_test(self, test, *params):
        self.started = time.time()
        self.mark = self.broker.inbox.mark()
        self.send(TEST_CONTROL, " ".join(("NEW_TEST", self.PROFILE, test, *params)))

    def end_test(self):
        self.send(TEST_CONTROL, "END_TEST")

    def prompt(self, timeout):
        """(arrival time, text) of the next console prompt, or (None, None) once the test has ended."""
        index, item = self.broker.inbox.wait(
            lambda topic, payload, _r: topic == CONSOLE_PROMPT or (topic == RESULT and b"OVERALL" in payload),
            self.mark, timeout)
        if index is None or item[1] == RESULT:
            return None, None
        self.mark = index + 1
        return item[0], item[2].decode("utf-8", "replace")

    def first_prompt(self, timeout):
        """
        prompt() for a test's first prompt. A test still running that asked nothing within `timeout`
        is ended here, and Stalled raised with its summary, so run_tests() can start it once more.
        """
        at, text = self.prompt(timeout)
        if text is None and self.summary(0) is None:
            self.notes.append(f"asked nothing within {timeout} s; END_TEST sent")
            raise Stalled(self.end_now())
        return at, text

    def reply(self, answer):
        self.send(CONSOLE_REPLY, answer)

    def summary(self, timeout):
        """The test's summary if the TCK sends it within `timeout`, else None."""
        index, item = self.broker.inbox.wait(
            lambda topic, payload, _r: topic == RESULT and b"OVERALL" in payload, self.mark, timeout)
        return None if index is None else item[2].decode("utf-8", "replace")

    def result(self, timeout):
        """The test's summary, ending the test first if it has not ended itself within `timeout`."""
        text = self.summary(timeout)
        if text is None:
            self.notes.append(f"did not end itself within {timeout} s; END_TEST sent")
            text = self.end_now()
        return text

    def end_now(self):
        """END_TEST, and the summary it brings."""
        self.end_test()
        text = self.summary(self.END_WAIT_S)
        if text is None:
            raise TckSilent("the TCK sent no result, even after END_TEST")
        return text

    def tck_log(self):
        return self.broker.inbox.texts(LOG, self.mark)

    def exchange(self, since, since_time):
        """
        (time, "->" or "<-", topic, text) of each message the driver sent from `since_time` and
        received from inbox index `since`, in time order.
        """
        got = [(at, "<-", topic, payload.decode("utf-8", "replace"))
               for at, topic, payload, _ in self.broker.inbox.since(since)]
        sent = [(at, "->", topic, text) for at, topic, text in self.sent if at >= since_time]
        return sorted(got + sent, key=lambda line: line[0])

    # Each test, as its console instructions describe it ---------------------------------------------
    def SessionEstablishmentTest(self):
        self.host_offline()
        self.new_test("SessionEstablishmentTest", self.broker.host_id)
        self.ingestion.start()
        return self.result(60)

    def SessionTerminationTest(self):
        self.host_offline()
        self.new_test("SessionTerminationTest", self.broker.host_id)
        self.host_online()
        self.ingestion.stop()
        return self.result(30)

    def MultipleBrokerTest(self):
        self.host_offline()
        self.new_test("MultipleBrokerTest", self.broker.host_id, NO_SECOND_BROKER)
        self.ingestion.start()
        return self.result(60)

    def EdgeSessionTerminationTest(self):
        self.host_offline()
        self.host_online()
        ids = self.ids
        self.new_test("EdgeSessionTerminationTest", self.broker.host_id, ids["group"], ids["edge"], ids["device"])
        for asked, (death, words, subject) in enumerate(EDGE_SESSION_PROMPTS):
            at, text = self.prompt(30) if asked else self.first_prompt(30)
            if text is None:
                self.notes.append("no further prompt arrived")
                break
            if death not in text or words not in text:
                self.notes.append(f"an unexpected prompt, answered FAIL: {text}")
                self.reply(FAIL)
                continue
            try:
                ok, why = evidence(self.stack, subject, self.started, at)
            except StackError as err:
                ok, why = False, f"the stack could not be read: {err}"
            self.notes.append(f"{'PASS' if ok else 'FAIL'}: {words} -- {why}")
            self.reply(PASS if ok else FAIL)
        return self.result(30)

    def MessageOrderingTest(self):
        self.host_offline()
        self.host_online()
        ids = self.ids
        self.new_test("MessageOrderingTest", self.broker.host_id, ids["group"], ids["edge"], ids["device"],
                      str(REORDER_TIMEOUT_MS))
        return self.result(90)

    def SendCommandTest(self):
        self.host_offline()
        self.host_online()
        ids = self.ids
        self.new_test("SendCommandTest", self.broker.host_id, ids["group"], ids["edge"], ids["device"])
        at, text = self.first_prompt(30)
        if text is not None and "edge rebirth" in text:
            self.stack.request_rebirth()
            self.notes.append("asked for the rebirth through request_gateway_rebirth()")
            at, text = self.prompt(30)
        if text is not None:
            # The command that updates a metric value, then the device rebirth and the device
            # command: ingestion sends none of them (EXPECTED says why).
            self.notes.append(f"not answered: {text}")
            self.end_test()
        return self.result(30)


class Transcript:
    """Each test's exchange with the TCK, appended to a file as the test ends, for CI to keep."""

    def __init__(self, path):
        self.path = path

    def write(self, title, lines, notes):
        with open(self.path, "a", encoding="utf-8") as out:
            out.write(f"=== {title}\n")
            for at, way, topic, text in lines:
                stamp = datetime.fromtimestamp(at, tz=timezone.utc).strftime("%H:%M:%S.%f")[:-3]
                out.write(f"{stamp} {way} {topic}: " + text.rstrip().replace("\n", "\n    ") + "\n")
            out.writelines(f"  note: {note}\n" for note in notes)


def attempt(run, test, title, transcript=None):
    """One start of `test`: its summary. Its notes are printed, and its exchange written, as it ends."""
    run.notes = []
    since, since_time = run.broker.inbox.mark(), time.time()
    try:
        return getattr(run, test)()
    finally:
        for note in run.notes:
            print(f"  {note}")
        if transcript:
            transcript.write(title, run.exchange(since, since_time), run.notes)


def run_test(run, test, spent, transcript=None):
    """
    `test`'s summary. A test that asked nothing is started once more if spent() allows, and the
    second start's summary is the one judged: a second stall fails as the first would have.
    """
    try:
        return attempt(run, test, test, transcript)
    except Stalled as stall:
        if spent():
            print("  not started again: the run's budget is spent")
            return stall.text
    print("  started once more: a test that asked nothing has tested nothing", flush=True)
    time.sleep(run.RETRY_PAUSE_S)
    print(f"--- {test}, once more", flush=True)
    try:
        return attempt(run, test, f"{test}, once more", transcript)
    except Stalled as stall:
        return stall.text


def run_tests(run, tests, budget=None, transcript=None, expected=None):
    """
    (problems, lines) over the tests named, each judged as it reports, against `expected` (EXPECTED
    when None; sparkplug_tck_edge.py gives its own). No test starts once `budget`
    seconds have passed, nor after the TCK has stopped answering. A test that asked nothing is
    started once more within the budget (run_test()).
    """
    problems, lines = [], []
    started = time.monotonic()

    def spent():
        return budget is not None and time.monotonic() - started > budget

    for at, test in enumerate(tests):
        if spent():
            problems.append(f"not run, the run's {budget} s spent: {', '.join(tests[at:])}")
            break
        print(f"--- {test}", flush=True)
        try:
            text = run_test(run, test, spent, transcript)
        except TckSilent as err:
            problems.append(f"{test}: {err}; not run after it: {', '.join(tests[at + 1:]) or 'none'}")
            problems.extend(f"{test}: TCK log: {line}" for line in run.tck_log()[-5:])
            break
        except Exception as err:  # noqa: BLE001 -- one test's fault is reported, and the rest still run
            problems.append(f"{test}: the driver could not run it: {err}")
            run.end_test()
            continue
        name, results, overall = parse_summary(text)
        print(f"  {name or test}: OVERALL {overall}")
        for assertion, result in sorted(results.items()):
            print(f"    {assertion}: {result}")
        found, said = judge(test, results, expected)
        if not results:
            found.extend(f"{test}: TCK log: {line}" for line in run.tck_log()[-5:])
        problems.extend(found)
        lines.extend(said)
        for line in said:
            print(line)
    return problems, lines


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    command = argv[argv.index("--") + 1:] if "--" in argv else []
    argv = argv[:argv.index("--")] if "--" in argv else argv

    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    sub = parser.add_subparsers(dest="action", required=True)
    get = sub.add_parser("unpack", help="check the TCK release and unpack its HiveMQ extension")
    get.add_argument("zip", help="the release, as downloaded from TCK_URL")
    get.add_argument("into", help="the folder to unpack sparkplug-tck/ into")
    go = sub.add_parser("run", help="drive the Host Application tests against an ingestion instance")
    go.add_argument("--broker", required=True, help="HOST:PORT of HiveMQ CE with the TCK extension")
    go.add_argument("--host-id", required=True, help="the instance's PRIMARY_HOST_ID")
    go.add_argument("--api", help="the gateway URL of the stack the instance writes to")
    go.add_argument("--apikey", default="", help="the publishable key, for --api")
    go.add_argument("--token", default="", help="an Administrator's access token, for --api")
    go.add_argument("--tests", default=",".join(TESTS), help="which tests, comma-separated")
    go.add_argument("--log", help="a file to append the instance's output to")
    go.add_argument("--transcript", help="a file to append each test's exchange with the TCK to")
    go.add_argument("--budget", type=int, default=RUN_BUDGET_S,
                    help="seconds after which no further test starts")
    args = parser.parse_args(argv)

    if args.action == "unpack":
        print(f"unpacked {unpack(Path(args.zip).read_bytes(), args.into)}")
        return 0

    tests = [t for t in args.tests.split(",") if t]
    unknown = [t for t in tests if t not in TESTS]
    if unknown or not command:
        print(f"unknown test(s) {unknown}" if unknown else "give the instance's command after --")
        return 2
    if not args.api and set(tests) & set(NEEDS_STACK):
        print(f"{', '.join(t for t in tests if t in NEEDS_STACK)} need --api, --apikey and --token")
        return 2

    host, _, port = args.broker.rpartition(":")
    env = dict(os.environ, MQTT_HOST=host, MQTT_PORT=port, PRIMARY_HOST_ID=args.host_id,
               MQTT_TLS_ENABLED="false")
    env.setdefault("MQTT_USER", "aber-tck")
    env.setdefault("MQTT_PASSWORD", "not-a-real-password")

    stack = Stack(args.api, args.apikey, args.token) if args.api else None
    ingestion = Ingestion(command, env, args.log)
    broker = None
    try:
        ids = stack.provision() if stack else dict(DEFAULT_IDS)
        client_id = driver_client_id(EDGE_CLIENT_ID.format(**ids))
        print(f"TCK {TCK_VERSION} on {args.broker}; host '{args.host_id}'; edge node "
              f"{ids['group']}/{ids['edge']}, device {ids['device']}; the driver is '{client_id}'")
        broker = Broker(host, int(port), args.host_id, client_id)
        problems, _ = run_tests(Run(broker, ingestion, stack, ids), tests, args.budget,
                                Transcript(args.transcript) if args.transcript else None)
    finally:
        ingestion.stop()
        if stack:
            stack.teardown()
        if broker:
            broker.close()

    if problems:
        print("\nFAILED:")
        for problem in problems:
            print(f"  {problem}")
        print("\nThe instance's last lines:\n    " + "\n    ".join(ingestion.tail()))
        return 1
    print(f"\nSparkplug TCK {TCK_VERSION}, Host Application profile: as recorded.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
