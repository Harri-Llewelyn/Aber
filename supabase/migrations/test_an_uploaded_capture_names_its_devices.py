# suite:
#   lanes: db
#   why: 0344 -- an upload's manifest must carry device_ids, the list playback makes its replay lanes
#     from. Without the refusal a capture uploaded through the API without it is stored, and nothing
#     fails until somebody tries to play it. Needs supabase_admin to stand in for storage.objects,
#     which only storage-api creates.

"""
An uploaded capture names its devices (0344).

    python supabase/migrations/test_an_uploaded_capture_names_its_devices.py

Requires the Supabase database (54322 by default) with the chain applied, and supabase_admin (the
same password) to create a stand-in for storage.objects, as test_capture_retention.py does: the db
lane has no storage-api, so the table does not exist there. The suite skips itself where it does.

  * register_uploaded_capture() refuses a manifest with no device_ids, one whose device_ids is not
    an array, and one with an entry that is not a string, with invalid_parameter_value and a message
    that names the field;
  * a refusal leaves the stored capture and the open upload as they were, so the same upload can be
    registered again with the list;
  * an empty list is stored, and so is a list of ids, as given.

Every test rolls back.
"""
import json
import os
import unittest
import uuid

import psycopg2
from psycopg2 import errors as pg_errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_ADMIN_USER = os.getenv("SUPABASE_DB_ADMIN_USER", "supabase_admin")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MANAGER = "00000000-0000-4000-8000-00000000e344"

# What the refusal says, in part: the field, and what it lists.
REFUSAL = "device_ids must be an array of strings: the id of each device the file records"


def connect(user=DB_USER):
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=user, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class AnUploadedCaptureNamesItsDevices(unittest.TestCase):
    """The fixture as the owner, each call as a Shopfloor Manager, and a rollback."""

    @classmethod
    def setUpClass(cls):
        conn = connect()
        try:
            cur = conn.cursor()
            cur.execute("SELECT to_regprocedure('public.begin_capture_upload(text, uuid, boolean, uuid)'), "
                        "to_regclass('storage.objects');")
            fn, objects = cur.fetchone()
        finally:
            conn.rollback()
            conn.close()
        if not fn:
            raise unittest.SkipTest("0190 has not been applied")
        if objects:
            raise unittest.SkipTest("storage.objects exists here; this suite runs in the db lane, "
                                    "where storage-api has not created it")
        # Committed, because the owner may not create in the storage schema and supabase_admin's
        # connection is not the test's. Dropped by tearDownClass.
        admin = connect(DB_ADMIN_USER)
        try:
            cur = admin.cursor()
            cur.execute(
                "CREATE TABLE storage.objects (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, "
                "bucket_id text NOT NULL, name text NOT NULL, metadata jsonb, "
                "created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());")
            cur.execute("GRANT ALL ON storage.objects TO postgres;")
            admin.commit()
        finally:
            admin.close()

    @classmethod
    def tearDownClass(cls):
        admin = connect(DB_ADMIN_USER)
        try:
            admin.cursor().execute("DROP TABLE IF EXISTS storage.objects;")
            admin.commit()
        finally:
            admin.close()

    def setUp(self):
        self.conn = connect()
        self.addCleanup(self.conn.close)
        self.addCleanup(self.conn.rollback)
        self.cur = self.conn.cursor()
        self.cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s) ON CONFLICT (id) DO NOTHING;",
                         (MANAGER, "uploaded-capture-devices@test.local"))
        self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) "
                         "SELECT %s, id FROM public.roles WHERE name = 'Shopfloor_Manager' ON CONFLICT DO NOTHING;",
                         (MANAGER,))
        self.gw = str(uuid.uuid4())
        self.cur.execute("INSERT INTO public.gateways (id, name, location_scope, deployment) "
                         "VALUES (%s, %s, 'cell', 'remote') RETURNING sparkplug_id;",
                         (self.gw, f"Test_Upload_Devices_GW_{self.gw[:8]}"))
        self.gw_wire = self.cur.fetchone()[0]
        dev = str(uuid.uuid4())
        self.cur.execute("INSERT INTO public.devices (id, name, gateway_id, status) "
                         "VALUES (%s, %s, %s, 'OFFLINE') RETURNING sparkplug_id;",
                         (dev, f"Test_Upload_Devices_Dev_{dev[:8]}", self.gw))
        self.dev_wire = self.cur.fetchone()[0]

    def _run(self, sql, args=()):
        """One statement as the manager, kept on success; a refusal leaves the fixture standing."""
        self.cur.execute("SAVEPOINT call;")
        try:
            self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": MANAGER, "role": "authenticated"}),))
            self.cur.execute(sql, args)
            result = self.cur.fetchall()
        except Exception:
            self.cur.execute("ROLLBACK TO SAVEPOINT call;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT call;")
        return result

    def _upload(self, replace=False):
        """An upload begun as the page begins one, with its object in the bucket: the path."""
        issued = self._run("SELECT public.begin_capture_upload('gateway', %s, %s, NULL);",
                           (self.gw, replace))[0][0]
        self.cur.execute("INSERT INTO storage.objects (bucket_id, name, metadata) "
                         "VALUES ('broker-captures', %s, '{\"size\": 3145}'::jsonb);", (issued["storage_path"],))
        return issued["storage_path"]

    def _register(self, path, manifest, replace=False):
        return self._run("SELECT public.register_uploaded_capture('gateway', %s, %s, 1, 4, %s::jsonb, "
                         "'uploaded through the API', %s);",
                         (self.gw, path, json.dumps(manifest), replace))[0][0]

    def _refused(self, path, manifest, replace=False):
        with self.assertRaisesRegex(pg_errors.InvalidParameterValue, REFUSAL):
            self._register(path, manifest, replace)

    def _stored(self):
        self.cur.execute("SELECT id, storage_path, manifest FROM public.captures "
                         "WHERE subject_kind = 'gateway' AND gateway_id = %s;", (self.gw,))
        return self.cur.fetchall()

    def test_a_manifest_without_device_ids_is_refused(self):
        path = self._upload()
        # A manifest that is not an object is kept as {} (capped_capture_manifest()), so it has none.
        for manifest in ({}, {"metric_names": ["Temp"], "birth_captured": True}, {"device_id": [self.dev_wire]},
                         [self.dev_wire]):
            with self.subTest(manifest=manifest):
                self._refused(path, manifest)
        # The parameter's default, '{}', is refused too.
        with self.assertRaisesRegex(pg_errors.InvalidParameterValue, REFUSAL):
            self._run("SELECT public.register_uploaded_capture('gateway', %s, %s, 1, 4);", (self.gw, path))
        self.assertEqual(self._stored(), [])

    def test_a_device_ids_that_is_not_an_array_is_refused(self):
        path = self._upload()
        for device_ids in (self.dev_wire, {"0": self.dev_wire}, 7, True, None):
            with self.subTest(device_ids=device_ids):
                self._refused(path, {"device_ids": device_ids})
        self.assertEqual(self._stored(), [])

    def test_a_list_with_an_entry_that_is_not_a_string_is_refused(self):
        path = self._upload()
        for device_ids in ([self.dev_wire, 7], [None], [[self.dev_wire]], [{"id": self.dev_wire}], [False]):
            with self.subTest(device_ids=device_ids):
                self._refused(path, {"device_ids": device_ids})
        self.assertEqual(self._stored(), [])

    def test_a_refusal_leaves_the_stored_capture_and_the_upload_as_they_were(self):
        self.cur.execute("INSERT INTO public.captures (subject_kind, gateway_id, subject_sparkplug_id, "
                         "storage_path, size_bytes, message_count, note, manifest) "
                         "VALUES ('gateway', %s, %s, %s, 1507, 4, 'keep', %s) RETURNING id;",
                         (self.gw, self.gw_wire, f"{self.gw_wire}/capture.json",
                          json.dumps({"device_ids": [self.dev_wire]})))
        old = self.cur.fetchone()[0]
        path = self._upload(replace=True)
        before = self._stored()

        self._refused(path, {"metric_names": ["Temp"]}, replace=True)
        self.assertEqual(self._stored(), before, "a refused upload repointed the row")
        self.cur.execute("SELECT closed_at, capture_id FROM public.capture_uploads WHERE storage_path = %s;", (path,))
        self.assertEqual(self.cur.fetchone(), (None, None), "a refused upload closed the upload it was")
        self.cur.execute("SELECT count(*) FROM public.audit_trail WHERE action = 'CAPTURE_UPLOADED' "
                         "AND new_data ->> 'storage_path' = %s;", (path,))
        self.assertEqual(self.cur.fetchone()[0], 0, "a refused upload left a CAPTURE_UPLOADED row")

        # The same upload, sent again with the list, replaces the stored capture.
        new = self._register(path, {"device_ids": [self.dev_wire]}, replace=True)
        self.assertNotEqual(new, old)
        self.assertEqual([(row[0], row[1]) for row in self._stored()], [(new, path)])

    def test_an_empty_list_is_stored(self):
        """A recording with no device messages has no devices to list."""
        path = self._upload()
        capture = self._register(path, {"device_ids": [], "edge_node_ids": [self.gw_wire]})
        self.assertEqual(self._stored(), [(capture, path, {"device_ids": [], "edge_node_ids": [self.gw_wire]})])

    def test_a_list_of_ids_is_stored_as_given(self):
        path = self._upload()
        manifest = {"device_ids": [self.dev_wire, "dev-from-another-site"], "metric_names": ["Temp"]}
        capture = self._register(path, manifest)
        stored = self._stored()
        self.assertEqual([(row[0], row[1]) for row in stored], [(capture, path)])
        self.assertEqual(stored[0][2]["device_ids"], manifest["device_ids"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
