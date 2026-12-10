# suite:
#   lanes: db
#   why: 0372, 0379 -- the `stopped_reporting` trigger: its keys parse, render and re-apply; one modelled
#     device that behaves raises nothing; a declared metric that stops while its device reports fires
#     in its own words and resolves when it returns; a device quiet as a whole raises nothing; a series
#     the historian no longer holds has stopped; a device's interval is its slowest series' restated
#     hours, and one with none is not judged; it is judged on a whole five minutes only; an alert
#     resolves when its pair leaves what it covers; a draft with it cannot be tried against history;
#     with many devices, its read compares no pair with another (auto_explain counts the rows its
#     filters threw away), even planned with loops alone.

"""
A declared metric that stops reporting raises an alert (0372), and its read looks each pair up (0379).

    python supabase/migrations/test_a_declared_metric_that_stops_reporting_raises_an_alert.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no historian, so local tables stand in for the foreign telemetry_latest, telemetry_1h
and telemetry_state_1h inside the transaction, as the evaluator's suite does for the first. With
ABER_TEST_HISTORIAN set to host:port:password of a historian built as the chart builds one, a class
reads a real one too. Every test rolls back.

What is held here:

  * The keys. A trigger needs only its type. `device`, one catalogue `metric` that is not derived, and
    `intervals` from 2 to 100 are its own; `for` is not. A file renders back as it was written.
  * The quality bar. A modelled device that restates its metrics raises nothing, run after run.
  * The rule. A declared metric has stopped when its device's newest reading is more than `intervals`
    of its intervals after the metric was last sent, in a reading or in a birth. A device quiet as a
    whole raises nothing. A series the historian no longer holds has stopped. The alert names the
    device, the metric and how long it has sent nothing, and resolves when it arrives again.
  * The interval. The median count of an hour's readings of one restated value, for each series; the
    slowest series sets it. A device with no such hour is not judged.
  * What it covers. Online, modelled devices that are not archived or quarantined, and each metric
    their last birth declared with a value the historian keeps. An alert resolves when its pair leaves.
  * The schedule. It answers only on a whole five minutes, and leaves its states alone between.
  * Try Against History answers that it cannot be tried.
  * The work, counted, not timed. auto_explain, which the database image preloads, gives every
    statement of a read its plan with the rows it threw away: by a join filter, and by a filter in a
    node run once for each row of another. With 300 devices named in one trigger and watched by
    another, and a state for a pair each no longer covers, the read throws away none, whether planned
    as the statistics say or with hash joins, merge joins and index scans switched off. A statement
    that joined one set to another would throw away about the devices squared.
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

ADMIN_ID = "a0d17372-0000-4000-8000-0000000372a1"
MANAGER_ID = "a0d17372-0000-4000-8000-0000000372a2"
PEOPLE = ((ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"))
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
DEV_A = "a7d17372-1000-4000-8000-000000000001"
DEV_B = "b7d17372-1000-4000-8000-000000000002"
NAMES = {DEV_A: "Test_0372_Lathe_3", DEV_B: "Test_0372_Lathe_4"}
LOAD = "Test_0372/Load"
SPEED = "Test_0372/Speed"
MODE = "Test_0372/Mode"
RATE = "Test_0372/Load_Rate"
UNKNOWN = "Test_0372/Nothing_Has_This"
DECLARED = [LOAD, SPEED, MODE]
# Devices enough that the devices squared is far from the devices: 300 squared is 90,000.
MANY = 300

# A whole hour two hours back: a whole five minutes, and its hours before it are past.
T0_SQL = "SELECT date_trunc('hour', now()) - interval '2 hours';"


def stopped(device=None, metric=None, intervals=None):
    t = {"trigger": "stopped_reporting", "device": device, "metric": metric, "intervals": intervals}
    return {k: v for k, v in t.items() if v is not None}


def automation(key="silent", triggers=None):
    return {"id": key, "alias": "A metric has stopped", "triggers": [stopped()] if triggers is None else triggers,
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


class StoppedBase(unittest.TestCase):
    def setUp(self):
        self.begin()
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10), (%s, 10), (%s, 12);",
                         (LOAD, SPEED, MODE))
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, derivation) VALUES (%s, 10, %s);",
                         (RATE, Json({"kind": "counter_rate", "input": LOAD})))
        self.cur.execute("INSERT INTO public.areas (name) VALUES ('Test_0372_Machining') RETURNING id;")
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES ('Test_0372_Cell', %s) RETURNING id;", (area,))
        cell = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES (%s, %s, %s)"
                         " RETURNING id;", ("Test_0372_Schema", Json({"type": "object", "properties": {m: {} for m in DECLARED}}), []))
        self.schema = self.cur.fetchone()[0]
        self.sparkplug = {}
        for device in (DEV_A, DEV_B):
            # Online, born a day ago with the three metrics and a value for each, and modelled.
            self.cur.execute("INSERT INTO public.devices (id, name, cell_id, location_scope, status, first_dbirth_at,"
                             " last_birth_metrics, last_birth_metrics_at) VALUES (%s, %s, %s, 'cell', 'ONLINE', %s, %s, %s)"
                             " RETURNING sparkplug_id;",
                             (device, NAMES[device], cell, self.at(-86400), DECLARED, self.at(-86400)))
            self.sparkplug[device] = self.cur.fetchone()[0]
            for metric in DECLARED:
                self.birth_value(device, metric, -86400)
            self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id) VALUES (%s, %s);", (device, self.schema))
        self.stand_in()

    def begin(self):
        """The transaction every test runs in: the evaluator's lock, the people, and t0."""
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.stopped_reporting_trigger_read(jsonb, timestamp with time zone)') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0372 is not applied to this database")
        # The evaluator's lock, so pg_cron's run does nothing while this transaction runs its own.
        self.cur.execute("SET LOCAL lock_timeout = '30s';"
                         "SELECT pg_advisory_xact_lock(hashtextextended('evaluate_automations', 0));"
                         "SET LOCAL lock_timeout = 0;")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@stopped.test"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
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

    def birth_value(self, device, metric, seconds):
        """The value a birth stated for a metric, at an instant relative to t0, as ingestion stores it."""
        self.owner()
        self.cur.execute("INSERT INTO public.asset_config (asset_id, metric_name, val_double, datatype, stated_at)"
                         " VALUES (%s, %s, 1, 10, %s) ON CONFLICT (asset_id, metric_name) DO UPDATE SET stated_at = EXCLUDED.stated_at;",
                         (self.sparkplug[device], metric, self.at(seconds) if seconds is not None else None))

    def trigger_ids(self, key="silent"):
        self.owner()
        self.cur.execute("SELECT t.id FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         " WHERE a.key = %s ORDER BY t.position, t.device_position;", (key,))
        return [r[0] for r in self.cur.fetchall()]

    # ---- the historian -----------------------------------------------------------------------
    def stand_in(self):
        """Local tables where the three foreign tables the read asks are, for this transaction."""
        self.owner()
        self.cur.execute(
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

    def latest(self, device, metric, seconds):
        """The newest reading of a series, at an instant relative to t0; None takes it away."""
        self.owner()
        self.cur.execute("DELETE FROM timescale.telemetry_latest WHERE asset_id = %s AND metric_name = %s;",
                         (self.sparkplug[device], metric))
        if seconds is not None:
            self.cur.execute("INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                             " VALUES (%s, %s, %s, 1);", (self.at(seconds), self.sparkplug[device], metric))

    def restated(self, device, metric, every, hours=24, state=False, counts=None):
        """Each of the hours before t0, the series held one value through a reading every `every` seconds."""
        self.owner()
        for h in range(1, hours + 1):
            n = counts[h - 1] if counts else 3600 // every
            if state:
                self.cur.execute("INSERT INTO timescale.telemetry_state_1h VALUES (%s, %s, %s, %s, 'AUTO', 'AUTO', NULL, NULL);",
                                 (self.at(-3600 * h), self.sparkplug[device], metric, n))
            else:
                self.cur.execute("INSERT INTO timescale.telemetry_1h VALUES (%s, %s, %s, %s, 4.5, 4.5);",
                                 (self.at(-3600 * h), self.sparkplug[device], metric, n))

    def behaves(self, device=DEV_A, every=120):
        """A device on the appliance: every metric restated every two minutes, the newest half a minute old."""
        for metric in DECLARED:
            self.restated(device, metric, every, state=metric == MODE)
            self.latest(device, metric, -30)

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

    def all_alerts(self):
        self.owner()
        self.cur.execute("SELECT summary FROM public.platform_alerts a JOIN public.automation_triggers t"
                         "    ON a.fingerprint LIKE 'condition:' || t.id::text || ':%%'"
                         " WHERE t.kind = 'stopped_reporting' ORDER BY summary;")
        return [r[0] for r in self.cur.fetchall()]


class TheKeys(StoppedBase):
    def test_it_is_registered_with_its_functions_and_no_past_read(self):
        self.cur.execute("SELECT list, keys, fires_from, parse_function, read_function, words_function, past_read_function"
                         "  FROM public.automation_types WHERE name = 'stopped_reporting';")
        self.assertEqual(self.cur.fetchone(), ("triggers", ["trigger", "device", "metric", "intervals"], "read",
                                               "stopped_reporting_trigger_parse", "stopped_reporting_trigger_read",
                                               "stopped_reporting_trigger_words", None))

    def test_a_fresh_install_switches_nothing_on(self):
        # The db lane's database is a fresh install, and this transaction has applied nothing yet.
        self.cur.execute("SELECT count(*) FROM public.automation_triggers WHERE kind = 'stopped_reporting';")
        self.assertEqual(self.cur.fetchone()[0], 0)

    def test_a_file_needs_only_its_type_and_renders_back_as_it_was_written(self):
        written = [automation(), automation("mode", [stopped([DEV_A, DEV_B], MODE, 5), stopped(DEV_A, intervals=3)])]
        self.applied(*written)
        self.owner()
        self.cur.execute("SELECT a.key, t.entity_id::text, t.metric_name, t.hold_seconds, t.settings"
                         "  FROM public.automation_triggers t JOIN public.automations a ON a.id = t.automation_id"
                         " WHERE t.kind = 'stopped_reporting' ORDER BY a.key, t.position, t.device_position;")
        self.assertEqual(self.cur.fetchall(), [
            ("mode", DEV_A, MODE, 0, {"intervals": 5}),
            ("mode", DEV_B, MODE, 0, {"intervals": 5}),
            ("mode", DEV_A, None, 0, {}),
            ("silent", None, None, 0, {})])
        document = self.as_person(MANAGER_ID, "SELECT public.automations_document(%s);", (["mode", "silent"],))[0][0]
        triggers = {a["id"]: a["triggers"] for a in document["automations"]}
        self.assertEqual(triggers["silent"], [{"trigger": "stopped_reporting"}])
        # The default is not written back: 3 intervals is what a file that leaves it out says.
        self.assertEqual(triggers["mode"], [{"trigger": "stopped_reporting", "device": [DEV_A, DEV_B], "metric": MODE, "intervals": 5},
                                            {"trigger": "stopped_reporting", "device": DEV_A}])
        again = self.apply(*document["automations"], dry_run=True)
        self.assertEqual([r["status"] for r in again], ["unchanged", "unchanged"])

    def test_its_keys_are_refused_with_a_reason_each(self):
        cases = [
            (stopped(metric=RATE), "$[0].triggers[0].metric", f"`{RATE}` is derived"),
            (stopped(metric=UNKNOWN), "$[0].triggers[0].metric", "is not in the metric catalogue"),
            (stopped(metric=["a"]), "$[0].triggers[0].metric", "the catalogue name of one metric"),
            (stopped(intervals=1), "$[0].triggers[0].intervals", "a whole number from 2 to 100"),
            (stopped(intervals=101), "$[0].triggers[0].intervals", "a whole number from 2 to 100"),
            (stopped(intervals=2.5), "$[0].triggers[0].intervals", "a whole number from 2 to 100"),
            (stopped(intervals="3"), "$[0].triggers[0].intervals", "a whole number from 2 to 100"),
            ({**stopped(), "for": "5m"}, "$[0].triggers[0].for", "is not a key a stopped_reporting trigger takes"),
        ]
        for item, path, words in cases:
            with self.subTest(item=item):
                results = self.apply(automation(triggers=[item]), dry_run=True)
                self.assertEqual(results[0]["status"], "refused", results)
                reasons = [(r["path"], r["message"]) for r in results[0]["reasons"]]
                self.assertEqual([p for p, _ in reasons], [path], reasons)
                self.assertIn(words, reasons[0][1])


class TheQualityBar(StoppedBase):
    def test_one_modelled_device_that_behaves_raises_nothing(self):
        self.behaves(DEV_A)
        self.applied(automation())
        t, = self.trigger_ids()
        for run in range(4):
            for metric in DECLARED:
                self.latest(DEV_A, metric, 300 * run - 30)
            self.assertEqual(self.evaluate(300 * run), 3)
        self.assertEqual(self.all_alerts(), [])
        for metric in DECLARED:
            breached, firing, _, value, judged = self.state(t, DEV_A, metric)
            self.assertEqual((breached, firing, value, judged), (False, None, 30.0, {"intervals": 3, "every": 120}))


class TheRule(StoppedBase):
    def setUp(self):
        super().setUp()
        self.behaves(DEV_A)
        self.applied(automation())
        self.t, = self.trigger_ids()

    def test_a_metric_that_stops_fires_in_its_own_words_and_resolves_when_it_returns(self):
        self.latest(DEV_A, LOAD, -600)
        self.assertEqual(self.evaluate(0), 3)
        (status, summary, values), = self.alerts(self.t)
        self.assertEqual(status, "firing")
        self.assertEqual(summary, f"{NAMES[DEV_A]}: {LOAD} has sent nothing for 10m, more than 3 intervals of 2m")
        self.assertEqual(values, {"silent_seconds": 600, "every_seconds": 120, "intervals": 3})
        self.assertEqual(self.state(self.t)[:2], (True, self.at(0)))
        self.assertEqual(self.all_alerts(), [summary], "one alert, for the one silent series")
        self.latest(DEV_A, LOAD, 280)
        self.evaluate(300)
        self.assertEqual([a[0] for a in self.alerts(self.t)], ["resolved"])

    def test_it_is_judged_on_a_whole_five_minutes_and_left_alone_between(self):
        self.latest(DEV_A, LOAD, -600)
        self.evaluate(0)
        self.latest(DEV_A, LOAD, 50)
        for seconds in (60, 120, 180, 240):
            self.assertEqual(self.evaluate(seconds), 0, "nothing is read between its runs")
            self.assertEqual(self.state(self.t)[2], self.at(0))
            self.assertEqual([a[0] for a in self.alerts(self.t)], ["firing"])
        self.evaluate(300)
        self.assertEqual([a[0] for a in self.alerts(self.t)], ["resolved"])

    def test_a_device_quiet_as_a_whole_raises_nothing(self):
        for metric in DECLARED:
            self.latest(DEV_A, metric, -3600)
        self.evaluate(0)
        self.assertEqual(self.all_alerts(), [])
        self.assertEqual({r[4] for r in self.read(0)}, {False})

    def test_a_metric_the_historian_no_longer_holds_has_stopped_from_its_birth(self):
        self.latest(DEV_A, SPEED, None)
        self.evaluate(0)
        (status, summary, values), = self.alerts(self.t, DEV_A, SPEED)
        self.assertEqual(summary, f"{NAMES[DEV_A]}: {SPEED} has sent nothing for 24h, more than 3 intervals of 2m")
        # A birth stored before births kept their time says only that it has been too long.
        self.birth_value(DEV_A, MODE, None)
        self.latest(DEV_A, MODE, None)
        self.evaluate(300)
        (status, summary, values), = self.alerts(self.t, DEV_A, MODE)
        self.assertEqual(summary, f"{NAMES[DEV_A]}: {MODE} has sent nothing for longer than the historian keeps raw readings")
        self.assertEqual(values, {"silent_seconds": None, "every_seconds": 120, "intervals": 3})

    def test_a_metric_a_birth_has_just_declared_is_given_its_intervals(self):
        self.latest(DEV_A, SPEED, None)
        self.birth_value(DEV_A, SPEED, -200)
        self.evaluate(0)
        self.assertEqual(self.all_alerts(), [])
        self.evaluate(300)
        self.assertEqual(len(self.alerts(self.t, DEV_A, SPEED)), 0, "the device's newest is still within 3 intervals of the birth")
        for metric in (LOAD, MODE):
            self.latest(DEV_A, metric, 590)
        self.evaluate(600)
        self.assertEqual([a[0] for a in self.alerts(self.t, DEV_A, SPEED)], ["firing"])

    def test_intervals_is_how_many_of_them_it_may_miss(self):
        self.applied(automation("patient", [stopped(DEV_A, LOAD, 6)]))
        patient, = self.trigger_ids("patient")
        self.latest(DEV_A, LOAD, -600)
        self.evaluate(0)
        self.assertEqual([a[0] for a in self.alerts(self.t)], ["firing"])
        self.assertEqual(self.alerts(patient), [], "570 s is under six intervals of 120 s")
        self.assertEqual(self.state(patient)[4], {"intervals": 6, "every": 120})


class TheInterval(StoppedBase):
    def setUp(self):
        super().setUp()
        self.applied(automation())
        self.t, = self.trigger_ids()

    def test_a_device_with_no_restated_hour_is_not_judged(self):
        for metric in DECLARED:
            self.latest(DEV_A, metric, -30)
        self.latest(DEV_A, LOAD, -6000)
        self.assertEqual(self.read(0), [])
        # Hours in which the value moved are not restatements.
        self.cur.execute("INSERT INTO timescale.telemetry_1h VALUES (%s, %s, %s, 30, 1, 2);", (self.at(-3600), self.sparkplug[DEV_A], SPEED))
        self.assertEqual(self.read(0), [])
        self.evaluate(0)
        self.assertIsNone(self.state(self.t))

    def test_the_slowest_series_sets_the_interval(self):
        self.restated(DEV_A, LOAD, 10)
        self.restated(DEV_A, SPEED, 10)
        self.restated(DEV_A, MODE, 120, state=True)
        for metric in DECLARED:
            self.latest(DEV_A, metric, -5)
        self.latest(DEV_A, LOAD, -65)
        self.assertEqual({r[5]["every"] for r in self.read(0)}, {120})
        self.assertEqual({r[4] for r in self.read(0)}, {False}, "a minute is three intervals of the fast series, not of the slowest")

    def test_a_series_is_its_median_hour_not_an_odd_one(self):
        # Twenty-three hours of 30 readings, and one of 2: the hour the device came back.
        self.restated(DEV_A, LOAD, 120, counts=[2] + [30] * 23)
        self.latest(DEV_A, LOAD, -30)
        (_, _, _, _, _, judged), = [r for r in self.read(0) if r[1] == LOAD]
        self.assertEqual(judged, {"intervals": 3, "every": 120})


class WhatItCovers(StoppedBase):
    def setUp(self):
        super().setUp()
        self.behaves(DEV_A)
        self.behaves(DEV_B)
        self.latest(DEV_A, LOAD, -600)
        self.latest(DEV_B, LOAD, -600)

    def silent_devices(self):
        return sorted({r[0] for r in self.read(0) if r[4]})

    def test_an_unmodelled_offline_archived_or_quarantined_device_is_not_judged(self):
        self.applied(automation())
        self.assertEqual(self.silent_devices(), [DEV_A, DEV_B])
        for change in ("DELETE FROM public.device_submodels WHERE device_id = %s;",
                       "UPDATE public.devices SET status = 'OFFLINE' WHERE id = %s;",
                       "UPDATE public.devices SET is_quarantined = true WHERE id = %s;",
                       "UPDATE public.devices SET is_archived = true, archived_at = now() WHERE id = %s;"):
            with self.subTest(change=change):
                self.cur.execute("SAVEPOINT change;")
                self.cur.execute(change, (DEV_B,))
                self.assertEqual(self.silent_devices(), [DEV_A])
                self.cur.execute("ROLLBACK TO SAVEPOINT change;")

    def test_a_metric_whose_birth_stated_no_value_is_not_watched(self):
        self.applied(automation())
        self.cur.execute("DELETE FROM public.asset_config WHERE asset_id = %s AND metric_name = %s;", (self.sparkplug[DEV_B], LOAD))
        self.assertEqual(self.silent_devices(), [DEV_A])

    def test_a_trigger_that_names_a_device_and_a_metric_judges_that_pair_alone(self):
        self.applied(automation("one", [stopped(DEV_B, LOAD)]))
        self.assertEqual([(r[0], r[1], r[4]) for r in self.read(0)], [(DEV_B, LOAD, True)])

    def test_an_alert_resolves_when_its_pair_leaves_what_it_covers(self):
        self.applied(automation())
        t, = self.trigger_ids()
        self.evaluate(0)
        self.assertEqual([a[0] for a in self.alerts(t, DEV_A)], ["firing"])
        self.assertEqual([a[0] for a in self.alerts(t, DEV_B)], ["firing"])
        self.cur.execute("UPDATE public.devices SET status = 'OFFLINE' WHERE id = %s;", (DEV_A,))
        self.cur.execute("UPDATE public.devices SET last_birth_metrics = %s WHERE id = %s;", ([SPEED, MODE], DEV_B))
        self.evaluate(300)
        self.assertEqual([a[0] for a in self.alerts(t, DEV_A)], ["resolved"])
        self.assertEqual([a[0] for a in self.alerts(t, DEV_B)], ["resolved"])
        # It answered with what each was judged against, and judges them no more.
        self.assertEqual(self.state(t, DEV_A)[0::4], (False, {"intervals": 3, "every": 120}))
        self.assertEqual([r for r in self.read(600) if r[1] == LOAD], [])


class TryingIt(StoppedBase):
    def test_a_draft_with_it_cannot_be_tried_against_history(self):
        result = self.as_person(MANAGER_ID, "SELECT public.backtest_automation(%s::jsonb, %s, %s);",
                                (Json([automation()]), self.at(-3600), self.at(0)))[0][0]
        self.assertEqual(result["status"], "cannot_try", result)
        self.assertEqual([r["path"] for r in result["reasons"]], ["$[0].triggers[0].trigger"])
        self.assertIn("`stopped_reporting`", result["reasons"][0]["message"])


class ManyPairs(StoppedBase):
    """
    MANY devices named in one trigger, and every device watched for one metric by another: on each, a
    metric that has stopped and one that has not, and a pair the first trigger no longer covers,
    pending. The devices, what they stated, the triggers and the states are analysed before they are
    added, as a site's can be until autovacuum comes round, so the planner takes each for empty.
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
        self.cur.execute("ANALYZE public.devices, public.device_submodels, public.asset_config,"
                         " public.automations, public.automation_triggers, public.automation_trigger_states;")
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype) VALUES (%s, 10), (%s, 10);", (LOAD, SPEED))
        self.cur.execute("INSERT INTO public.areas (name) VALUES ('Test_0372_Many') RETURNING id;")
        area = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.cells (name, area_id) VALUES ('Test_0372_Many_Cell', %s) RETURNING id;", (area,))
        cell = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition, derived_metrics) VALUES (%s, %s, %s)"
                         " RETURNING id;", ("Test_0372_Many_Schema", Json({"type": "object", "properties": {LOAD: {}, SPEED: {}}}), []))
        schema = self.cur.fetchone()[0]
        # Each id differs in its first block. Online, born a day ago with both metrics and a value for each,
        # and modelled.
        self.cur.execute("INSERT INTO public.devices (id, name, cell_id, location_scope, status, first_dbirth_at,"
                         " last_birth_metrics, last_birth_metrics_at)"
                         " SELECT (lpad(to_hex(n), 8, '0') || '-0372-4000-8000-000000000372')::uuid,"
                         "        format('Test_0372_Many_%%s', lpad(n::text, 4, '0')), %s, 'cell', 'ONLINE', %s, %s, %s"
                         "   FROM generate_series(1, %s) n RETURNING id::text;",
                         (cell, self.at(-86400), [LOAD, SPEED], self.at(-86400), MANY))
        self.devices = sorted(r[0] for r in self.cur.fetchall())
        self.cur.execute("INSERT INTO public.device_submodels (device_id, schema_id)"
                         " SELECT d.id, %s FROM public.devices d WHERE d.id::text = ANY (%s);", (schema, self.devices))
        self.cur.execute("INSERT INTO public.asset_config (asset_id, metric_name, val_double, datatype, stated_at)"
                         " SELECT d.sparkplug_id, m.name, 1, 10, %s FROM public.devices d CROSS JOIN unnest(%s::text[]) AS m(name)"
                         "  WHERE d.id::text = ANY (%s);", (self.at(-86400), [LOAD, SPEED], self.devices))
        # Both restated every two minutes through the three hours before t0; the load's newest reading
        # half a minute before it, and the speed's an hour before.
        self.stand_in()
        self.cur.execute("INSERT INTO timescale.telemetry_1h"
                         " SELECT %s - make_interval(hours => h), d.sparkplug_id, m.name, 30, 4.5, 4.5"
                         "   FROM public.devices d CROSS JOIN unnest(%s::text[]) AS m(name) CROSS JOIN generate_series(1, 3) h"
                         "  WHERE d.id::text = ANY (%s);", (self.t0, [LOAD, SPEED], self.devices))
        self.cur.execute("INSERT INTO timescale.telemetry_latest (\"time\", asset_id, metric_name, val_double)"
                         " SELECT CASE WHEN m.name = %s THEN %s ELSE %s END, d.sparkplug_id, m.name, 1"
                         "   FROM public.devices d CROSS JOIN unnest(%s::text[]) AS m(name) WHERE d.id::text = ANY (%s);",
                         (LOAD, self.at(-30), self.at(-3600), [LOAD, SPEED], self.devices))
        self.applied(automation(key="many", triggers=[stopped(device=self.devices), stopped(metric=SPEED)]))
        self.cur.execute("INSERT INTO public.automation_trigger_states (trigger_id, entity_id, metric_name, pending_since,"
                         " last_evaluated_at, last_observed_at, breached, judged)"
                         " SELECT t.id, t.entity_id, %s, %s, %s, %s, true, '{\"intervals\": 3, \"every\": 120}'::jsonb"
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
        self.cur.execute("SELECT public.automation_live_triggers('stopped_reporting');")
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
        self.cur.execute("SELECT r.breached, count(*) FROM public.stopped_reporting_trigger_read(%s::jsonb, %s) r"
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
        rows, joined, looped = self.counted(0)
        # Each device's stopped speed twice, once for each trigger; its load; and the pair it left, not stopped.
        self.assertEqual(rows, {True: 2 * MANY, False: 2 * MANY}, rows)
        self.assertEqual(joined, 0, "the read joins one set to another and throws away what does not match")
        self.assertLess(looped, MANY, "the read looks a set over again for each row of another")


@unittest.skipUnless(HISTORIAN, "ABER_TEST_HISTORIAN names no historian")
class ARealHistorian(StoppedBase):
    """The read against TimescaleDB's own views: the newest readings, and the hourly rollup's restated hours."""

    def stand_in(self):
        host, port, password = HISTORIAN.split(":", 2)
        self.cur.execute("ALTER SERVER timescaledb_server OPTIONS (SET host %s, SET port %s, SET dbname 'postgres', SET sslmode 'disable');",
                         (host, port))
        self.cur.execute("ALTER USER MAPPING FOR postgres SERVER timescaledb_server OPTIONS (SET user 'postgres', SET password %s);",
                         (password,))
        self.cur.execute("CREATE FOREIGN TABLE timescale.test_assets (asset_id text NOT NULL, asset_name text)"
                         " SERVER timescaledb_server OPTIONS (schema_name 'public', table_name 'assets');")
        for device in self.sparkplug.values():
            self.cur.execute("INSERT INTO timescale.test_assets (asset_id, asset_name) VALUES (%s, 'Test_0372');", (device,))

    def test_the_historian_answers_the_read(self):
        # The read is two hours on, so the newest hour it takes is the next one, which no refresh of any
        # rollup has reached: their real-time parts hold what this transaction writes. Speed restated
        # every two minutes through that hour; Load's last reading is in the hour before it.
        self.cur.execute("SELECT date_trunc('hour', now()) + interval '2 hours';")
        hour, = self.cur.fetchone()
        self.cur.execute("INSERT INTO timescale.telemetry (time, asset_id, metric_name, val_double)"
                         " SELECT s, %s, %s, 4.5 FROM generate_series(%s - interval '1 hour', %s - interval '2 minutes',"
                         "                                            interval '2 minutes') s"
                         " UNION ALL SELECT %s - interval '70 minutes', %s, %s, 4.5;",
                         (self.sparkplug[DEV_A], SPEED, hour, hour, hour, self.sparkplug[DEV_A], LOAD))
        self.applied(automation())
        self.owner()
        self.cur.execute("SELECT metric_name, value, breached, judged FROM public.automation_readings(%s)"
                         " WHERE entity_id = %s AND metric_name <> %s ORDER BY metric_name;", (hour, DEV_A, MODE))
        self.assertEqual(self.cur.fetchall(), [(LOAD, 4200.0, True, {"intervals": 3, "every": 120}),
                                               (SPEED, 120.0, False, {"intervals": 3, "every": 120})])

if __name__ == "__main__":
    unittest.main(verbosity=2)
