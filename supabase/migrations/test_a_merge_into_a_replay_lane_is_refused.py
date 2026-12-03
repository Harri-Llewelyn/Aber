# suite:
#   lanes: db
#   why: 0362. approve_quarantined_device()'s merge refused an archived, held or seen target but not a
#     replay lane, so a real device's birth could be merged into a recording's stand-in through the API.
#     Holds the refusal's words for each kind of lane, that it changes nothing, that a merge into an
#     ordinary device is made as before, and a second boot.

"""
A merge into a replay lane is refused (0362).

    python supabase/migrations/test_a_merge_into_a_replay_lane_is_refused.py

Requires the Supabase database (54322 by default) and the schema the chain declares.

  * A lane is a device with shadow_of set, or a device on a Playback gateway whose shadow_of was lost.
    A merge into one is refused with raise_exception, in a sentence that names it and says what to do,
    before the target's other refusals, and changes neither device.
  * A merge into an ordinary device that was never seen is made as before.

Every test rolls back.
"""
import glob
import json
import os
import re
import unittest
import uuid

import psycopg2

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

HERE = os.path.dirname(os.path.abspath(__file__))
MIGRATION = glob.glob(os.path.join(HERE, "0362_*.sql"))[0]

MANAGER = "a0d17070-0000-4000-8000-000000000362"
INGESTOR = "b0000000-0000-4000-8000-000000000002"

LANE = r'^"{name}" is a replay lane, a recording\'s stand-in, so nothing was merged into it\. Merge into the device it replays instead\.$'


def get_connection():
    conn = psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD
    )
    conn.autocommit = False
    return conn


def migration_text():
    with open(MIGRATION, "r", encoding="utf-8") as handle:
        return re.sub(r"(?m)^(BEGIN|COMMIT);\s*$", "", handle.read())


class Base(unittest.TestCase):
    """One transaction per test: fixtures as the owner, each call as its caller, a rollback."""

    @classmethod
    def setUpClass(cls):
        conn = get_connection()
        try:
            cur = conn.cursor()
            cur.execute("SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure("
                        "'public.approve_quarantined_device(uuid, uuid, uuid, uuid, text, uuid, text, boolean, boolean, uuid, boolean)');")
            row = cur.fetchone()
            if row is None or "IF v_lane IS TRUE THEN" not in row[0]:
                raise unittest.SkipTest(f"{os.path.basename(MIGRATION)} has not been applied")
        finally:
            conn.rollback()
            conn.close()

    def setUp(self):
        self.conn = get_connection()
        self.addCleanup(self.conn.close)
        self.addCleanup(self.conn.rollback)
        self.cur = self.conn.cursor()
        self.tag = uuid.uuid4().hex[:8]
        self.cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s) ON CONFLICT (id) DO NOTHING;",
                         (MANAGER, f"{MANAGER}@lane-0362.test"))
        self.cur.execute(
            "INSERT INTO public.user_roles (user_id, role_id) SELECT %s, id FROM public.roles"
            " WHERE name = 'Shopfloor_Manager' ON CONFLICT DO NOTHING;", (MANAGER,))
        self.cur.execute(
            "INSERT INTO public.gateways (name, location_scope, deployment, is_simulated, is_shadow)"
            " VALUES (%s, 'cell', 'host', true, true) RETURNING id;", (f"Playback {self.tag}",))
        self.playback = str(self.cur.fetchone()[0])

    # -- fixtures, as the owner ----------------------------------------------------------------

    def provisioned(self, name):
        """A device a person added, as the Devices page does: not held, and not yet heard from."""
        device = str(uuid.uuid4())
        self.cur.execute("INSERT INTO public.devices (id, name) VALUES (%s, %s);", (device, f"{name} {self.tag}"))
        return device

    def lane(self, machine, played=False):
        """A replay lane of `machine`, as ensure_shadow_devices() mints one, and its first birth if it played."""
        lane = str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO public.devices (id, name, gateway_id, shadow_of, first_dbirth_at)"
            " VALUES (%s, %s, %s, %s, CASE WHEN %s THEN now() END);",
            (lane, f"Machine (replay) {self.tag}", self.playback, machine, played))
        return lane

    def discovered(self, name):
        """A device nobody registered, as its first birth makes it: the ingestion gate's own row."""
        self.cur.execute("SET ROLE authenticated;")
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                         (json.dumps({"sub": INGESTOR, "role": "authenticated"}),))
        self.cur.execute(
            "SELECT id FROM public.ingest_register_quarantined_device(%s, NULL, %s, 'UNKNOWN_DEVICE: test',"
            " 'reported_identity');", (f"{name} {self.tag}", f"{name}-{self.tag}"))
        device = str(self.cur.fetchone()[0])
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("INSERT INTO public.asset_config (asset_id, metric_name, val_string)"
                         " SELECT sparkplug_id, 'Properties/Serial', 'x' FROM public.devices WHERE id = %s;", (device,))
        return device

    # -- reads and the call --------------------------------------------------------------------

    def rows(self, *devices):
        """Each device whole, and the birth values recorded under its id."""
        self.cur.execute(
            "SELECT to_jsonb(d), (SELECT jsonb_agg(a.metric_name ORDER BY a.metric_name)"
            " FROM public.asset_config a WHERE a.asset_id = d.sparkplug_id)"
            " FROM public.devices d WHERE d.id = ANY (%s::uuid[]) ORDER BY d.id;", (list(devices),))
        return self.cur.fetchall()

    def merge(self, device, into):
        self.cur.execute(
            "SELECT public.approve_quarantined_device(p_device_id => %s, p_actor_id => %s,"
            " p_merge_into_device_id => %s);", (device, MANAGER, into))
        return self.cur.fetchone()[0]

    def refused(self, source, into):
        """The merge is refused as raise_exception in the lane's words, and changes neither device."""
        before = self.rows(source, into)
        self.cur.execute("SAVEPOINT merge;")
        with self.assertRaises(psycopg2.Error) as raised:
            self.merge(source, into)
        self.cur.execute("ROLLBACK TO SAVEPOINT merge;")
        self.assertEqual(raised.exception.pgcode, "P0001")
        self.assertRegex(raised.exception.diag.message_primary, LANE.format(name=re.escape(f"Machine (replay) {self.tag}")))
        self.assertEqual(self.rows(source, into), before)


class TheMergeIntoALane(Base):
    def test_a_lane_that_never_played_is_refused(self):
        self.refused(self.discovered("Discovered"), self.lane(self.provisioned("Machine")))

    def test_a_lane_that_played_is_refused_as_a_lane(self):
        # Not as a device that has sent its first birth: that refusal says it is a device of its own.
        self.refused(self.discovered("Discovered"), self.lane(self.provisioned("Machine"), played=True))

    def test_an_archived_lane_is_refused_as_a_lane(self):
        # Archiving the machine archives its lanes; restoring a lane would not make it a target.
        machine = self.provisioned("Machine")
        lane = self.lane(machine)
        self.cur.execute("UPDATE public.devices SET is_archived = true, archived_at = now() WHERE id = %s;", (machine,))
        self.cur.execute("SELECT is_archived FROM public.devices WHERE id = %s;", (lane,))
        self.assertIs(self.cur.fetchone()[0], True)
        self.refused(self.discovered("Discovered"), lane)

    def test_a_lane_whose_machine_was_lost_is_refused_by_its_gateway(self):
        # devices_shadow_of_fkey is ON DELETE SET NULL: a site whose machine was deleted before lanes
        # went with their machines keeps the lane on the Playback gateway with no shadow_of.
        lane = self.lane(self.provisioned("Machine"))
        self.cur.execute("UPDATE public.devices SET shadow_of = NULL WHERE id = %s;", (lane,))
        self.refused(self.discovered("Discovered"), lane)

    def test_the_refusal_is_answered_in_its_own_words(self):
        # approve-quarantine answers raise_exception (P0001) as a 409 with the sentence as it is worded.
        source, lane = self.discovered("Discovered"), self.lane(self.provisioned("Machine"))
        self.cur.execute("SAVEPOINT merge;")
        with self.assertRaises(psycopg2.Error) as raised:
            self.merge(source, lane)
        self.cur.execute("ROLLBACK TO SAVEPOINT merge;")
        self.assertEqual(raised.exception.diag.sqlstate, "P0001")
        self.assertNotRegex(raised.exception.diag.message_primary, r"[a-z]+_[a-z]+|\(\)")


class TheMergeIntoADevice(Base):
    def test_a_device_nobody_registered_merges_into_one_never_seen_as_before(self):
        machine = self.provisioned("Machine")
        self.lane(machine)
        source = self.discovered("Discovered")
        answer = self.merge(source, machine)
        self.assertTrue(answer["merged"])
        self.assertEqual(answer["discarded_device_id"], source)
        [(device, births)] = self.rows(source, machine)
        self.assertEqual(device["id"], machine)
        self.assertEqual(device["reported_identity"], f"Discovered-{self.tag}")
        self.assertEqual((device["status"], device["is_quarantined"], device["shadow_of"]), ("ONLINE", False, None))
        self.assertIsNotNone(device["first_dbirth_at"])
        self.assertEqual(births, ["Properties/Serial"])

    def test_a_device_on_a_real_gateway_is_no_lane(self):
        self.cur.execute(
            "INSERT INTO public.gateways (name, location_scope, deployment) VALUES (%s, 'cell', 'remote') RETURNING id;",
            (f"Line {self.tag}",))
        gateway = self.cur.fetchone()[0]
        machine = self.provisioned("Machine")
        self.cur.execute("UPDATE public.devices SET gateway_id = %s WHERE id = %s;", (gateway, machine))
        self.assertTrue(self.merge(self.discovered("Discovered"), machine)["merged"])


class TheDeclarations(Base):
    def test_a_second_boot_changes_nothing_and_says_nothing(self):
        source, lane = self.discovered("Discovered"), self.lane(self.provisioned("Machine"))
        before = self.rows(source, lane)
        del self.conn.notices[:]
        self.cur.execute(migration_text())
        self.assertEqual(self.rows(source, lane), before)
        self.assertEqual(list(self.conn.notices), [])
        self.refused(source, lane)

    def test_the_approval_is_one_function_only_the_service_role_may_call(self):
        self.cur.execute(
            "SELECT r, has_function_privilege(r, p.oid, 'EXECUTE'), p.prosecdef, p.proconfig FROM pg_proc p,"
            " unnest(ARRAY['anon', 'authenticated', 'service_role']) r"
            " WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'approve_quarantined_device' ORDER BY r;")
        self.assertEqual(self.cur.fetchall(), [("anon", False, True, ["search_path=public"]),
                                               ("authenticated", False, True, ["search_path=public"]),
                                               ("service_role", True, True, ["search_path=public"])])


if __name__ == "__main__":
    unittest.main(verbosity=2)
