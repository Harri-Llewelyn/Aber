# suite:
#   lanes: stack
#   why: The i3X server's MCP endpoint against a running stack: the token check, PostgREST as the
#     caller and the tools' reads together, which only the real path has. Issues a one-day token for
#     the Read-only API client, as Issue Token does, and drives the endpoint in both eras with it:
#     the tool list, a fleet count, and the Audit Trail it may not read. A dashboard session and no
#     token are refused with a 401 naming the metadata, which is served without a token. The token
#     is revoked at the end.

"""
An MCP host reads the site as its token, through the i3X server's endpoint, against a running stack.

As the seeded Administrator this issues a one-day token for the Read-only API client through
mint-service-token, as the page's Issue Token does, and calls /mcp with it as a host would. The
dev cluster's values switch the endpoint on; where it is off this skips, or fails under
REQUIRE_SEEDED_ACCOUNTS. Each run leaves one TOKEN_MINTED and one TOKEN_REVOKED row in the Audit
Trail, as an Issue Token and a Revoke on the page would.

    python i3x/test_an_mcp_host_reads_the_site_as_its_token.py
"""
import http.client
import json
import os
import sys
import unittest
from urllib.parse import urlsplit

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "test-harness"))
import stack_sign_in  # noqa: E402  -- waits out the lane's shared sign-in limit

SUPABASE_URL = os.getenv("SUPABASE_URL", "http://127.0.0.1:54321")
PUBLISHABLE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
I3X_BASE_URL = os.getenv("I3X_BASE_URL", "http://localhost:8090").rstrip("/")
PASSWORD = os.getenv("ABER_SEED_PASSWORD", "aber123")
EMAIL = "admin@aber.local"
READ_ONLY_CLIENT = "b0000000-0000-4000-8000-000000000001"
STRICT = os.getenv("REQUIRE_SEEDED_ACCOUNTS", "").lower() in ("1", "true", "yes")
MCP = I3X_BASE_URL + "/mcp"
METADATA = I3X_BASE_URL + "/.well-known/oauth-protected-resource/mcp"
CURRENT = "2026-07-28"
EARLIER = "2025-11-25"
ENVELOPE = {"io.modelcontextprotocol/protocolVersion": CURRENT, "io.modelcontextprotocol/clientCapabilities": {}}


def request(url, method="GET", token=None, body=None, headers=None, apikey=False):
    """(status, response headers, parsed JSON or text) for one call to the stack."""
    sent = {"apikey": PUBLISHABLE_KEY} if apikey else {}
    if token:
        sent["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        sent["Content-Type"] = "application/json"
        sent["Accept"] = "application/json, text/event-stream"
    sent.update(headers or {})
    parts = urlsplit(url)
    connection = {"http": http.client.HTTPConnection, "https": http.client.HTTPSConnection}[parts.scheme]
    conn = connection(parts.netloc, timeout=30)
    try:
        conn.request(method, parts.path + (f"?{parts.query}" if parts.query else ""), body=data, headers=sent)
        response = conn.getresponse()
        status, got, text = response.status, dict(response.getheaders()), response.read().decode()
    finally:
        conn.close()
    try:
        return status, got, json.loads(text) if text else None
    except ValueError:
        return status, got, text


def unavailable(reason):
    if STRICT:
        raise AssertionError(reason)
    raise unittest.SkipTest(reason)


def sign_in():
    status, body = stack_sign_in.password_grant(SUPABASE_URL, PUBLISHABLE_KEY, EMAIL, PASSWORD)
    if status == stack_sign_in.NO_SUCH_ACCOUNT:
        unavailable(f"could not sign in as {EMAIL} ({status}); the seed personas are absent")
    if status != 200:
        raise AssertionError(stack_sign_in.describe(EMAIL, status, body))
    return body["access_token"]


class AnMcpHostReadsTheSiteAsItsToken(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        try:
            status, _, _ = request(f"{I3X_BASE_URL}/v1/info")
        except OSError as exc:
            unavailable(f"the i3X server at {I3X_BASE_URL} could not be reached: {exc}")
        if status != 200:
            unavailable(f"the i3X server at {I3X_BASE_URL} answered {status}")
        status, _, cls.metadata = request(METADATA)
        if status == 404:
            unavailable("the i3X server's MCP endpoint is switched off (i3xService.mcp.enabled)")
        cls.admin = sign_in()
        status, _, minted = request(f"{SUPABASE_URL}/functions/v1/mint-service-token", method="POST", apikey=True,
                                    token=cls.admin, body={"principal_id": READ_ONLY_CLIENT, "days": 1})
        if status != 200:
            raise AssertionError(f"no token was issued: {status} {minted}")
        cls.token, cls.jti = minted["token"], minted["jti"]
        cls.addClassCleanup(cls.revoke)

    @classmethod
    def revoke(cls):
        status, _, body = request(f"{SUPABASE_URL}/rest/v1/rpc/revoke_service_token", method="POST",
                                  apikey=True, token=cls.admin, body={"p_jti": cls.jti})
        if status != 200:
            raise AssertionError(f"the token could not be revoked: {body}")

    def current(self, method, params, name=None):
        headers = {"MCP-Protocol-Version": CURRENT, "Mcp-Method": method}
        if name:
            headers["Mcp-Name"] = name
        return request(MCP, "POST", self.token, {"jsonrpc": "2.0", "id": 1, "method": method,
                                                 "params": dict(params, _meta=ENVELOPE)}, headers)

    def call(self, name, arguments):
        status, _, body = self.current("tools/call", {"name": name, "arguments": arguments}, name)
        self.assertEqual(status, 200, body)
        return body["result"]

    def test_the_metadata_names_the_endpoint_and_the_sign_in_service(self):
        self.assertTrue(self.metadata["resource"].endswith("/mcp"), self.metadata)
        self.assertTrue(self.metadata["authorization_servers"][0].endswith("/auth/v1"), self.metadata)

    def test_no_token_and_a_dashboard_session_are_refused_naming_the_metadata(self):
        for token, words in ((None, None), (self.admin, "dashboard session")):
            with self.subTest(token="none" if token is None else "dashboard session"):
                status, headers, body = request(MCP, "POST", token, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                                                {"MCP-Protocol-Version": EARLIER})
                self.assertEqual(status, 401, body)
                self.assertIn("resource_metadata=", headers.get("WWW-Authenticate", ""))
                if words:
                    self.assertIn(words, body["error_description"])

    def test_the_earlier_revision_initializes_and_lists_the_tools(self):
        status, _, body = request(MCP, "POST", self.token, {
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": EARLIER, "capabilities": {}, "clientInfo": {"name": "stack", "version": "1"}}})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["result"]["protocolVersion"], EARLIER)
        status, _, body = request(MCP, "POST", self.token, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
                                  {"MCP-Protocol-Version": EARLIER})
        self.assertEqual(status, 200, body)
        names = {t["name"] for t in body["result"]["tools"]}
        self.assertTrue({"find_assets", "fleet_health", "what_changed"} <= names, names)

    def test_the_current_revision_counts_the_fleet_the_token_reads(self):
        status, _, body = self.current("server/discover", {})
        self.assertEqual(status, 200, body)
        self.assertIn(CURRENT, body["result"]["supportedVersions"])
        result = self.call("fleet_health", {})
        self.assertFalse(result["isError"], result)
        self.assertIn("total", result["structuredContent"]["devices"])
        found = self.call("find_assets", {"kind": "device"})
        self.assertFalse(found["isError"], found)
        self.assertEqual(found["structuredContent"]["matching"], result["structuredContent"]["devices"]["total"])

    def test_the_read_only_client_is_told_it_may_not_read_the_audit_trail(self):
        result = self.call("what_changed", {})
        self.assertFalse(result["isError"], result)
        self.assertFalse(result["structuredContent"]["readable"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
