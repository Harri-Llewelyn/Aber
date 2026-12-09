# suite:
#   lanes: stack
#   why: An outside app reads what its grant allows (0381), through the gateway with a token
#     GoTrue's OAuth server issued: the seeded Administrator registers an app and gives it a grant,
#     and the seeded Shopfloor Manager and Auditor sign in to it with PKCE. The token reads the
#     routes its grant and its person both allow, by GET and HEAD alone, through PostgREST and
#     aas-api; it is refused anything else, by the gateway or by the database; the consent read
#     names the grant; and taking the grant away ends the reach at the next request.

"""
An outside app reads what its grant allows, through the gateway, against a running stack (0381).

The seeded Administrator registers a confidential app with register_app() and gives it a grant with
set_app_grant(), the calls the Apps tab makes. Seeded people sign in to it as the app does, the
authorization-code flow with PKCE, and the app reads with the access token it is issued. Held here,
which only GoTrue, the gateway and the database together can show:

  * with no grant the token reads nothing: PostgREST refuses it in auth_pre_request(), and aas-api,
    which asks auth_probe() as its caller, answers 401;
  * with telemetry:read a Shopfloor Manager's token reads the assets by GET and HEAD, through
    PostgREST and aas-api, and the Cold Storage catalogue as the Manager's own session reads it,
    and is refused the Audit Trail, people's names, settings and every write: the gateway refuses
    a write, the database a route the grant does not open;
  * with audit_trail:read too, it reads the Audit Trail's asset lane, and the names
    display_names_for() gives the Manager's own session;
  * an Auditor's token through the same grant reads the Audit Trail and no asset, because an
    Auditor's role reads none;
  * app_reads_for_consent() names the grant to the person who signs in, and whether their role
    holds each read;
  * an emptied grant is refused at the next request with the same token.

    python supabase/test_an_outside_app_reads_through_the_gateway_what_its_grant_allows.py

Needs SUPABASE_PUBLISHABLE_KEY and the seeded accounts (`dev-cluster test` passes the key). With
security.require_mfa_for_managers on, a password sign-in is aal1 and the registration is refused, so the
suite skips and says so. The app it registers is removed at the end.
"""
import json
import os
import secrets
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "test-harness"))
import test_each_app_s_token_reaches_only_its_own_routes as stack  # noqa: E402  -- request() and sign-in
import test_an_app_registered_by_an_administrator_signs_people_in as apps  # noqa: E402  -- Flow

REDIRECT = "http://localhost:8767/callback"
ADMIN, MANAGER, AUDITOR = stack.ADMIN, stack.PERSON, "auditor@aber.local"
APP_REFUSAL = stack.APP_REFUSAL
NO_GRANT = "this token was issued to an app, and reaches only that app's own routes"

ASSETS = "/rest/v1/areas?select=id&limit=1"
AAS_SHELLS = "/functions/v1/aas-api/shells?limit=1"
AUDIT = "/rest/v1/audit_trail?select=id&audit_domain=eq.asset&limit=1"
SETTINGS = "/rest/v1/system_settings?select=key&limit=1"
COLD_STORAGE = "/rest/v1/rpc/cold_storage_rows?select=range_start,range_end,on_cold_storage"


def skip_for_mfa(text):
    if "mfa_required" in text:
        raise unittest.SkipTest("Settings requires a second factor and a password sign-in has none: "
                                "turn security.require_mfa_for_managers off for this run")


class AnOutsideAppReadsWhatItsGrantAllows(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not stack.PUBLISHABLE_KEY:
            reason = "SUPABASE_PUBLISHABLE_KEY is needed"
            if stack.STRICT:
                raise AssertionError(f"{reason}, and REQUIRE_SEEDED_ACCOUNTS is set")
            raise unittest.SkipTest(reason)
        cls.app = None
        cls.addClassCleanup(cls.clean_up)
        cls.admin_token, _ = stack.sign_in(ADMIN)
        cls.manager_token, cls.manager_id = stack.sign_in(MANAGER)
        cls.auditor_token, _ = stack.sign_in(AUDITOR)
        name = f"Run Test Grant Viewer {secrets.token_hex(3)}"
        status, _, text = stack.request(
            "/rest/v1/rpc/register_app", method="POST", token=cls.admin_token,
            body={"p_name": name, "p_redirect_uris": [REDIRECT], "p_client_type": "confidential"},
        )
        if status != 200:
            skip_for_mfa(text)
            raise AssertionError(f"register_app answered {status}: {text[:300]}")
        answer = json.loads(text)
        cls.app = {"id": answer["id"], "name": name, "redirect": REDIRECT, "kind": "confidential",
                   "secret": answer["client_secret"]}

    @classmethod
    def clean_up(cls):
        if cls.app:
            stack.request("/rest/v1/rpc/remove_app", method="POST", token=cls.admin_token,
                          body={"p_client_id": cls.app["id"]})
        for token in ("admin_token", "manager_token", "auditor_token"):
            if getattr(cls, token, None):
                stack.sign_out(getattr(cls, token))

    def setUp(self):
        self.grant([])

    # -- helpers ----------------------------------------------------------------------------------

    def grant(self, permissions):
        status, _, text = stack.request(
            "/rest/v1/rpc/set_app_grant", method="POST", token=self.admin_token,
            body={"p_client_id": self.app["id"], "p_permissions": permissions},
        )
        if status != 200:
            skip_for_mfa(text)
        self.assertEqual(status, 200, text)
        return json.loads(text)

    def app_token(self, person_token):
        return apps.Flow(self.app, person_token).tokens()["access_token"]

    def get(self, path, token, method="GET", body=None):
        return stack.request(path, method=method, token=token, body=body)

    @staticmethod
    def names_of(user_id):
        return f"/rest/v1/rpc/display_names_for?p_ids=%7B{user_id}%7D"

    def assert_refused_by_the_database(self, path, token, message):
        status, _, text = self.get(path, token)
        self.assertEqual(status, 403, text)
        self.assertEqual(json.loads(text)["message"], message, text)

    # -- the tests --------------------------------------------------------------------------------

    def test_with_no_grant_the_token_reads_nothing(self):
        token = self.app_token(self.manager_token)
        self.assert_refused_by_the_database(ASSETS, token, NO_GRANT)
        status, _, text = self.get(AAS_SHELLS, token)
        self.assertEqual(status, 401, text)
        status, _, text = self.get(ASSETS, self.manager_token)
        self.assertEqual(status, 200, "the person's own session reads as before")

    def test_a_granted_read_reaches_postgrest_and_aas_api_by_get_and_head(self):
        self.assertEqual(self.grant(["telemetry:read"]), ["telemetry:read"])
        token = self.app_token(self.manager_token)
        for path in (ASSETS, "/rest/v1/devices?select=id&limit=1", "/rest/v1/platform_alerts_active?select=*&limit=1",
                     "/rest/v1/telemetry_horizons?select=*&limit=1", AAS_SHELLS):
            with self.subTest(path=path):
                status, _, text = self.get(path, token)
                self.assertEqual(status, 200, text[:300])
        status, _, text = self.get(ASSETS, token, method="HEAD")
        self.assertEqual(status, 200, text)

    def test_the_cold_storage_catalogue_answers_the_app_as_its_person(self):
        self.grant(["telemetry:read"])
        token = self.app_token(self.manager_token)
        status, _, own = self.get(COLD_STORAGE, self.manager_token)
        self.assertEqual(status, 200, own[:300])
        status, _, text = self.get(COLD_STORAGE, token)
        self.assertEqual(status, 200, text[:300])
        self.assertEqual(json.loads(text), json.loads(own))

    def test_the_rest_is_refused_by_the_gateway_or_the_database(self):
        self.grant(["telemetry:read"])
        token = self.app_token(self.manager_token)
        self.assert_refused_by_the_database(AUDIT, token, "this app's grant does not reach /audit_trail")
        self.assert_refused_by_the_database(SETTINGS, token, "this app's grant does not reach /system_settings")
        self.assert_refused_by_the_database(self.names_of(self.manager_id), token,
                                            "this app's grant does not reach /rpc/display_names_for")
        for method, path, body in (("POST", "/rest/v1/areas", {"name": "Not Allowed"}),
                                   ("PATCH", "/rest/v1/areas?id=eq.00000000-0000-4000-8000-000000000000", {"name": "x"}),
                                   ("POST", "/rest/v1/rpc/set_app_grant", {"p_client_id": self.app["id"], "p_permissions": []}),
                                   ("GET", stack.STORAGE_READ, None), ("GET", stack.GATED_FUNCTION, None)):
            with self.subTest(request=f"{method} {path}"):
                status, _, text = self.get(path, token, method, body)
                self.assertEqual(status, 403, text)
                self.assertEqual(json.loads(text), APP_REFUSAL, "the gateway's own refusal")

    def test_the_audit_trail_read_opens_its_asset_lane(self):
        self.grant(["telemetry:read", "audit_trail:read"])
        token = self.app_token(self.manager_token)
        status, _, text = self.get(AUDIT, token)
        self.assertEqual(status, 200, text)
        status, _, own = self.get(self.names_of(self.manager_id), self.manager_token)
        self.assertEqual(status, 200, own)
        status, _, text = self.get(self.names_of(self.manager_id), token)
        self.assertEqual(status, 200, text)
        self.assertEqual(json.loads(text), json.loads(own))

    def test_the_grant_never_reaches_past_the_persons_role(self):
        self.grant(["telemetry:read", "audit_trail:read"])
        token = self.app_token(self.auditor_token)
        status, _, text = self.get(AUDIT, token)
        self.assertEqual(status, 200, text)
        self.assert_refused_by_the_database(ASSETS, token, "this app's grant does not reach /areas")

    def test_the_consent_read_names_the_grant(self):
        self.grant(["telemetry:read", "audit_trail:read"])
        for person_token, held in ((self.manager_token, [True, True]), (self.auditor_token, [False, True])):
            reads = stack.rpc(person_token, "app_reads_for_consent", {"p_client_id": self.app["id"]})
            self.assertEqual([(r["permission"], r["held"]) for r in reads],
                             list(zip(["telemetry:read", "audit_trail:read"], held)))

    def test_an_emptied_grant_ends_the_reach_at_the_next_request(self):
        self.grant(["telemetry:read"])
        token = self.app_token(self.manager_token)
        status, _, text = self.get(ASSETS, token)
        self.assertEqual(status, 200, text)
        self.grant([])
        self.assert_refused_by_the_database(ASSETS, token, NO_GRANT)


if __name__ == "__main__":
    unittest.main(verbosity=2)
