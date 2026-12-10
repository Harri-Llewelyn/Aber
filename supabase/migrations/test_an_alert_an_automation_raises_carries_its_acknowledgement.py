# suite:
#   lanes: db
#   why: 0384 -- the alert action's insert carries the acknowledgement each new occurrence inherits,
#     as 0231's trigger gave it (from the newest earlier occurrence, while that one is still firing),
#     read for every pair in one statement; the trigger skips the action's rows and still gives a
#     webhook-style insert its inheritance; and the setting that tells it so lasts the action's insert
#     alone.

"""
An alert an automation raises carries its acknowledgement (0384).

    python supabase/migrations/test_an_alert_an_automation_raises_carries_its_acknowledgement.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here:

  * The action carries it. Pairs whose fingerprint's newest earlier occurrence is firing and
    acknowledged take its acknowledgement, with the reason and the note; a fingerprint whose newest
    earlier one has resolved, whose acknowledgement was withdrawn, or that has none, takes nothing.
    The same with the inheritance trigger switched off: the action needs it no longer.
  * The trigger skips the action's rows: with aber.alert_action_insert on, an insert keeps what it is
    given, and after the action the setting is off again, so a later insert in the same transaction
    inherits through the trigger.
  * One statement reads what all of them inherit: the action's inheritance query runs once however
    many pairs fired, and the trigger's lookup does not run for them (counted with track_functions).

EVERY TEST ROLLS BACK.
"""
import os
import unittest
import uuid

import psycopg2
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

MANAGER_ID = "a0d17384-0000-4000-8000-0000000384b1"
MANAGER_EMAIL = "manager@inherit.test"
TRIGGER_ID = "a0d17384-0000-4000-8000-0000000384c1"
RAISED_AT = "2026-12-10T10:00:00Z"


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class InheritBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT position('aber.alert_action_insert' IN prosrc) > 0 FROM pg_proc"
                         " WHERE oid = 'public.alert_action_run(jsonb, timestamp with time zone)'::regprocedure;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0384 is not applied to this database")
        self.cur.execute("SELECT id FROM public.roles WHERE name = 'Shopfloor_Manager';")
        role = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                         " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;", (MANAGER_ID, MANAGER_EMAIL))
        self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s) ON CONFLICT DO NOTHING;",
                         (MANAGER_ID, role))
        # The action's pairs name a device; a stand-in is enough, nothing reads it here.
        self.devices = [str(uuid.uuid4()) for _ in range(5)]

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def fingerprint(self, n):
        self.cur.execute("SELECT public.automation_alert_fingerprint(%s, %s, 'Spindle/LOAD');", (TRIGGER_ID, self.devices[n]))
        return self.cur.fetchone()[0]

    def earlier(self, n, starts_at, status="firing", acknowledged=False):
        """An earlier occurrence of pair n's fingerprint, as the webhook or an earlier run left it."""
        self.cur.execute(
            "INSERT INTO public.platform_alerts (fingerprint, entity_type, sparkplug_id, alert_name, severity, status,"
            "                                    summary, starts_at, ends_at, labels)"
            " VALUES (%s, 'device', %s, 'Spindle hot', 'warning', %s, 'summary', %s,"
            "         CASE WHEN %s = 'resolved' THEN %s::timestamptz + interval '1 minute' END, '{}'::jsonb) RETURNING id;",
            (self.fingerprint(n), f"dev0384{n}", status, starts_at, status, starts_at))
        alert_id = self.cur.fetchone()[0]
        if acknowledged:
            self.cur.execute(
                "UPDATE public.platform_alerts SET acknowledged_at = %s::timestamptz + interval '5 minutes',"
                " acknowledged_by = %s, acknowledged_by_email = %s, acknowledgement_reason = 'other',"
                " acknowledgement_note = 'the coolant pump is out' WHERE id = %s;",
                (starts_at, MANAGER_ID, MANAGER_EMAIL, alert_id))
        return alert_id

    def raise_pairs(self, ns):
        pairs = [{"trigger_id": TRIGGER_ID, "entity_id": self.devices[n], "metric_name": "Spindle/LOAD",
                  "sparkplug_id": f"dev0384{n}", "alias": "Spindle hot", "severity": "warning",
                  "summary": f"pair {n}", "automation_key": "spindle-hot", "values": {}} for n in ns]
        self.cur.execute("SELECT public.alert_action_run(%s, %s);", (Json(pairs), RAISED_AT))

    def raised(self, n):
        self.cur.execute("SELECT acknowledged_at IS NOT NULL, acknowledged_by::text, acknowledged_by_email,"
                         "       acknowledgement_reason, acknowledgement_note"
                         "  FROM public.platform_alerts WHERE fingerprint = %s AND starts_at = %s;",
                         (self.fingerprint(n), RAISED_AT))
        return self.cur.fetchone()

    def standing(self):
        """0: firing and acknowledged; 1: resolved after; 2: withdrawn; 3: an older acknowledged one, then a resolved one; 4: none."""
        self.earlier(0, "2026-12-10T08:00:00Z", acknowledged=True)
        self.earlier(1, "2026-12-10T08:00:00Z", status="resolved", acknowledged=True)
        withdrawn = self.earlier(2, "2026-12-10T08:00:00Z", acknowledged=True)
        self.cur.execute("UPDATE public.platform_alerts SET acknowledged_at = NULL, acknowledged_by = NULL,"
                         " acknowledged_by_email = NULL, acknowledgement_reason = NULL, acknowledgement_note = NULL"
                         " WHERE id = %s;", (withdrawn,))
        self.earlier(3, "2026-12-10T07:00:00Z", acknowledged=True)
        self.earlier(3, "2026-12-10T08:00:00Z", status="resolved")


INHERITED = (True, MANAGER_ID, MANAGER_EMAIL, "other", "the coolant pump is out")
NOTHING = (False, None, None, None, None)


class TheActionCarriesIt(InheritBase):
    def test_each_pair_takes_what_the_trigger_gave(self):
        self.standing()
        self.raise_pairs(range(5))
        self.assertEqual([self.raised(n) for n in range(5)], [INHERITED, NOTHING, NOTHING, NOTHING, NOTHING])

    def test_without_the_trigger_the_action_still_carries_it(self):
        self.standing()
        self.cur.execute("ALTER TABLE public.platform_alerts DISABLE TRIGGER trg_platform_alerts_inherit_acknowledgement;")
        self.raise_pairs(range(5))
        self.assertEqual([self.raised(n) for n in range(5)], [INHERITED, NOTHING, NOTHING, NOTHING, NOTHING])


class TheTriggerSkipsTheActionsRows(InheritBase):
    def test_with_the_setting_on_an_insert_keeps_what_it_is_given(self):
        self.earlier(0, "2026-12-10T08:00:00Z", acknowledged=True)
        self.cur.execute("SELECT set_config('aber.alert_action_insert', 'on', true);")
        self.earlier(0, RAISED_AT)
        self.assertEqual(self.raised(0), NOTHING)

    def test_after_the_action_an_insert_inherits_through_the_trigger(self):
        self.earlier(0, "2026-12-10T08:00:00Z", acknowledged=True)
        self.earlier(1, "2026-12-10T08:00:00Z", acknowledged=True)
        self.raise_pairs([0])
        self.cur.execute("SELECT current_setting('aber.alert_action_insert', true);")
        self.assertEqual(self.cur.fetchone()[0], "")
        self.earlier(1, RAISED_AT)
        self.assertEqual(self.raised(1), INHERITED)


class OneStatement(InheritBase):
    def test_every_row_of_the_action_s_insert_is_one_the_trigger_skips(self):
        self.devices = [str(uuid.uuid4()) for _ in range(200)]
        for n in range(0, 200, 20):
            self.earlier(n, "2026-12-10T08:00:00Z", acknowledged=True)
        # A probe beside the inheritance trigger notes the setting each row is inserted under.
        self.cur.execute("CREATE TEMP TABLE probe_0384 (setting text) ON COMMIT DROP;")
        self.cur.execute("CREATE FUNCTION public.test_0384_probe() RETURNS trigger LANGUAGE plpgsql AS $$"
                         " BEGIN INSERT INTO probe_0384 VALUES (current_setting('aber.alert_action_insert', true)); RETURN NEW; END $$;")
        self.cur.execute("CREATE TRIGGER test_0384_probe BEFORE INSERT ON public.platform_alerts"
                         " FOR EACH ROW EXECUTE FUNCTION public.test_0384_probe();")
        self.raise_pairs(range(200))
        self.cur.execute("SELECT setting, count(*) FROM probe_0384 GROUP BY 1;")
        self.assertEqual(self.cur.fetchall(), [("on", 200)])
        self.assertEqual(sum(1 for n in range(200) if self.raised(n)[0]), 10)

    def test_the_trigger_still_fires_for_each_row(self):
        self.cur.execute("SET LOCAL track_functions = 'all';")
        fn = "public.platform_alerts_inherit_acknowledgement()"
        self.cur.execute("SELECT coalesce(pg_stat_get_xact_function_calls(%s::regprocedure::oid), 0);", (fn,))
        start = self.cur.fetchone()[0]
        self.raise_pairs(range(5))
        self.cur.execute("SELECT coalesce(pg_stat_get_xact_function_calls(%s::regprocedure::oid), 0);", (fn,))
        self.assertEqual(self.cur.fetchone()[0] - start, 5, "0231's row trigger stays, and returns at once")


if __name__ == "__main__":
    unittest.main(verbosity=2)
