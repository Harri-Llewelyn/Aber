# suite:
#   lanes: db
#   why: 0349 -- derived_metric_document_of() writes the definition whole, so a document of each of the
#     three kinds is the one 0297's function wrote, byte for byte, and a kind nothing names has its own
#     keys in it; export_telemetry() reads a derived metric on the devices that have the inputs
#     derivation_input_names() names, and on no other; a replay leaves one form of each, answering the
#     same.

"""
The exports of a derived metric ask its definition for its keys (0349).

    python supabase/migrations/test_the_exports_of_a_derived_metric_ask_its_definition_for_its_keys.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here:

  * The file. derived_metric_document_of() writes every key of a definition from the definition. Its
    answer for each of the three kinds, with and without a description, is byte for byte what 0297's
    body answered; that body is read out of 0297 and declared in pg_temp to compare against.
    derived_metrics_document() renders the stored metrics as before. A fourth kind, which the catalogue
    cannot hold, is given to the function directly: its own keys are in the document.
  * The values. export_telemetry() takes a derived metric's inputs from derivation_input_names(). With
    that function declared again inside the test to name one more input, which no device reports, the
    metric has no row; with it back as it is, the rows return. The existing suite for 0296 runs against
    this function and holds every other read.
  * A replay of the file leaves one form of each function, answering the same.

The db lane has no historian, so local tables stand in for the foreign ones, inside the transaction.
EVERY TEST ROLLS BACK.
"""
import json
import os
import re
import unittest
import uuid
from datetime import datetime, timedelta, timezone

import psycopg2
from psycopg2.extras import Json, execute_values

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

HERE = os.path.dirname(os.path.abspath(__file__))
MIGRATION = os.path.join(HERE, "0349_the_exports_of_a_derived_metric_ask_its_definition_for_its_keys.sql")
EARLIER = os.path.join(HERE, "0297_a_document_of_derived_metrics_is_checked_and_added_in_one_call.sql")
DOCUMENT_OF = "public.derived_metric_document_of(text, text, jsonb)"
EXPORT = "public.export_telemetry(timestamp with time zone, timestamp with time zone, text[], text[], text)"

MANAGER_ID = "a0d17349-0000-4000-8000-0000000349a1"
SWITCH = "security.require_mfa_for_managers"
DOUBLE = 10
ROLLUP_COLUMNS = (
    "bucket timestamptz NOT NULL, asset_id text NOT NULL, metric_name text NOT NULL,"
    " sum_double double precision, n_double bigint, min_double double precision,"
    " max_double double precision, last_double double precision, last_string text,"
    " last_bool boolean, n_rows bigint"
)
ROLLUPS = {"1m": "1 minute", "5m": "5 minutes", "1h": "1 hour"}
# A window well in the past, on the hour, so now() never cuts it short.
T0 = datetime(2026, 1, 5, 10, 0, tzinfo=timezone.utc)

# Definitions of each kind, as the catalogue holds them, and the descriptions a document is made with.
DEFINITIONS = (
    {"kind": "counter_rate", "input": "Test_0349/Part_Count"},
    {"kind": "time_in_state", "input": "Test_0349/Mode", "states": ["AUTO"]},
    {"kind": "time_in_state", "input": "Test_0349/Door_Open", "states": ["true", "false"]},
    {"kind": "time_in_state", "input": "Test_0349/Mode", "states": ["STOPPED", "AUTO", "MANUAL"]},
    {"kind": "sum", "inputs": [{"metric": "Test_0349/Phase_A", "sign": 1}, {"metric": "Test_0349/Phase_B", "sign": -1}]},
    {"kind": "sum", "inputs": [{"metric": f"Test_0349/Phase_{c}", "sign": -1 if i % 3 == 0 else 1}
                               for i, c in enumerate("HGFEDCBA")]},
)
DESCRIPTIONS = (None, "", "   ", "Parts per hour.", "  Two lines,\nwith space at both ends.  ", "Ünïcödé — and 'quotes'")


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def earlier_document_of():
    """0297's derived_metric_document_of(), as a function of pg_temp: the body the file wrote before."""
    with open(EARLIER, encoding="utf-8") as f:
        sql = f.read()
    found = re.search(r"CREATE OR REPLACE FUNCTION public\.derived_metric_document_of\(.*?\n\$\$;", sql, re.S)
    if not found:
        raise AssertionError(f"{EARLIER} declares no derived_metric_document_of()")
    return found.group(0).replace("public.derived_metric_document_of(", "pg_temp.document_of_0297(", 1)


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure(%s) IS NOT NULL AND to_regprocedure('public.derivation_input_names(jsonb)') IS NOT NULL;",
                         (EXPORT,))
        if not self.cur.fetchone()[0]:
            self.skipTest("0336 is not applied to this database")
        self.cur.execute("SELECT position('derivation_input_names' IN prosrc) > 0 FROM pg_proc WHERE oid = %s::regprocedure;",
                         (EXPORT,))
        if not self.cur.fetchone()[0]:
            self.skipTest("0349 is not applied to this database")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()


class TheFile(Base):
    def setUp(self):
        super().setUp()
        self.cur.execute(earlier_document_of())

    def both(self, name, description, definition):
        """What this function and 0297's answer, each as its text. No definition is SQL's NULL."""
        held = None if definition is None else Json(definition)
        self.cur.execute("SELECT public.derived_metric_document_of(%s, %s, %s::jsonb)::text,"
                         "       pg_temp.document_of_0297(%s, %s, %s::jsonb)::text;",
                         (name, description, held, name, description, held))
        return self.cur.fetchone()

    def test_a_document_of_each_kind_is_the_one_0297_wrote_byte_for_byte(self):
        for definition in DEFINITIONS + (None,):
            for description in DESCRIPTIONS:
                with self.subTest(definition=definition, description=description):
                    now, before = self.both("Test_0349/Derived", description, definition)
                    self.assertEqual(now, before)
        # The shape, spelled out once: the name, the description trimmed, and the definition's keys.
        self.assertEqual(json.loads(self.both("Test_0349/Derived", "  Rate  ", DEFINITIONS[1])[0]),
                         {"name": "Test_0349/Derived", "description": "Rate", "kind": "time_in_state",
                          "input": "Test_0349/Mode", "states": ["AUTO"]})

    def test_the_stored_derived_metrics_render_as_they_did(self):
        names = ["Test_0349/Part_Count", "Test_0349/Phase_A", "Test_0349/Phase_B"]
        execute_values(self.cur, "INSERT INTO public.metric_catalog (name, datatype, units) VALUES %s",
                       [(n, DOUBLE, "W") for n in names])
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, permitted_values)"
                         " VALUES ('Test_0349/Mode', 12, ARRAY['AUTO', 'MANUAL', 'STOPPED']);")
        ids = []
        for leaf, description, definition in (("Rate", "Parts per hour.", DEFINITIONS[0]), ("Share", None, DEFINITIONS[3]),
                                              ("Power", "  ", DEFINITIONS[4])):
            self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, description, derivation)"
                             " VALUES (%s, %s, %s, %s) RETURNING id::text;",
                             (f"Test_0349/{leaf}", DOUBLE, description, Json(definition)))
            ids.append(self.cur.fetchone()[0])
        self.cur.execute(
            "SELECT public.derived_metrics_document(%s::uuid[])::text,"
            "       (SELECT jsonb_agg(pg_temp.document_of_0297(m.name, m.description, m.derivation) ORDER BY m.name COLLATE \"C\")"
            "          FROM public.metric_catalog m WHERE m.id = ANY (%s::uuid[]))::text;", (ids, ids))
        now, before = self.cur.fetchone()
        self.assertEqual(now, before)
        self.assertEqual([m["name"] for m in json.loads(now)], ["Test_0349/Power", "Test_0349/Rate", "Test_0349/Share"])

    def test_a_kind_nothing_names_has_its_own_keys_in_the_document(self):
        ratio = {"kind": "ratio", "numerator": "Test_0349/Good", "denominator": "Test_0349/Made",
                 "over": {"minutes": 60, "skip": None}}
        now, before = self.both("Test_0349/Yield", " Good of made. ", ratio)
        self.assertEqual(json.loads(now), {"name": "Test_0349/Yield", "description": "Good of made.", "kind": "ratio",
                                           "numerator": "Test_0349/Good", "denominator": "Test_0349/Made",
                                           "over": {"minutes": 60}})
        # 0297's named the three kinds' keys, and so wrote nothing of this one but its kind.
        self.assertEqual(json.loads(before), {"name": "Test_0349/Yield", "description": "Good of made.", "kind": "ratio"})

    def test_signed_in_roles_call_it_and_anon_does_not(self):
        self.cur.execute("SELECT has_function_privilege('anon', %s, 'EXECUTE'), has_function_privilege('authenticated', %s, 'EXECUTE'),"
                         "       provolatile FROM pg_proc WHERE oid = %s::regprocedure;", (DOCUMENT_OF, DOCUMENT_OF, DOCUMENT_OF))
        self.assertEqual(self.cur.fetchone(), (False, True, "i"))


class TheValues(Base):
    def setUp(self):
        super().setUp()
        self.cur.execute("SELECT id FROM public.roles WHERE name = 'Shopfloor_Manager';")
        role = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                         " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                         (MANAGER_ID, "49a1@derived-keys.test"))
        self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                         " ON CONFLICT (user_id, role_id) DO NOTHING;", (MANAGER_ID, role))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))

        # The historian's relations as local tables, as the foreign ones are shaped and granted.
        for rollup in ROLLUPS:
            self.cur.execute(f"DROP FOREIGN TABLE timescale.telemetry_{rollup} CASCADE;"
                             f"CREATE TABLE timescale.telemetry_{rollup} ({ROLLUP_COLUMNS});"
                             f"GRANT SELECT ON timescale.telemetry_{rollup} TO authenticated, service_role;")
        self.cur.execute(
            "DROP FOREIGN TABLE timescale.telemetry CASCADE;"
            "CREATE TABLE timescale.telemetry (\"time\" timestamptz NOT NULL, asset_id text NOT NULL,"
            " metric_name text NOT NULL, val_double double precision, val_string text, val_bool boolean);"
            "GRANT SELECT ON timescale.telemetry TO authenticated, service_role;")

        self.group = f"T349{uuid.uuid4().hex[:10]}"
        for leaf, units in (("PART_COUNT", "COUNT"), ("PHASE_A", "KILOWATT"), ("PHASE_B", "KILOWATT")):
            self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, units) VALUES (%s, %s, %s);",
                             (self.name(leaf), DOUBLE, units))
        self.rate, self.power = self.name("PARTS_PER_HOUR"), self.name("POWER")
        for name, definition in ((self.rate, {"kind": "counter_rate", "input": self.name("PART_COUNT")}),
                                 (self.power, {"kind": "sum", "inputs": [{"metric": self.name("PHASE_A"), "sign": 1},
                                                                         {"metric": self.name("PHASE_B"), "sign": -1}]})):
            self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, derivation) VALUES (%s, %s, %s);",
                             (name, DOUBLE, Json(definition)))
        self.cur.execute("INSERT INTO public.devices (id, name) VALUES (%s, 'Test_0349_Lathe') RETURNING sparkplug_id;",
                         (str(uuid.uuid4()),))
        self.lathe = self.cur.fetchone()[0]
        for leaf, values in (("PART_COUNT", [3.0 * i for i in range(10)]), ("PHASE_A", [5.0] * 10), ("PHASE_B", [2.0] * 10)):
            execute_values(self.cur,
                           "INSERT INTO timescale.telemetry (time, asset_id, metric_name, val_double) VALUES %s",
                           [(T0 + timedelta(minutes=i), self.lathe, self.name(leaf), v) for i, v in enumerate(values)])
        for rollup, width in ROLLUPS.items():
            self.cur.execute(
                f"INSERT INTO timescale.telemetry_{rollup}"
                "  (bucket, asset_id, metric_name, sum_double, n_double, min_double, max_double, last_double,"
                "   last_string, last_bool, n_rows)"
                " SELECT date_bin(%s::interval, t.time, 'epoch'), t.asset_id, t.metric_name, sum(t.val_double),"
                "        count(t.val_double), min(t.val_double), max(t.val_double),"
                "        (array_agg(t.val_double ORDER BY t.time DESC))[1], NULL, NULL, count(*)"
                "   FROM timescale.telemetry t GROUP BY 1, 2, 3;", (width,))

    def name(self, leaf):
        return f"{self.group}/{leaf}"

    def export(self, metrics):
        """The document, as a Shopfloor Manager exports ten minutes of the lathe at one minute."""
        self.cur.execute("SAVEPOINT export_call;")
        try:
            self.cur.execute("SELECT set_config('role', 'authenticated', true);")
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                             (json.dumps({"sub": MANAGER_ID, "role": "authenticated", "aal": "aal1",
                                          "email": "49a1@derived-keys.test"}),))
            self.cur.execute("SELECT public.export_telemetry(%s, %s, %s, %s, '1m');",
                             (T0, T0 + timedelta(minutes=10), [self.lathe], metrics))
            doc = self.cur.fetchone()[0]
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT export_call;")
            raise
        finally:
            self.cur.execute("RESET ROLE;")
            self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT export_call;")
        return doc

    def counts(self, doc):
        out = {}
        for row in doc["rows"]:
            out[row[2]] = out.get(row[2], 0) + 1
        return out

    def test_a_derived_metric_is_read_on_the_devices_that_have_the_inputs_derivation_input_names_names(self):
        doc = self.export([self.rate, self.power])
        self.assertEqual(self.counts(doc), {self.rate: 9, self.power: 10})
        self.assertEqual({r[3] for r in doc["rows"] if r[2] == self.power}, {3.0})

        # derivation_input_names() names one more input of a rate, which no device reports: the export
        # asks it, so the lathe no longer has every input of the rate, and the rate has no row.
        self.cur.execute("SAVEPOINT inputs;")
        self.cur.execute(
            "CREATE OR REPLACE FUNCTION public.derivation_input_names(p_derivation jsonb) RETURNS text[]"
            " LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$"
            "  SELECT CASE WHEN p_derivation ->> 'kind' = 'sum' THEN"
            "    ARRAY(SELECT e.i ->> 'metric' FROM jsonb_array_elements(p_derivation -> 'inputs') WITH ORDINALITY AS e(i, ord) ORDER BY e.ord)"
            "  ELSE ARRAY[p_derivation ->> 'input', 'Test_0349/NOTHING_REPORTS_THIS'] END; $$;")
        narrowed = self.export([self.rate, self.power])
        self.assertEqual(self.counts(narrowed), {self.power: 10})
        self.assertEqual([d["metric"] for d in narrowed["derived"]], sorted([self.rate, self.power]))
        self.cur.execute("ROLLBACK TO SAVEPOINT inputs;")

        self.assertEqual(self.counts(self.export([self.rate, self.power])), {self.rate: 9, self.power: 10})

    def test_a_replay_leaves_one_form_of_each_answering_the_same(self):
        before = self.export([self.rate, self.power])
        with open(MIGRATION, encoding="utf-8") as sql:
            self.cur.execute(sql.read())
        self.cur.execute("SELECT p.proname, count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace"
                         " WHERE n.nspname = 'public' AND p.proname IN ('export_telemetry', 'derived_metric_document_of')"
                         " GROUP BY 1 ORDER BY 1;")
        self.assertEqual(self.cur.fetchall(), [("derived_metric_document_of", 1), ("export_telemetry", 1)])
        after = self.export([self.rate, self.power])
        self.assertEqual({k: v for k, v in after.items() if k != "audit_id"}, {k: v for k, v in before.items() if k != "audit_id"})


if __name__ == "__main__":
    unittest.main()
