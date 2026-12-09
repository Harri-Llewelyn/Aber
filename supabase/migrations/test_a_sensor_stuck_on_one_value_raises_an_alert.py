# suite:
#   lanes: db
#   why: 0379, 0380 -- the `frozen_value` trigger: its keys parse, render and re-apply; numbers that
#     move and a setpoint that never moved raise nothing; a number that moved and then holds one value
#     for more than `intervals` of its device's intervals fires in its own words and resolves when it
#     moves; a hold starts at the reading it was first seen at, and again at the newest it knew after a
#     second value; a series not seen for three runs is filled again; the interval is the one
#     stopped_reporting learns, and a device with none is not judged; it is judged on a whole five
#     minutes only; what it covers, and an alert resolves when its pair leaves; its table is no API
#     role's; a draft with it cannot be tried against history; with many devices, its read compares no
#     pair with another (auto_explain counts the rows its filters threw away), even planned with loops
#     alone.

"""
A sensor stuck on one value can raise an alert (0380).

    python supabase/migrations/test_a_sensor_stuck_on_one_value_raises_an_alert.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no historian, so local tables stand in for the foreign telemetry, telemetry_latest,
telemetry_1h and telemetry_state_1h inside the transaction, as the stopped_reporting suite does. With
ABER_TEST_HISTORIAN set to host:port:password of a historian built as the chart builds one, a class
raises and resolves an alert through a real one too. Every test rolls back.

What is held here:

  * The keys. A trigger needs only its type. `device`, one catalogue `metric` that is a number and not
    derived, and `intervals` from 5 to 1,000 are its own; `for` is not. A file renders back as written.
  * The quality bar. Numbers that move raise nothing, and nor does a setpoint that never moved, run
    after run.
  * The rule. A number that has read another value before is frozen when it has read one value for more
    than `intervals` of its device's intervals, by the device's clock. The alert names the device, the
    number, the value and how long it has held, and resolves when the number moves.
  * The hold. A series seen first holds from its newest reading. After a second value, the next run that
    finds one value holds from the newest reading it knew. A series not seen for three runs is filled
    again.
  * The interval. automation_device_intervals(), as stopped_reporting learns it. A device with none is
    not judged.
  * What it covers. Online, modelled devices that are not archived or quarantined, and each number their
    last birth declared and stated. An alert resolves when its pair leaves, and its series is dropped.
  * The schedule. It answers only on a whole five minutes, and leaves its states alone between.
  * No API role reads frozen_value_series. Try Against History answers that it cannot be tried.
  * The work, counted, not timed. auto_explain, which the database image preloads, gives every
    statement of a read its plan with the rows it threw away: by a join filter, and by a filter in a
    node run once for each row of another. With 300 devices named in one trigger and watched by
    another, and a state for a pair each no longer covers, the read that sees their series first and
    the one that folds them throw away none, whether planned as the statistics say or with hash joins,
    merge joins and index scans switched off. A statement that joined one set to another would throw
    away about the devices squared.
"""
import collections
import json
import os
import unittest
from datetime import timedelta

import psycopg2
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))
HISTORIAN = os.getenv("ABER_TEST_HISTORIAN", "")

MANAGER_ID = "a0d17380-0000-4000-8000-0000000380a2"
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
DEV_A = "a7d17380-1000-4000-8000-000000000001"
DEV_B = "b7d17380-1000-4000-8000-000000000002"
NAMES = {DEV_A: "Test_0380_Lathe_3", DEV_B: "Test_0380_Lathe_4"}
LOAD = "Test_0380/Load"
SETPOINT = "Test_0380/Setpoint"
MODE = "Test_0380/Mode"
RATE = "Test_0380/Load_Rate"
UNKNOWN = "Test_0380/Nothing_Has_This"
DECLARED = [LOAD, SETPOINT, MODE]
NUMBERS = [LOAD, SETPOINT]
# Devices enough that the devices squared is far from the devices: 300 squared is 90,000.
MANY = 300

# A whole hour two hours back: a whole five minutes, and its hours before it are past.
T0_SQL = "SELECT date_trunc('hour', now()) - interval '2 hours';"


def frozen(device=None, metric=None, intervals=None):
    t = {"trigger": "frozen_value", "device": device, "metric": metric, "intervals": intervals}
    return {k: v for k, v in t.items() if v is not None}


def automation(key="frozen", triggers=None):
    return {"id": key, "alias": "A number is frozen", "triggers": [frozen()] if triggers is None else triggers,
            "actions": [{"action": "alert", "severity": "warning"}]}


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def thrown_away(node):
    """
    The rows a plan compared and threw away, over every loop of every node: what its join filters
    removed, and what a filter removed in a node run more than once, the inner side of a loop.
    """
    loops = max(node.get("Actual Loops", 1), 1)
    joined = node.get("Rows Removed by Join Filter", 0) * loops
    looped = node.get("Rows Removed by Filter", 0) * loops if loops > 1 else 0
    for child in node.get("Plans", []):
        j, f = thrown_away(child)
        joined, looped = joined + j, looped + f
    return joined, looped


class FrozenBase(unittest.TestCase):
    def setUp(self):
        self.begin()
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10), (%s, 10), (%s, 12);",
                         (LOAD, SETPOINT, MODE))
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, derivation) VALUES (%s, 10, %s);",
                         (RATE, Json({"kind": "counter_rate", "input": LOAD})))
        self.cur.execute("INSERT INTO public.areas (name) VALUES ('Test_0380_Machining') RETURNING id;")
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES ('Test_0380_Cell', %s) RETURNING id;", (area,))
        cell = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES (%s, %s, %s)"
                         " RETURNING id;", ("Test_0380_Schema", Json({"type": "object", "properties": {m: {} for m in DECLARED}}), []))
        schema = self.cur.fetchone()[0]
        self.sparkplug = {}
        for device in (DEV_A, DEV_B):
            # Online, born a day ago with two numbers and a state, and modelled.
            self.cur.execute("INSERT INTO public.devices (id, name, cell_id, location_scope, status, first_dbirth_at,"
                             " last_birth_metrics, last_birth_metrics_at) VALUES (%s, %s, %s, 'cell', 'ONLINE', %s, %s, %s)"
                             " RETURNING sparkplug_id;",
                             (device, NAMES[device], cell, self.at(-86400), DECLARED, self.at(-86400)))
            self.sparkplug[device] = self.cur.fetchone()[0]
            for metric in NUMBERS:
                self.cur.execute("INSERT INTO public.asset_config (asset_id, metric_name, val_double, datatype, stated_at)"
                                 " VALUES (%s, %s, 1, 10, %s);", (self.sparkplug[device], metric, self.at(-86400)))
            self.cur.execute("INSERT INTO public.asset_config (asset_id, metric_name, val_string, datatype, stated_at)"
                             " VALUES (%s, %s, 'AUTO', 12, %s);", (self.sparkplug[device], MODE, self.at(-86400)))
            self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id) VALUES (%s, %s);", (device, schema))
        self.stand_in()

    def begin(self):
        """The transaction every test runs in: the evaluator's lock, the manager, and t0."""
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.frozen_value_trigger_read(jsonb, timestamp with time zone)') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0380 is not applied to this database")
        # The evaluator's lock, so pg_cron's run does nothing while this transaction runs its own.
        self.cur.execute("SET LOCAL lock_timeout = '30s';"
                         "SELECT pg_advisory_xact_lock(hashtextextended('evaluate_automations', 0));"
                         "SET LOCAL lock_timeout = 0;")
        self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                         " VALUES (%s, '80a2@frozen.test', 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;", (MANAGER_ID,))
        self.cur.execute("INSERT INTO public.user_roles (user_id, role_id)"
                         " SELECT %s, id FROM public.roles WHERE name = 'Shopfloor_Manager' ON CONFLICT DO NOTHING;", (MANAGER_ID,))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        self.cur.execute(T0_SQL)
        self.t0 = self.cur.fetchone()[0]

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    # ---- the platform ------------------------------------------------------------------------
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

    def applied(self, *documents):
        results = self.apply(*documents)
        self.assertEqual([r["status"] for r in results], ["new"] * len(documents), results)
        return results

    def trigger_ids(self, key="frozen"):
        self.owner()
        self.cur.execute("SELECT t.id FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         " WHERE a.key = %s ORDER BY t.position, t.device_position;", (key,))
        return [r[0] for r in self.cur.fetchall()]

    # ---- the historian -----------------------------------------------------------------------
    def stand_in(self):
        """Local tables where the four foreign tables the read asks are, for this transaction."""
        self.owner()
        self.cur.execute(
            "DROP FOREIGN TABLE timescale.telemetry CASCADE;"
            "CREATE TABLE timescale.telemetry ("
            ' "time" timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,'
            " val_double double precision, val_string text, val_bool boolean);"
            "DROP FOREIGN TABLE timescale.telemetry_latest CASCADE;"
            "CREATE TABLE timescale.telemetry_latest ("
            ' "time" timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,'
            " val_double double precision, val_string text, val_bool boolean);"
            "DROP FOREIGN TABLE timescale.telemetry_1h CASCADE;"
            "CREATE TABLE timescale.telemetry_1h (bucket timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,"
            " n_double bigint, min_double double precision, max_double double precision);"
            "DROP FOREIGN TABLE timescale.telemetry_state_1h CASCADE;"
            "CREATE TABLE timescale.telemetry_state_1h (bucket timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,"
            " n_rows bigint, min_string text, max_string text, any_true boolean, all_true boolean);")

    def reading(self, device, metric, seconds, value):
        """One reading of a number, at an instant relative to t0, and the series' newest if it is."""
        self.owner()
        sparkplug = self.sparkplug[device]
        self.cur.execute("INSERT INTO timescale.telemetry (\"time\", asset_id, metric_name, val_double) VALUES (%s, %s, %s, %s);",
                         (self.at(seconds), sparkplug, metric, value))
        self.cur.execute("DELETE FROM timescale.telemetry_latest WHERE asset_id = %s AND metric_name = %s AND \"time\" <= %s;",
                         (sparkplug, metric, self.at(seconds)))
        self.cur.execute("INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                         " SELECT %s, %s, %s, %s WHERE NOT EXISTS (SELECT 1 FROM timescale.telemetry_latest"
                         "  WHERE asset_id = %s AND metric_name = %s);",
                         (self.at(seconds), sparkplug, metric, value, sparkplug, metric))

    def readings(self, device, metric, first, last, value, every=120):
        """A reading every `every` seconds from `first` to `last`, relative to t0."""
        for seconds in range(first, last + 1, every):
            self.reading(device, metric, seconds, value)

    def restated(self, device, metric, every, hours=24, state=False):
        """Each of the hours before t0, the series held one value through a reading every `every` seconds."""
        self.owner()
        for h in range(1, hours + 1):
            if state:
                self.cur.execute("INSERT INTO timescale.telemetry_state_1h VALUES (%s, %s, %s, %s, 'AUTO', 'AUTO', NULL, NULL);",
                                 (self.at(-3600 * h), self.sparkplug[device], metric, 3600 // every))
            else:
                self.cur.execute("INSERT INTO timescale.telemetry_1h VALUES (%s, %s, %s, %s, 50, 50);",
                                 (self.at(-3600 * h), self.sparkplug[device], metric, 3600 // every))

    def moved(self, device, metric, days=3):
        """An hour some days before t0 in which the number read two values."""
        self.owner()
        self.cur.execute("INSERT INTO timescale.telemetry_1h VALUES (%s, %s, %s, 30, 1, 2);",
                         (self.at(-86400 * days), self.sparkplug[device], metric))

    def behaves(self, device=DEV_A, every=120):
        """A device on the appliance: its setpoint and its mode restated every two minutes for a day, its
        load moving, and each with a reading half a minute before t0."""
        self.restated(device, SETPOINT, every)
        self.restated(device, MODE, every, state=True)
        self.moved(device, LOAD)
        self.reading(device, SETPOINT, -30, 50)
        self.reading(device, LOAD, -30, 7)

    # ---- the evaluator -----------------------------------------------------------------------
    def at(self, seconds):
        return self.t0 + timedelta(seconds=seconds)

    def evaluate(self, seconds=0):
        self.owner()
        self.cur.execute("SELECT public.evaluate_automations(%s);", (self.at(seconds),))
        return self.cur.fetchone()[0]

    def read(self, seconds=0):
        self.owner()
        self.cur.execute("SELECT entity_id::text, metric_name, value, observed_at, breached, judged"
                         "  FROM public.automation_readings(%s) ORDER BY entity_id, metric_name;", (self.at(seconds),))
        return self.cur.fetchall()

    def alerts(self, trigger_id, device=DEV_A, metric=LOAD):
        self.owner()
        self.cur.execute("SELECT status, summary, \"values\" FROM public.platform_alerts"
                         " WHERE fingerprint = public.automation_alert_fingerprint(%s, %s, %s) ORDER BY starts_at;",
                         (trigger_id, device, metric))
        return self.cur.fetchall()

    def state(self, trigger_id, device=DEV_A, metric=LOAD):
        self.owner()
        self.cur.execute("SELECT breached, firing_since, last_evaluated_at, last_value, judged"
                         "  FROM public.automation_trigger_states WHERE trigger_id = %s AND entity_id = %s AND metric_name = %s;",
                         (trigger_id, device, metric))
        return self.cur.fetchone()

    def series(self, device=DEV_A, metric=LOAD):
        """What the read keeps of a series: the value it holds, since when, its newest and whether it varied."""
        self.owner()
        self.cur.execute("SELECT value, since, newest, varied FROM public.frozen_value_series WHERE asset_id = %s AND metric_name = %s;",
                         (self.sparkplug[device], metric))
        return self.cur.fetchone()

    def all_alerts(self):
        self.owner()
        self.cur.execute("SELECT summary FROM public.platform_alerts a JOIN public.automation_triggers t"
                         "    ON a.fingerprint LIKE 'condition:' || t.id::text || ':%%'"
                         " WHERE t.kind = 'frozen_value' ORDER BY summary;")
        return [r[0] for r in self.cur.fetchall()]


class TheKeys(FrozenBase):
    def test_it_is_registered_with_its_functions_and_no_past_read(self):
        self.cur.execute("SELECT list, keys, fires_from, parse_function, read_function, words_function, past_read_function"
                         "  FROM public.automation_types WHERE name = 'frozen_value';")
        self.assertEqual(self.cur.fetchone(), ("triggers", ["trigger", "device", "metric", "intervals"], "read",
                                               "frozen_value_trigger_parse", "frozen_value_trigger_read",
                                               "frozen_value_trigger_words", None))

    def test_a_fresh_install_switches_nothing_on(self):
        # The db lane's database is a fresh install, and this transaction has applied nothing yet.
        self.cur.execute("SELECT count(*) FROM public.automation_triggers WHERE kind = 'frozen_value';")
        self.assertEqual(self.cur.fetchone()[0], 0)

    def test_a_file_needs_only_its_type_and_renders_back_as_it_was_written(self):
        written = [automation(), automation("load", [frozen([DEV_A, DEV_B], LOAD, 30), frozen(DEV_A, intervals=60)])]
        self.applied(*written)
        self.owner()
        self.cur.execute("SELECT a.key, t.entity_id::text, t.metric_name, t.hold_seconds, t.settings"
                         "  FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         " WHERE t.kind = 'frozen_value' ORDER BY a.key, t.position, t.device_position;")
        self.assertEqual(self.cur.fetchall(), [
            ("frozen", None, None, 0, {}),
            ("load", DEV_A, LOAD, 0, {"intervals": 30}),
            ("load", DEV_B, LOAD, 0, {"intervals": 30}),
            ("load", DEV_A, None, 0, {})])
        document = self.as_person(MANAGER_ID, "SELECT public.automations_document(%s);", (["frozen", "load"],))[0][0]
        triggers = {a["id"]: a["triggers"] for a in document["automations"]}
        self.assertEqual(triggers["frozen"], [{"trigger": "frozen_value"}])
        # The default is not written back: 60 intervals is what a file that leaves it out says.
        self.assertEqual(triggers["load"], [{"trigger": "frozen_value", "device": [DEV_A, DEV_B], "metric": LOAD, "intervals": 30},
                                            {"trigger": "frozen_value", "device": DEV_A}])
        again = self.apply(*document["automations"], dry_run=True)
        self.assertEqual([r["status"] for r in again], ["unchanged", "unchanged"])

    def test_its_keys_are_refused_with_a_reason_each(self):
        cases = [
            (frozen(metric=RATE), "$[0].triggers[0].metric", f"`{RATE}` is derived"),
            (frozen(metric=UNKNOWN), "$[0].triggers[0].metric", "is not in the metric catalogue"),
            (frozen(metric=MODE), "$[0].triggers[0].metric", f"`{MODE}` is not a number"),
            (frozen(metric=["a"]), "$[0].triggers[0].metric", "the catalogue name of one number"),
            (frozen(intervals=4), "$[0].triggers[0].intervals", "a whole number from 5 to 1,000"),
            (frozen(intervals=1001), "$[0].triggers[0].intervals", "a whole number from 5 to 1,000"),
            (frozen(intervals=7.5), "$[0].triggers[0].intervals", "a whole number from 5 to 1,000"),
            (frozen(intervals="60"), "$[0].triggers[0].intervals", "a whole number from 5 to 1,000"),
            ({**frozen(), "for": "5m"}, "$[0].triggers[0].for", "is not a key a frozen_value trigger takes"),
        ]
        for item, path, words in cases:
            with self.subTest(item=item):
                results = self.apply(automation(triggers=[item]), dry_run=True)
                self.assertEqual(results[0]["status"], "refused", results)
                reasons = [(r["path"], r["message"]) for r in results[0]["reasons"]]
                self.assertEqual([p for p, _ in reasons], [path], reasons)
                self.assertIn(words, reasons[0][1])


class TheQualityBar(FrozenBase):
    def test_numbers_that_move_and_a_setpoint_that_never_moved_raise_nothing(self):
        self.behaves(DEV_A)
        self.applied(automation(triggers=[frozen(intervals=5)]))
        t, = self.trigger_ids()
        for run in range(8):
            # The load moves at every reading; the setpoint reads 50, as it always has.
            for seconds in range(300 * run - 270, 300 * run, 120):
                self.reading(DEV_A, LOAD, seconds, 7 + (seconds // 120) % 3)
                self.reading(DEV_A, SETPOINT, seconds, 50)
            self.assertEqual(self.evaluate(300 * run), 2, "the two numbers; the mode is not one")
        self.assertEqual(self.all_alerts(), [])
        self.assertEqual(self.state(t, DEV_A, SETPOINT)[0::4], (False, {"intervals": 5, "every": 120, "held": 50}))
        self.assertEqual(self.series(DEV_A, SETPOINT)[3], False, "it has never read another value")
        self.assertGreater(self.state(t, DEV_A, SETPOINT)[3], 5 * 120, "it has held long past its intervals")
        self.assertEqual(self.series(DEV_A, LOAD)[0::3], (None, True))


class TheRule(FrozenBase):
    def setUp(self):
        super().setUp()
        self.behaves(DEV_A)
        self.applied(automation(triggers=[frozen(intervals=5)]))
        self.t, = self.trigger_ids()
        self.evaluate(0)

    def test_a_number_that_holds_fires_in_its_own_words_and_resolves_when_it_moves(self):
        self.assertEqual(self.series(), (7.0, self.at(-30), self.at(-30), True), "seen first: it holds from its newest reading")
        self.readings(DEV_A, LOAD, 90, 570, 7)
        self.evaluate(600)
        self.assertEqual(self.alerts(self.t), [], "600 s is five intervals of 120 s, not more")
        self.readings(DEV_A, LOAD, 690, 810, 7)
        self.evaluate(900)
        (status, summary, values), = self.alerts(self.t)
        self.assertEqual(status, "firing")
        self.assertEqual(summary, f"{NAMES[DEV_A]}: {LOAD} has read 7 for 14m, more than 5 intervals of 2m")
        self.assertEqual(values, {"held_seconds": 840, "value": 7, "every_seconds": 120, "intervals": 5})
        self.assertEqual(self.all_alerts(), [summary], "one alert, for the one frozen number")
        self.reading(DEV_A, LOAD, 930, 7)
        self.reading(DEV_A, LOAD, 1050, 8)
        self.evaluate(1200)
        self.assertEqual([a[0] for a in self.alerts(self.t)], ["resolved"])
        self.assertEqual(self.series(), (None, None, self.at(1050), True))

    def test_after_a_second_value_it_holds_again_from_the_newest_reading_it_knew(self):
        self.reading(DEV_A, LOAD, 90, 8)
        self.evaluate(300)
        self.assertEqual(self.series()[:3], (None, None, self.at(90)))
        # Every reading since the newest it knew is 8, that one included: it holds from it.
        self.readings(DEV_A, LOAD, 210, 570, 8)
        self.evaluate(600)
        self.assertEqual(self.series()[:3], (8.0, self.at(90), self.at(570)))
        self.readings(DEV_A, LOAD, 690, 810, 8)
        self.evaluate(900)
        (status, summary, values), = self.alerts(self.t)
        self.assertEqual(values["held_seconds"], 720)
        self.assertEqual(status, "firing")

    def test_it_is_judged_on_a_whole_five_minutes_and_left_alone_between(self):
        self.readings(DEV_A, LOAD, 90, 810, 7)
        self.evaluate(900)
        self.reading(DEV_A, LOAD, 930, 8)
        for seconds in (960, 1020, 1080, 1140):
            self.assertEqual(self.evaluate(seconds), 0, "nothing is read between its runs")
            self.assertEqual(self.state(self.t)[2], self.at(900))
            self.assertEqual([a[0] for a in self.alerts(self.t)], ["firing"])
        self.evaluate(1200)
        self.assertEqual([a[0] for a in self.alerts(self.t)], ["resolved"])

    def test_a_series_not_seen_for_three_runs_is_filled_again(self):
        self.readings(DEV_A, LOAD, 90, 1770, 7)
        # Its last run was at 0: more than three runs ago, so it holds from its newest reading again.
        self.evaluate(1800)
        self.assertEqual(self.series(), (7.0, self.at(1770), self.at(1770), True))
        self.assertEqual(self.alerts(self.t), [])

    def test_intervals_is_how_many_of_them_it_may_hold(self):
        self.applied(automation("patient", [frozen(DEV_A, LOAD)]))
        patient, = self.trigger_ids("patient")
        self.readings(DEV_A, LOAD, 90, 810, 7)
        self.evaluate(900)
        self.assertEqual([a[0] for a in self.alerts(self.t)], ["firing"])
        self.assertEqual(self.alerts(patient), [], "840 s is under 60 intervals of 120 s")
        self.assertEqual(self.state(patient)[4], {"intervals": 60, "every": 120, "held": 7})


class TheInterval(FrozenBase):
    def setUp(self):
        super().setUp()
        self.applied(automation(triggers=[frozen(intervals=5)]))
        self.t, = self.trigger_ids()

    def test_a_device_with_no_restated_hour_is_not_judged(self):
        self.moved(DEV_A, LOAD)
        self.reading(DEV_A, LOAD, -30, 7)
        self.reading(DEV_A, SETPOINT, -30, 50)
        self.assertEqual(self.read(0), [])
        self.evaluate(0)
        self.assertIsNone(self.state(self.t))
        self.assertIsNone(self.series(), "nothing is kept of a series it does not judge")

    def test_it_is_the_interval_stopped_reporting_judges_by(self):
        self.restated(DEV_A, SETPOINT, 10)
        self.restated(DEV_A, MODE, 300, state=True)
        self.reading(DEV_A, LOAD, -30, 7)
        self.cur.execute("SELECT seconds FROM public.automation_device_intervals(%s, %s, %s);",
                         ([self.sparkplug[DEV_A]], DECLARED, self.at(0)))
        self.assertEqual(self.cur.fetchall(), [(300,)], "the slowest series sets it")
        self.assertEqual({r[5]["every"] for r in self.read(0)}, {300})


class WhatItCovers(FrozenBase):
    def setUp(self):
        super().setUp()
        for device in (DEV_A, DEV_B):
            self.behaves(device)

    def frozen_devices(self, seconds):
        return sorted({r[0] for r in self.read(seconds) if r[4]})

    def hold(self, devices, seconds=900):
        """The load reads 7 on each device until `seconds`, from the run at 0 on."""
        self.evaluate(0)
        for device in devices:
            self.readings(device, LOAD, 90, seconds - 90, 7)

    def test_an_unmodelled_offline_archived_or_quarantined_device_is_not_judged(self):
        self.applied(automation(triggers=[frozen(intervals=5)]))
        self.hold((DEV_A, DEV_B))
        for change in ("DELETE FROM public.device_submodels WHERE device_id = %s;",
                       "UPDATE public.devices SET status = 'OFFLINE' WHERE id = %s;",
                       "UPDATE public.devices SET is_quarantined = true WHERE id = %s;",
                       "UPDATE public.devices SET is_archived = true, archived_at = now() WHERE id = %s;"):
            with self.subTest(change=change):
                self.cur.execute("SAVEPOINT change;")
                self.cur.execute(change, (DEV_B,))
                self.assertEqual(self.frozen_devices(900), [DEV_A])
                self.cur.execute("ROLLBACK TO SAVEPOINT change;")
        self.assertEqual(self.frozen_devices(900), [DEV_A, DEV_B])

    def test_a_metric_whose_birth_stated_no_number_is_not_watched(self):
        self.applied(automation(triggers=[frozen(intervals=5)]))
        self.cur.execute("UPDATE public.asset_config SET val_double = NULL, val_string = 'x' WHERE asset_id = %s AND metric_name = %s;",
                         (self.sparkplug[DEV_B], LOAD))
        self.assertEqual(sorted({(r[0], r[1]) for r in self.read(0)}),
                         [(DEV_A, LOAD), (DEV_A, SETPOINT), (DEV_B, SETPOINT)])

    def test_a_trigger_that_names_a_device_and_a_metric_judges_that_pair_alone(self):
        self.applied(automation("one", [frozen(DEV_B, LOAD, 5)]))
        self.hold((DEV_A, DEV_B))
        self.assertEqual([(r[0], r[1], r[4]) for r in self.read(900)], [(DEV_B, LOAD, True)])

    def test_an_alert_resolves_when_its_pair_leaves_what_it_covers(self):
        self.applied(automation(triggers=[frozen(intervals=5)]))
        t, = self.trigger_ids()
        self.hold((DEV_A, DEV_B))
        self.evaluate(900)
        self.assertEqual([a[0] for a in self.alerts(t, DEV_A)], ["firing"])
        self.assertEqual([a[0] for a in self.alerts(t, DEV_B)], ["firing"])
        self.cur.execute("UPDATE public.devices SET status = 'OFFLINE' WHERE id = %s;", (DEV_A,))
        self.cur.execute("UPDATE public.devices SET last_birth_metrics = %s WHERE id = %s;", ([SETPOINT, MODE], DEV_B))
        self.evaluate(1200)
        self.assertEqual([a[0] for a in self.alerts(t, DEV_A)], ["resolved"])
        self.assertEqual([a[0] for a in self.alerts(t, DEV_B)], ["resolved"])
        # It answered with what each was judged against, kept nothing of either, and judges them no more.
        self.assertEqual(self.state(t, DEV_A)[0::4], (False, {"intervals": 5, "every": 120, "held": 7}))
        self.assertIsNone(self.series(DEV_A))
        self.assertIsNone(self.series(DEV_B))
        self.assertEqual([r for r in self.read(1500) if r[1] == LOAD], [])


class WhatItKeeps(FrozenBase):
    def test_no_api_role_reads_what_it_keeps(self):
        for role in ("anon", "authenticated", "service_role"):
            with self.subTest(role=role):
                self.cur.execute("SELECT has_table_privilege(%s, 'public.frozen_value_series', 'SELECT');", (role,))
                self.assertFalse(self.cur.fetchone()[0])
        with self.assertRaises(psycopg2.Error) as caught:
            self.as_person(MANAGER_ID, "SELECT count(*) FROM public.frozen_value_series;")
        self.assertEqual(caught.exception.pgcode, "42501")


class TryingIt(FrozenBase):
    def test_a_draft_with_it_cannot_be_tried_against_history(self):
        result = self.as_person(MANAGER_ID, "SELECT public.backtest_automation(%s::jsonb, %s, %s);",
                                (Json([automation()]), self.at(-3600), self.at(0)))[0][0]
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertEqual([r["path"] for r in result["reasons"]], ["$[0].triggers[0].trigger"])
        self.assertIn("`frozen_value`", result["reasons"][0]["message"])


class ManyPairs(FrozenBase):
    """
    MANY devices named in one trigger, and every device watched for one number by another: on each, two
    numbers that moved days ago and have read one value since, and a pair the first trigger no longer
    covers, pending. The devices, what they stated, the triggers, the states and the series are analysed
    before they are added, as a site's can be until autovacuum comes round, so the planner takes each for
    empty.
    """
    # The read planned with loops alone: what it costs where the estimates make the planner choose them.
    loops_alone = False

    def setUp(self):
        self.begin()
        self.cur.execute("SELECT current_setting('auto_explain.log_min_duration', true) IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("auto_explain is not loaded in this database, so a read's work cannot be counted")
        # Every plan of a read arrives as a notice; a deque keeps them all, where a list keeps 50.
        self.conn.notices = collections.deque()
        self.cur.execute("ANALYZE public.devices, public.device_submodels, public.asset_config, public.automations,"
                         " public.automation_triggers, public.automation_trigger_states, public.frozen_value_series;")
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10), (%s, 10);", (LOAD, SETPOINT))
        self.cur.execute("INSERT INTO public.areas (name) VALUES ('Test_0380_Many') RETURNING id;")
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES ('Test_0380_Many_Cell', %s) RETURNING id;", (area,))
        cell = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES (%s, %s, %s)"
                         " RETURNING id;", ("Test_0380_Many_Schema", Json({"type": "object", "properties": {m: {} for m in NUMBERS}}), []))
        schema = self.cur.fetchone()[0]
        # Each id differs in its first block. Online, born a day ago with both numbers and a value for each,
        # and modelled.
        self.cur.execute("INSERT INTO public.devices (id, name, cell_id, location_scope, status, first_dbirth_at,"
                         " last_birth_metrics, last_birth_metrics_at)"
                         " SELECT (lpad(to_hex(n), 8, '0') || '-0380-4000-8000-000000000380')::uuid,"
                         "        format('Test_0380_Many_%%s', lpad(n::text, 4, '0')), %s, 'cell', 'ONLINE', %s, %s, %s"
                         "   FROM generate_series(1, %s) n RETURNING id::text;",
                         (cell, self.at(-86400), NUMBERS, self.at(-86400), MANY))
        self.devices = sorted(r[0] for r in self.cur.fetchall())
        self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id)"
                         " SELECT d.id, %s FROM public.devices d WHERE d.id::text = ANY (%s);", (schema, self.devices))
        self.cur.execute("INSERT INTO public.asset_config (asset_id, metric_name, val_double, datatype, stated_at)"
                         " SELECT d.sparkplug_id, m.name, 1, 10, %s FROM public.devices d CROSS JOIN unnest(%s::text[]) AS m(name)"
                         "  WHERE d.id::text = ANY (%s);", (self.at(-86400), NUMBERS, self.devices))
        # Each number moved three days before t0, was restated every two minutes through the three hours
        # before it, and read 50 half a minute before it and again at 870 seconds.
        self.stand_in()
        self.cur.execute("CREATE TEMP TABLE many_series ON COMMIT DROP AS"
                         " SELECT d.sparkplug_id AS asset_id, m.name AS metric_name"
                         "   FROM public.devices d CROSS JOIN unnest(%s::text[]) AS m(name) WHERE d.id::text = ANY (%s);",
                         (NUMBERS, self.devices))
        self.cur.execute("INSERT INTO timescale.telemetry_1h"
                         " SELECT %s - make_interval(hours => h), s.asset_id, s.metric_name, 30, 50, 50"
                         "   FROM many_series s CROSS JOIN generate_series(1, 3) h;"
                         "INSERT INTO timescale.telemetry_1h SELECT %s, s.asset_id, s.metric_name, 30, 1, 2 FROM many_series s;"
                         "INSERT INTO timescale.telemetry (\"time\", asset_id, metric_name, val_double)"
                         " SELECT a.at, s.asset_id, s.metric_name, 50 FROM many_series s CROSS JOIN unnest(%s::timestamptz[]) AS a(at);"
                         "INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                         " SELECT %s, s.asset_id, s.metric_name, 50 FROM many_series s;",
                         (self.t0, self.at(-3 * 86400), [self.at(-30), self.at(870)], self.at(-30)))
        self.applied(automation(key="many", triggers=[frozen(device=self.devices, intervals=5),
                                                      frozen(metric=SETPOINT, intervals=5)]))
        self.cur.execute("INSERT INTO public.automation_trigger_states (trigger_id, entity_id, metric_name, pending_since,"
                         " last_evaluated_at, last_observed_at, breached, judged)"
                         " SELECT t.id, t.entity_id, %s, %s, %s, %s, true, '{\"intervals\": 5, \"every\": 120, \"held\": 50}'::jsonb"
                         "   FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         "  WHERE a.key = 'many' AND t.entity_id IS NOT NULL;",
                         (UNKNOWN, self.at(-300), self.at(-300), self.at(-600)))

    def counted(self, seconds):
        """
        One read of the live triggers at an instant relative to t0: how many of the devices' rows it
        answered breached and not, and the rows its statements threw away, by join filters and by
        filters run once for each row of another.
        """
        self.owner()
        self.cur.execute("SELECT public.automation_live_triggers('frozen_value');")
        triggers = self.cur.fetchone()[0]
        self.cur.execute("SET LOCAL auto_explain.log_min_duration = 0;"
                         "SET LOCAL auto_explain.log_nested_statements = on;"
                         "SET LOCAL auto_explain.log_analyze = on;"
                         "SET LOCAL auto_explain.log_timing = off;"
                         "SET LOCAL auto_explain.log_format = json;"
                         "SET LOCAL auto_explain.log_level = notice;")
        if self.loops_alone:
            self.cur.execute("SET LOCAL enable_hashjoin = off; SET LOCAL enable_mergejoin = off;"
                             "SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off;"
                             "SET LOCAL enable_bitmapscan = off;")
        self.conn.notices.clear()
        self.cur.execute("SELECT r.breached, count(*) FROM public.frozen_value_trigger_read(%s::jsonb, %s) r"
                         " WHERE r.entity_id::text = ANY (%s) GROUP BY 1;", (Json(triggers), self.at(seconds), self.devices))
        rows = dict(self.cur.fetchall())
        self.cur.execute("SET LOCAL auto_explain.log_min_duration = -1;"
                         "RESET enable_hashjoin; RESET enable_mergejoin; RESET enable_indexscan;"
                         "RESET enable_indexonlyscan; RESET enable_bitmapscan;")
        plans = [json.loads(n.split("plan:", 1)[1]) for n in self.conn.notices if "plan:" in n]
        self.assertTrue(plans, "auto_explain gave no plan of the read")
        joined = sum(thrown_away(p["Plan"])[0] for p in plans)
        looped = sum(thrown_away(p["Plan"])[1] for p in plans)
        return rows, joined, looped

    def test_many_pairs_are_read_without_comparing_each_with_each(self):
        self.read_many()

    def test_planned_with_loops_alone_the_read_still_compares_no_pair_with_another(self):
        self.loops_alone = True
        self.read_many()

    def read_many(self):
        # Seen first: each number's two pairs and its load's one, held since its newest reading, and the
        # pair it left, not frozen.
        rows, joined, looped = self.counted(0)
        self.assertEqual(rows, {False: 4 * MANY}, rows)
        self.assertEqual(joined, 0, "the read that sees its series first joins one set to another")
        self.assertLess(looped, MANY, "the read that sees its series first looks a set over again for each row of another")
        # Known: folded from the readings since, each has held 50 for 900 seconds, more than five intervals.
        rows, joined, looped = self.counted(900)
        self.assertEqual(rows, {True: 3 * MANY, False: MANY}, rows)
        self.assertEqual(joined, 0, "the read that folds its series joins one set to another")
        self.assertLess(looped, MANY, "the read that folds its series looks a set over again for each row of another")


@unittest.skipUnless(HISTORIAN, "ABER_TEST_HISTORIAN names no historian")
class ARealHistorian(FrozenBase):
    """An alert fires and resolves through TimescaleDB's own tables: the newest readings, the hourly rollup and the raw readings."""

    def stand_in(self):
        host, port, password = HISTORIAN.split(":", 2)
        self.cur.execute("ALTER SERVER timescaledb_server OPTIONS (SET host %s, SET port %s, SET dbname 'postgres', SET sslmode 'disable');",
                         (host, port))
        self.cur.execute("ALTER USER MAPPING FOR postgres SERVER timescaledb_server OPTIONS (SET user 'postgres', SET password %s);",
                         (password,))
        self.cur.execute("CREATE FOREIGN TABLE timescale.test_assets (asset_id text NOT NULL, asset_name text)"
                         " SERVER timescaledb_server OPTIONS (schema_name 'public', table_name 'assets');")
        for device in self.sparkplug.values():
            self.cur.execute("INSERT INTO timescale.test_assets (asset_id, asset_name) VALUES (%s, 'Test_0380');", (device,))

    def test_an_alert_fires_and_resolves_through_the_historian(self):
        # The runs are two hours on, so the newest hour the interval takes is the next one, which no
        # refresh of any rollup has reached: their real-time parts hold what this transaction writes. The
        # setpoint restated every two minutes through it; the load read 1 and 2 early in it, then 7. Then
        # 7 twice more, and 8.
        self.cur.execute("SELECT date_trunc('hour', now()) + interval '2 hours';")
        hour, = self.cur.fetchone()
        a = self.sparkplug[DEV_A]
        self.cur.execute("INSERT INTO timescale.telemetry (time, asset_id, metric_name, val_double)"
                         " SELECT s, %s, %s, 50 FROM generate_series(%s - interval '1 hour', %s - interval '2 minutes',"
                         "                                           interval '2 minutes') s"
                         " UNION ALL VALUES (%s - interval '50 minutes', %s, %s, 1), (%s - interval '48 minutes', %s, %s, 2),"
                         "                  (%s - interval '10 minutes', %s, %s, 7);",
                         (a, SETPOINT, hour, hour, hour, a, LOAD, hour, a, LOAD, hour, a, LOAD))
        self.applied(automation(triggers=[frozen(DEV_A, LOAD, 5)]))
        t, = self.trigger_ids()
        self.owner()
        self.cur.execute("SELECT public.evaluate_automations(%s);", (hour,))
        self.assertEqual(self.series(), (7.0, hour - timedelta(minutes=10), hour - timedelta(minutes=10), True))
        self.assertEqual(self.alerts(t), [])
        self.cur.execute("INSERT INTO timescale.telemetry (time, asset_id, metric_name, val_double)"
                         " VALUES (%s + interval '1 minute', %s, %s, 7), (%s + interval '3 minutes', %s, %s, 7);",
                         (hour, a, LOAD, hour, a, LOAD))
        self.cur.execute("SELECT public.evaluate_automations(%s + interval '5 minutes');", (hour,))
        self.assertEqual(self.series(), (7.0, hour - timedelta(minutes=10), hour + timedelta(minutes=3), True))
        (status, summary, values), = self.alerts(t)
        self.assertEqual(status, "firing")
        self.assertEqual(summary, f"{NAMES[DEV_A]}: {LOAD} has read 7 for 13m, more than 5 intervals of 2m")
        self.assertEqual(values, {"held_seconds": 780, "value": 7, "every_seconds": 120, "intervals": 5})
        self.cur.execute("INSERT INTO timescale.telemetry (time, asset_id, metric_name, val_double)"
                         " VALUES (%s + interval '7 minutes', %s, %s, 8);", (hour, a, LOAD))
        self.cur.execute("SELECT public.evaluate_automations(%s + interval '10 minutes');", (hour,))
        self.assertEqual([r[0] for r in self.alerts(t)], ["resolved"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
