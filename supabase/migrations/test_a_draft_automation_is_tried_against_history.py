# suite:
#   lanes: db
#   why: 0364, 0369 -- the hold is one pure function (it fires when `for` is served, rounds up to the
#     next instant, starts again after a breach that stopped, carries the state it starts from, waits
#     while held back, keeps silence as it was, and writes nothing); the evaluator stepped minute by
#     minute and the backtest over the same series raise the same occurrences, for threshold, for a
#     planted type, and for a counter rate, a time in state and a sum, over a long window too; the
#     backtest refuses what the save refuses with its reasons, an unreadable or archived device, and
#     answers cannot_try for more than its bound (a derived metric counting its inputs twice and the
#     minutes it looks back), a condition, a type with no past read and one from a queue, a derived
#     metric of a kind it cannot replay at its metric's key, and a file of two; near misses come from
#     each minute's minimum and maximum and from a breach shorter than `for`; each device is counted,
#     the noisiest first; and a backtest writes nothing.

"""
A draft automation is tried against history (0364), a threshold on a derived metric too (0369).

    python supabase/migrations/test_a_draft_automation_is_tried_against_history.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no historian, so local tables stand in for the foreign telemetry_latest, telemetry_1m and
telemetry_1h inside the transaction, as the evaluator's suite does. Every test rolls back.

What is held here:

  * The hold. automation_hold() is pure: a breach fires at its first instant held for `for`, and not
    before; a hold shorter than an instant's gap fires at the next one; a breach that stops first never
    fires, and the next starts again; a pair that starts pending or firing goes on from there; a step
    held back by a condition waits; an instant with no step leaves a pair as it was. No API role may
    execute it.
  * The guard. One series, read minute by minute by the evaluator from telemetry_latest and over the
    window by the backtest from the minutes, raises the same occurrences at the same instants: with a
    hold of five minutes and of none, through quiet minutes, and for a second trigger type planted with
    a past read of its own. A derived metric's inputs, stepped under the evaluator and backtested,
    raise the same occurrences: a counter rate through a stop and a reset, a time in state, a sum whose
    inputs start apart, each with a value carried in from the minutes before, from further back, and
    from the hours alone; and a long window, read at once.
  * The refusals. What the save refuses is refused with the same reasons, to the same roles; a device
    that is not there or is archived; and a window with no whole minute. What only a backtest cannot
    try is cannot_try, which the editor does not mark: more pairs times minutes than the bound, with
    what would fit, a derived metric counting each input twice over the window and the minutes it looks
    back, and each pair c_pair minutes more (0378);
    a condition; a type with no past read, and one that fires from a queue; a threshold on a derived
    metric of a kind it cannot replay, at its `metric`; and a file of two automations.
  * The result. Near misses from a minute whose maximum (above) or minimum (below) crossed when its last
    value did not, and from a breach shorter than `for`; occurrences with their value and length, the
    short ones counted; each device counted, the noisiest first; and nothing written anywhere.
"""
import json
import os
import unittest
from datetime import timedelta

import psycopg2
import psycopg2.errors
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

OPERATOR_ID = "a0d17364-0000-4000-8000-0000000364a1"
MANAGER_ID = "a0d17364-0000-4000-8000-0000000364a2"
PEOPLE = ((OPERATOR_ID, "Operator"), (MANAGER_ID, "Shopfloor_Manager"))
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
DEV_A = "a4d17364-1000-4000-8000-000000000001"
DEV_B = "b4d17364-1000-4000-8000-000000000002"
DEV_C = "c4d17364-1000-4000-8000-000000000003"
METRIC = "Test_0364/Spindle_Temperature"
HOLD = ("SELECT pair, started_at, fired_at, ended_at FROM public.automation_hold(%s::jsonb, %s::jsonb, %s::interval) "
        "ORDER BY pair, started_at;")

# A second trigger type with a past read of its own: it fires while a metric's value equals a number.
EQUAL_TYPE = """
CREATE FUNCTION public.test_equal_trigger_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('reasons', '[]'::jsonb,
    'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object(
               'device_position', d -> 'position', 'entity_id', d -> 'id', 'metric_name', p_item -> 'metric',
               'settings', jsonb_build_object('equals', p_item -> 'equals'))), '[]'::jsonb)
               FROM jsonb_array_elements(p_context -> 'devices') d));
$$;
CREATE FUNCTION public.test_equal_trigger_read(p_triggers jsonb, p_at timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision,
               observed_at timestamp with time zone, breached boolean, judged jsonb)
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT t.id, d.id, t.metric_name, l.val_double, l."time", l.val_double = (t.settings ->> 'equals')::double precision,
         jsonb_build_object('equals', t.settings -> 'equals')
    FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, settings jsonb)
    JOIN public.devices d ON d.id = t.entity_id
    JOIN timescale.telemetry_latest l ON l.asset_id = d.sparkplug_id AND l.metric_name = t.metric_name
   WHERE l.val_double IS NOT NULL AND p_at IS NOT NULL;
$$;
CREATE FUNCTION public.test_equal_trigger_words(p_pairs jsonb)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, words text, "values" jsonb)
    LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT (p ->> 'trigger_id')::uuid, (p ->> 'entity_id')::uuid, p ->> 'metric_name', 'equal', '{}'::jsonb
    FROM jsonb_array_elements(p_pairs) p;
$$;
CREATE FUNCTION public.test_equal_trigger_past_read(p_triggers jsonb, p_from timestamp with time zone, p_to timestamp with time zone)
RETURNS TABLE (trigger_id uuid, entity_id uuid, metric_name text, instant timestamp with time zone,
               value double precision, breached boolean, judged jsonb, brushed double precision)
    LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT t.id, d.id, t.metric_name, m.bucket + interval '1 minute', m.last_double,
         m.last_double = (t.settings ->> 'equals')::double precision, jsonb_build_object('equals', t.settings -> 'equals'), NULL::double precision
    FROM jsonb_to_recordset(p_triggers) AS t(id uuid, entity_id uuid, metric_name text, settings jsonb)
    JOIN public.devices d ON d.id = t.entity_id
    JOIN timescale.telemetry_1m m ON m.asset_id = d.sparkplug_id AND m.metric_name = t.metric_name
   WHERE m.bucket >= p_from - interval '1 minute' AND m.bucket < p_to AND m.last_double IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.test_equal_trigger_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_equal_trigger_read(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_equal_trigger_words(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_equal_trigger_past_read(jsonb, timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;
SELECT public.register_automation_type('test_equal', 'triggers',
  p_keys => ARRAY['trigger', 'device', 'metric', 'equals', 'for'],
  p_parse => 'test_equal_trigger_parse', p_read => 'test_equal_trigger_read', p_words => 'test_equal_trigger_words',
  p_fires_from => 'read');
SELECT public.register_automation_past_read('test_equal', 'test_equal_trigger_past_read');
"""


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def trigger(device=DEV_A, metric=METRIC, **over):
    t = {"trigger": "threshold", "device": device, "metric": metric, "above": 80, "for": "5m"}
    t.update(over)
    return {k: v for k, v in t.items() if v is not None}


def automation(key="spindle", triggers=None, **over):
    a = {"id": key, "alias": "Spindle bearing hot", "enabled": True,
         "triggers": [trigger()] if triggers is None else triggers,
         "actions": [{"action": "alert", "severity": "warning"}]}
    a.update(over)
    return a


def step(pair, at, breached, until=None, blocked=None):
    s = {"pair": pair, "at": at.isoformat(), "breached": breached}
    if until is not None:
        s["until"] = until.isoformat()
    if blocked is not None:
        s["blocked"] = blocked
    return s


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0364 is not applied to this database")
        # The evaluator's lock for this transaction: pg_cron's run then does nothing while a test steps its own.
        self.cur.execute("SET LOCAL lock_timeout = '30s';"
                         "SELECT pg_advisory_xact_lock(hashtextextended('evaluate_automations', 0));"
                         "SET LOCAL lock_timeout = 0;")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@backtest.test"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        self.cur.execute("INSERT INTO public.areas (name) VALUES ('Test_0364_Machining') RETURNING id;")
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES ('Test_0364_Cell', %s) RETURNING id;", (area,))
        cell = self.cur.fetchone()[0]
        self.sparkplug = {}
        for device, name in ((DEV_A, "Test_0364_Lathe_3"), (DEV_B, "Test_0364_Lathe_4"), (DEV_C, "Test_0364_Lathe_5")):
            self.cur.execute("INSERT INTO public.devices (id, name, cell_id, location_scope)"
                             " VALUES (%s, %s, %s, 'cell') RETURNING sparkplug_id;", (device, name, cell))
            self.sparkplug[device] = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10);", (METRIC,))
        # Three hours back on a whole minute, so every instant a test steps is past and whole.
        self.cur.execute("SELECT date_trunc('minute', now()) - interval '3 hours';")
        self.t0 = self.cur.fetchone()[0]

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def at(self, minutes, seconds=0):
        return self.t0 + timedelta(minutes=minutes, seconds=seconds)

    def owner(self):
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")

    def as_person(self, user_id, sql, args=()):
        self.cur.execute("SAVEPOINT as_person;")
        try:
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": user_id, "role": "authenticated", "aal": "aal1"}),))
            self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT as_person;")
            raise
        finally:
            self.owner()
        self.cur.execute("RELEASE SAVEPOINT as_person;")
        return rows

    def apply(self, *documents, dry_run=False):
        return self.as_person(MANAGER_ID, "SELECT public.apply_automations(%s::jsonb, %s);",
                              (Json(list(documents)), dry_run))[0][0]

    def backtest(self, document, start, end, user=MANAGER_ID):
        """The draft as a file of one, from instant `start` to instant `end`, as a person."""
        doc = document if isinstance(document, list) else [document]
        return self.as_person(user, "SELECT public.backtest_automation(%s::jsonb, %s, %s);",
                              (Json(doc), start, end))[0][0]

    def hold(self, pairs, steps, every=None):
        self.owner()
        self.cur.execute(HOLD, (Json(pairs), Json(steps), every))
        return self.cur.fetchall()

    def assertRefused(self, code, fn, *args, **kwargs):
        with self.assertRaises(psycopg2.Error) as caught:
            fn(*args, **kwargs)
        self.assertEqual(caught.exception.pgcode, code, str(caught.exception))
        return caught.exception


class Historian(Base):
    """Local tables where the foreign telemetry_latest, telemetry_1m and telemetry_1h are."""

    def setUp(self):
        super().setUp()
        self.owner()
        self.cur.execute(
            "DROP FOREIGN TABLE timescale.telemetry_latest CASCADE;"
            "CREATE TABLE timescale.telemetry_latest ("
            ' "time" timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,'
            " val_double double precision, val_string text, val_bool boolean);")
        for rollup in ("telemetry_1m", "telemetry_1h"):
            self.cur.execute(
                f"DROP FOREIGN TABLE timescale.{rollup} CASCADE;"
                f"CREATE TABLE timescale.{rollup} (bucket timestamptz NOT NULL, asset_id text NOT NULL,"
                " metric_name text NOT NULL, sum_double double precision, n_double bigint, min_double double precision,"
                " max_double double precision, last_double double precision, last_string text, last_bool boolean,"
                " n_rows bigint);")
        self.readings = {}

    def publish(self, device, series, metric=METRIC, unrolled_from=None):
        """
        Readings, each (minute, seconds, value) after t0, into the minutes and the hours as the historian
        rolls them up. The evaluator's reading at an instant is the newest before it (latest_at()). The
        hours from the one holding `unrolled_from` on are left out, as a stop longer than the hourly
        rollup's refresh reaches back leaves them.
        """
        self.owner()
        self.readings.setdefault((device, metric), []).extend(
            (self.at(minute, seconds), value) for minute, seconds, value in series)
        self.readings[(device, metric)].sort()
        aid = self.sparkplug[device]
        self.cur.execute("DELETE FROM timescale.telemetry_1m WHERE asset_id = %s AND metric_name = %s;"
                         "DELETE FROM timescale.telemetry_1h WHERE asset_id = %s AND metric_name = %s;",
                         (aid, metric, aid, metric))
        rows = self.readings[(device, metric)]
        for width, table in ((timedelta(minutes=1), "telemetry_1m"), (timedelta(hours=1), "telemetry_1h")):
            buckets = {}
            for time, value in rows:
                # On the epoch's grid, as time_bucket() puts them.
                start = time - timedelta(seconds=time.timestamp() % width.total_seconds())
                buckets.setdefault(start, []).append(value)
            for bucket, values in buckets.items():
                if table == "telemetry_1h" and unrolled_from is not None                         and bucket + width > unrolled_from:
                    continue
                self.cur.execute(
                    f"INSERT INTO timescale.{table} (bucket, asset_id, metric_name, sum_double, n_double, min_double,"
                    " max_double, last_double, n_rows) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s);",
                    (bucket, aid, metric, sum(values), len(values), min(values), max(values), values[-1], len(values)))

    def latest_at(self, instant, device=DEV_A, metric=METRIC):
        """telemetry_latest as the evaluator finds it at an instant: the newest reading before it."""
        self.owner()
        aid = self.sparkplug[device]
        self.cur.execute("DELETE FROM timescale.telemetry_latest WHERE asset_id = %s AND metric_name = %s;", (aid, metric))
        before = [(time, value) for time, value in self.readings.get((device, metric), []) if time < instant]
        if before:
            self.cur.execute("INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                             " VALUES (%s, %s, %s, %s);", (before[-1][0], aid, metric, before[-1][1]))

    def evaluator_occurrences(self, key, first, last, devices=(DEV_A,)):
        """The evaluator stepped at every minute from `first` to `last`: each alert's start and end."""
        for minute in range(first, last + 1):
            for device in devices:
                self.latest_at(self.at(minute), device)
            self.owner()
            self.cur.execute("SELECT public.evaluate_automations(%s);", (self.at(minute),))
        self.cur.execute(
            "SELECT t.entity_id::text, p.starts_at, p.ends_at FROM public.platform_alerts p"
            "  JOIN public.automation_triggers t"
            "    ON p.fingerprint = public.automation_alert_fingerprint(t.id, t.entity_id, t.metric_name)"
            "  JOIN public.automations a ON a.id = t.automation_id"
            " WHERE a.key = %s ORDER BY 1, 2;", (key,))
        return [(device, start, end) for device, start, end in self.cur.fetchall()]

    def backtest_occurrences(self, document, first, last):
        result = self.backtest(document, self.at(first), self.at(last))
        self.assertEqual(result["status"], "tried", result)
        return sorted((o["device"], self.ts(o["start"]), self.ts(o["end"])) for o in result["occurrences"]), result

    def ts(self, text):
        if text is None:
            return None
        self.cur.execute("SELECT %s::timestamptz;", (text,))
        return self.cur.fetchone()[0]


# ---------------------------------------------------------------------------------------------------
# The hold
# ---------------------------------------------------------------------------------------------------
class TheHold(Base):
    def test_a_breach_fires_at_its_first_instant_held_for_its_for_and_not_before(self):
        pairs = [{"pair": "a", "hold_seconds": 300}]
        self.assertEqual(self.hold(pairs, [step("a", self.at(m), True) for m in range(0, 5)]),
                         [("a", self.at(0), None, None)], "four minutes held of five: pending")
        self.assertEqual(self.hold(pairs, [step("a", self.at(m), True) for m in range(0, 6)]),
                         [("a", self.at(0), self.at(5), None)])
        self.assertEqual(self.hold(pairs, [step("a", self.at(0), True, until=self.at(30))], "1 minute"),
                         [("a", self.at(0), self.at(5), None)], "a run of instants fires at the one the hold is served")

    def test_no_hold_fires_at_the_first_instant_and_a_short_one_at_the_next(self):
        self.assertEqual(self.hold([{"pair": "a"}], [step("a", self.at(0), True)]), [("a", self.at(0), self.at(0), None)])
        thirty = [{"pair": "a", "hold_seconds": 30}]
        self.assertEqual(self.hold(thirty, [step("a", self.at(0), True)]), [("a", self.at(0), None, None)])
        self.assertEqual(self.hold(thirty, [step("a", self.at(0), True), step("a", self.at(1), True)]),
                         [("a", self.at(0), self.at(1), None)])
        self.assertEqual(self.hold(thirty, [step("a", self.at(0), True, until=self.at(9))], "1 minute"),
                         [("a", self.at(0), self.at(1), None)])

    def test_a_breach_that_stops_first_never_fires_and_the_next_starts_again(self):
        pairs = [{"pair": "a", "hold_seconds": 300}]
        steps = [step("a", self.at(0), True, until=self.at(3)), step("a", self.at(4), False, until=self.at(5)),
                 step("a", self.at(6), True, until=self.at(20))]
        self.assertEqual(self.hold(pairs, steps, "1 minute"),
                         [("a", self.at(0), None, self.at(4)), ("a", self.at(6), self.at(11), None)])

    def test_it_stays_firing_while_it_breaches_and_stops_at_the_first_instant_that_does_not(self):
        steps = [step("a", self.at(m), m < 7) for m in range(0, 10)]
        self.assertEqual(self.hold([{"pair": "a", "hold_seconds": 120}], steps),
                         [("a", self.at(0), self.at(2), self.at(7))], "one occurrence, not one a minute")

    def test_a_pair_goes_on_from_the_state_it_starts_in(self):
        pending = [{"pair": "a", "hold_seconds": 300, "pending_since": self.at(-4).isoformat()}]
        self.assertEqual(self.hold(pending, [step("a", self.at(1), True)]), [("a", self.at(-4), self.at(1), None)])
        self.assertEqual(self.hold(pending, [step("a", self.at(0), True)]), [("a", self.at(-4), None, None)])
        self.assertEqual(self.hold(pending, [step("a", self.at(0), False)]), [("a", self.at(-4), None, self.at(0))],
                         "a pending breach that stops ends there, unfired")
        firing = [{"pair": "a", "hold_seconds": 300, "firing_since": self.at(-9).isoformat()}]
        self.assertEqual(self.hold(firing, [step("a", self.at(0), True)]), [("a", self.at(-9), self.at(-9), None)],
                         "a firing pair does not fire again")
        self.assertEqual(self.hold(firing, [step("a", self.at(0), False)]), [("a", self.at(-9), self.at(-9), self.at(0))])
        self.assertEqual(self.hold([{"pair": "a"}], [step("a", self.at(0), False)]), [], "nothing began, nothing to say")

    def test_a_step_held_back_waits_pending_and_fires_at_the_next_one_that_is_not(self):
        pairs = [{"pair": "a", "hold_seconds": 120}]
        steps = [step("a", self.at(0), True), step("a", self.at(1), True), step("a", self.at(2), True, blocked=True),
                 step("a", self.at(3), True, blocked=True), step("a", self.at(4), True)]
        self.assertEqual(self.hold(pairs, steps), [("a", self.at(0), self.at(4), None)])

    def test_an_instant_with_no_step_leaves_the_pair_as_it_was(self):
        pairs = [{"pair": "a", "hold_seconds": 300}]
        self.assertEqual(self.hold(pairs, [step("a", self.at(0), True), step("a", self.at(40), True)]),
                         [("a", self.at(0), self.at(40), None)], "silence neither starts nor clears a breach")

    def test_each_pair_is_held_on_its_own(self):
        pairs = [{"pair": "a", "hold_seconds": 60}, {"pair": "b", "hold_seconds": 0}]
        steps = [step("a", self.at(0), True), step("b", self.at(0), False), step("b", self.at(1), True),
                 step("a", self.at(1), False)]
        self.assertEqual(self.hold(pairs, steps), [("a", self.at(0), None, self.at(1)), ("b", self.at(1), self.at(1), None)])

    def test_it_is_pure_and_no_api_role_may_execute_it(self):
        self.cur.execute("SELECT p.provolatile, p.prosecdef, has_function_privilege('anon', p.oid, 'EXECUTE'),"
                         "       has_function_privilege('authenticated', p.oid, 'EXECUTE'),"
                         "       has_function_privilege('service_role', p.oid, 'EXECUTE')"
                         "  FROM pg_proc p WHERE p.oid = 'public.automation_hold(jsonb, jsonb, interval)'::regprocedure;")
        self.assertEqual(self.cur.fetchone(), ("s", False, False, False, False))

    def test_the_evaluator_and_the_backtest_both_call_it(self):
        for fn in ("evaluate_automations(timestamp with time zone)",
                   "backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)"):
            with self.subTest(function=fn):
                self.cur.execute("SELECT prosrc FROM pg_proc WHERE oid = %s::regprocedure;", (f"public.{fn}",))
                self.assertIn("public.automation_hold(", self.cur.fetchone()[0])


# ---------------------------------------------------------------------------------------------------
# The guard: the evaluator stepped minute by minute and the backtest agree
# ---------------------------------------------------------------------------------------------------
# Each reading is (minute, seconds, value) after t0, half a minute into its minute. 80 is the threshold.
SERIES = [
    (0, 30, 70),
    (3, 30, 85), (5, 30, 90), (12, 30, 75),             # a long breach: fires after five minutes
    (15, 30, 82), (17, 30, 70),                          # two minutes over: shorter than five
    (20, 30, 81), (21, 30, 79), (22, 30, 81), (23, 30, 79), (24, 30, 81), (25, 30, 70),   # chattering
    (26, 10, 70), (26, 30, 90), (26, 50, 72),           # over inside one minute only
    (30, 30, 95),                                        # then nothing for twenty minutes: still over
    (50, 30, 60),
    (55, 30, 85),                                        # over until the window ends
]


class TheEvaluatorAndTheBacktestAgree(Historian):
    def setUp(self):
        super().setUp()
        self.publish(DEV_A, SERIES)
        self.publish(DEV_B, [(0, 30, 10), (2, 30, 99), (9, 30, 10), (40, 30, 99)])

    def agree(self, document, first=1, last=62):
        self.apply(document)
        evaluated = self.evaluator_occurrences(document["id"], first, last, devices=(DEV_A, DEV_B))
        tried, result = self.backtest_occurrences(document, first, last)
        self.assertEqual(tried, evaluated, "the backtest's occurrences are the evaluator's")
        self.assertGreater(len(evaluated), 1, "the series fires more than once, or the guard holds nothing")
        return evaluated, result

    def test_with_a_hold_of_five_minutes(self):
        evaluated, result = self.agree(automation("five", triggers=[trigger([DEV_A, DEV_B])]))
        self.assertIn((DEV_A, self.at(9), self.at(13)), evaluated, "over from the reading at 3:30, judged at 4, fired at 9")
        self.assertIn((DEV_A, self.at(36), self.at(51)), evaluated, "the quiet minutes carry the breach")
        self.assertIn((DEV_A, self.at(61), None), evaluated, "still firing when the window ends")
        self.assertEqual(result["near_misses"]["held_short"], 4, "16 to 18 on A, and 21, 23 and 25 of its chatter")
        self.assertEqual(result["near_misses"]["within_a_minute"], 1, "minute 26 on A")

    def test_with_no_hold(self):
        evaluated, result = self.agree(automation("none", triggers=[trigger([DEV_A, DEV_B], **{"for": None})]))
        self.assertEqual(result["near_misses"]["held_short"], 0, "with no hold, every breach fires")
        self.assertEqual(result["short"], sum(1 for _, s, e in evaluated if e is not None and (e - s) < timedelta(minutes=2)))

    def test_with_a_hold_shorter_than_a_minute(self):
        self.agree(automation("thirty", triggers=[trigger([DEV_A, DEV_B], **{"for": "30s"})]))

    def test_with_a_second_trigger_type_and_its_past_read(self):
        self.owner()
        self.cur.execute(EQUAL_TYPE)
        doc = {"id": "equal", "alias": "Equal to 99", "enabled": True,
               "triggers": [{"trigger": "test_equal", "device": [DEV_A, DEV_B], "metric": METRIC, "equals": 99, "for": "2m"}],
               "actions": [{"action": "alert", "severity": "info"}]}
        self.agree(doc)


# ---------------------------------------------------------------------------------------------------
# The value carried in
# ---------------------------------------------------------------------------------------------------
class TheValueCarriedIn(Historian):
    """
    The window starts from the newest reading before it, as a run at its first minute reads it, even
    where the hourly rollup lacks its last hours: a stop longer than the refresh reaches back leaves
    them unrolled for good, while the minutes and the raw readings hold them.
    """

    def setUp(self):
        super().setUp()
        # A: above 80 until 300 minutes before t0, then 70 for 50 minutes, and the hours from then on
        # never rolled up, so the newest hour says 90. B: 95 only in hours never rolled up, so it has
        # no hour at all. Both silent until the window has begun.
        self.publish(DEV_A, [(m, 30, 90) for m in range(-400, -300)] + [(m, 30, 70) for m in range(-300, -250)],
                     unrolled_from=self.at(-300))
        self.publish(DEV_B, [(m, 30, 95) for m in range(-280, -250)], unrolled_from=self.at(-280))
        self.cur.execute("SELECT count(*) FROM timescale.telemetry_1h WHERE asset_id = %s;", (self.sparkplug[DEV_B],))
        self.assertEqual(self.cur.fetchone()[0], 0, "B's readings are in no hour")

    def agree(self, first=1, last=61):
        document = automation("carried", triggers=[trigger([DEV_A, DEV_B])])
        self.apply(document)
        evaluated = self.evaluator_occurrences("carried", first, last, devices=(DEV_A, DEV_B))
        tried, result = self.backtest_occurrences(document, first, last)
        self.assertEqual(tried, evaluated, "the backtest's occurrences are the evaluator's")
        return evaluated, result

    def test_a_device_that_reads_again_in_the_window_starts_from_its_newest_minute(self):
        self.publish(DEV_A, [(m, 30, 70) for m in range(30, 62)], unrolled_from=self.at(-300))
        self.publish(DEV_B, [(m, 30, 70) for m in range(30, 62)], unrolled_from=self.at(-280))
        evaluated, result = self.agree()
        self.assertEqual(evaluated, [(DEV_B, self.at(6), self.at(31))],
                         "A starts from 70, not its newest hour's 90; B from 95, though no hour holds it")
        self.assertEqual(result["occurrences"][0]["value"], 95)

    def test_a_device_still_silent_starts_from_its_latest_reading(self):
        evaluated, result = self.agree()
        self.assertEqual(evaluated, [(DEV_B, self.at(6), None)], "A starts from 70 and B from 95, to the end")
        self.assertEqual(result["still_firing"], 1)


# ---------------------------------------------------------------------------------------------------
# A derived metric
# ---------------------------------------------------------------------------------------------------
COUNTER, RATE = "Test_0369/Part_Count", "Test_0369/Parts_Per_Hour"
STATE, SHARE = "Test_0369/Execution", "Test_0369/Active_Share"
FLOW_IN, FLOW_OUT, NET = "Test_0369/Flow_In", "Test_0369/Flow_Out", "Test_0369/Net_Flow"


class TheDerivedMetrics(Historian):
    """
    A threshold on a derived metric judges the value derived_current() gives at the instant (0369). The
    evaluator reads it before now(), and a transaction's now() stands still, so it is stepped over the
    inputs' minutes moved: at each instant they sit where that instant's minute would be now.
    """

    def setUp(self):
        super().setUp()
        self.owner()
        for name, datatype, derivation in (
                (COUNTER, 10, None), (RATE, 10, {"kind": "counter_rate", "input": COUNTER}),
                (STATE, 12, None), (SHARE, 10, {"kind": "time_in_state", "input": STATE, "states": ["ACTIVE"]}),
                (FLOW_IN, 10, None), (FLOW_OUT, 10, None),
                (NET, 10, {"kind": "sum", "inputs": [{"metric": FLOW_IN, "sign": 1}, {"metric": FLOW_OUT, "sign": -1}]})):
            self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, units, derivation) VALUES (%s, %s, %s, %s);",
                             (name, datatype, "COUNT" if name == COUNTER else None, Json(derivation) if derivation else None))
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES (%s, %s, %s)"
                         " RETURNING id;", ("Test_0369_Schema", Json({"type": "object", "properties": {
                             COUNTER: {}, STATE: {}, FLOW_IN: {}, FLOW_OUT: {}}}), [RATE, SHARE, NET]))
        schema = self.cur.fetchone()[0]
        for device in (DEV_A, DEV_B, DEV_C):
            self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id) VALUES (%s, %s);", (device, schema))

    def publish_states(self, device, series, metric=STATE):
        """A text metric's readings, each (minute, seconds, state), into the minutes and the hours."""
        self.owner()
        aid = self.sparkplug[device]
        for width, table in ((timedelta(minutes=1), "telemetry_1m"), (timedelta(hours=1), "telemetry_1h")):
            buckets = {}
            for minute, seconds, state in series:
                time = self.at(minute, seconds)
                buckets.setdefault(time - timedelta(seconds=time.timestamp() % width.total_seconds()), []).append(state)
            for bucket, states in buckets.items():
                self.cur.execute(f"INSERT INTO timescale.{table} (bucket, asset_id, metric_name, last_string, n_rows)"
                                 " VALUES (%s, %s, %s, %s, %s);", (bucket, aid, metric, states[-1], len(states)))

    def move(self, by):
        self.cur.execute("UPDATE timescale.telemetry_1m SET bucket = bucket + %s;"
                         "UPDATE timescale.telemetry_1h SET bucket = bucket + %s;", (by, by))

    def stepped_occurrences(self, key, first, last):
        """The evaluator stepped at every minute from `first` to `last`, the minutes moved as it goes."""
        self.owner()
        self.cur.execute("SELECT date_trunc('minute', now()) - %s;", (self.at(first),))
        ahead = self.cur.fetchone()[0]
        self.move(ahead)
        for minute in range(first, last + 1):
            self.cur.execute("SELECT public.evaluate_automations(%s);", (self.at(minute),))
            self.move(-timedelta(minutes=1))
        self.move(timedelta(minutes=last - first + 1) - ahead)
        self.cur.execute(
            "SELECT t.entity_id::text, p.starts_at, p.ends_at FROM public.platform_alerts p"
            "  JOIN public.automation_triggers t"
            "    ON p.fingerprint = public.automation_alert_fingerprint(t.id, t.entity_id, t.metric_name)"
            "  JOIN public.automations a ON a.id = t.automation_id"
            " WHERE a.key = %s ORDER BY 1, 2;", (key,))
        return [(device, start, end) for device, start, end in self.cur.fetchall()]

    def agree(self, document, first=62, last=150):
        self.apply(document)
        evaluated = self.stepped_occurrences(document["id"], first, last)
        tried, result = self.backtest_occurrences(document, first, last)
        self.assertEqual(tried, evaluated, "the backtest's occurrences are the evaluator's")
        return evaluated, result

    def test_a_counter_rate_is_its_increase_over_the_hour_before_each_instant(self):
        # A counts one a minute to 70, stops, and counts two a minute from 111, reset at 130. B counts
        # one a minute from -30 to 90 and stops for good. C counts 100 in the first minute of the first
        # instant's hour, is reset to 40 at 70, and counts nothing since. Published only when it changes.
        self.publish(DEV_A, [(m, 30, m) for m in range(0, 71)] + [(m, 30, 70 + 2 * (m - 110)) for m in range(111, 130)]
                     + [(m, 30, 1 + 2 * (m - 130)) for m in range(130, 151)], metric=COUNTER)
        self.publish(DEV_B, [(m, 30, m + 30) for m in range(-30, 91)], metric=COUNTER)
        self.publish(DEV_C, [(-10, 30, 0), (2, 30, 100), (70, 30, 40)], metric=COUNTER)
        evaluated, result = self.agree(automation("rate", triggers=[trigger([DEV_A, DEV_B, DEV_C], metric=RATE, above=None,
                                                                          below=30)]))
        self.assertEqual(evaluated, [(DEV_A, self.at(107), self.at(121)), (DEV_B, self.at(127), None),
                                     (DEV_C, self.at(68), self.at(71)), (DEV_C, self.at(136), None)],
                         "A: 131 - I per hour from 72, 29 at 102, held to 107, I - 91 from 112; B: 151 - I from 91;"
                         " C: 100 at 62, 0 from 63, 40 from 71, 0 from 131")
        self.assertEqual([o["value"] for o in result["occurrences"]], [0, 29, 29, 0], "the rate its breach began with")

    def test_a_time_in_state_is_its_share_of_the_hour_before_each_instant(self):
        # A: ACTIVE, then STOPPED from 60 to 100, then ACTIVE but for minute 125. B: ACTIVE since before
        # the window's first hour, STOPPED from 100. C: STOPPED since further back than History first
        # looks for a value, ACTIVE from 120.
        self.publish_states(DEV_A, [(-10, 30, "ACTIVE"), (60, 30, "STOPPED"), (100, 30, "ACTIVE"), (101, 30, "ACTIVE"),
                                    (125, 30, "IDLE"), (126, 30, "ACTIVE")])
        self.publish_states(DEV_B, [(-200, 30, "ACTIVE"), (100, 30, "STOPPED")])
        self.publish_states(DEV_C, [(-400, 30, "STOPPED"), (120, 30, "ACTIVE")])
        evaluated, result = self.agree(automation("share", triggers=[trigger([DEV_A, DEV_B, DEV_C], metric=SHARE, above=None,
                                                                           below=0.5, **{"for": "2m"})]))
        self.assertEqual(evaluated, [(DEV_A, self.at(93), self.at(131)), (DEV_B, self.at(133), None),
                                     (DEV_C, self.at(64), self.at(150))],
                         "A: (120 - I) / 60 from 61, a third from 101, a half at 131; B: (160 - I) / 60 from 101;"
                         " C: 0 to 120, a half at 150")
        self.assertEqual(result["still_firing"], 1)

    def test_a_sum_is_its_inputs_last_values_at_the_minute_before_each_instant(self):
        # A: 5, 15 for two minutes, 8, 18 from 80 to 95, and a minute at 110 whose last is 5 though its
        # mean is 15. B reports only its first input until 120, so it has no value until then. C's first
        # input is in an hour alone, its minutes gone, and its second in a minute further back than
        # History first looks for a value, its hour never rolled up: 80.
        self.publish(DEV_A, [(0, 30, 50), (70, 30, 60), (80, 30, 70), (110, 10, 90), (110, 50, 70)], metric=FLOW_IN)
        self.publish(DEV_A, [(0, 30, 45), (72, 30, 52), (95, 30, 65)], metric=FLOW_OUT)
        self.publish(DEV_B, [(0, 30, 100)], metric=FLOW_IN)
        self.publish(DEV_B, [(120, 30, 50)], metric=FLOW_OUT)
        self.publish(DEV_C, [(-1000, 30, 100)], metric=FLOW_IN)
        self.cur.execute("DELETE FROM timescale.telemetry_1m WHERE asset_id = %s AND metric_name = %s;",
                         (self.sparkplug[DEV_C], FLOW_IN))
        self.publish(DEV_C, [(-400, 30, 20)], metric=FLOW_OUT)
        self.cur.execute("DELETE FROM timescale.telemetry_1h WHERE asset_id = %s AND metric_name = %s;",
                         (self.sparkplug[DEV_C], FLOW_OUT))
        evaluated, result = self.agree(automation("sum", triggers=[trigger([DEV_A, DEV_B, DEV_C], metric=NET, above=10,
                                                                         **{"for": "3m"})]))
        self.assertEqual(evaluated, [(DEV_A, self.at(84), self.at(96)), (DEV_B, self.at(124), None), (DEV_C, self.at(65), None)])
        self.assertEqual((result["near_misses"]["held_short"], result["near_misses"]["within_a_minute"]), (1, 0),
                         "15 for two minutes is short of three; a sum has no crossing inside a minute")

    def test_a_long_window_is_read_at_once_and_judged_where_each_breach_falls(self):
        # 18 days of a sum of two inputs on two devices, A over from `mid` - 1 and B from `mid`; and one
        # count on each of three devices on a rate over 12 days, days apart. Each read is one for the
        # window, carried from 10 minutes before it.
        first, last = -25920, 0
        mid = first + 24999
        for device, over in ((DEV_A, mid - 2), (DEV_B, mid - 1)):
            self.publish(device, [(first - 10, 0, 50), (over, 30, 60), (mid + 4, 30, 50)], metric=FLOW_IN)
            self.publish(device, [(first - 10, 0, 45)], metric=FLOW_OUT)
        result = self.backtest(automation("long", triggers=[trigger([DEV_A, DEV_B], metric=NET, above=10, **{"for": "3m"})]),
                               self.at(first), self.at(last))
        self.assertEqual(sorted((o["device"], self.ts(o["start"]), self.ts(o["end"])) for o in result["occurrences"]),
                         [(DEV_A, self.at(mid + 2), self.at(mid + 5)), (DEV_B, self.at(mid + 3), self.at(mid + 5))],
                         "A over from mid - 1, B from mid, each fired three minutes on")
        first = -17280
        for device, minute in ((DEV_A, first + 100), (DEV_B, first + 10000), (DEV_C, first + 17000)):
            self.publish(device, [(first - 10, 0, 0), (minute, 30, 1)], metric=COUNTER)
        result = self.backtest(automation("counts", triggers=[trigger([DEV_A, DEV_B, DEV_C], metric=RATE, above=0.5,
                                                                      **{"for": None})]), self.at(first), self.at(last))
        self.assertEqual(sorted((o["device"], self.ts(o["start"]), self.ts(o["end"])) for o in result["occurrences"]),
                         sorted((device, self.at(minute + 1), self.at(minute + 61))
                                for device, minute in ((DEV_A, first + 100), (DEV_B, first + 10000), (DEV_C, first + 17000))),
                         "one count is 1 an hour for the hour after it, on each device")

    def test_a_derived_metric_counts_each_input_twice_and_the_minutes_it_looks_back_against_the_bound(self):
        # A rate on three devices counts its input twice over the window and the hour before it; a sum of
        # two inputs counts both twice over the window; each pair counts c_pair minutes more. Each is
        # refused where the minutes it looks back, and its own, tip it over, and what the refusal suggests fits.
        self.cur.execute("SELECT substring(prosrc FROM 'c_most +CONSTANT bigint := (\\d+)')::bigint,"
                         "       coalesce(substring(prosrc FROM 'c_pair +CONSTANT integer := (\\d+)')::integer, 0) FROM pg_proc"
                         " WHERE oid = 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)'::regprocedure;")
        most, pair = self.cur.fetchone()
        minutes = most // 6 - 30
        start = self.at(60 - minutes + 1)
        result = self.backtest(automation("rate", triggers=[trigger([DEV_A, DEV_B, DEV_C], metric=RATE, above=5)]),
                               start, self.at(60))
        self.assertEqual(result["status"], "cannot_try", result)
        message = result["reasons"][0]["message"]
        self.assertLessEqual(3 * 2 * minutes, most, "over the window alone it fits")
        self.assertIn(f"{3 * 2 * (minutes + 60 + pair):,} pair-minutes, counting each input of a derived metric twice"
                      f" and each pair {pair} minutes longer", message)
        self.assertIn(f"Name at most {most // (2 * (minutes + 60 + pair))} of them over this window", message)
        self.assertIn(f"a window of at most {(most - 3 * 2 * (60 + pair)) // 6 // 1440} days", message)
        self.assertEqual(self.backtest(automation("rate", triggers=[trigger([DEV_A, DEV_B], metric=RATE, above=5)]),
                                       start, self.at(60))["status"], "tried", "two devices fit")
        result = self.backtest(automation("sum", triggers=[trigger([DEV_A, DEV_B], metric=NET, above=5)]), start, self.at(60))
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertIn("Name at most 1 of them over this window", result["reasons"][0]["message"])
        self.assertEqual(self.backtest(automation("sum", triggers=[trigger(DEV_A, metric=NET, above=5)]),
                                       start, self.at(60))["status"], "tried", "one device fits")


# ---------------------------------------------------------------------------------------------------
# The refusals
# ---------------------------------------------------------------------------------------------------
class TheRefusals(Historian):
    def tried(self, document, user=MANAGER_ID, start=None, end=None):
        return self.backtest(document, start or self.at(1), end or self.at(60), user=user)

    def test_what_the_save_refuses_is_refused_with_its_reasons(self):
        bad = automation(triggers=[trigger(above=None), {"trigger": "nothing"}], extra=True)
        saved = self.apply(bad, dry_run=True)
        result = self.tried(bad)
        self.assertEqual(result["status"], "refused")
        self.assertEqual(result["reasons"], saved[0]["reasons"])
        self.assertGreaterEqual(len(result["reasons"]), 3)

    def test_whom_the_save_refuses_is_refused(self):
        self.assertRefused("42501", self.tried, automation(), user=OPERATOR_ID)

    def test_a_device_that_is_not_there_or_is_archived_is_refused(self):
        missing = "d4d17364-1000-4000-8000-0000000000ff"
        result = self.tried(automation(triggers=[trigger([DEV_A, missing])]))
        self.assertEqual(result["status"], "refused")
        self.assertEqual([r["path"] for r in result["reasons"]], ["$[0].triggers[0].device[1]"])
        self.assertIn(f"No device has the id {missing}", result["reasons"][0]["message"])
        self.as_person(MANAGER_ID, "UPDATE public.devices SET is_archived = true, archived_at = now() WHERE id = %s;", (DEV_B,))
        result = self.tried(automation(triggers=[trigger(DEV_B)]))
        self.assertIn("is archived", result["reasons"][0]["message"])

    def test_more_pairs_times_minutes_than_the_bound_is_refused_with_what_would_fit(self):
        self.cur.execute("SELECT substring(prosrc FROM 'c_most +CONSTANT bigint := (\\d+)')::bigint FROM pg_proc"
                         " WHERE oid = 'public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)'::regprocedure;")
        most = self.cur.fetchone()[0]
        minutes = most // 3 + 1
        result = self.tried(automation(triggers=[trigger([DEV_A, DEV_B, DEV_C])]),
                            start=self.at(60 - minutes + 1), end=self.at(60))
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertEqual(result["reasons"][0]["path"], "$[0].triggers")
        self.assertIn(f"at most {most:,}", result["reasons"][0]["message"])
        self.assertIn("Name at most 2 of them over this window", result["reasons"][0]["message"])
        fits = self.tried(automation(triggers=[trigger([DEV_A, DEV_B])]), start=self.at(60 - minutes + 1), end=self.at(60))
        self.assertEqual(fits["status"], "tried", "two devices over the same window fit")

    def test_a_type_with_no_past_read_and_one_from_a_queue_cannot_be_tried(self):
        self.owner()
        self.cur.execute(EQUAL_TYPE)
        self.cur.execute("SELECT public.register_automation_past_read('test_equal', NULL);")
        doc = automation(triggers=[trigger(), {"trigger": "test_equal", "device": DEV_A, "metric": METRIC, "equals": 1}])
        result = self.tried(doc)
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertEqual(result["reasons"], [{"path": "$[0].triggers[1].trigger",
                                              "message": "A `test_equal` trigger cannot be tried against history yet."}])
        self.cur.execute("UPDATE public.automation_types SET fires_from = 'queue', read_function = NULL WHERE name = 'test_equal';")
        result = self.tried(doc)
        self.assertIn("from a queue, so it has no past to replay", result["reasons"][0]["message"])

    def test_a_condition_cannot_be_tried(self):
        self.owner()
        self.cur.execute("""
CREATE FUNCTION public.test_always_condition_parse(p_item jsonb, p_path text, p_context jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('reasons', '[]'::jsonb, 'rows', jsonb_build_array(jsonb_build_object('settings', '{}'::jsonb)));
$$;
CREATE FUNCTION public.test_always_condition_check(p_pairs jsonb, p_at timestamp with time zone)
RETURNS TABLE (condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)
    LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT (p ->> 'condition_id')::uuid, (p ->> 'trigger_id')::uuid, (p ->> 'entity_id')::uuid, p ->> 'metric_name'
    FROM jsonb_array_elements(p_pairs) p;
$$;
REVOKE ALL ON FUNCTION public.test_always_condition_parse(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.test_always_condition_check(jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
SELECT public.register_automation_type('test_always', 'conditions', p_keys => ARRAY['condition'],
  p_parse => 'test_always_condition_parse', p_check => 'test_always_condition_check');
""")
        result = self.tried(automation(conditions=[{"condition": "test_always"}]))
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertEqual([r["path"] for r in result["reasons"]], ["$[0].conditions"])

    def test_a_derived_metric_of_a_kind_it_cannot_replay_cannot_be_tried_and_names_its_metric(self):
        # Every kind the catalogue takes is replayed (0369), so a kind it does not know is planted past
        # its checks, as a later release's kind would arrive.
        counter, rate = "Test_0364/Part_Count", "Test_0364/Parts_Per_Hour"
        self.owner()
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, units) VALUES (%s, 10, 'COUNT');", (counter,))
        self.cur.execute("ALTER TABLE public.metric_catalog DROP CONSTRAINT metric_catalog_derivation_shape;"
                         "ALTER TABLE public.metric_catalog DISABLE TRIGGER trg_metric_catalog_derivation;")
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, derivation) VALUES (%s, 10, %s);",
                         (rate, Json({"kind": "median", "input": counter})))
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES (%s, %s, %s)"
                         " RETURNING id;", ("Test_0364_Schema", Json({"type": "object", "properties": {counter: {}}}), [rate]))
        schema = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id) VALUES (%s, %s);", (DEV_A, schema))
        result = self.tried(automation(triggers=[trigger(), trigger(metric=rate, above=None, below=5)]))
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertEqual(result["reasons"][0]["path"], "$[0].triggers[1].metric")
        self.assertIn(f"`{rate}` is a derived metric of a kind", result["reasons"][0]["message"])

    def test_a_file_of_two_automations_cannot_be_tried(self):
        result = self.backtest([automation("one"), automation("two")], self.at(1), self.at(60))
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertEqual(result["reasons"], [{"path": "$", "message":
                                              "A backtest tries one automation, and this file holds 2. Keep the one to try."}])

    def test_a_window_with_no_whole_minute_is_refused(self):
        for start, end in ((self.at(5), self.at(1)), (self.at(1, 10), self.at(1, 50)), (None, self.at(1))):
            with self.subTest(start=start, end=end):
                self.assertRefused("22023", self.backtest, automation(), start, end)

    def test_every_signed_in_role_may_call_it_and_no_other(self):
        self.cur.execute("SELECT has_function_privilege('anon', %s, 'EXECUTE'), has_function_privilege('authenticated', %s, 'EXECUTE'),"
                         "       has_function_privilege('service_role', %s, 'EXECUTE');",
                         ("public.backtest_automation(jsonb, timestamp with time zone, timestamp with time zone)",) * 3)
        self.assertEqual(self.cur.fetchone(), (False, True, False))


# ---------------------------------------------------------------------------------------------------
# The result
# ---------------------------------------------------------------------------------------------------
class TheResult(Historian):
    def test_a_minute_whose_maximum_crossed_is_a_near_miss_above(self):
        self.publish(DEV_A, [(0, 30, 70), (10, 10, 70), (10, 30, 91.5), (10, 50, 75), (20, 30, 79)])
        result = self.backtest(automation(), self.at(1), self.at(30))
        self.assertEqual(result["count"], 0)
        near = result["near_misses"]
        self.assertEqual((near["count"], near["within_a_minute"], near["held_short"]), (1, 1, 0))
        self.assertEqual(near["listed"][0]["kind"], "within_a_minute")
        self.assertEqual(near["listed"][0]["value"], 91.5)
        self.assertEqual(self.ts(near["listed"][0]["start"]), self.at(10))
        self.assertEqual(self.ts(near["listed"][0]["end"]), self.at(11))

    def test_a_minute_whose_minimum_crossed_is_a_near_miss_below(self):
        self.publish(DEV_A, [(0, 30, 50), (10, 10, 50), (10, 30, 4.5), (10, 50, 40)])
        result = self.backtest(automation(triggers=[trigger(above=None, below=10)]), self.at(1), self.at(30))
        self.assertEqual(result["near_misses"]["within_a_minute"], 1)
        self.assertEqual(result["near_misses"]["listed"][0]["value"], 4.5)

    def test_a_crossing_inside_a_breach_is_not_a_near_miss(self):
        # Over at 3, a dip under and back inside minute 6: the breach it is part of is what counts.
        self.publish(DEV_A, [(0, 30, 70), (3, 30, 85), (6, 10, 70), (6, 40, 86), (12, 30, 70)])
        result = self.backtest(automation(), self.at(1), self.at(30))
        self.assertEqual(result["near_misses"]["count"], 0)
        self.assertEqual(result["count"], 1)

    def test_a_breach_shorter_than_its_for_is_a_near_miss_with_the_value_it_began_with(self):
        self.publish(DEV_A, [(0, 30, 70), (5, 30, 83), (6, 30, 88), (8, 30, 70)])
        result = self.backtest(automation(), self.at(1), self.at(30))
        near = result["near_misses"]
        self.assertEqual((near["count"], near["held_short"]), (1, 1))
        listed = near["listed"][0]
        self.assertEqual((listed["kind"], self.ts(listed["start"]), self.ts(listed["end"]), listed["seconds"], listed["value"]),
                         ("held_short", self.at(6), self.at(9), 180, 83))

    def test_an_occurrence_says_its_device_metric_length_and_the_value_that_crossed(self):
        self.publish(DEV_A, [(0, 30, 70), (5, 30, 83), (6, 30, 99), (14, 30, 70), (40, 30, 81)])
        result = self.backtest(automation(), self.at(1), self.at(50))
        self.assertEqual(result["count"], 2)
        first, last = result["occurrences"]
        self.assertEqual((first["device"], first["device_name"], first["metric"], first["trigger"]),
                         (DEV_A, "Test_0364_Lathe_3", METRIC, 0))
        self.assertEqual((self.ts(first["start"]), self.ts(first["end"]), first["seconds"], first["value"]),
                         (self.at(11), self.at(15), 240, 83))
        self.assertEqual((self.ts(last["start"]), last["end"], last["seconds"]), (self.at(46), None, 240),
                         "still firing at the end of the window, long until then")
        self.assertEqual((result["seconds"], result["still_firing"], result["short"]), (480, 1, 0))

    def test_short_occurrences_are_counted_as_chattering(self):
        self.publish(DEV_A, [(0, 30, 70)] + [(m, 30, 81 if m % 2 else 79) for m in range(1, 21)] + [(21, 30, 70)])
        result = self.backtest(automation(triggers=[trigger(**{"for": None})]), self.at(1), self.at(30))
        self.assertEqual(result["count"], 10)
        self.assertEqual(result["short"], 10)

    def test_each_device_is_counted_the_noisiest_first(self):
        self.publish(DEV_A, [(0, 30, 70), (5, 30, 90), (8, 30, 70)])
        self.publish(DEV_B, [(0, 30, 70), (5, 30, 90), (8, 30, 70), (10, 30, 90), (12, 30, 70), (20, 30, 90), (22, 30, 70)])
        self.publish(DEV_C, [(0, 30, 70)])
        result = self.backtest(automation(triggers=[trigger([DEV_A, DEV_B, DEV_C], **{"for": None})]), self.at(1), self.at(30))
        self.assertEqual([(d["device"], d["name"], d["occurrences"]) for d in result["devices"]],
                         [(DEV_B, "Test_0364_Lathe_4", 3), (DEV_A, "Test_0364_Lathe_3", 1)],
                         "a device that never came near is not listed")
        self.assertEqual((result["series"], result["read"]), (3, 3))

    def test_a_device_with_no_reading_is_no_breach(self):
        result = self.backtest(automation(), self.at(1), self.at(30))
        self.assertEqual((result["status"], result["read"], result["count"]), ("tried", 0, 0))

    def test_the_value_carried_in_from_before_the_window_is_judged_at_its_first_minute(self):
        self.publish(DEV_A, [(-200, 30, 95)])
        result = self.backtest(automation(), self.at(1), self.at(30))
        self.assertEqual([(self.ts(o["start"]), o["end"]) for o in result["occurrences"]], [(self.at(6), None)],
                         "over since before the window, read from the hours, it fires once its hold is served")

    def test_a_backtest_writes_nothing(self):
        self.publish(DEV_A, SERIES)
        self.apply(automation())
        counts = ("SELECT (SELECT count(*) FROM public.platform_alerts), (SELECT count(*) FROM public.automation_trigger_states), "
                  "(SELECT count(*) FROM public.automations), (SELECT count(*) FROM public.automation_triggers), "
                  "(SELECT count(*) FROM public.audit_trail), (SELECT count(*) FROM public.notification_deliveries);")
        self.owner()
        self.cur.execute(counts)
        before = self.cur.fetchone()
        result = self.backtest(automation(), self.at(1), self.at(62))
        self.assertGreater(result["count"], 0)
        self.owner()
        self.cur.execute(counts)
        self.assertEqual(self.cur.fetchone(), before)


if __name__ == "__main__":
    unittest.main()
