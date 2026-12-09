# suite:
#   lanes: unit
#   why: The MCP endpoint is served by hand, so the protocol's own client is its conformance test. The
#     official Python SDK (mcp, pinned in test-harness/requirements.txt, never in the image) connects to
#     the real i3X handler in each of its three modes: discovering the current revision, adopting it
#     directly, and the earlier initialize handshake. Each lists the tools and calls one. The SDK's own
#     models and helpers read the 401's WWW-Authenticate, the Protected Resource Metadata it names and
#     the tool names. Where CI is set, a missing SDK fails the suite rather than skipping it.

"""
The MCP endpoint answers the official SDK's client, with the data layer faked.

Needs mcp, pinned in test-harness/requirements.txt: `pip install -r test-harness/requirements.txt`.

    python i3x/test_the_mcp_endpoint_answers_the_sdks_own_client.py
"""
import json
import logging
import os
import sys
import threading
import time
import unittest
import warnings
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import assistant_tools as T  # noqa: E402
import i3x_service  # noqa: E402
import mcp_endpoint as M  # noqa: E402
import test_i3x_service as shared  # noqa: E402
from test_an_assistant_reads_the_site_as_its_caller import FakeReader  # noqa: E402

try:
    import anyio
    import httpx2
    from mcp import Client
    from mcp.client.auth.utils import (build_protected_resource_metadata_discovery_urls,
                                       extract_resource_metadata_from_www_auth)
    from mcp.client.streamable_http import streamable_http_client
    from mcp.shared._httpx_utils import create_mcp_http_client
    from mcp.shared.auth import ProtectedResourceMetadata
    from mcp.shared.auth_utils import check_resource_allowed, resource_url_from_server_url
    from mcp.shared.tool_name_validation import validate_tool_name
except ImportError:  # reported below: a failure under CI, a skip on a laptop
    Client = None


class TheSdksClient(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        if Client is None:
            missing = "the mcp SDK is not installed: pip install -r test-harness/requirements.txt"
            # A skip would turn a missing dependency into a green CI step.
            if os.environ.get("CI"):
                raise AssertionError(f"{missing} (CI is set, so this fails rather than skips)")
            raise unittest.SkipTest(missing)
        logging.getLogger("httpx2").setLevel(logging.WARNING)

    def setUp(self):
        self.token = shared._jwt(sub="b0000000-0000-4000-8000-000000000001", role="authenticated",
                                 exp=int(time.time()) + 3600, jti="j-1")
        self.probes = []
        self.saved = (i3x_service._probe, i3x_service.MCP, i3x_service.ToolReader, i3x_service.DASHBOARD_URL)
        i3x_service._probe = self.probes.append
        i3x_service.ToolReader = lambda bearer: FakeReader()
        i3x_service.DASHBOARD_URL = "https://app.site.example"
        i3x_service._auth_cache.clear()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), i3x_service.Handler)
        self.server.daemon_threads = True
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.url = self.base + M.PATH
        i3x_service.MCP = M.Config(enabled=True, resource=self.url, authorization_server=self.base + "/auth/v1")
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        i3x_service._probe, i3x_service.MCP, i3x_service.ToolReader, i3x_service.DASHBOARD_URL = self.saved
        i3x_service._auth_cache.clear()

    def session(self, mode):
        """What the SDK's client, in `mode`, sees of the endpoint: version, tools, and two calls."""
        async def run():
            async with create_mcp_http_client(headers={"Authorization": self.token}) as http:
                async with Client(streamable_http_client(self.url, http_client=http), mode=mode) as client:
                    if mode == "legacy":
                        with warnings.catch_warnings():
                            warnings.simplefilter("ignore")  # ping is the earlier revisions' alone
                            await client.send_ping()
                    listed = await client.list_tools()
                    fleet = await client.call_tool("fleet_health", {})
                    refused = await client.call_tool("find_assets", {"kind": "planet"})
                    return client.protocol_version, client.server_info, listed.tools, fleet, refused
        return anyio.run(run)

    def check(self, mode, version):
        negotiated, info, tools, fleet, refused = self.session(mode)
        self.assertEqual(negotiated, version)
        if mode != version:  # a client that adopts a revision asks the server nothing about itself
            self.assertEqual(info.name, i3x_service.MCP.server_name)
        self.assertEqual([t.name for t in tools], [t.name for t in T.TOOLS])
        for tool in tools:
            self.assertTrue(tool.annotations.read_only_hint, tool.name)
        self.assertFalse(fleet.is_error)
        self.assertEqual(fleet.structured_content["devices"]["total"], 1)
        self.assertTrue(fleet.content[0].text.startswith(T.PREAMBLE))
        self.assertTrue(refused.is_error)
        self.assertIn("kind must be one of", refused.structured_content["error"])
        self.assertTrue(self.probes, "the token was never checked with the data layer")

    def test_auto_discovers_the_current_revision(self):
        self.check("auto", "2026-07-28")

    def test_a_client_pinned_to_the_current_revision_adopts_it(self):
        self.check("2026-07-28", "2026-07-28")

    def test_the_initialize_handshake_negotiates_an_earlier_revision(self):
        self.check("legacy", M.LEGACY_VERSIONS[0])

    def test_the_401_names_metadata_the_sdk_reads_and_accepts(self):
        async def run():
            async with httpx2.AsyncClient() as http:
                refused = await http.post(self.url, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                                          headers={"Accept": "application/json, text/event-stream"})
                named = extract_resource_metadata_from_www_auth(refused)
                served = {}
                for url in build_protected_resource_metadata_discovery_urls(named, self.url):
                    answer = await http.get(url)
                    served[url] = (answer.status_code, answer.text)
                return refused.status_code, named, served
        status, named, served = anyio.run(run)
        self.assertEqual(status, 401)
        self.assertEqual(named, self.base + M.METADATA_PATHS[0])
        self.assertEqual(len(served), 2, "the header names the path-based address, so it is tried once")
        for url, (code, text) in served.items():
            with self.subTest(url=url):
                self.assertEqual(code, 200)
                document = ProtectedResourceMetadata.model_validate(json.loads(text))
                self.assertEqual([str(s) for s in document.authorization_servers], [self.base + "/auth/v1"])
                self.assertTrue(check_resource_allowed(resource_url_from_server_url(self.url), str(document.resource)))

    def test_every_tool_name_is_one_the_sdk_accepts_without_a_warning(self):
        for tool in T.TOOLS:
            result = validate_tool_name(tool.name)
            self.assertTrue(result.is_valid, tool.name)
            self.assertEqual(result.warnings, [], tool.name)


if __name__ == "__main__":
    unittest.main(verbosity=2)
