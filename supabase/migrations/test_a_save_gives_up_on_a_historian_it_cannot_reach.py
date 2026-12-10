# suite:
#   lanes: db
#   why: 0388 -- timescaledb_server waits 2 s for a connect (connect_timeout 2, tcp_user_timeout 2000),
#     a replay sets both back and 0001's own options leave them alone; with the historian at an
#     address that drops packets, a save that asks it is applied, and the drawer's read answers,
#     within the 8 s a signed-in call may take.

"""
A save gives up on a historian it cannot reach (0388).

    python supabase/migrations/test_a_save_gives_up_on_a_historian_it_cannot_reach.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The historian is pointed, inside the transaction, at 192.0.2.1: TEST-NET-1 (RFC 5737), which no
network routes, so a connect to it waits until a timeout ends it. Every test rolls back.

What is held here:

  * The server. timescaledb_server has connect_timeout 2 and tcp_user_timeout 2000. Replaying 0388
    sets back a value changed and an option dropped, and changes nothing when both are as it states
    them; the options 0001 states on each boot leave both alone.
  * A save. With the historian unreachable, a save of two triggers, two metrics, on a device never
    born and a born one whose births declare neither, is applied within an 8 s statement timeout,
    warning of the device never born on each trigger and of nothing it would have to guess; the
    transaction is marked so the historian is asked once.
  * The drawer's read. With the historian unreachable, an Operator's read of the same saved automation
    answers within 8 s, naming the device never born for each metric.
"""
import glob
import json
import os
import re
import unittest

import psycopg2
import psycopg2.errors
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

HERE = os.path.dirname(os.path.abspath(__file__))
MIGRATION = glob.glob(os.path.join(HERE, "0388_*.sql"))[0]

MANAGER_ID = "a0d17388-0000-4000-8000-0000000388a1"
OPERATOR_ID = "a0d17388-0000-4000-8000-0000000388a2"
PEOPLE = ((MANAGER_ID, "Shopfloor_Manager"), (OPERATOR_ID, "Operator"))
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
NEVER = "a7d17388-1000-4000-8000-000000000001"
BORN = "b7d17388-1000-4000-8000-000000000002"
NAMES = {NEVER: "Test_0388_Lathe_1", BORN: "Test_0388_Lathe_2"}
TEMP = "Test_0388/Coolant_Temp"
LOAD = "Test_0388/Spindle_Load"
WANT = ["connect_timeout=2", "tcp_user_timeout=2000"]
UNREACHABLE = "192.0.2.1"


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def migration_text():
    """The file, without a transaction of its own, which would commit the test's."""
    with open(MIGRATION, "r", encoding="utf-8") as handle:
        return re.sub(r"(?m)^(BEGIN|COMMIT);\s*$", "", handle.read())


def automation():
    return {"id": "coolant-0388", "alias": "Coolant hot", "enabled": True,
            "triggers": [{"trigger": "threshold", "device": [NEVER, BORN], "metric": metric, "above": 80}
                         for metric in (TEMP, LOAD)],
            "actions": [{"action": "alert", "severity": "warning"}]}


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT srvoptions FROM pg_foreign_server WHERE srvname = 'timescaledb_server';")
        row = self.cur.fetchone()
        if row is None or not set(WANT) <= set(row[0] or []):
            self.skipTest("0388 is not applied to this database")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def options(self):
        self.cur.execute("SELECT srvoptions FROM pg_foreign_server WHERE srvname = 'timescaledb_server';")
        return self.cur.fetchone()[0]

    def server_row(self):
        """The server's row version: an ALTER SERVER writes a new one."""
        self.cur.execute("SELECT ctid::text FROM pg_foreign_server WHERE srvname = 'timescaledb_server';")
        return self.cur.fetchone()[0]


class TheServer(Base):
    def test_it_waits_two_seconds_for_a_connect(self):
        self.assertLessEqual(set(WANT), set(self.options()))

    def test_a_replay_sets_both_back_and_changes_nothing_when_they_are_as_it_states(self):
        self.cur.execute("ALTER SERVER timescaledb_server OPTIONS (SET connect_timeout '30', DROP tcp_user_timeout);")
        self.cur.execute(migration_text())
        self.assertLessEqual(set(WANT), set(self.options()))
        self.assertEqual([o for o in self.options() if o.startswith(("connect_timeout=", "tcp_user_timeout="))], WANT)
        before = self.server_row()
        self.cur.execute(migration_text())
        self.assertEqual(self.server_row(), before, "a replay with nothing to change writes nothing")

    def test_the_options_0001_states_leave_both_alone(self):
        # 0001 SETs or ADDs only these on each boot.
        self.cur.execute("ALTER SERVER timescaledb_server OPTIONS (SET host 'not-a-real-historian.invalid',"
                         " SET port '5432', SET dbname 'postgres', SET sslmode 'disable');")
        self.assertLessEqual(set(WANT), set(self.options()))


class Unreachable(Base):
    def setUp(self):
        super().setUp()
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@unreachable.test"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10), (%s, 10);", (TEMP, LOAD))
        self.cur.execute("INSERT INTO public.devices (id, name, first_dbirth_at, last_birth_metrics) VALUES"
                         " (%s, %s, NULL, NULL), (%s, %s, now() - interval '1 day', ARRAY['Test_0388/Other']);",
                         (NEVER, NAMES[NEVER], BORN, NAMES[BORN]))
        self.cur.execute("ALTER SERVER timescaledb_server OPTIONS (SET host %s);", (UNREACHABLE,))

    def as_person(self, user_id, sql, args):
        """As a signed-in person, under the 8 s statement timeout a signed-in call has."""
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                         (json.dumps({"sub": user_id, "role": "authenticated", "aal": "aal1"}),))
        self.cur.execute("SET LOCAL ROLE authenticated;")
        self.cur.execute("SET LOCAL statement_timeout = '8s';")
        # A cancelled statement fails the test here; tearDown rolls the transaction back.
        self.cur.execute(sql, args)
        rows = self.cur.fetchall()
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SET LOCAL statement_timeout = 0;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        return rows

    def save(self):
        return self.as_person(MANAGER_ID, "SELECT public.apply_automations(%s::jsonb, false);", (Json([automation()]),))[0][0][0]

    def test_a_save_that_asks_it_is_applied(self):
        result = self.save()
        self.assertEqual((result["status"], result["reasons"]), ("new", []), result)
        self.assertEqual([w["message"] for w in result["warnings"]],
                         [f"{NAMES[NEVER]} has not reported {TEMP}.", f"{NAMES[NEVER]} has not reported {LOAD}."])
        self.cur.execute("SELECT current_setting('aber.historian_unreachable', true);")
        self.assertEqual(self.cur.fetchone()[0], "on", "asked once, and not again in the transaction")

    def test_the_drawers_read_answers(self):
        # Saved while the births declared both metrics, so the save asks no historian; the read does.
        self.cur.execute("UPDATE public.devices SET last_birth_metrics = ARRAY[%s, %s] WHERE id = %s;", (TEMP, LOAD, BORN))
        result = self.save()
        self.cur.execute("UPDATE public.devices SET last_birth_metrics = ARRAY['Test_0388/Other'] WHERE id = %s;", (BORN,))
        rows = self.as_person(OPERATOR_ID, "SELECT device_id::text, metric_name FROM public.automation_devices_not_reporting(%s)"
                              " ORDER BY metric_name;", (result["id"],))
        self.assertEqual(rows, [(NEVER, TEMP), (NEVER, LOAD)])


if __name__ == "__main__":
    unittest.main(verbosity=2)
