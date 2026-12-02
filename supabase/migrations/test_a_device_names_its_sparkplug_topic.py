# suite:
#   lanes: db
#   why: 0346 -- that device_sparkplug_topics names the DDATA topic each device publishes on: the id
#     ingestion resolved it by (its issued id, its own reported id once admitted from Quarantine, or
#     its Instance_UUID), under its gateway's edge node id and the group the gateway publishes under,
#     and no topic for a device with no gateway; that it runs as its caller; and that a person reads it
#     and anon does not. aas-api names this topic in a shell, so a wrong answer sends a consumer to a
#     topic nothing publishes on.

"""
A device names its Sparkplug topic (0346).

    python supabase/migrations/test_a_device_names_its_sparkplug_topic.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here: `device_sparkplug_topics` answers every device with `spBv1.0/<group>/DDATA/<edge
node>/<device>`. The device's id follows `identity_source`, as ingestion last resolved it and the
dashboard's deviceIds() reads it: `sparkplug_id` is the issued id, `instance_uuid` the device's UUID, and
anything else, NULL included, its `reported_identity`, else the issued id. The edge node is the gateway's
`sparkplug_id`, and the group the one it last published under, else its configured one. A device with no
gateway has no topic. The view runs as its caller, anon reads nothing, and nobody writes through it.

EVERY TEST ROLLS BACK. Writes to gateways and devices fire the audit-trail trigger.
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

# The Service_Ingestor machine principal (0046): the identity the daemon's token names.
INGESTION_PRINCIPAL = "b0000000-0000-4000-8000-000000000002"
OPERATOR_ID = "a0d17070-0000-4000-8000-0000000346a1"

GROUP = "Aber_0346"
COLUMNS = ["device_id", "group_id", "edge_node_id", "topic_device_id", "ddata_topic"]


def get_connection():
    conn = psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD
    )
    conn.autocommit = False
    return conn


class Base(unittest.TestCase):
    """One transaction per test: fixtures as the owner, reads as a caller, a rollback."""

    def setUp(self):
        self.conn = get_connection()
        self.addCleanup(self.conn.close)
        self.addCleanup(self.conn.rollback)
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.device_sparkplug_topics');")
        if self.cur.fetchone()[0] is None:
            self.skipTest("0346 is not applied to this database")
        self.cur.execute(
            "INSERT INTO auth.users (id, email) VALUES (%s, %s) ON CONFLICT (id) DO NOTHING;",
            (OPERATOR_ID, "sparkplug-0346-operator@test.local"),
        )
        self.cur.execute(
            "INSERT INTO public.user_roles (user_id, role_id) "
            "SELECT %s, id FROM public.roles WHERE name = 'Operator' ON CONFLICT DO NOTHING;",
            (OPERATOR_ID,),
        )
        self.gateway, self.edge_node = self.make_gateway()

    # -- fixtures, as the owner ----------------------------------------------------------------

    def make_gateway(self, group=GROUP):
        """A gateway configured under `group`. Returns (id, sparkplug_id), its edge node id. Created while
        the site's group is `group`, then set back, as a site that changes its group leaves a gateway
        (0358 admits no other way)."""
        gateway_id = str(uuid.uuid4())
        self.cur.execute("SELECT value #>> '{}' FROM public.system_settings WHERE key = 'sparkplug.group_id';")
        site = self.cur.fetchone()[0]
        self.cur.execute("UPDATE public.system_settings SET read_only = false WHERE key = 'sparkplug.group_id';")
        self.cur.execute("UPDATE public.system_settings SET value = to_jsonb(%s::text) WHERE key = 'sparkplug.group_id';",
                         (group,))
        self.cur.execute(
            "INSERT INTO public.gateways (id, name, deployment) VALUES (%s, %s, 'remote') RETURNING sparkplug_id;",
            (gateway_id, f"Test_0346_GW_{gateway_id[:8]}"),
        )
        edge_node = self.cur.fetchone()[0]
        self.cur.execute("UPDATE public.system_settings SET value = to_jsonb(%s::text), read_only = true"
                         " WHERE key = 'sparkplug.group_id';", (site,))
        return gateway_id, edge_node

    def make_device(self, gateway_id, identity_source=None, reported_identity=None):
        """A registered device, as ingestion last resolved it. Returns (id, sparkplug_id)."""
        device_id = str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO public.devices (id, name, gateway_id, is_quarantined, identity_source, reported_identity) "
            "VALUES (%s, %s, %s, false, %s, %s) RETURNING sparkplug_id;",
            (device_id, f"Test_0346_{device_id[:8]}", gateway_id, identity_source, reported_identity),
        )
        return device_id, self.cur.fetchone()[0]

    # -- reads ---------------------------------------------------------------------------------

    def read(self, device_id, caller=None):
        """The device's row as a dict, read as the owner or as `caller` (a user id)."""
        rows = self.select("SELECT * FROM public.device_sparkplug_topics WHERE device_id = %s;",
                           (device_id,), caller)
        self.assertEqual(len(rows), 1, rows)
        return rows[0]

    def select(self, sql, args=(), caller=None):
        self.cur.execute("SAVEPOINT topic_read;")
        try:
            if caller:
                self.cur.execute("SELECT set_config('role', 'authenticated', true);")
                self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                                 (json.dumps({"sub": caller, "role": "authenticated"}),))
            self.cur.execute(sql, args)
            columns = [d.name for d in self.cur.description]
            rows = [dict(zip(columns, r)) for r in self.cur.fetchall()]
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT topic_read;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT topic_read;")
        return rows

    def topic(self, device_id):
        return self.read(device_id)["ddata_topic"]


class TheDeviceId(Base):
    def test_a_device_that_publishes_its_issued_id_is_named_by_it(self):
        dev, issued = self.make_device(self.gateway, "sparkplug_id")
        row = self.read(dev)
        self.assertEqual(row["topic_device_id"], issued)
        self.assertEqual(row["ddata_topic"], f"spBv1.0/{GROUP}/DDATA/{self.edge_node}/{issued}")

    def test_a_device_admitted_from_quarantine_is_named_by_its_own_id(self):
        dev, _ = self.make_device(self.gateway, "reported_identity", "Vendor_Mill_07")
        self.assertEqual(self.topic(dev), f"spBv1.0/{GROUP}/DDATA/{self.edge_node}/Vendor_Mill_07")

    def test_a_device_addressed_by_its_instance_uuid_is_named_by_it(self):
        dev, _ = self.make_device(self.gateway, "instance_uuid")
        self.assertEqual(self.topic(dev), f"spBv1.0/{GROUP}/DDATA/{self.edge_node}/{dev}")

    def test_a_device_that_now_publishes_its_issued_id_is_no_longer_named_by_the_id_it_reported(self):
        # reported_identity stays on the row after the device starts publishing its issued id.
        dev, issued = self.make_device(self.gateway, "sparkplug_id", "Vendor_Mill_07")
        self.assertEqual(self.read(dev)["topic_device_id"], issued)

    def test_a_device_not_born_since_the_column_was_recorded_keeps_the_id_it_reported(self):
        dev, _ = self.make_device(self.gateway, None, "plc-10")
        self.assertEqual(self.read(dev)["topic_device_id"], "plc-10")

    def test_a_device_never_born_is_named_by_its_issued_id(self):
        for reported in (None, ""):
            with self.subTest(reported_identity=reported):
                dev, issued = self.make_device(self.gateway, None, reported)
                self.assertEqual(self.read(dev)["topic_device_id"], issued)


class TheEdgeNodeAndTheGroup(Base):
    def test_the_edge_node_is_the_gateway_s_sparkplug_id(self):
        dev, _ = self.make_device(self.gateway, "sparkplug_id")
        row = self.read(dev)
        self.assertEqual((row["group_id"], row["edge_node_id"]), (GROUP, self.edge_node))

    def test_the_group_the_gateway_publishes_under_comes_first(self):
        dev, issued = self.make_device(self.gateway, "sparkplug_id")
        self.cur.execute("UPDATE public.gateways SET observed_sparkplug_group = 'Observed_0346' WHERE id = %s;",
                         (self.gateway,))
        row = self.read(dev)
        self.assertEqual(row["group_id"], "Observed_0346")
        self.assertEqual(row["ddata_topic"], f"spBv1.0/Observed_0346/DDATA/{self.edge_node}/{issued}")

    def test_a_device_with_no_gateway_has_no_topic(self):
        dev, _ = self.make_device(None, "reported_identity", "Loose_01")
        row = self.read(dev)
        self.assertEqual(
            (row["group_id"], row["edge_node_id"], row["topic_device_id"], row["ddata_topic"]),
            (None, None, "Loose_01", None),
        )

    def test_a_move_to_another_gateway_moves_the_topic_at_once(self):
        dev, issued = self.make_device(self.gateway, "sparkplug_id")
        other, other_node = self.make_gateway("Other_0346")
        self.cur.execute("UPDATE public.devices SET gateway_id = %s WHERE id = %s;", (other, dev))
        self.assertEqual(self.topic(dev), f"spBv1.0/Other_0346/DDATA/{other_node}/{issued}")

    def test_every_row_with_a_gateway_has_a_topic_built_from_its_parts(self):
        self.make_device(self.gateway, "sparkplug_id")
        self.make_device(None)
        for row in self.select("SELECT * FROM public.device_sparkplug_topics;"):
            if row["edge_node_id"] is None:
                self.assertIsNone(row["ddata_topic"], row)
            else:
                self.assertEqual(
                    row["ddata_topic"],
                    f"spBv1.0/{row['group_id']}/DDATA/{row['edge_node_id']}/{row['topic_device_id']}",
                )


class WhoReadsIt(Base):
    def test_the_columns_are_the_ones_aas_api_and_the_api_reference_name(self):
        self.cur.execute("SELECT * FROM public.device_sparkplug_topics LIMIT 0;")
        self.assertEqual([d.name for d in self.cur.description], COLUMNS)

    def test_a_person_and_the_ingestion_principal_read_it(self):
        dev, issued = self.make_device(self.gateway, "sparkplug_id")
        for caller in (OPERATOR_ID, INGESTION_PRINCIPAL):
            with self.subTest(caller=caller):
                self.assertEqual(self.read(dev, caller=caller)["topic_device_id"], issued)

    def test_it_runs_as_its_caller(self):
        self.cur.execute(
            "SELECT 'security_invoker=true' = ANY (coalesce(reloptions, '{}')) FROM pg_class "
            "WHERE oid = 'public.device_sparkplug_topics'::regclass;"
        )
        self.assertTrue(self.cur.fetchone()[0])

    def test_anon_reads_nothing(self):
        self.cur.execute("SAVEPOINT anon_read;")
        self.cur.execute("SET LOCAL ROLE anon;")
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.cur.execute("SELECT * FROM public.device_sparkplug_topics LIMIT 1;")
        self.cur.execute("ROLLBACK TO SAVEPOINT anon_read;")

    def test_nobody_writes_through_it(self):
        self.cur.execute(
            "SELECT has_table_privilege('authenticated', 'public.device_sparkplug_topics', 'INSERT, UPDATE, DELETE');")
        self.assertFalse(self.cur.fetchone()[0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
