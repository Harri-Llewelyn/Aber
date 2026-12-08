# suite:
#   lanes: db
#   why: 0353 -- site_templates and site_template_elements (every signed-in role reads, nobody writes but the two
#     functions, anon nothing), who may add and remove a template and behind which second factor, the re-check of
#     every element, the refusals of a seeded id and a held one, template_elements and the copy a seeded id sets
#     aside, a schema built from a site's template by the rule a seeded one follows, a removal refused for the
#     versions built from it, the Audit Trail rows in the asset lane with their classes, and a replay that changes
#     nothing.

"""
A site adds its own submodel templates (0353).

    python supabase/migrations/test_a_site_adds_its_own_submodel_templates.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here:

  * Access: every signed-in role reads both tables and the view, anon none; no role writes either table or calls
    the two functions but an Administrator, and with the second factor required, one whose session gave its code.
  * add_site_template(): it checks every element again (its keys, path, model type, ordinal, ids and its parent
    before it), names a rule of the table an element breaks, refuses an id the seed holds or a release the site
    holds, and files one SITE_TEMPLATE_ADDED row in the asset lane, classed created.
  * template_elements: a site's template beside the seeded ones, marked, and set aside where the seed holds its id.
  * A schema: test-harness/fixtures/schema-template-elements.json's template, added by the site, fills and
    requires what the fixture says, a version built from it is saved, and a document of device schemas names it.
  * remove_site_template(): refused for a template a version is built from, naming the versions; its elements go
    with it, and one SITE_TEMPLATE_REMOVED row is filed, classed lifecycle.
  * A replay of the file changes no object and loses no row.

EVERY TEST ROLLS BACK.
"""
import hashlib
import json
import os
import unittest
from pathlib import Path

import psycopg2
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

REPO = Path(__file__).resolve().parents[2]
MIGRATION = Path(__file__).resolve().parent / "0353_a_site_adds_its_own_submodel_templates.sql"
FIXTURE = json.loads((REPO / "test-harness" / "fixtures" / "schema-template-elements.json").read_text(encoding="utf-8"))
TEMPLATE_ID = FIXTURE["template"]["template_id"]

NAMEPLATE = "https://admin-shell.io/idta/nameplate/3/0/Nameplate"

ADMIN_ID = "a0d17353-0000-4000-8000-0000000353a1"
MANAGER_ID = "a0d17353-0000-4000-8000-0000000353a2"
OPERATOR_ID = "a0d17353-0000-4000-8000-0000000353a3"
AUDITOR_ID = "a0d17353-0000-4000-8000-0000000353a4"
PEOPLE = ((ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"), (OPERATOR_ID, "Operator"),
          (AUDITOR_ID, "Auditor"))
SWITCH = "security.require_mfa_for_managers"
COLUMNS = ("path", "parent_path", "ordinal", "id_short", "model_type", "value_type", "semantic_id", "semantic_id_type",
           "supplemental_semantic_ids", "cardinality", "definition", "example_value")


def sha(n):
    return hashlib.sha256(f"0353-{n}".encode()).hexdigest()


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def described(template_id=TEMPLATE_ID, n=1, **over):
    row = {"template_id": template_id, "name": "Fixture Template", "number": "FIXTURE 0342", "version": "1.0.0",
           "source_format": "aas-json", "sha256": sha(n)}
    row.update(over)
    return {k: v for k, v in row.items() if v is not None}


def elements():
    """The fixture's elements as the dashboard hands them over: each column of a row, in the template's order."""
    rows = []
    for e in FIXTURE["elements"]:
        row = {c: e.get(c) for c in COLUMNS}
        row["semantic_id_type"] = "IRI" if e["semantic_id"] else None
        row["supplemental_semantic_ids"] = []
        rows.append(row)
    return rows


def definition(*names):
    return {"type": "object", "properties": {n: {"type": "string"} for n in names}}


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.site_templates') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0353 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;", (user_id, self.email(user_id)))
            self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                             " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        self.cur.execute("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = %s;", (SWITCH,))
        for m in FIXTURE["catalog"]:
            self.cur.execute("INSERT INTO public.metric_catalog (name, datatype, semantic_id, semantic_id_type)"
                             " VALUES (%s, 12, %s, %s) RETURNING id;",
                             (m["name"], m["semantic_id"], "IRI" if m["semantic_id"] else None))
            (metric_id,) = self.cur.fetchone()
            for further in m["further"]:
                self.cur.execute("INSERT INTO public.metric_semantic_ids (metric_id, semantic_id, semantic_id_type)"
                                 " VALUES (%s, %s, 'IRI');", (metric_id, further))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    @staticmethod
    def email(user_id):
        return f"{user_id[-4:]}@site-templates.test"

    def as_person(self, user_id, sql, args=(), aal="aal1"):
        """Run `sql` as PostgREST would for a person's token. A refusal rolls back to the savepoint, so the test can
        go on, and is raised."""
        self.cur.execute("SAVEPOINT site_template_call;")
        try:
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(
                {"sub": user_id, "role": "authenticated", "aal": aal, "email": self.email(user_id)}),))
            self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else self.cur.rowcount
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT site_template_call;")
            raise
        finally:
            self.cur.execute("RESET ROLE;")
            self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT site_template_call;")
        return rows

    def add(self, template=None, rows=None, user_id=ADMIN_ID, aal="aal1"):
        template = described() if template is None else template
        rows = elements() if rows is None else rows
        return self.as_person(user_id, "SELECT public.add_site_template(%s::jsonb, %s::jsonb);",
                              (json.dumps(template), json.dumps(rows)), aal)[0][0]

    def remove(self, site_id, user_id=ADMIN_ID, aal="aal1"):
        return self.as_person(user_id, "SELECT public.remove_site_template(%s::uuid);", (site_id,), aal)[0][0]

    def refused(self, sqlstate, call, *args, **kwargs):
        with self.assertRaises(psycopg2.Error) as caught:
            call(*args, **kwargs)
        self.assertEqual(caught.exception.pgcode, sqlstate, caught.exception.pgerror)
        return caught.exception.diag.message_primary

    def trail(self, site_id):
        self.cur.execute(
            "SELECT action, changed_by::text, audit_domain,"
            "       public.audit_event_class(action, entity_type, audit_domain, old_data, new_data), new_data, old_data"
            "  FROM public.audit_trail WHERE entity_type = 'site_templates' AND entity_id = %s ORDER BY id;", (site_id,))
        return self.cur.fetchall()

    def build(self, name, metrics, template=TEMPLATE_ID):
        """A first version built from a template, as the dashboard's builder writes it."""
        return self.as_person(
            ADMIN_ID,
            "INSERT INTO public.schemas (schema_name, schema_definition, semantic_id, semantic_id_type, template_id)"
            " VALUES (%s, %s, %s, 'IRI', %s) RETURNING id::text;",
            (name, Json(definition(*metrics)), template, template))[0][0]


class Access(Base):
    def test_every_signed_in_role_reads_and_anon_reads_nothing(self):
        for relation in ("site_templates", "site_template_elements", "template_elements"):
            with self.subTest(relation=relation):
                self.cur.execute("SELECT has_table_privilege('anon', %s, 'SELECT'),"
                                 "       has_table_privilege('authenticated', %s, 'SELECT');",
                                 (f"public.{relation}", f"public.{relation}"))
                self.assertEqual(self.cur.fetchone(), (False, True))
        site_id = self.add()["id"]
        for user_id, _ in PEOPLE:
            with self.subTest(user=user_id):
                rows = self.as_person(user_id, "SELECT count(*) FROM public.template_elements WHERE site_template_id = %s;",
                                      (site_id,))
                self.assertEqual(rows, [(len(FIXTURE["elements"]),)])

    def test_no_role_writes_either_table(self):
        site_id = self.add()["id"]
        for sql, args in (("INSERT INTO public.site_templates (template_id, name, version, source_format, sha256)"
                           " VALUES ('https://example.test/0353/x', 'x', '1', 'aas-json', %s);", (sha(9),)),
                          ("UPDATE public.site_templates SET name = 'edited' WHERE id = %s;", (site_id,)),
                          ("DELETE FROM public.site_template_elements WHERE template_id = %s;", (TEMPLATE_ID,))):
            with self.subTest(sql=sql[:30]):
                self.refused("42501", self.as_person, ADMIN_ID, sql, args)

    def test_only_an_administrator_adds_or_removes_one(self):
        for user_id in (MANAGER_ID, OPERATOR_ID, AUDITOR_ID):
            with self.subTest(user=user_id):
                self.assertEqual(self.refused("42501", self.add, user_id=user_id),
                                 "Only an Administrator may add a template.")
        site_id = self.add()["id"]
        for user_id in (MANAGER_ID, OPERATOR_ID, AUDITOR_ID):
            with self.subTest(user=user_id):
                self.assertEqual(self.refused("42501", self.remove, site_id, user_id=user_id),
                                 "Only an Administrator may remove a template.")

    def test_with_the_second_factor_required_the_session_must_have_given_its_code(self):
        self.cur.execute("UPDATE public.system_settings SET value = 'true'::jsonb WHERE key = %s;", (SWITCH,))
        self.refused("42501", self.add)
        site_id = self.add(aal="aal2")["id"]
        self.refused("42501", self.remove, site_id)
        self.assertEqual(self.remove(site_id, aal="aal2")["elements"], len(FIXTURE["elements"]))


class Adding(Base):
    def test_a_template_and_its_elements_are_stored_as_handed_over_and_filed_once(self):
        answer = self.add()
        self.assertEqual((answer["template_id"], answer["elements"]), (TEMPLATE_ID, len(FIXTURE["elements"])))
        self.cur.execute("SELECT template_id, name, number, version, source_format, sha256, added_by::text"
                         "  FROM public.site_templates WHERE id = %s;", (answer["id"],))
        self.assertEqual(self.cur.fetchone(), (TEMPLATE_ID, "Fixture Template", "FIXTURE 0342", "1.0.0", "aas-json",
                                               sha(1), ADMIN_ID))
        self.cur.execute(f"SELECT {', '.join(COLUMNS)} FROM public.site_template_elements WHERE template_id = %s"
                         " ORDER BY ordinal;", (TEMPLATE_ID,))
        self.assertEqual([dict(zip(COLUMNS, r)) for r in self.cur.fetchall()], elements())
        [(action, who, lane, klass, new, old)] = self.trail(answer["id"])
        self.assertEqual((action, who, lane, klass, old), ("SITE_TEMPLATE_ADDED", ADMIN_ID, "asset", "created", None))
        self.assertEqual(new, {"name": "Fixture Template", "number": "FIXTURE 0342", "version": "1.0.0",
                               "template_id": TEMPLATE_ID, "source_format": "aas-json", "sha256": sha(1),
                               "elements": len(FIXTURE["elements"]), "added_by_email": self.email(ADMIN_ID)})

    def test_an_id_the_seed_holds_is_refused_with_the_release_that_holds_it(self):
        said = self.refused("23505", self.add, described(NAMEPLATE))
        self.assertEqual(said, "Aber already holds this template, as Digital Nameplate 3.0.3. The Templates tab lists it.")

    def test_a_release_the_site_holds_is_refused(self):
        # A later release of a template the site holds is added since 0371
        # (test_a_sites_own_template_takes_a_later_release.py).
        site_id = self.add()["id"]
        said = self.refused("23505", self.add, described(n=2))
        self.assertTrue(said.startswith("This site holds this release of the template already, as Fixture Template 1.0.0 (added on "), said)
        self.assertTrue(said.endswith("A later release has another version."), said)
        self.remove(site_id)
        self.assertEqual(self.add(described(n=2, version="1.0.1"))["elements"], len(FIXTURE["elements"]))

    def test_the_description_is_checked_again(self):
        for template, said in (
            (described(template_id="0173-1#02-AAO677#002"), "The template's id, 0173-1#02-AAO677#002, is not an IRI. A submodel template is named by one."),
            (described(name=None), "The name is required."),
            (described(version=" 1.0"), "The version has a space or a line break at either end."),
            (described(source_format="csv"), "The file's format must be aasx, aas-json or aas-xml."),
            (described(sha256="ABC"), "The file's SHA-256 must be 64 lowercase hexadecimal characters."),
            ({**described(), "licence": "x"}, "The template's description has `licence`, which a template does not take. It takes template_id, name, number, version, source_format, sha256."),
        ):
            with self.subTest(said=said):
                self.assertEqual(self.refused("22023", self.add, template), said)

    def test_every_element_is_checked_again_and_each_problem_named(self):
        rows = elements()
        rows[1]["ordinal"] = 7
        rows[2]["colour"] = "red"
        rows[3]["semantic_id_type"] = "IRDI"
        rows[4]["supplemental_semantic_ids"] = [1]
        said = self.refused("22023", self.add, rows=rows)
        self.assertEqual(said.split("\n"), [
            "Element 2 (Label): Its ordinal must be 2, its place in the template.",
            "Element 3 (Serial): It has `colour`, which an element does not take.",
            "Element 4 (Address): Its semantic id is not the IRDI it is declared as.",
            "Element 5 (Address.Street): Its further semantic ids must be a list of text.",
        ])

    def test_an_element_before_its_parent_is_refused(self):
        rows = elements()
        rows[4]["parent_path"] = "Markings"
        rows[4]["path"] = "Markings.Street"
        self.assertEqual(self.refused("22023", self.add, rows=rows),
                         "Element 5 (Markings.Street) is inside Markings, which no element before it is.")

    def test_a_rule_of_the_table_an_element_breaks_is_named_and_nothing_is_written(self):
        rows = elements()
        rows[0]["id_short"] = "9Name"
        said = self.refused("22023", self.add, rows=rows)
        self.assertTrue(said.startswith("An element breaks a rule a template's elements keep (site_template_elements_id_short_shape)"), said)
        self.cur.execute("SELECT count(*) FROM public.site_templates WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone(), (0,))

    def test_no_elements_or_too_many_are_refused(self):
        self.assertEqual(self.refused("22023", self.add, rows=[]), "The template has no elements.")
        many = [{"path": f"P{n}", "ordinal": n, "model_type": "Property"} for n in range(1, 5002)]
        self.assertEqual(self.refused("22023", self.add, rows=many), "A template takes at most 5000 elements, not 5001.")


class EveryTemplate(Base):
    def test_a_site_template_is_listed_beside_the_seeded_ones_and_marked(self):
        site_id = self.add()["id"]
        self.cur.execute("SELECT DISTINCT template_id, template_name, template_number, template_version, site_template_id::text"
                         "  FROM public.template_elements WHERE template_id IN (%s, %s) ORDER BY 1;", (NAMEPLATE, TEMPLATE_ID))
        self.assertEqual(self.cur.fetchall(), [
            (NAMEPLATE, "Digital Nameplate", "IDTA 02006", "3.0.3", None),
            (TEMPLATE_ID, "Fixture Template", "FIXTURE 0342", "1.0.0", site_id),
        ])

    def test_a_copy_of_an_id_a_later_release_seeds_is_set_aside_and_can_be_removed(self):
        site_id = self.add()["id"]
        self.build("Fixture_0353/Seeded", FIXTURE["cases"][0]["metrics"])
        # A later release seeds the id the site added.
        for e in FIXTURE["elements"][:5]:
            self.cur.execute(
                "INSERT INTO public.idta_template_elements (template_id, template_name, template_number, template_version,"
                " path, parent_path, ordinal, id_short, model_type, value_type, semantic_id, semantic_id_type, cardinality)"
                " VALUES (%s, 'Seeded Fixture', 'IDTA 9', '2.0.0', %s, %s, %s, %s, %s, %s, %s, %s, %s);",
                (TEMPLATE_ID, e["path"], e["parent_path"], e["ordinal"], e["id_short"], e["model_type"], e["value_type"],
                 e["semantic_id"], "IRI" if e["semantic_id"] else None, e["cardinality"]))
        self.cur.execute("SELECT count(*), min(template_name), count(site_template_id) FROM public.template_elements"
                         " WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone(), (5, "Seeded Fixture", 0))
        # The version is built from the seeded template now, so the site's copy goes.
        self.assertEqual(self.remove(site_id)["elements"], len(FIXTURE["elements"]))


class ASchema(Base):
    def test_the_rule_answers_for_a_site_template_what_the_fixture_says(self):
        self.add()
        self.cur.execute("SELECT public.template_required_paths(%s);", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone()[0], FIXTURE["required"])
        for case in FIXTURE["cases"]:
            with self.subTest(case=case["key"]):
                self.cur.execute("SELECT public.schema_template_elements(%s, %s);",
                                 (TEMPLATE_ID, Json(definition(*case["metrics"]))))
                self.assertEqual(self.cur.fetchone()[0], case["filled"])

    def test_a_version_is_built_from_it_and_refused_as_a_seeded_one_would_be(self):
        self.add()
        schema_id = self.build("Fixture_0353/Built", FIXTURE["cases"][0]["metrics"])
        self.cur.execute("SELECT template_id, template_elements FROM public.schemas WHERE id = %s;", (schema_id,))
        self.assertEqual(self.cur.fetchone(), (TEMPLATE_ID, FIXTURE["cases"][0]["filled"]))
        said = self.refused("23514", self.build, "Fixture_0353/Short", ["Fixture_0342/NAME"])
        self.assertTrue(said.startswith("No metric here fills Label, Address.Street, which Fixture Template 1.0.0 requires."), said)

    def test_without_the_site_template_the_id_is_not_a_template_aber_holds(self):
        said = self.refused("23514", self.build, "Fixture_0353/Nothing", FIXTURE["cases"][0]["metrics"])
        self.assertEqual(said, f"{TEMPLATE_ID} is not a template Aber holds. Choose one on the Vocabulary page's Templates tab.")

    def test_a_document_of_device_schemas_names_a_site_template(self):
        doc = [{"name": "Fixture_0353/Document", "template": TEMPLATE_ID,
                "metrics": [{"name": n} for n in FIXTURE["cases"][0]["metrics"]]}]
        apply = "SELECT public.apply_device_schemas(%s, true);"
        [before] = self.as_person(ADMIN_ID, apply, (Json(doc),))[0][0]
        self.assertEqual(before["status"], "refused", before)
        self.assertEqual([r["path"] for r in before["reasons"]], ["$[0].template"])
        self.assertIn("is not a template Aber holds", before["reasons"][0]["message"])
        self.add()
        [after] = self.as_person(ADMIN_ID, apply, (Json(doc),))[0][0]
        self.assertEqual(after["status"], "new", after)


class Removing(Base):
    def test_a_template_a_version_is_built_from_stays_and_the_refusal_names_the_versions(self):
        site_id = self.add()["id"]
        first = self.build("Fixture_0353/Robot", FIXTURE["cases"][0]["metrics"])
        self.as_person(ADMIN_ID, "SELECT public.fork_schema(%s::uuid, 'why');", (first,))
        said = self.refused("23503", self.remove, site_id)
        self.assertEqual(said, "Fixture Template 1.0.0 stays: schema versions are built from it (Fixture_0353/Robot v1, "
                               "Fixture_0353/Robot v2). A template a version is built from is not removed.")
        self.cur.execute("SELECT count(*) FROM public.site_template_elements WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone(), (len(FIXTURE["elements"]),))

    def test_a_removal_takes_the_elements_and_is_filed_once(self):
        site_id = self.add()["id"]
        answer = self.remove(site_id)
        self.assertEqual(answer, {"id": site_id, "name": "Fixture Template", "version": "1.0.0",
                                  "elements": len(FIXTURE["elements"])})
        self.cur.execute("SELECT count(*) FROM public.site_template_elements WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone(), (0,))
        trail = self.trail(site_id)
        self.assertEqual([(r[0], r[1], r[2], r[3]) for r in trail], [
            ("SITE_TEMPLATE_ADDED", ADMIN_ID, "asset", "created"),
            ("SITE_TEMPLATE_REMOVED", ADMIN_ID, "asset", "lifecycle"),
        ])
        self.assertEqual((trail[1][4], trail[1][5]["elements"], trail[1][5]["template_id"]),
                         (None, len(FIXTURE["elements"]), TEMPLATE_ID))
        missing = json.loads(self.refused("PGRST", self.remove, site_id))
        self.assertEqual((missing["code"], missing["message"]),
                         ("P0002", "No template the site added has that id. It may have been removed already."))


class Replay(Base):
    OBJECTS = (
        "SELECT 'constraint', c.conname FROM pg_constraint c"
        " WHERE c.conrelid IN ('public.site_templates'::regclass, 'public.site_template_elements'::regclass)"
        " UNION ALL SELECT 'policy', p.polname FROM pg_policy p"
        " WHERE p.polrelid IN ('public.site_templates'::regclass, 'public.site_template_elements'::regclass)"
        " UNION ALL SELECT 'view', c.relname || ' ' || array_to_string(c.reloptions, ',') FROM pg_class c"
        " WHERE c.oid = 'public.template_elements'::regclass ORDER BY 1, 2;")

    @staticmethod
    def without_psql_commands(text):
        """The file as plain SQL: psycopg2 cannot run `\\gset`, and the rebuild it gates has nothing to rebuild."""
        start = text.index("SELECT EXISTS (SELECT 1 FROM public.audit_trail\n                WHERE action IN ('SITE_TEMPLATE_ADDED'")
        end = text.index("\\endif\n") + len("\\endif\n")
        return text[:start] + text[end:]

    def test_the_migration_replays_to_the_same_objects_and_keeps_every_row(self):
        site_id = self.add()["id"]
        self.cur.execute("SELECT xmin::text, * FROM public.site_templates WHERE id = %s;", (site_id,))
        template = self.cur.fetchall()
        self.cur.execute("SELECT xmin::text, * FROM public.site_template_elements WHERE template_id = %s ORDER BY ordinal;",
                         (TEMPLATE_ID,))
        rows = self.cur.fetchall()
        self.cur.execute(self.OBJECTS)
        objects = self.cur.fetchall()
        self.assertGreaterEqual(len(objects), 15)

        text = MIGRATION.read_text(encoding="utf-8")
        self.assertNotIn("\r", text)
        self.cur.execute(self.without_psql_commands(text))

        self.cur.execute("SELECT xmin::text, * FROM public.site_templates WHERE id = %s;", (site_id,))
        self.assertEqual(self.cur.fetchall(), template)
        self.cur.execute("SELECT xmin::text, * FROM public.site_template_elements WHERE template_id = %s ORDER BY ordinal;",
                         (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchall(), rows)
        self.cur.execute(self.OBJECTS)
        self.assertEqual(self.cur.fetchall(), objects)
        self.assertEqual(len(self.trail(site_id)), 1, "a replay writes no Audit Trail row")


if __name__ == "__main__":
    unittest.main()
