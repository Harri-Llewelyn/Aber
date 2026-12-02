# suite:
#   lanes: db
#   why: 0359 -- a DBIRTH's values are stored with the time the device stated each one at. The gate
#     writes asset_config.stated_at from each row it is sent, and updated_at stays the database's
#     time. A row sent without one, as an ingestion from before 0359 sends it, stores none, and a
#     reader then takes updated_at as before. A later birth replaces the time with its own, or with
#     none. The gate still answers only the ingestion principal, through the role it calls as, and
#     keeps the one form PostgREST can call by name.

"""
A stored birth keeps the time the device stated it at (0359).

    python supabase/migrations/test_a_stored_birth_keeps_the_devices_time.py

Requires the Supabase database (54322 by default) and the schema the chain declares.

Every test rolls back: writes to `gateways` and `devices` fire the audit-trail trigger, and that
table is append-only to every application role.
"""
import json
import os
import unittest
import uuid
from datetime import datetime

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

# The Service_Ingestor machine principal (0046): the identity the daemon's token names.
INGESTION_PRINCIPAL = "b0000000-0000-4000-8000-000000000002"
DOUBLE, STRING = 10, 12
STATED = "2026-11-28T10:00:00+00:00"
LATER = "2026-11-28T11:30:00.250000+00:00"


def get_connection():
    conn = psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD
    )
    conn.autocommit = False
    return conn


def when(text):
    return datetime.fromisoformat(text)


class StoredBirth(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        gid, did = str(uuid.uuid4()), str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO public.gateways (id, name, location_scope, deployment) "
            "VALUES (%s, %s, 'cell', 'remote');", (gid, f"Test_Stated_GW_{gid[:8]}"))
        self.cur.execute(
            "INSERT INTO public.devices (id, name, gateway_id) VALUES (%s, %s, %s) RETURNING sparkplug_id;",
            (did, f"Test_Stated_Dev_{did[:8]}", gid))
        self.asset = self.cur.fetchone()[0]

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def as_caller(self, principal=INGESTION_PRINCIPAL):
        """The role and the token PostgREST gives the daemon's call."""
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true)",
                         (json.dumps({"sub": principal, "role": "authenticated"}),))
        self.cur.execute("SET LOCAL ROLE authenticated;")

    def store(self, rows, principal=INGESTION_PRINCIPAL):
        """One call of the gate, as store_birth_parameters() makes it: the asset and the rows."""
        self.as_caller(principal)
        self.cur.execute("SELECT public.ingest_store_birth_parameters(p_asset_id => %s, p_rows => %s::jsonb);",
                         (self.asset, json.dumps(rows)))
        written = self.cur.fetchone()[0]
        self.cur.execute("RESET ROLE;")
        return written

    def stored(self):
        """{metric_name: (value, stated_at, updated_at)} of this test's device."""
        self.cur.execute(
            "SELECT metric_name, coalesce(val_double::text, val_string), stated_at, updated_at "
            "FROM public.asset_config WHERE asset_id = %s;", (self.asset,))
        return {name: (value, stated, updated) for name, value, stated, updated in self.cur.fetchall()}

    def now(self):
        self.cur.execute("SELECT now();")
        return self.cur.fetchone()[0]


class TheTimeIsStored(StoredBirth):
    def test_each_value_keeps_the_time_the_device_stated_it_at(self):
        written = self.store([
            {"metric_name": "Config/LIMIT", "val_double": 40, "datatype": DOUBLE, "stated_at": STATED},
            {"metric_name": "Config/MODE", "val_string": "AUTO", "datatype": STRING, "stated_at": LATER},
        ])
        self.assertEqual(written, 2)
        now = self.now()
        self.assertEqual(self.stored(), {
            "Config/LIMIT": ("40", when(STATED), now),
            "Config/MODE": ("AUTO", when(LATER), now),
        }, "stated_at is the device's time, and updated_at stays the database's")

    def test_a_row_sent_without_a_time_stores_none_and_keeps_the_databases(self):
        # What an ingestion from before 0359 sends. A reader then takes updated_at, as before.
        self.store([{"metric_name": "Config/LIMIT", "val_double": 40, "datatype": DOUBLE}])
        self.assertEqual(self.stored(), {"Config/LIMIT": ("40", None, self.now())})

    def test_a_later_birth_replaces_the_time_with_its_own_or_with_none(self):
        self.store([{"metric_name": "Config/LIMIT", "val_double": 40, "stated_at": STATED}])
        self.store([{"metric_name": "Config/LIMIT", "val_double": 45, "stated_at": LATER}])
        self.assertEqual(self.stored()["Config/LIMIT"][:2], ("45", when(LATER)))
        self.store([{"metric_name": "Config/LIMIT", "val_double": 50}])
        self.assertEqual(self.stored()["Config/LIMIT"][:2], ("50", None),
                         "a later birth that sends no time leaves none, not the earlier birth's")

    def test_a_row_written_before_0359_reads_no_time(self):
        self.cur.execute(
            "INSERT INTO public.asset_config (asset_id, metric_name, val_double, datatype) "
            "VALUES (%s, 'Config/LIMIT', 40, %s);", (self.asset, DOUBLE))
        self.assertIsNone(self.stored()["Config/LIMIT"][1])


class TheGateKeepsItsShape(StoredBirth):
    def test_any_other_caller_is_refused_and_nothing_is_written(self):
        self.cur.execute("SAVEPOINT refused;")
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.store([{"metric_name": "Config/LIMIT", "val_double": 40, "stated_at": STATED}],
                       principal=str(uuid.uuid4()))
        # Back to before the call, as postgres, with the device still there to read.
        self.cur.execute("ROLLBACK TO SAVEPOINT refused;")
        self.assertEqual(self.stored(), {})

    def test_it_has_one_form_which_anon_may_not_call(self):
        self.cur.execute(
            "SELECT p.oid::regprocedure::text FROM pg_proc p "
            "WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ingest_store_birth_parameters';")
        self.assertEqual(self.cur.fetchall(),
                         [("ingest_store_birth_parameters(text,jsonb,timestamp with time zone)",)])
        self.cur.execute(
            "SELECT has_function_privilege('anon', 'public.ingest_store_birth_parameters(text, jsonb, timestamptz)', 'EXECUTE'), "
            "has_function_privilege('authenticated', 'public.ingest_store_birth_parameters(text, jsonb, timestamptz)', 'EXECUTE');")
        self.assertEqual(self.cur.fetchone(), (False, True))

    def test_the_column_is_a_time_with_its_zone_that_anyone_who_reads_the_row_reads(self):
        self.cur.execute(
            "SELECT format_type(atttypid, atttypmod), attnotnull FROM pg_attribute "
            "WHERE attrelid = 'public.asset_config'::regclass AND attname = 'stated_at' AND NOT attisdropped;")
        self.assertEqual(self.cur.fetchone(), ("timestamp with time zone", False))
        self.cur.execute("SELECT has_column_privilege('authenticated', 'public.asset_config', 'stated_at', 'SELECT');")
        self.assertTrue(self.cur.fetchone()[0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
