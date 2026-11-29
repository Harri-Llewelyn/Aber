# suite:
#   lanes: stack
#   why: 0346 and aas-api -- that a served shell's Asset Interfaces Description has a SparkplugB
#     interface at the broker an enrolled appliance dials, protobuf, whose every form is the device's
#     DDATA topic as device_sparkplug_topics names it: the issued id for a device that publishes it,
#     its own id for one admitted from Quarantine, and no interface for a device with no gateway. A
#     wrong topic sends a consumer to a topic nothing publishes on.

"""
A shell's Asset Interfaces Description names the device's Sparkplug topic (0346), against a running
stack.

The suite provisions its own gateway, three devices at pinned ids (never the conformance fixture's, so
the other AAS suites see the device they expect) and a schema that models two metrics:

  * one that publishes its issued id;
  * one admitted from Quarantine, which publishes an id of its own (`reported_identity`);
  * one with no gateway.

It reads each shell's Asset Interfaces Description through aas-api, and the topic through the view
as the same person, and removes everything it made. Skipped with no reachable stack, and the
interface's tests are skipped when the stack gives enrolment no broker host an appliance could dial.

Run:  python supabase/functions/aas-api/test_the_interfaces_description_names_a_device_s_sparkplug_topic.py
"""
import base64
import http.client
import json
import os
import sys
import unittest
import urllib.parse
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "test-harness"))
import aas_fixture  # noqa: E402
import stack_sign_in  # noqa: E402

SUPABASE_URL = os.getenv("SUPABASE_URL", "http://127.0.0.1:54321")
PUBLISHABLE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
DEMO_EMAIL = os.getenv("AAS_TEST_EMAIL", "admin@aber.local")
DEMO_PASSWORD = os.getenv("AAS_TEST_PASSWORD", "aber123")

API = f"{SUPABASE_URL}/functions/v1/aas-api"
EXPORT = f"{SUPABASE_URL}/functions/v1/aas-export"

# Each differs within the first 21 hex characters, which its sparkplug_id is made of.
GATEWAY_UUID = "1d034600-0000-4000-8000-000000000001"
ISSUED_UUID = "2d034601-0000-4000-8000-000000000001"
ADMITTED_UUID = "2d034602-0000-4000-8000-000000000001"
LOOSE_UUID = "2d034603-0000-4000-8000-000000000001"
REPORTED_ID = "AID_Vendor_Mill_0346"
SCHEMA_NAME = "AID_Sparkplug_Schema_0346"
METRICS = ["Systems/TEMPERATURE", "PART_COUNT"]


def b64url(value):
    return base64.urlsafe_b64encode(value.encode()).decode().rstrip("=")


def call(method, url, token, payload=None):
    """(status, parsed JSON) for one request to the stack: the URL is split and connected to, not opened."""
    parts = urllib.parse.urlsplit(url)
    connect = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    headers = {"apikey": PUBLISHABLE_KEY, "Authorization": f"Bearer {token}"}
    body = None
    if payload is not None:
        body = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    connection = connect(parts.hostname, parts.port, timeout=45)
    try:
        connection.request(method, parts.path + (f"?{parts.query}" if parts.query else ""), body=body, headers=headers)
        response = connection.getresponse()
        raw = response.read() or b"{}"
        try:
            return response.status, json.loads(raw)
        except json.JSONDecodeError:
            return response.status, {"raw": raw.decode(errors="replace")}
    except OSError:
        return 0, {}
    finally:
        connection.close()


def sign_in():
    try:
        status, data = stack_sign_in.password_grant(SUPABASE_URL, PUBLISHABLE_KEY, DEMO_EMAIL, DEMO_PASSWORD)
    except OSError:
        return None
    return data.get("access_token") if status == 200 and isinstance(data, dict) else None


TOKEN = sign_in()
LIVE = TOKEN is not None and bool(PUBLISHABLE_KEY)
SKIP_REASON = "no reachable stack, or no publishable key to reach it with"


def rest(method, path, payload=None):
    return aas_fixture._request(SUPABASE_URL, TOKEN, PUBLISHABLE_KEY, method, path, payload)


def upsert(table, payload):
    return aas_fixture._upsert(SUPABASE_URL, TOKEN, PUBLISHABLE_KEY, table, payload, on_conflict="id")


def provision():
    """The gateway, the three devices and the schema, attached to each device."""
    upsert("gateways", {"id": GATEWAY_UUID, "name": "AID_Sparkplug_Gateway_0346", "status": "ONLINE", "deployment": "host"})
    for device_id, name, gateway_id, source, reported in (
        (ISSUED_UUID, "AID_Sparkplug_Issued_0346", GATEWAY_UUID, "sparkplug_id", None),
        (ADMITTED_UUID, "AID_Sparkplug_Admitted_0346", GATEWAY_UUID, "reported_identity", REPORTED_ID),
        (LOOSE_UUID, "AID_Sparkplug_Loose_0346", None, "reported_identity", "AID_Loose_0346"),
    ):
        upsert("devices", {
            "id": device_id, "name": name, "gateway_id": gateway_id, "status": "OFFLINE",
            "is_quarantined": False, "identity_source": source, "reported_identity": reported,
        })
    schema = aas_fixture._upsert(SUPABASE_URL, TOKEN, PUBLISHABLE_KEY, "schemas", {
        "schema_name": SCHEMA_NAME,
        "description": "Subject of the Sparkplug interface suite. Provisioned at runtime.",
        "schema_definition": {"type": "object", "properties": {m: {"type": "number"} for m in METRICS}},
        "status": "active",
    }, on_conflict="schema_name")[0]
    for device_id in (ISSUED_UUID, ADMITTED_UUID, LOOSE_UUID):
        if not rest("GET", f"/device_submodels?device_id=eq.{device_id}&schema_id=eq.{schema['id']}&select=id"):
            rest("POST", "/device_submodels", {"device_id": device_id, "schema_id": schema["id"]})


def teardown():
    """Best effort: each row this suite made, the attachments first."""
    for device_id in (ISSUED_UUID, ADMITTED_UUID, LOOSE_UUID):
        for path in (f"/device_submodels?device_id=eq.{device_id}", f"/devices?id=eq.{device_id}"):
            try:
                rest("DELETE", path)
            except aas_fixture.FixtureError:
                pass
    for path in (f"/gateways?id=eq.{GATEWAY_UUID}", f"/schemas?schema_name=eq.{SCHEMA_NAME}"):
        try:
            rest("DELETE", path)
        except aas_fixture.FixtureError:
            pass


def interfaces_description(device_id):
    """(status, body) of the device's Asset Interfaces Description, by the id its shell names."""
    status, body = call("POST", EXPORT, TOKEN, {"device_id": device_id})
    assert status == 200, f"export {status}: {body}"
    shell_id = body["aas"]["assetAdministrationShells"][0]["id"]
    return call("GET", f"{API}/submodels/{b64url(shell_id.removesuffix('/shell') + '/submodel/AssetInterfacesDescription')}", TOKEN)


def sparkplug_interface(device_id):
    status, aid = interfaces_description(device_id)
    if status != 200:
        return None
    return next((e for e in aid["submodelElements"] if e["idShort"] == "SparkplugB"), None)


def at(node, path):
    for id_short in path.split("."):
        node = next(e for e in node["value"] if e.get("idShort") == id_short)
    return node


def topic_of(device_id):
    rows = rest("GET", f"/device_sparkplug_topics?device_id=eq.{device_id}&select=*")
    assert len(rows) == 1, rows
    return rows[0]


def href_of(topic):
    return "/" + "/".join(urllib.parse.quote(level, safe="") for level in topic.split("/"))


@unittest.skipUnless(LIVE, SKIP_REASON)
class TestTheSparkplugInterface(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.addClassCleanup(teardown)
        teardown()
        provision()
        cls.issued = sparkplug_interface(ISSUED_UUID)
        cls.gateway = rest("GET", f"/gateways?id=eq.{GATEWAY_UUID}&select=sparkplug_id,sparkplug_group,observed_sparkplug_group")[0]

    def setUp(self):
        if self.issued is None:
            self.skipTest("no SparkplugB interface: this stack gives enrolment no broker host an appliance "
                          "could dial (MQTT_PUBLIC_HOST unset, or a name only the stack resolves)")

    def assert_read_at(self, interface, topic):
        properties = at(interface, "InteractionMetadata.properties")["value"]
        self.assertEqual(sorted(at(p, "key")["value"] for p in properties), sorted(METRICS))
        for p in properties:
            self.assertEqual(at(p, "forms.href")["value"], href_of(topic), p["idShort"])
            self.assertEqual(at(p, "forms.contentType")["value"], "application/x-protobuf", p["idShort"])
            self.assertEqual(
                [at(p, f"forms.{name}")["value"] for name in ("mqv_controlPacket", "mqv_retain", "mqv_qos")],
                ["subscribe", "false", "0"],
            )

    def test_its_base_is_the_broker_an_appliance_dials_over_tls(self):
        base = at(self.issued, "EndpointMetadata.base")["value"]
        self.assertTrue(base.startswith("mqtts://"), base)
        self.assertEqual(at(self.issued, "EndpointMetadata.contentType")["value"], "application/x-protobuf")

    def test_a_device_that_publishes_its_issued_id_is_read_at_its_issued_topic(self):
        row = topic_of(ISSUED_UUID)
        device = rest("GET", f"/devices?id=eq.{ISSUED_UUID}&select=sparkplug_id")[0]
        group = self.gateway["observed_sparkplug_group"] or self.gateway["sparkplug_group"]
        self.assertEqual(
            row["ddata_topic"],
            f"spBv1.0/{group}/DDATA/{self.gateway['sparkplug_id']}/{device['sparkplug_id']}",
        )
        self.assert_read_at(self.issued, row["ddata_topic"])

    def test_a_device_admitted_from_quarantine_is_read_at_the_id_it_publishes(self):
        row = topic_of(ADMITTED_UUID)
        self.assertEqual(row["topic_device_id"], REPORTED_ID)
        self.assertTrue(row["ddata_topic"].endswith(f"/DDATA/{self.gateway['sparkplug_id']}/{REPORTED_ID}"), row)
        self.assert_read_at(sparkplug_interface(ADMITTED_UUID), row["ddata_topic"])

    def test_a_device_with_no_gateway_has_no_sparkplug_interface(self):
        self.assertIsNone(topic_of(LOOSE_UUID)["ddata_topic"])
        self.assertIsNone(sparkplug_interface(LOOSE_UUID))

    def test_its_description_says_a_consumer_needs_the_device_s_birth(self):
        [text] = self.issued["description"]
        self.assertEqual(text["language"], "en")
        self.assertIn("Sparkplug B protobuf", text["text"])
        self.assertIn("DBIRTH", text["text"])


if __name__ == "__main__":
    unittest.main()
