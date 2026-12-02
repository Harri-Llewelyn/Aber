"""
Eclipse's Sparkplug TCK against the broker Aber ships: the MQTT Broker profile's CompliantBrokerTest.

    python test-harness/sparkplug_tck_broker.py prepare DIR
    python test-harness/sparkplug_tck_broker.py run --tck HOST:PORT --target HOST:PORT
        --shipped HOST:PORT --anonymous HOST:PORT

The test's MQTT clients carry no username or password, and Aber's Mosquitto refuses an anonymous
client. So `prepare` writes, into DIR, the broker to judge: `mosquitto.conf`, the repository's
mosquitto/mosquitto.conf unchanged with one listener appended that admits anonymous clients
(TCK_LISTENER), and `dynamic-security.json`, the repository's roles with a group for those clients.
The group's one role reaches single-level topics, the test's, and no platform topic. It prints the
image to run it on, the one the chart pins. test-harness/README.md, "The MQTT Broker profile", says
why this judges the shipped broker.

`run` first checks that the shipped listener (--shipped) refuses an anonymous client and the TCK's
(--anonymous) admits one. It then publishes NEW_TEST broker CompliantBrokerTest on the TCK's broker
(--tck), naming --target, the TCK's listener as the TCK's broker reaches it, and judges the summary
as sparkplug_tck.py judges the Host Application profile's: every assertion PASS but those EXPECTED
records, and each of ASSERTIONS reported.
"""
import argparse
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sparkplug_tck as tck  # noqa: E402  -- after sys.path, by necessity; the session and the verdict are its

REPO = Path(__file__).resolve().parent.parent
CONF = REPO / "mosquitto" / "mosquitto.conf"
ROLES = REPO / "mosquitto" / "dynsec-roles.json"
VALUES = REPO / "deploy" / "helm" / "aber" / "values.yaml"

# The listener the TCK's clients connect to. Mosquitto 2.1's listener_allow_anonymous admits anonymous
# clients on it alone: the file's global allow_anonymous false and its Dynamic Security plugin still
# apply to every listener, this one included, and per_listener_settings stays off.
TCK_LISTENER = 1885
APPENDED = (
    "\n# The Sparkplug TCK's listener, for CI and a run by hand only (test-harness/sparkplug_tck_broker.py).\n"
    f"listener {TCK_LISTENER} 0.0.0.0\n"
    "listener_allow_anonymous true\n"
)

# The group an anonymous client is checked against, and its one role. `+` is every single-level topic:
# the test's are one level each, 32 hex characters, and no platform topic is a single level.
TCK_GROUP = "sparkplug-tck"
TCK_ACLS = [{"acltype": acltype, "topic": "+", "allow": True}
            for acltype in ("publishClientSend", "publishClientReceive", "subscribePattern")]

TESTS = ("CompliantBrokerTest",)
# What CompliantBrokerTest asserts, each of which must be reported.
ASSERTIONS = ("conformance-mqtt-qos0", "conformance-mqtt-qos1", "conformance-mqtt-retained",
              "conformance-mqtt-will-messages")
# {test: {assertion: (result, why)}}: what the broker reports that is not PASS, as measured. Nothing.
EXPECTED = {"CompliantBrokerTest": {}}
NOT_APPLICABLE = {
    "AwareBrokerTest": (
        "Mosquitto keeps no $sparkplug/certificates/ copy of NBIRTH and DBIRTH, and Sparkplug Aware "
        "is optional for a conformant MQTT Server; TCK 3.0.0's test also reads its subscriber and the "
        "edge node's NDEATH from the HiveMQ it runs inside, so it judges only that broker"
    ),
}

# The test starts 5 s after NEW_TEST and ends itself; each of its four checks waits up to 60 s for
# what it does not receive.
RESULT_WAIT_S = 300
END_WAIT_S = 20


# -------------------------------------------------------------------------------------------------
# The broker to judge
# -------------------------------------------------------------------------------------------------
def broker_conf(conf_text):
    """The repository's mosquitto.conf, unchanged, with the TCK's listener appended."""
    return conf_text + ("" if conf_text.endswith("\n") else "\n") + APPENDED


def dynsec_document(policy):
    """
    The Dynamic Security document from dynsec-roles.json's `policy`: its defaultACLAccess and roles
    (each ACL without its `why`), no client, and the TCK's group as the anonymous group.
    """
    roles = [{**{k: v for k, v in role.items() if k != "acls"},
              "acls": [{k: v for k, v in acl.items() if k != "why"} for acl in role.get("acls", [])]}
             for role in policy["roles"]]
    roles.append({"rolename": TCK_GROUP, "textDescription": "The Sparkplug TCK's anonymous clients.",
                  "acls": TCK_ACLS})
    return {
        "defaultACLAccess": policy["defaultACLAccess"],
        "clients": [],
        "groups": [{"groupname": TCK_GROUP, "roles": [{"rolename": TCK_GROUP}]}],
        "roles": roles,
        "anonymousGroup": TCK_GROUP,
    }


def mosquitto_image(values_text):
    """The broker image the chart pins in values.yaml, as scripts/check-broker-config.mjs reads it."""
    found = re.search(r"repository:\s*eclipse-mosquitto\s*\n\s*tag:\s*[\"']?([^\s\"']+)", values_text)
    if not found:
        raise ValueError("values.yaml pins no eclipse-mosquitto image")
    return f"eclipse-mosquitto:{found.group(1)}"


def prepare(into):
    """Write the conf and the document under `into`, and return the image to run them on."""
    into = Path(into)
    into.mkdir(parents=True, exist_ok=True)
    (into / "mosquitto.conf").write_text(broker_conf(CONF.read_text(encoding="utf-8")), encoding="utf-8",
                                         newline="\n")
    document = dynsec_document(json.loads(ROLES.read_text(encoding="utf-8")))
    (into / "dynamic-security.json").write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8",
                                                newline="\n")
    return mosquitto_image(VALUES.read_text(encoding="utf-8"))


# -------------------------------------------------------------------------------------------------
# The run
# -------------------------------------------------------------------------------------------------
def connack(host, port, timeout=10):
    """The CONNACK return code an anonymous MQTT 3.1.1 client gets from host:port, or None."""
    import paho.mqtt.client as mqtt

    got = []
    client = mqtt.Client(client_id=f"aber-tck-broker-probe-{port}", clean_session=True)
    client.on_connect = lambda _c, _u, _f, rc: got.append(rc)
    try:
        client.connect(host, port, 30)
    except OSError:
        return None
    client.loop_start()
    deadline = time.time() + timeout
    while not got and time.time() < deadline:
        time.sleep(0.1)
    client.disconnect()
    client.loop_stop()
    return got[0] if got else None


def listeners(shipped, anonymous, probe=None):
    """Problems with the two listeners: the shipped one must refuse an anonymous client, the TCK's admit one."""
    probe = probe or connack
    problems = []
    refused = probe(*shipped)
    if refused is None:
        problems.append(f"the shipped listener {shipped[0]}:{shipped[1]} did not answer")
    elif refused == 0:
        problems.append(f"the shipped listener {shipped[0]}:{shipped[1]} admits an anonymous client, "
                        "so the run would not judge the broker Aber ships")
    admitted = probe(*anonymous)
    if admitted is None:
        problems.append(f"the TCK's listener {anonymous[0]}:{anonymous[1]} did not answer")
    elif admitted != 0:
        problems.append(f"the TCK's listener {anonymous[0]}:{anonymous[1]} refused an anonymous client "
                        f"(CONNACK {admitted})")
    return problems


def judge(test, results):
    """(problems, lines): sparkplug_tck.judge() against EXPECTED, and each of ASSERTIONS reported."""
    problems, lines = tck.judge(test, results, EXPECTED)
    if results:
        problems.extend(f"{test}: {assertion} was not reported" for assertion in ASSERTIONS
                        if assertion not in results)
    return problems, lines


def compliant(broker, target, wait=RESULT_WAIT_S, end_wait=END_WAIT_S):
    """CompliantBrokerTest against `target` (host, port): (problems, lines)."""
    mark = broker.inbox.mark()
    broker.publish(tck.TEST_CONTROL, f"NEW_TEST broker CompliantBrokerTest {target[0]} {target[1]}")

    def summary(timeout):
        _, item = broker.inbox.wait(lambda topic, payload, _r: topic == tck.RESULT and b"OVERALL" in payload,
                                    mark, timeout)
        return None if item is None else item[2].decode("utf-8", "replace")

    text = summary(wait)
    if text is None:
        broker.publish(tck.TEST_CONTROL, "END_TEST")
        text = summary(end_wait)
    if text is None:
        return (["CompliantBrokerTest: the TCK sent no result, even after END_TEST"]
                + [f"CompliantBrokerTest: TCK log: {line}" for line in broker.inbox.texts(tck.LOG, mark)[-5:]]), []
    name, results, overall = tck.parse_summary(text)
    print(f"  {name or 'CompliantBrokerTest'}: OVERALL {overall}")
    for assertion, result in sorted(results.items()):
        print(f"    {assertion}: {result}")
    problems, lines = judge("CompliantBrokerTest", results)
    if not results:
        problems.extend(f"CompliantBrokerTest: TCK log: {line}" for line in broker.inbox.texts(tck.LOG, mark)[-5:])
    return problems, lines


def address(text):
    host, _, port = text.rpartition(":")
    return host, int(port)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    sub = parser.add_subparsers(dest="action", required=True)
    make = sub.add_parser("prepare", help="write the broker's conf and document, and print its image")
    make.add_argument("into", help="the folder to write mosquitto.conf and dynamic-security.json into")
    go = sub.add_parser("run", help="run CompliantBrokerTest against the TCK's listener")
    go.add_argument("--tck", required=True, help="HOST:PORT of HiveMQ CE with the TCK extension")
    go.add_argument("--target", required=True, help="HOST:PORT of the TCK's listener, as HiveMQ reaches it")
    go.add_argument("--shipped", required=True, help="HOST:PORT of the broker's shipped listener, 1883")
    go.add_argument("--anonymous", required=True, help=f"HOST:PORT of the TCK's listener, {TCK_LISTENER}")
    args = parser.parse_args(argv)

    if args.action == "prepare":
        print(prepare(args.into))
        return 0

    print(f"TCK {tck.TCK_VERSION}, MQTT Broker profile, against {args.target}")
    problems = listeners(address(args.shipped), address(args.anonymous))
    if not problems:
        print(f"  {args.shipped} refuses an anonymous client and {args.anonymous} admits one")
        tck_host, tck_port = address(args.tck)
        broker = tck.Broker(tck_host, tck_port, "AberTCKBroker", "aber-tck-broker-driver")
        try:
            found, lines = compliant(broker, address(args.target))
        finally:
            broker.close()
        problems.extend(found)
        for line in lines:
            print(line)
    for test, why in NOT_APPLICABLE.items():
        print(f"  {test}: not applicable -- {why}")

    if problems:
        print("\nFAILED:")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print(f"\nSparkplug TCK {tck.TCK_VERSION}, MQTT Broker profile: Sparkplug compliant, as recorded.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
