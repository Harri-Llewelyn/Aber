# suite:
#   lanes: db
#   why: 0376 -- a blueprint is one rule with inputs, used for many machines. Its save-time checks
#     (every !input declared, every input used, each selector fitting its field, no device named, the
#     rest through the automations' own parse), an automation made from it expanding to what a
#     hand-written one stores, a refusal placed on the input it comes from, a change that expands
#     every use again or none under one causation id, the refusals (a required input left out, a
#     delete while in use), Detach, and 0377's lane and classes for its three acts.

"""
A blueprint makes one rule for many machines (0376, 0377).

    python supabase/migrations/test_a_blueprint_makes_one_rule_for_many_machines.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
Every test rolls back.

What is held here:

  * The table. Every role reads blueprints and none writes them but through the functions, and the
    types say which of their keys an input may fill (automation_types.selectors).
  * Saving one. A file of one blueprint is new, then unchanged; each check refuses with a path in the
    file: an `!input` with no declaration, a declared input never used, an input in a field its
    selector does not fit, a device named, an input that is part of a value, a selector outside the
    closed list, a device input with a default, and what the automations' parse says of the rest. An
    Operator may not save one.
  * Using one. An automation made from a blueprint stores what the same automation written by hand
    stores; the document renders it as `use_blueprint`, with its rows under `expanded`, and applies
    back unchanged. A default fills an input left out. A required input left out, an input the
    blueprint does not declare, a blueprint that is not there, a value its selector refuses and rows
    beside `use_blueprint` are refused on the use; what the parse says of an input's value is placed
    on the input. Rows written whole drop the link.
  * Changing one. Every automation made from it is expanded again in the same transaction, the Audit
    Trail rows under one causation id; the preview lists them and writes nothing; a change that
    leaves one without a value it needs is refused, naming it, and changes none of them.
  * Deleting one is refused while it is used, naming the automations; Detach keeps an automation's
    rows and drops its link, and then the delete goes through.
  * The Audit Trail files the three acts in the asset lane, classed created, configuration and
    lifecycle.
"""
import json
import os
import unittest

import psycopg2
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

ADMIN_ID = "a0d17376-0000-4000-8000-0000000376a1"
MANAGER_ID = "a0d17376-0000-4000-8000-0000000376a2"
OPERATOR_ID = "a0d17376-0000-4000-8000-0000000376a3"
AUDITOR_ID = "a0d17376-0000-4000-8000-0000000376a4"
PEOPLE = ((ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"), (OPERATOR_ID, "Operator"),
          (AUDITOR_ID, "Auditor"))
SWITCH = "security.require_mfa_for_managers"

# Differing in the first block: a device's sparkplug_id is its uuid's first 21 hex characters.
LATHE_1 = "a3d17376-1000-4000-8000-000000000001"
LATHE_2 = "b3d17376-1000-4000-8000-000000000002"
LATHE_3 = "c3d17376-1000-4000-8000-000000000003"
TEMP = "Test_0376/BearingTemp"
STATE = "Test_0376/Running"


def blueprint(**over):
    """bearing-hot: a threshold on one machine's bearing temperature, and an alert."""
    b = {
        "blueprint": {
            "id": "bearing-hot", "name": "Bearing hot",
            "description": "Warns when a bearing runs hot for a while.",
            "input": {
                "machine": {"name": "Machine", "selector": {"device": {}}},
                "metric": {"name": "Temperature", "selector": {"metric": {"type": "number", "unit": "°C"}}},
                "limit": {"name": "Limit", "default": 80, "selector": {"number": {"min": 0, "max": 200}}},
                "hold": {"name": "For", "default": "5m", "selector": {"duration": None}},
                "level": {"name": "Severity", "default": "warning", "selector": {"severity": None}},
            },
        },
        "triggers": [{"trigger": "threshold", "device": {"!input": "machine"}, "metric": {"!input": "metric"},
                      "above": {"!input": "limit"}, "for": {"!input": "hold"}}],
        "actions": [{"action": "alert", "severity": {"!input": "level"}}],
    }
    b.update(over)
    return b


def use(key, machine, **inputs):
    given = {"machine": machine, "metric": TEMP}
    given.update(inputs)
    return {"id": key, "alias": key.replace("-", " ").capitalize(),
            "use_blueprint": {"blueprint": "bearing-hot", "input": {k: v for k, v in given.items() if v is not None}}}


def by_hand(key, machine, limit=80, hold="5m", level="warning"):
    return {"id": key, "alias": key.replace("-", " ").capitalize(), "enabled": True,
            "triggers": [{"trigger": "threshold", "device": machine, "metric": TEMP, "above": limit, "for": hold}],
            "actions": [{"action": "alert", "severity": level}]}


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class BlueprintBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.automation_blueprints') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0376 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@blueprints.test"))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        for device, name in ((LATHE_1, "Test_0376_Lathe_1"), (LATHE_2, "Test_0376_Lathe_2"), (LATHE_3, "Test_0376_Lathe_3")):
            self.cur.execute("INSERT INTO public.devices (id, name) VALUES (%s, %s);", (device, name))
        self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, units) VALUES (%s, 10, '°C'), (%s, 11, NULL);",
                         (TEMP, STATE))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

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

    def save(self, doc, dry_run=False, user=MANAGER_ID):
        return self.as_person(user, "SELECT public.apply_automation_blueprint(%s::jsonb, %s);", (Json(doc), dry_run))[0][0][0]

    def apply(self, documents, dry_run=False, user=MANAGER_ID):
        return self.as_person(user, "SELECT public.apply_automations(%s::jsonb, %s);", (Json(documents), dry_run))[0][0]

    def document(self, keys=None):
        return self.as_person(MANAGER_ID, "SELECT public.automations_document(%s);", (keys,))[0][0]

    def stored(self, key):
        """The automation's rows, without its key and alias, as the evaluator reads them."""
        self.cur.execute("SELECT public.automation_stored_document(id) - 'id' - 'alias' FROM public.automations WHERE key = %s;", (key,))
        return self.cur.fetchone()[0]

    def link(self, key):
        self.cur.execute("SELECT b.key, a.blueprint_inputs FROM public.automations a"
                         " LEFT JOIN public.automation_blueprints b ON b.id = a.blueprint_id WHERE a.key = %s;", (key,))
        return self.cur.fetchone()

    def refusal(self, result):
        self.assertEqual(result["status"], "refused", result)
        return {r["path"]: r["message"] for r in result["reasons"]}

    def audit(self, *actions):
        self.cur.execute("SELECT action, entity_type, audit_domain, causation_id,"
                         " public.audit_event_class(action, entity_type, audit_domain, old_data, new_data)"
                         " FROM public.audit_trail WHERE action = ANY (%s) ORDER BY id;", (list(actions),))
        return self.cur.fetchall()


class TheTable(BlueprintBase):
    def test_every_role_reads_it_and_none_writes_it_directly(self):
        self.save(blueprint())
        for user_id, role in PEOPLE:
            with self.subTest(role=role):
                rows = self.as_person(user_id, "SELECT key, name FROM public.automation_blueprints WHERE key = 'bearing-hot';")
                self.assertEqual(rows, [("bearing-hot", "Bearing hot")])
                with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                    self.as_person(user_id, "UPDATE public.automation_blueprints SET name = 'x';")
                with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                    self.as_person(user_id, "INSERT INTO public.automation_blueprints (key, name) VALUES ('x', 'x');")

    def test_each_type_says_which_keys_an_input_may_fill(self):
        self.cur.execute("SELECT name, selectors FROM public.automation_types WHERE name IN ('threshold', 'alert') ORDER BY name;")
        self.assertEqual(self.cur.fetchall(), [
            ("alert", {"severity": "severity"}),
            ("threshold", {"metric": "metric", "above": "number", "below": "number"}),
        ])

    def test_a_selector_for_a_key_the_type_does_not_take_is_refused(self):
        with self.assertRaisesRegex(psycopg2.Error, "not one of threshold.s own keys"):
            self.cur.execute("SELECT public.describe_automation_type_selectors('threshold', '{\"device\": \"device\"}');")


class SavingABlueprint(BlueprintBase):
    def test_it_is_new_then_unchanged_and_files_its_act(self):
        first = self.save(blueprint())
        self.assertEqual((first["status"], first["key"], first["reasons"]), ("new", "bearing-hot", []))
        self.assertEqual(self.save(blueprint())["status"], "unchanged")
        self.cur.execute("SELECT inputs FROM public.automation_blueprints WHERE key = 'bearing-hot';")
        inputs = self.cur.fetchone()[0]
        # In the order the body first uses them, each selector written out.
        self.assertEqual([i["input"] for i in inputs], ["machine", "metric", "limit", "hold", "level"])
        self.assertEqual(inputs[0]["selector"], {"device": {"multiple": False}})
        self.assertEqual(self.audit("AUTOMATION_BLUEPRINT_CREATED")[0][:3],
                         ("AUTOMATION_BLUEPRINT_CREATED", "automation_blueprints", "asset"))

    def test_a_preview_writes_nothing(self):
        self.assertEqual(self.save(blueprint(), dry_run=True)["status"], "new")
        self.cur.execute("SELECT count(*) FROM public.automation_blueprints WHERE key = 'bearing-hot';")
        self.assertEqual(self.cur.fetchone()[0], 0)

    def test_an_input_that_is_not_declared_is_refused(self):
        doc = blueprint()
        doc["triggers"][0]["below"] = {"!input": "floor"}
        reasons = self.refusal(self.save(doc))
        self.assertIn("names no input", reasons["$.triggers[0].below"])

    def test_a_declared_input_that_is_never_used_is_refused(self):
        doc = blueprint()
        doc["blueprint"]["input"]["spare"] = {"selector": {"number": None}}
        reasons = self.refusal(self.save(doc))
        self.assertIn("never used", reasons["$.blueprint.input.spare"])

    def test_an_input_in_a_field_its_selector_does_not_fit_is_refused(self):
        cases = (
            ("metric", {"number": None}, "$.triggers[0].metric", "takes a metric input"),
            ("limit", {"metric": None}, "$.triggers[0].above", "takes a number input"),
            ("hold", {"number": None}, "$.triggers[0].for", "takes a duration input"),
            ("machine", {"severity": None}, "$.triggers[0].device", "takes a device input"),
            ("level", {"duration": None}, "$.actions[0].severity", "takes a severity input"),
        )
        for name, selector, path, words in cases:
            with self.subTest(input=name):
                doc = blueprint()
                doc["blueprint"]["input"][name] = {"selector": selector}
                reasons = self.refusal(self.save(doc))
                self.assertIn(words, reasons[path])

    def test_a_blueprint_never_names_a_device(self):
        doc = blueprint()
        doc["triggers"][0]["device"] = LATHE_1
        doc["blueprint"]["input"].pop("machine")
        reasons = self.refusal(self.save(doc))
        self.assertIn("never names a device", reasons["$.triggers[0].device"])
        doc = blueprint()
        doc["blueprint"]["input"]["machine"]["default"] = LATHE_1
        self.assertIn("no default", self.refusal(self.save(doc))["$.blueprint.input.machine.default"])

    def test_an_input_fills_a_whole_value(self):
        doc = blueprint()
        doc["triggers"][0]["device"] = [{"!input": "machine"}, LATHE_2]
        reasons = self.refusal(self.save(doc))
        self.assertIn("whole value", reasons["$.triggers[0].device"])

    def test_a_type_is_the_blueprints_own(self):
        doc = blueprint()
        doc["actions"][0]["action"] = {"!input": "level"}
        reasons = self.refusal(self.save(doc))
        self.assertIn("blueprint's own", reasons["$.actions[0].action"])

    def test_a_selector_outside_the_closed_list_is_refused(self):
        doc = blueprint()
        doc["blueprint"]["input"]["machine"]["selector"] = {"area": {}}
        reasons = self.refusal(self.save(doc))
        self.assertTrue(any(p.startswith("$.blueprint.input.machine.selector") for p in reasons), reasons)

    def test_the_rest_is_the_automations_own_parse(self):
        doc = blueprint()
        doc["triggers"][0].pop("above")
        doc["blueprint"]["input"].pop("limit")
        reasons = self.refusal(self.save(doc))
        self.assertTrue(any(p.startswith("$.triggers[0]") for p in reasons), reasons)
        self.assertFalse(any(p.startswith("$[") for p in reasons), reasons)

    def test_a_default_its_selector_refuses_is_refused(self):
        doc = blueprint()
        doc["blueprint"]["input"]["limit"]["default"] = 500
        self.assertIn("at most 200", self.refusal(self.save(doc))["$.blueprint.input.limit.default"])

    def test_an_operator_may_not_save_one(self):
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.save(blueprint(), user=OPERATOR_ID)


class UsingABlueprint(BlueprintBase):
    def setUp(self):
        super().setUp()
        self.save(blueprint())

    def test_an_automation_made_from_it_stores_what_one_written_by_hand_stores(self):
        result = self.apply([use("lathe-1-bearing", LATHE_1, limit=90, level="critical"),
                             by_hand("lathe-1-by-hand", LATHE_1, limit=90, level="critical")])
        self.assertEqual([r["status"] for r in result], ["new", "new"], result)
        self.assertEqual(self.stored("lathe-1-bearing"), self.stored("lathe-1-by-hand"))
        self.assertEqual(self.link("lathe-1-bearing"),
                         ("bearing-hot", {"machine": LATHE_1, "metric": TEMP, "limit": 90, "level": "critical"}))
        self.assertEqual(self.link("lathe-1-by-hand"), (None, None))

    def test_a_default_fills_an_input_left_out(self):
        self.apply([use("lathe-1-bearing", LATHE_1)])
        self.assertEqual(self.stored("lathe-1-bearing")["triggers"],
                         [{"trigger": "threshold", "device": LATHE_1, "metric": TEMP, "above": 80, "for": "5m"}])

    def test_the_document_renders_the_use_and_applies_back_unchanged(self):
        self.apply([use("lathe-1-bearing", LATHE_1), use("lathe-2-bearing", LATHE_2, limit=95)])
        doc = self.document(["lathe-1-bearing", "lathe-2-bearing"])
        first = doc["automations"][0]
        self.assertNotIn("triggers", first)
        self.assertEqual(first["use_blueprint"], {"blueprint": "bearing-hot", "input": {"machine": LATHE_1, "metric": TEMP}})
        self.assertEqual(doc["expanded"]["lathe-2-bearing"]["triggers"][0]["above"], 95)
        self.assertIn(LATHE_2, doc["devices"])
        self.assertEqual([r["status"] for r in self.apply(doc["automations"], dry_run=True)], ["unchanged", "unchanged"])

    def test_what_is_wrong_with_the_use_is_refused_on_it(self):
        cases = (
            (use("x", LATHE_1, metric=None), "$[0].use_blueprint.input.metric", "needs a value"),
            (use("x", LATHE_1, spare=1), "$[0].use_blueprint.input.spare", "not an input of bearing-hot"),
            (use("x", LATHE_1, limit="hot"), "$[0].use_blueprint.input.limit", "is a number"),
            (use("x", LATHE_1, limit=500), "$[0].use_blueprint.input.limit", "at most 200"),
            (use("x", LATHE_1, hold="5 minutes"), "$[0].use_blueprint.input.hold", "length of time"),
            (use("x", [LATHE_1, LATHE_2]), "$[0].use_blueprint.input.machine", "one device id"),
            (use("x", LATHE_1, metric=STATE), "$[0].use_blueprint.input.metric", "not a number"),
            ({**use("x", LATHE_1), "use_blueprint": {"blueprint": "nothing-here"}}, "$[0].use_blueprint.blueprint",
             "No blueprint has the id nothing-here"),
            ({**use("x", LATHE_1), "actions": []}, "$[0].actions", "takes its actions from it"),
        )
        for doc, path, words in cases:
            with self.subTest(path=path, words=words):
                reasons = self.refusal(self.apply([doc], dry_run=True)[0])
                self.assertIn(path, reasons)
                self.assertIn(words, reasons[path])
                # What the parse says of the rows the use did not make is left out.
                self.assertFalse(any(p.startswith("$[0].triggers") for p in reasons), reasons)

    def test_what_the_parse_says_of_an_inputs_value_is_placed_on_the_input(self):
        unknown = "d3d17376-1000-4000-8000-0000000000ff"
        reasons = self.refusal(self.apply([use("x", unknown)], dry_run=True)[0])
        self.assertEqual(list(reasons), ["$[0].use_blueprint.input.machine"], reasons)

    def test_rows_written_whole_drop_the_link(self):
        self.apply([use("lathe-1-bearing", LATHE_1)])
        result = self.apply([by_hand("lathe-1-bearing", LATHE_1)])[0]
        self.assertEqual(result["status"], "changed")
        self.assertIn("use_blueprint", result["changes"])
        self.assertEqual(self.link("lathe-1-bearing"), (None, None))

    def test_the_expansion_is_what_the_dialog_tries_against_history(self):
        expanded = self.as_person(MANAGER_ID, "SELECT public.expand_automation_blueprints(%s::jsonb);",
                                  (Json([use("lathe-1-bearing", LATHE_1)]),))[0][0]
        self.assertEqual(expanded["document"][0]["triggers"][0]["device"], LATHE_1)
        self.assertIn({"from": "$[0].triggers[0].device", "to": "$[0].use_blueprint.input.machine",
                       "blueprint": "$.blueprint.input.machine"}, expanded["uses"][0]["paths"])
        self.assertEqual(self.apply(expanded["document"], dry_run=True)[0]["status"], "new")
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.as_person(OPERATOR_ID, "SELECT public.expand_automation_blueprints('[]'::jsonb);")


class ChangingABlueprint(BlueprintBase):
    def setUp(self):
        super().setUp()
        self.save(blueprint())
        self.apply([use("lathe-1-bearing", LATHE_1), use("lathe-2-bearing", LATHE_2, limit=95)])

    def changed(self):
        doc = blueprint()
        doc["blueprint"]["input"]["level"]["default"] = "critical"
        return doc

    def test_a_change_expands_every_use_again_under_one_causation_id(self):
        result = self.save(self.changed())
        self.assertEqual(result["status"], "changed")
        self.assertEqual([(u["key"], u["status"], u["changes"]) for u in result["uses"]],
                         [("lathe-1-bearing", "changed", ["actions"]), ("lathe-2-bearing", "changed", ["actions"])])
        for key in ("lathe-1-bearing", "lathe-2-bearing"):
            self.assertEqual(self.stored(key)["actions"], [{"action": "alert", "severity": "critical"}])
        self.assertEqual(self.stored("lathe-2-bearing")["triggers"][0]["above"], 95)
        rows = self.audit("AUTOMATION_BLUEPRINT_CHANGED", "AUTOMATION_CHANGED")
        self.assertEqual(sorted(r[0] for r in rows), ["AUTOMATION_BLUEPRINT_CHANGED", "AUTOMATION_CHANGED", "AUTOMATION_CHANGED"])
        self.assertEqual(len({r[3] for r in rows}), 1)

    def test_the_preview_lists_them_and_writes_nothing(self):
        result = self.save(self.changed(), dry_run=True)
        self.assertEqual((result["status"], len(result["uses"])), ("changed", 2))
        self.assertEqual(self.stored("lathe-1-bearing")["actions"], [{"action": "alert", "severity": "warning"}])
        self.cur.execute("SELECT inputs -> 4 ->> 'default' FROM public.automation_blueprints WHERE key = 'bearing-hot';")
        self.assertEqual(self.cur.fetchone()[0], "warning")
        self.assertEqual(self.audit("AUTOMATION_BLUEPRINT_CHANGED", "AUTOMATION_CHANGED"), [])

    def test_a_change_that_leaves_a_use_without_a_value_it_needs_is_refused_naming_it(self):
        doc = blueprint()
        doc["blueprint"]["input"]["limit"].pop("default")
        result = self.save(doc)
        reasons = self.refusal(result)
        # lathe-2 gives a limit and is not named; lathe-1 took the default and is.
        self.assertEqual(list(reasons), ["$.blueprint.input.limit"])
        self.assertIn("Lathe 1 bearing (lathe-1-bearing)", reasons["$.blueprint.input.limit"])
        self.assertEqual([u["status"] for u in result["uses"]], ["refused", "unchanged"])
        # All or none: the blueprint and both automations are as they were.
        self.cur.execute("SELECT inputs -> 2 -> 'default' FROM public.automation_blueprints WHERE key = 'bearing-hot';")
        self.assertEqual(self.cur.fetchone()[0], 80)
        self.assertEqual(self.audit("AUTOMATION_BLUEPRINT_CHANGED", "AUTOMATION_CHANGED"), [])

    def test_an_input_the_blueprint_no_longer_declares_is_dropped(self):
        doc = blueprint()
        doc["blueprint"]["input"].pop("limit")
        doc["triggers"][0]["above"] = 85
        result = self.save(doc)
        self.assertEqual(result["status"], "changed", result)
        self.assertEqual(self.stored("lathe-2-bearing")["triggers"][0]["above"], 85)
        self.assertNotIn("limit", self.link("lathe-2-bearing")[1])


class DeletingAndDetaching(BlueprintBase):
    def setUp(self):
        super().setUp()
        self.save(blueprint())
        self.apply([use("lathe-1-bearing", LATHE_1), use("lathe-3-bearing", LATHE_3)])

    def test_a_blueprint_in_use_is_not_deleted_and_the_refusal_names_its_automations(self):
        with self.assertRaises(psycopg2.errors.ForeignKeyViolation) as caught:
            self.as_person(MANAGER_ID, "SELECT public.delete_automation_blueprint('bearing-hot');")
        self.assertIn("2 automations are made from bearing-hot: Lathe 1 bearing (lathe-1-bearing) and"
                      " Lathe 3 bearing (lathe-3-bearing)", str(caught.exception))

    def test_detach_keeps_the_rows_and_drops_the_link(self):
        rows = self.stored("lathe-1-bearing")
        self.as_person(MANAGER_ID, "SELECT public.detach_automation_blueprint('lathe-1-bearing');")
        self.assertEqual(self.stored("lathe-1-bearing"), rows)
        self.assertEqual(self.link("lathe-1-bearing"), (None, None))
        self.assertIn("triggers", self.document(["lathe-1-bearing"])["automations"][0])
        self.assertEqual(self.audit("AUTOMATION_CHANGED")[-1][:3], ("AUTOMATION_CHANGED", "automations", "asset"))
        with self.assertRaises(psycopg2.errors.CheckViolation):
            self.as_person(MANAGER_ID, "SELECT public.detach_automation_blueprint('lathe-1-bearing');")

    def test_once_none_uses_it_the_delete_goes_through(self):
        for key in ("lathe-1-bearing", "lathe-3-bearing"):
            self.as_person(MANAGER_ID, "SELECT public.detach_automation_blueprint(%s);", (key,))
        self.as_person(MANAGER_ID, "SELECT public.delete_automation_blueprint('bearing-hot');")
        self.cur.execute("SELECT count(*) FROM public.automation_blueprints;")
        self.assertEqual(self.cur.fetchone()[0], 0)
        with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
            self.as_person(OPERATOR_ID, "SELECT public.delete_automation_blueprint('bearing-hot');")


class TheAuditTrail(BlueprintBase):
    def test_a_blueprints_three_acts_are_in_the_asset_lane_and_classed(self):
        self.save(blueprint())
        doc = blueprint()
        doc["blueprint"]["name"] = "Bearing runs hot"
        self.save(doc)
        self.as_person(MANAGER_ID, "SELECT public.delete_automation_blueprint('bearing-hot');")
        rows = self.audit("AUTOMATION_BLUEPRINT_CREATED", "AUTOMATION_BLUEPRINT_CHANGED", "AUTOMATION_BLUEPRINT_DELETED")
        self.assertEqual([(r[0], r[2], r[4]) for r in rows], [
            ("AUTOMATION_BLUEPRINT_CREATED", "asset", "created"),
            ("AUTOMATION_BLUEPRINT_CHANGED", "asset", "configuration"),
            ("AUTOMATION_BLUEPRINT_DELETED", "asset", "lifecycle"),
        ])


if __name__ == "__main__":
    unittest.main(verbosity=2)
