# suite:
#   lanes: db
#   why: 0381, 0382 -- that a token GoTrue issued to an outside app reads what its grant and its
#     person's role both allow and nothing else: GET or HEAD of the routes those reads open, the
#     rows behind them and the same over Realtime's policies; that the Cold Storage catalogue and
#     people's names answer an app as they answer its person, never more; that an app with no grant reads
#     nothing; that removing the grant or the app ends its reach at the next request; and that only
#     an Administrator changes a grant, within the menu, never for the stack's own apps, with one
#     Audit Trail row a change.

"""
An outside app reads what its grant allows (0381, 0382).

    python supabase/migrations/test_an_outside_app_reads_what_its_grant_allows.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here: auth_pre_request(), PostgREST's db-pre-request hook, serves a token GoTrue issued
to an outside app on a GET or HEAD of a route app_read_routes() gives a read its app's grant names
and its person's role holds, and refuses every other method and route; with no such read it is
refused as 0235 refused it. has_authority() answers the same intersection and has_role() stays
false, so cold_storage_rows(), gated on roles, has an arm of its own for an app that reads telemetry
as a person whose role reads the Cold Storage page; display_names_for() names to an app no one it
would not name to the person. The restrictive policies of 0382 close areas, cells, devices, gateways and platform alerts to
an app whose reads lack telemetry:read, as Realtime asks them. set_app_grant() is an
Administrator's, within app_grantable_reads(), never for a stack app, and writes one APP_GRANT_CHANGED
row a change; list_app_grants() and app_reads_for_consent() read it back. The gateway's half and a
real token from GoTrue are the stack lane's
(supabase/test_an_outside_app_reads_through_the_gateway_what_its_grant_allows.py).

EVERY TEST ROLLS BACK.
"""
import json
import os
import unittest
import uuid

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

ADMIN_ID = "a0d17070-0000-4000-8000-0000000381a1"
MANAGER_ID = "a0d17070-0000-4000-8000-0000000381a2"
OPERATOR_ID = "a0d17070-0000-4000-8000-0000000381a3"
AUDITOR_ID = "a0d17070-0000-4000-8000-0000000381a4"
NO_ROLE_ID = "a0d17070-0000-4000-8000-0000000381c1"
PEOPLE = {ADMIN_ID: "Administrator", MANAGER_ID: "Shopfloor_Manager", OPERATOR_ID: "Operator",
          AUDITOR_ID: "Auditor", NO_ROLE_ID: None}

GRAFANA = "c0ffee00-0000-4000-8000-000000000001"
VIEWER = "a0d17070-0000-4000-8000-0000000381e1"      # an AAS viewer an Administrator registered
OTHER = "a0d17070-0000-4000-8000-0000000381e2"       # another outside app, with no grant
UNKNOWN = "a0d17070-0000-4000-8000-0000000381e9"     # never registered

TELEMETRY = "telemetry:read"
AUDIT = "audit_trail:read"
MENU = [TELEMETRY, AUDIT]

NO_GRANT = "this token was issued to an app, and reaches only that app's own routes"
ONLY_READS = "a token issued to an app only reads"
MFA_SETTING = "security.require_mfa_for_managers"


def get_connection():
    conn = psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD
    )
    conn.autocommit = False
    return conn


class GrantBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.set_app_grant(uuid, text[])'), to_regclass('auth.oauth_clients');")
        if None in self.cur.fetchone():
            self.skipTest("0381 or the GoTrue fixture's auth.oauth_clients is not in this database")
        self.cur.execute("UPDATE public.system_settings SET value = 'false' WHERE key = %s;", (MFA_SETTING,))
        self.sessions = {}
        for user_id, role in PEOPLE.items():
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id}@grants.test"),
            )
            if role:
                self.cur.execute(
                    "INSERT INTO public.user_roles (user_id, role_id)"
                    " SELECT %s, id FROM public.roles WHERE name = %s ON CONFLICT DO NOTHING;",
                    (user_id, role),
                )
            for app in (None, VIEWER, OTHER, GRAFANA):
                session_id = str(uuid.uuid4())
                self.sessions[(user_id, app)] = session_id
                self.cur.execute(
                    "INSERT INTO auth.sessions (id, user_id, oauth_client_id, created_at, updated_at)"
                    " VALUES (%s, %s, %s, now(), now());",
                    (session_id, user_id, app),
                )
        for app_id, name in ((VIEWER, "Line AAS Viewer"), (OTHER, "Shift Reports")):
            self.cur.execute(
                "INSERT INTO auth.oauth_clients"
                " (id, registration_type, client_name, redirect_uris, grant_types, client_uri,"
                "  client_secret_hash, created_at, deleted_at)"
                " VALUES (%s, 'manual', %s, 'https://viewer.test/cb', 'authorization_code,refresh_token',"
                "  NULL, 'a-hash', now(), NULL)"
                " ON CONFLICT (id) DO UPDATE SET client_name = EXCLUDED.client_name, deleted_at = NULL;",
                (app_id, name),
            )
        self.cur.execute("DELETE FROM public.app_grants WHERE client_id = ANY(%s::uuid[]);", ([VIEWER, OTHER],))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    # -- helpers ----------------------------------------------------------------------------------

    def person(self, user_id):
        """The claims of a person's own dashboard session."""
        return {"sub": user_id, "role": "authenticated", "aud": "authenticated",
                "session_id": self.sessions[(user_id, None)]}

    def app(self, user_id, client_id=VIEWER):
        """The claims GoTrue's OAuth server signs for an app: the person's, plus the app's."""
        return {"sub": user_id, "role": "authenticated", "aud": "authenticated",
                "session_id": self.sessions[(user_id, client_id)], "client_id": client_id,
                "scope": "openid email profile"}

    def call(self, claims, sql, args=()):
        """One statement as PostgREST would run it for `claims`. A refusal rolls back to the
        savepoint and is raised."""
        self.cur.execute("SAVEPOINT grants_call;")
        try:
            self.cur.execute("SELECT set_config('role', 'authenticated', true);")
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(claims),))
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT grants_call;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT grants_call;")
        return rows

    def grant(self, client_id, permissions, caller=ADMIN_ID):
        return self.call(self.person(caller), "SELECT public.set_app_grant(%s, %s::text[]);",
                         (client_id, permissions))[0][0]

    def request(self, claims, method, path, headers=None):
        """Run the hook as PostgREST would for `method path` with a token carrying `claims`. None
        when the request is served, or the error it is refused with."""
        self.cur.execute("SAVEPOINT pre_request;")
        try:
            self.cur.execute("SELECT set_config('role', 'authenticated', true);")
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(claims),))
            self.cur.execute("SELECT set_config('request.method', %s, true);", (method,))
            self.cur.execute("SELECT set_config('request.path', %s, true);", (path,))
            self.cur.execute("SELECT set_config('request.headers', %s, true);", (json.dumps(headers or {}),))
            self.cur.execute("SELECT public.auth_pre_request();")
        except psycopg2.Error as refused:
            self.cur.execute("ROLLBACK TO SAVEPOINT pre_request;")
            return refused
        self.cur.execute("ROLLBACK TO SAVEPOINT pre_request;")
        return None

    def as_token(self, claims, sql, args=()):
        """One statement as `authenticated` with these claims, as Realtime runs a policy."""
        self.cur.execute("SAVEPOINT as_token;")
        try:
            self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(claims),))
            self.cur.execute(sql, args)
            return self.cur.fetchone()[0]
        finally:
            self.cur.execute("ROLLBACK TO SAVEPOINT as_token;")

    def assert_served(self, claims, method, path):
        refused = self.request(claims, method, path)
        self.assertIsNone(refused, f"{method} {path} was refused: {refused}")

    def assert_refused(self, claims, method, path, message):
        refused = self.request(claims, method, path)
        self.assertIsNotNone(refused, f"{method} {path} was served")
        self.assertIsInstance(refused, psycopg2.errors.InsufficientPrivilege, refused)
        self.assertEqual(refused.diag.message_primary, message)
        self.assertTrue(refused.diag.message_detail.startswith(f"client {claims['client_id']}"),
                        refused.diag.message_detail)
        return refused

    def audit_rows(self, client_id):
        """The APP_GRANT_CHANGED rows of this app."""
        self.cur.execute(
            "SELECT action, old_data, new_data, changed_by::text, audit_domain FROM public.audit_trail"
            " WHERE entity_type = 'oauth_clients' AND entity_id = %s AND action = 'APP_GRANT_CHANGED'"
            " ORDER BY id;",
            (client_id,),
        )
        return self.cur.fetchall()


class AnAppReadsWhatItsGrantAndItsPersonAllow(GrantBase):
    def test_a_granted_read_opens_its_routes_to_get_and_head(self):
        self.grant(VIEWER, [TELEMETRY])
        claims = self.app(OPERATOR_ID)
        for path in ("/devices", "/areas", "/telemetry_latest", "/rpc/telemetry_page",
                     "/platform_alerts", "/rpc/alert_occurrences", "/telemetry_horizons",
                     "/rpc/telemetry_coverage", "/rpc/cold_storage_rows", "/rpc/auth_probe",
                     "/rpc/i3x_auth_probe"):
            self.assert_served(claims, "GET", path)
        self.assert_served(claims, "HEAD", "/devices")

    def test_a_route_no_granted_read_opens_is_refused(self):
        self.grant(VIEWER, [TELEMETRY])
        claims = self.app(ADMIN_ID)
        for path in ("/audit_trail", "/rpc/audit_trail_page", "/system_settings", "/user_roles",
                     "/rpc/list_apps", "/rpc/display_names_for", "/rpc/historian_backup_state", "/",
                     "/devices/extra"):
            refused = self.assert_refused(claims, "GET", path, f"this app's grant does not reach {path}")
            self.assertIn("Access Control > Apps", refused.diag.message_hint)

    def test_another_schema_the_api_serves_is_refused(self):
        self.grant(VIEWER, MENU)
        claims = self.app(ADMIN_ID)
        self.assert_served(claims, "GET", "/devices")
        self.assertIsNone(self.request(claims, "GET", "/devices", {"accept-profile": "public"}))
        for schema in ("storage", "graphql_public", "Public"):
            refused = self.request(claims, "GET", "/devices", {"accept-profile": schema})
            self.assertIsInstance(refused, psycopg2.errors.InsufficientPrivilege, schema)
            self.assertEqual(refused.diag.message_primary, "this app's grant does not reach /devices")
            self.assertTrue(refused.diag.message_detail.endswith(f"schema {schema}"), refused.diag.message_detail)

    def test_an_app_only_reads(self):
        self.grant(VIEWER, MENU)
        claims = self.app(ADMIN_ID)
        for method in ("POST", "PATCH", "PUT", "DELETE", "OPTIONS"):
            for path in ("/devices", "/rpc/telemetry_page", "/rpc/set_app_grant"):
                self.assert_refused(claims, method, path, ONLY_READS)

    def test_a_request_that_names_no_method_or_path_is_refused(self):
        self.grant(VIEWER, [TELEMETRY])
        self.cur.execute("SAVEPOINT bare;")
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(self.app(ADMIN_ID)),))
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege) as refused:
            self.cur.execute("SELECT public.auth_pre_request();")
        self.assertEqual(refused.exception.diag.message_primary, ONLY_READS)
        self.cur.execute("ROLLBACK TO SAVEPOINT bare;")

    def test_the_audit_trail_read_opens_the_audit_trail_alone(self):
        self.grant(VIEWER, [AUDIT])
        claims = self.app(AUDITOR_ID)
        for path in ("/audit_trail", "/rpc/audit_trail_page", "/rpc/audit_trail_page_ordered",
                     "/retired_entities", "/rpc/display_names_for", "/rpc/auth_probe"):
            self.assert_served(claims, "GET", path)
        for path in ("/devices", "/rpc/cold_storage_rows"):
            self.assert_refused(claims, "GET", path, f"this app's grant does not reach {path}")

    def test_a_served_app_token_still_meets_the_arms_after_it(self):
        self.grant(VIEWER, [TELEMETRY])
        self.cur.execute(
            "INSERT INTO public.access_removals (user_id, role_id)"
            " SELECT %s, id FROM public.roles WHERE name = 'Operator';",
            (OPERATOR_ID,),
        )
        refused = self.request(self.app(OPERATOR_ID), "GET", "/devices")
        self.assertEqual(refused.diag.message_primary, "this person's access has been removed")
        self.cur.execute("DELETE FROM public.access_removals WHERE user_id = %s;", (OPERATOR_ID,))
        self.cur.execute("DELETE FROM auth.sessions WHERE id = %s;", (self.sessions[(OPERATOR_ID, VIEWER)],))
        refused = self.request(self.app(OPERATOR_ID), "GET", "/devices")
        self.assertEqual(refused.pgcode, "PGRST", refused)
        self.assertEqual(json.loads(refused.diag.message_primary)["code"], "session_not_found")


class TheGrantNeverExceedsThePersonsRole(GrantBase):
    def test_an_auditor_reads_the_audit_trail_and_no_asset_through_a_full_grant(self):
        self.grant(VIEWER, MENU)
        claims = self.app(AUDITOR_ID)
        self.assert_served(claims, "GET", "/audit_trail")
        self.assert_refused(claims, "GET", "/devices", "this app's grant does not reach /devices")

    def test_an_operator_reads_the_assets_and_not_the_audit_trail_through_a_full_grant(self):
        self.grant(VIEWER, MENU)
        claims = self.app(OPERATOR_ID)
        self.assert_served(claims, "GET", "/devices")
        self.assert_refused(claims, "GET", "/audit_trail", "this app's grant does not reach /audit_trail")

    def test_a_person_with_no_role_reads_nothing_through_a_full_grant(self):
        self.grant(VIEWER, MENU)
        self.assert_refused(self.app(NO_ROLE_ID), "GET", "/devices", NO_GRANT)

    def test_has_authority_answers_the_intersection_and_has_role_stays_false(self):
        self.grant(VIEWER, [TELEMETRY])
        check = "SELECT public.has_authority(%s::text[])"
        for user_id, permission, expected in (
            (ADMIN_ID, TELEMETRY, True), (ADMIN_ID, AUDIT, False), (ADMIN_ID, "authz:manage", False),
            (ADMIN_ID, "device:manage", False), (OPERATOR_ID, TELEMETRY, True),
            (AUDITOR_ID, TELEMETRY, False), (AUDITOR_ID, AUDIT, False), (NO_ROLE_ID, TELEMETRY, False),
        ):
            with self.subTest(user=PEOPLE[user_id], permission=permission):
                self.assertEqual(self.as_token(self.app(user_id), check, ([permission],)), expected)
        for user_id, role in PEOPLE.items():
            if role:
                self.assertTrue(self.as_token(self.person(user_id), "SELECT public.has_role(ARRAY[%s])", (role,)))
                self.assertFalse(self.as_token(self.app(user_id), "SELECT public.has_role(ARRAY[%s])", (role,)), role)

    def test_a_grant_on_one_app_reaches_no_other(self):
        self.grant(VIEWER, MENU)
        self.assert_refused(self.app(ADMIN_ID, OTHER), "GET", "/devices", NO_GRANT)
        self.assert_refused(self.app(ADMIN_ID, GRAFANA), "GET", "/devices", NO_GRANT)
        self.assertFalse(self.as_token(self.app(ADMIN_ID, OTHER), "SELECT public.has_authority(ARRAY['telemetry:read'])"))


class TheColdStorageCatalogueAnswersAnAppAsItsPerson(GrantBase):
    """cold_storage_rows() is gated on roles, which an app's token never holds; 0381 gives it an arm."""

    def setUp(self):
        super().setUp()
        # The manifest is the historian's, over the FDW. A local table stands in for this test alone.
        self.cur.execute("ALTER FOREIGN TABLE timescale.telemetry_archive_manifest RENAME TO telemetry_archive_manifest_remote;")
        self.cur.execute("CREATE TABLE timescale.telemetry_archive_manifest (LIKE timescale.telemetry_archive_manifest_remote);")
        self.cur.execute(
            "INSERT INTO timescale.telemetry_archive_manifest"
            " (chunk_name, range_start, range_end, claimed_at, exported_at, verified_at, dropped_at) VALUES"
            " ('_hyper_381_1_chunk', '2026-01-01Z', '2026-01-08Z', now(), now(), now(), now()),"
            " ('_hyper_381_2_chunk', '2026-01-08Z', '2026-01-15Z', now(), NULL, NULL, NULL);"
        )

    def catalogue(self, claims):
        return self.call(claims, "SELECT chunk_name, on_cold_storage FROM public.cold_storage_rows();")

    def test_an_app_reading_telemetry_reads_it_where_its_person_does(self):
        self.grant(VIEWER, [TELEMETRY])
        expected = [("_hyper_381_2_chunk", False), ("_hyper_381_1_chunk", True)]
        for user_id in (ADMIN_ID, MANAGER_ID):
            with self.subTest(role=PEOPLE[user_id]):
                self.assertEqual(self.catalogue(self.person(user_id)), expected)
                self.assertEqual(self.catalogue(self.app(user_id)), expected)

    def test_an_operators_app_reads_none_as_the_operator_reads_none(self):
        self.grant(VIEWER, MENU)
        self.assertEqual(self.catalogue(self.person(OPERATOR_ID)), [])
        self.assertEqual(self.catalogue(self.app(OPERATOR_ID)), [])

    def test_an_app_without_telemetry_in_its_reach_reads_none(self):
        self.grant(VIEWER, [AUDIT])
        self.assertEqual(self.catalogue(self.app(ADMIN_ID)), [])
        self.grant(VIEWER, MENU)
        self.assertEqual(len(self.catalogue(self.person(AUDITOR_ID))), 2)
        self.assertEqual(self.catalogue(self.app(AUDITOR_ID)), [], "an Auditor's role reads no telemetry")
        self.assertEqual(self.catalogue(self.app(ADMIN_ID, OTHER)), [], "another app's grant")


class AnAppIsToldTheNamesItsPersonIsTold(GrantBase):
    """display_names_for() answers an app's token by the same arms, less those that ask has_role()."""

    def test_the_audit_trail_read_names_who_deleted_an_asset(self):
        self.cur.execute(
            "INSERT INTO public.person_profiles (user_id, display_name) VALUES (%s, 'Morgan Price')"
            " ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name;",
            (MANAGER_ID,),
        )
        self.cur.execute(
            "INSERT INTO public.retired_entities (entity_type, entity_id, name, old_data, retired_by)"
            " VALUES ('devices', %s, 'Retired press', '{}', %s);",
            (str(uuid.uuid4()), MANAGER_ID),
        )
        self.grant(VIEWER, [AUDIT])
        names = "SELECT user_id::text, display_name FROM public.display_names_for(%s::uuid[]);"
        self.assert_served(self.app(AUDITOR_ID), "GET", "/rpc/display_names_for")
        self.assertEqual(self.call(self.person(AUDITOR_ID), names, ([MANAGER_ID],)), [(MANAGER_ID, "Morgan Price")])
        self.assertEqual(self.call(self.app(AUDITOR_ID), names, ([MANAGER_ID],)), [(MANAGER_ID, "Morgan Price")])

    def test_without_the_audit_trail_read_the_names_are_closed(self):
        self.grant(VIEWER, [TELEMETRY])
        self.assert_refused(self.app(ADMIN_ID), "GET", "/rpc/display_names_for",
                            "this app's grant does not reach /rpc/display_names_for")
        self.grant(VIEWER, MENU)
        self.assert_refused(self.app(OPERATOR_ID), "GET", "/rpc/display_names_for",
                            "this app's grant does not reach /rpc/display_names_for")


class ASignInOnlyAppReadsNothing(GrantBase):
    def test_it_is_refused_as_before_on_every_route(self):
        for path in ("/devices", "/audit_trail", "/rpc/auth_probe"):
            refused = self.assert_refused(self.app(ADMIN_ID), "GET", path, NO_GRANT)
            self.assertIn("reads nothing as this person", refused.diag.message_hint)

    def test_its_token_holds_no_permission_and_reads_no_published_row(self):
        self.cur.execute("INSERT INTO public.areas (name) VALUES (%s) RETURNING id;", (f"Grant area {uuid.uuid4().hex[:8]}",))
        area = self.cur.fetchone()[0]
        self.assertFalse(self.as_token(self.app(ADMIN_ID), "SELECT public.has_authority(ARRAY['telemetry:read'])"))
        self.assertEqual(self.as_token(self.app(ADMIN_ID), "SELECT count(*) FROM public.areas WHERE id = %s", (area,)), 0)
        self.assertEqual(self.as_token(self.person(ADMIN_ID), "SELECT count(*) FROM public.areas WHERE id = %s", (area,)), 1)


class TakingTheGrantAwayEndsTheReach(GrantBase):
    def test_an_emptied_grant_is_refused_at_the_next_request(self):
        self.grant(VIEWER, [TELEMETRY])
        self.assert_served(self.app(OPERATOR_ID), "GET", "/devices")
        self.assertEqual(self.grant(VIEWER, []), [])
        self.assert_refused(self.app(OPERATOR_ID), "GET", "/devices", NO_GRANT)

    def test_a_narrowed_grant_closes_what_it_dropped(self):
        self.grant(VIEWER, MENU)
        self.assert_served(self.app(ADMIN_ID), "GET", "/audit_trail")
        self.grant(VIEWER, [TELEMETRY])
        self.assert_refused(self.app(ADMIN_ID), "GET", "/audit_trail", "this app's grant does not reach /audit_trail")
        self.assert_served(self.app(ADMIN_ID), "GET", "/devices")

    def test_a_removed_app_reads_nothing_though_its_rows_remain(self):
        self.grant(VIEWER, [TELEMETRY])
        self.cur.execute("UPDATE auth.oauth_clients SET deleted_at = now() WHERE id = %s;", (VIEWER,))
        self.assert_refused(self.app(ADMIN_ID), "GET", "/devices", NO_GRANT)
        self.assertNotIn(VIEWER, [str(r[0]) for r in self.call(self.person(ADMIN_ID), "SELECT * FROM public.list_app_grants();")])

    def test_a_person_whose_role_changes_reads_by_the_new_one(self):
        self.grant(VIEWER, MENU)
        self.assert_refused(self.app(AUDITOR_ID), "GET", "/devices", "this app's grant does not reach /devices")
        self.cur.execute(
            "INSERT INTO public.user_roles (user_id, role_id) SELECT %s, id FROM public.roles WHERE name = 'Operator'"
            " ON CONFLICT DO NOTHING;",
            (NO_ROLE_ID,),
        )
        self.assert_served(self.app(NO_ROLE_ID), "GET", "/devices")


class RealtimeAsksTheGrantToo(GrantBase):
    """Realtime checks each change against the table's policies as the subscriber, without the hook."""

    def published_rows(self):
        self.cur.execute("INSERT INTO public.areas (name) VALUES (%s) RETURNING id;", (f"Grant area {uuid.uuid4().hex[:8]}",))
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES (%s, %s) RETURNING id;", (f"Grant cell {uuid.uuid4().hex[:8]}", area))
        cell = self.cur.fetchone()[0]
        return {"areas": area, "cells": cell}

    def test_an_app_with_telemetry_read_reads_the_published_rows_its_person_reads(self):
        rows = self.published_rows()
        self.grant(VIEWER, [TELEMETRY])
        for table, row_id in rows.items():
            read = f"SELECT count(*) FROM public.{table} WHERE id = %s"
            self.assertEqual(self.as_token(self.app(OPERATOR_ID), read, (row_id,)), 1, table)
            self.assertEqual(self.as_token(self.app(AUDITOR_ID), read, (row_id,)), 0, table)

    def test_an_app_without_it_reads_none_of_them(self):
        rows = self.published_rows()
        self.grant(VIEWER, [AUDIT])
        for table in ("areas", "cells", "devices", "gateways", "platform_alerts"):
            self.assertEqual(self.as_token(self.app(ADMIN_ID), f"SELECT count(*) FROM public.{table}"), 0, table)
        for table, row_id in rows.items():
            self.assertEqual(self.as_token(self.person(AUDITOR_ID), f"SELECT count(*) FROM public.{table} WHERE id = %s", (row_id,)), 1, table)

    def test_the_audit_trail_read_reads_the_asset_lane_and_not_the_security_lane(self):
        rows = self.published_rows()
        self.grant(VIEWER, [AUDIT])
        asset = "SELECT count(*) FROM public.audit_trail WHERE entity_id = %s AND audit_domain = 'asset'"
        self.assertGreater(self.as_token(self.app(AUDITOR_ID), asset, (rows["areas"],)), 0)
        self.assertEqual(self.as_token(self.app(OPERATOR_ID), asset, (rows["areas"],)), 0)
        security = "SELECT count(*) FROM public.audit_trail WHERE entity_id = %s AND audit_domain = 'security'"
        self.assertGreater(self.as_token(self.person(ADMIN_ID), security, (VIEWER,)), 0)
        self.assertEqual(self.as_token(self.app(ADMIN_ID), security, (VIEWER,)), 0)


class AnAdministratorSetsTheGrant(GrantBase):
    def test_it_returns_the_grant_in_the_menus_order(self):
        self.assertEqual(self.grant(VIEWER, [AUDIT, TELEMETRY, AUDIT]), MENU)
        rows = self.call(self.person(ADMIN_ID), "SELECT client_id::text, permissions FROM public.list_app_grants();")
        self.assertIn((VIEWER, MENU), rows)
        self.assertNotIn(OTHER, [r[0] for r in rows])

    def test_one_row_in_the_apps_lane_a_change_and_none_for_no_change(self):
        self.grant(VIEWER, [TELEMETRY])
        self.grant(VIEWER, [TELEMETRY])
        self.grant(VIEWER, [AUDIT, TELEMETRY])
        rows = self.audit_rows(VIEWER)
        self.assertEqual(len(rows), 2, rows)
        first, second = rows
        self.assertEqual((first[1], first[2]), ({"name": "Line AAS Viewer", "grant": []},
                                                {"name": "Line AAS Viewer", "grant": [TELEMETRY]}))
        self.assertEqual((second[1]["grant"], second[2]["grant"]), ([TELEMETRY], MENU))
        self.assertEqual({r[3] for r in rows}, {ADMIN_ID})
        self.assertEqual({r[4] for r in rows}, {"security"})
        self.cur.execute("SELECT public.audit_event_class('APP_GRANT_CHANGED', 'oauth_clients', 'security', %s, %s);",
                         (json.dumps(first[1]), json.dumps(first[2])))
        self.assertEqual(self.cur.fetchone()[0], "configuration")

    def test_only_an_administrator_may_change_or_list_it(self):
        for caller in (MANAGER_ID, OPERATOR_ID, AUDITOR_ID, NO_ROLE_ID):
            with self.subTest(role=PEOPLE[caller]):
                with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                    self.grant(VIEWER, [TELEMETRY], caller=caller)
                with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                    self.call(self.person(caller), "SELECT * FROM public.list_app_grants();")
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.call(self.app(ADMIN_ID), "SELECT public.set_app_grant(%s, %s::text[]);", (VIEWER, [TELEMETRY]))
        self.assertEqual(self.audit_rows(VIEWER), [])

    def test_with_the_second_factor_required_an_aal1_session_is_refused(self):
        self.cur.execute("UPDATE public.system_settings SET value = 'true' WHERE key = %s;", (MFA_SETTING,))
        with self.assertRaises(psycopg2.Error):
            self.grant(VIEWER, [TELEMETRY])
        aal2 = {**self.person(ADMIN_ID), "aal": "aal2"}
        self.assertEqual(self.call(aal2, "SELECT public.set_app_grant(%s, %s::text[]);", (VIEWER, [TELEMETRY]))[0][0], [TELEMETRY])

    def test_a_stack_app_is_given_no_grant(self):
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege) as refused:
            self.grant(GRAFANA, [TELEMETRY])
        self.assertIn("part of Aber", refused.exception.diag.message_primary)

    def test_a_removed_or_unknown_app_is_not_found(self):
        self.cur.execute("UPDATE auth.oauth_clients SET deleted_at = now() WHERE id = %s;", (OTHER,))
        for app_id in (OTHER, UNKNOWN):
            with self.assertRaises(psycopg2.Error) as refused:
                self.grant(app_id, [TELEMETRY])
            self.assertEqual(refused.exception.pgcode, "PGRST")
            self.assertEqual(json.loads(refused.exception.diag.message_primary)["code"], "P0002")

    def test_a_permission_off_the_menu_is_refused(self):
        for permission in ("authz:manage", "device:manage", "quarantine:approve", "quarantine:view", "nonsense", None):
            with self.subTest(permission=permission):
                with self.assertRaises(psycopg2.errors.InvalidParameterValue):
                    self.grant(VIEWER, [TELEMETRY, permission])
        self.assertEqual(self.audit_rows(VIEWER), [])

    def test_the_menu_is_reads_each_opening_routes(self):
        self.cur.execute("SELECT public.app_grantable_reads();")
        self.assertEqual(self.cur.fetchone()[0], MENU)
        self.cur.execute("SELECT permission, count(*) FROM public.app_read_routes() GROUP BY 1 ORDER BY 1;")
        self.assertEqual([r[0] for r in self.cur.fetchall()], sorted(MENU))

    def test_the_api_roles_reach_the_grant_through_the_functions_alone(self):
        for role in ("anon", "authenticated", "service_role"):
            self.cur.execute("SELECT has_table_privilege(%s, 'public.app_grants', 'SELECT'),"
                             " has_function_privilege(%s, 'public.app_token_reads(text, uuid)', 'EXECUTE');",
                             (role, role))
            self.assertEqual(self.cur.fetchone(), (False, False), role)


class TheConsentPageSaysWhatTheAppWillRead(GrantBase):
    def reads(self, user_id, client_id=VIEWER):
        return self.call(self.person(user_id), "SELECT permission, held FROM public.app_reads_for_consent(%s);", (client_id,))

    def test_each_read_says_whether_the_persons_role_holds_it(self):
        self.grant(VIEWER, MENU)
        self.assertEqual(self.reads(ADMIN_ID), [(TELEMETRY, True), (AUDIT, True)])
        self.assertEqual(self.reads(OPERATOR_ID), [(TELEMETRY, True), (AUDIT, False)])
        self.assertEqual(self.reads(AUDITOR_ID), [(TELEMETRY, False), (AUDIT, True)])

    def test_an_app_with_no_grant_or_unknown_lists_nothing(self):
        for app_id in (OTHER, UNKNOWN, GRAFANA):
            self.assertEqual(self.reads(OPERATOR_ID, app_id), [], app_id)

    def test_a_person_with_no_role_or_an_apps_token_is_refused(self):
        self.grant(VIEWER, MENU)
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.reads(NO_ROLE_ID)
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.call(self.app(ADMIN_ID), "SELECT * FROM public.app_reads_for_consent(%s);", (VIEWER,))


if __name__ == "__main__":
    unittest.main(verbosity=2)
