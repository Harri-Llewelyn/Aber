# suite:
#   lanes: db
#   why: 0371 -- a later release of a template the site added, under the same id, while versions are built from
#     the earlier one: the earlier release kept beside it with its elements, what a version built from it keeps
#     (its elements, its release, a copy's), what a new schema, a moved draft and a draft built again are built
#     from, a version from before 0371 that names no release, the two refusals, a removal that names each
#     version's release and takes the earlier ones, who reads and who adds, and a replay that changes nothing.

"""
A site's own template takes a later release (0371).

    python supabase/migrations/test_a_sites_own_template_takes_a_later_release.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

The template is test-harness/fixtures/schema-template-elements.json's, added by the site as release 1.0.0. Its
release 1.1.0 here makes Serial one the template requires, and drops Count, so a version built from 1.0.0 with
the fixture's first case's metrics is one 1.1.0 would refuse.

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
MIGRATION = Path(__file__).resolve().parent / "0371_a_sites_own_template_takes_a_later_release.sql"
FIXTURE = json.loads((REPO / "test-harness" / "fixtures" / "schema-template-elements.json").read_text(encoding="utf-8"))
TEMPLATE_ID = FIXTURE["template"]["template_id"]
FILLS_THE_FIRST = FIXTURE["cases"][0]["metrics"]
SERIAL = "Fixture_0342/SERIAL"

ADMIN_ID = "a0d17371-0000-4000-8000-0000000371a1"
MANAGER_ID = "a0d17371-0000-4000-8000-0000000371a2"
PEOPLE = ((ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"))
SWITCH = "security.require_mfa_for_managers"
COLUMNS = ("path", "parent_path", "ordinal", "id_short", "model_type", "value_type", "semantic_id", "semantic_id_type",
           "supplemental_semantic_ids", "cardinality", "definition", "example_value")


def sha(n):
    return hashlib.sha256(f"0371-{n}".encode()).hexdigest()


def described(version="1.0.0", n=1):
    return {"template_id": TEMPLATE_ID, "name": "Fixture Template", "number": "FIXTURE 0342", "version": version,
            "source_format": "aas-json", "sha256": sha(n)}


def first_release():
    """The fixture's elements, as the dashboard hands them over."""
    rows = []
    for e in FIXTURE["elements"]:
        row = {c: e.get(c) for c in COLUMNS}
        row["semantic_id_type"] = "IRI" if e["semantic_id"] else None
        row["supplemental_semantic_ids"] = []
        rows.append(row)
    return rows


def later_release():
    """Release 1.1.0: Serial is required, and Count is gone. Ordinals stay each element's place."""
    rows = [dict(r) for r in first_release() if r["path"] != "Count"]
    for ordinal, row in enumerate(rows, start=1):
        row["ordinal"] = ordinal
        if row["path"] == "Serial":
            row["cardinality"] = "One"
    return rows


def definition(*names):
    return {"type": "object", "properties": {n: {"type": "string"} for n in names}}


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
        self.conn.autocommit = False
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.site_template_releases') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0371 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;", (user_id, f"{user_id[-4:]}@0371.test"))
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

    def as_person(self, user_id, sql, args=()):
        """Run `sql` as PostgREST would for a person's token. A refusal rolls back to the savepoint, and is raised."""
        self.cur.execute("SAVEPOINT release_call;")
        try:
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(
                {"sub": user_id, "role": "authenticated", "aal": "aal1", "email": f"{user_id[-4:]}@0371.test"}),))
            self.cur.execute("SET LOCAL ROLE authenticated;")
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else self.cur.rowcount
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT release_call;")
            raise
        finally:
            self.cur.execute("RESET ROLE;")
            self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT release_call;")
        return rows

    def add(self, template=None, rows=None, user_id=ADMIN_ID):
        return self.as_person(user_id, "SELECT public.add_site_template(%s::jsonb, %s::jsonb);",
                              (json.dumps(template or described()), json.dumps(rows or first_release())))[0][0]

    def later(self):
        return self.add(described("1.1.0", 2), later_release())

    def remove(self, site_id):
        return self.as_person(ADMIN_ID, "SELECT public.remove_site_template(%s::uuid);", (site_id,))[0][0]

    def refused(self, sqlstate, call, *args, **kwargs):
        with self.assertRaises(psycopg2.Error) as caught:
            call(*args, **kwargs)
        self.assertEqual(caught.exception.pgcode, sqlstate, caught.exception.pgerror)
        return caught.exception.diag.message_primary

    def build(self, name, metrics, status="active", template_version=None):
        """A first version built from the template, as Build Schema from Template writes it."""
        return self.as_person(
            ADMIN_ID,
            "INSERT INTO public.schemas (schema_name, schema_definition, semantic_id, semantic_id_type, template_id,"
            " status, template_version) VALUES (%s, %s, %s, 'IRI', %s, %s, %s) RETURNING id::text;",
            (name, Json(definition(*metrics)), TEMPLATE_ID, TEMPLATE_ID, status, template_version))[0][0]

    def version(self, schema_id):
        self.cur.execute("SELECT template_version, template_elements, xmin::text FROM public.schemas WHERE id = %s;",
                         (schema_id,))
        return self.cur.fetchone()

    def fork(self, schema_id):
        self.as_person(ADMIN_ID, "SELECT public.fork_schema(%s::uuid, 'next');", (schema_id,))
        self.cur.execute("SELECT id::text FROM public.schemas WHERE parent_schema_id = %s;", (schema_id,))
        return self.cur.fetchone()[0]

    def edit(self, schema_id, **columns):
        sets = ", ".join(f"{column} = %s" for column in columns)
        values = [Json(v) if isinstance(v, dict) else v for v in columns.values()]
        return self.as_person(ADMIN_ID, f"UPDATE public.schemas SET {sets} WHERE id = %s;", (*values, schema_id))

    def trail(self, site_id):
        self.cur.execute(
            "SELECT action, public.audit_event_class(action, entity_type, audit_domain, old_data, new_data), new_data,"
            "       old_data FROM public.audit_trail WHERE entity_type = 'site_templates' AND entity_id = %s ORDER BY id;",
            (site_id,))
        return self.cur.fetchall()


class ALaterRelease(Base):
    def test_it_takes_the_place_of_the_one_the_template_is_at_which_is_kept_beside_it(self):
        site_id = self.add()["id"]
        answer = self.later()
        self.assertEqual(answer, {"id": site_id, "template_id": TEMPLATE_ID, "elements": len(later_release()),
                                  "revises": "1.0.0"})
        self.cur.execute("SELECT id::text, version, sha256 FROM public.site_templates WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchall(), [(site_id, "1.1.0", sha(2))])
        self.cur.execute("SELECT path, cardinality FROM public.template_elements WHERE template_id = %s ORDER BY ordinal;",
                         (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchall(), [(r["path"], r["cardinality"]) for r in later_release()])
        self.cur.execute("SELECT version, sha256, elements FROM public.site_template_releases WHERE template_id = %s;",
                         (TEMPLATE_ID,))
        [(version, digest, elements)] = self.cur.fetchall()
        self.assertEqual((version, digest), ("1.0.0", sha(1)))
        self.assertEqual(elements, first_release(), "the earlier release's elements, as the template held them")

    def test_it_is_filed_as_an_added_template_that_names_the_release_it_revises(self):
        site_id = self.add()["id"]
        self.later()
        [first, later] = self.trail(site_id)
        self.assertEqual((first[0], first[1], "revises" in first[2]), ("SITE_TEMPLATE_ADDED", "created", False))
        self.assertEqual((later[0], later[1], later[2]["version"], later[2]["revises"], later[3]),
                         ("SITE_TEMPLATE_ADDED", "created", "1.1.0", "1.0.0", None))

    def test_a_release_the_site_holds_or_an_earlier_one_is_refused_and_another_shape_is_not_put_in_order(self):
        self.add()
        self.later()
        for version in ("1.0.0", "1.1.0"):
            said = self.refused("23505", self.add, described(version, 3), first_release())
            self.assertRegex(said, rf"^This site holds this release of the template already, as Fixture Template "
                                   rf"{version.replace('.', '[.]')} \(added on \d{{4}}-\d{{2}}-\d{{2}}\)\. "
                                   r"A later release has another version\.$")
        said = self.refused("23505", self.add, described("1.0.5", 3), first_release())
        self.assertEqual(said, "Release 1.0.5 comes before 1.1.0, the release of Fixture Template this site holds. "
                               "Only a later release is added.")
        self.assertEqual(self.add(described("2026-12 draft", 4), first_release())["revises"], "1.1.0")
        self.cur.execute("SELECT count(*) FROM public.site_template_releases WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone(), (2,))

    def test_a_refused_later_release_writes_nothing(self):
        self.add()
        rows = later_release()
        rows[0]["model_type"] = "Thing"
        self.refused("22023", self.add, described("1.1.0", 2), rows)
        self.cur.execute("SELECT version FROM public.site_templates WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone(), ("1.0.0",))
        self.cur.execute("SELECT count(*) FROM public.site_template_releases;")
        self.assertEqual(self.cur.fetchone(), (0,))

    def test_every_signed_in_role_reads_the_releases_and_only_an_administrator_adds_one(self):
        self.add()
        self.later()
        rows = self.as_person(MANAGER_ID, "SELECT version FROM public.site_template_releases WHERE template_id = %s;",
                              (TEMPLATE_ID,))
        self.assertEqual(rows, [("1.0.0",)])
        said = self.refused("42501", self.add, described("1.2.0", 5), first_release(), MANAGER_ID)
        self.assertEqual(said, "Only an Administrator may add a template.")
        with self.assertRaises(psycopg2.Error) as caught:
            self.as_person(ADMIN_ID, "DELETE FROM public.site_template_releases;")
        self.assertEqual(caught.exception.pgcode, "42501")


class AVersion(Base):
    def test_a_version_built_from_the_earlier_release_keeps_it_and_so_does_its_copy(self):
        self.add()
        built = self.build("Fixture_0371/Robot", FILLS_THE_FIRST)
        before = self.version(built)
        self.assertEqual(before[:2], ("1.0.0", FIXTURE["cases"][0]["filled"]))
        self.later()
        self.assertEqual(self.version(built), before, "the version is not written")
        copy = self.fork(built)
        self.assertEqual(self.version(copy)[:2], ("1.0.0", FIXTURE["cases"][0]["filled"]),
                         "Create Version keeps the release, and is not refused by what the later one requires")

    def test_a_new_schema_is_built_from_the_release_the_template_is_at(self):
        self.add()
        self.later()
        said = self.refused("23514", self.build, "Fixture_0371/Short", FILLS_THE_FIRST)
        self.assertTrue(said.startswith("No metric here fills Serial, which Fixture Template 1.1.0 requires."), said)
        built = self.build("Fixture_0371/Whole", [*FILLS_THE_FIRST, SERIAL], template_version="1.0.0")
        self.assertEqual(self.version(built)[0], "1.1.0", "what a caller sends for the release is replaced")

    def test_a_draft_keeps_its_release_until_it_is_moved_or_built_again(self):
        self.add()
        draft = self.build("Fixture_0371/Draft", [*FILLS_THE_FIRST, SERIAL], status="draft")
        self.later()
        self.edit(draft, description="kept")
        self.assertEqual(self.version(draft)[0], "1.0.0", "an edit that changes none of what the elements follow from")
        self.edit(draft, template_version="1.0.0")
        self.assertEqual(self.version(draft)[0], "1.0.0", "its own release, named again")
        self.edit(draft, template_version="1.1.0")
        self.assertEqual(self.version(draft)[0], "1.1.0", "moved to the release the template is at")

    def test_a_draft_moved_to_the_later_release_is_checked_by_it(self):
        self.add()
        draft = self.build("Fixture_0371/Draft", FILLS_THE_FIRST, status="draft")
        self.later()
        said = self.refused("23514", self.edit, draft, template_version="anything")
        self.assertTrue(said.startswith("No metric here fills Serial, which Fixture Template 1.1.0 requires."), said)
        said = self.refused("23514", self.edit, draft, schema_definition=definition(*FILLS_THE_FIRST, "Fixture_0342/COUNT"))
        self.assertTrue(said.startswith("No metric here fills Serial"), "a draft built again reads the template as it is")
        self.edit(draft, schema_definition=definition(*FILLS_THE_FIRST, SERIAL))
        self.assertEqual(self.version(draft)[0], "1.1.0")

    def test_a_version_from_before_0371_names_no_release_and_is_built_from_the_first(self):
        site_id = self.add()["id"]
        built = self.build("Fixture_0371/Before", FILLS_THE_FIRST)
        # As a version built before this file holds it: no release named.
        self.cur.execute("ALTER TABLE public.schemas DISABLE TRIGGER trg_schemas_template_release;")
        self.cur.execute("ALTER TABLE public.schemas DISABLE TRIGGER trg_prevent_active_schema_mutation;")
        self.cur.execute("UPDATE public.schemas SET template_version = NULL WHERE id = %s;", (built,))
        self.cur.execute("ALTER TABLE public.schemas ENABLE TRIGGER trg_prevent_active_schema_mutation;")
        self.cur.execute("ALTER TABLE public.schemas ENABLE TRIGGER trg_schemas_template_release;")
        self.later()
        self.assertEqual(self.version(self.fork(built))[0], None, "its copy keeps naming none")
        said = self.refused("23503", self.remove, site_id)
        self.assertIn("Fixture_0371/Before v1 from 1.0.0, Fixture_0371/Before v2 from 1.0.0", said)

    def test_a_version_built_from_no_template_names_no_release(self):
        draft = self.as_person(
            ADMIN_ID,
            "INSERT INTO public.schemas (schema_name, schema_definition, status) VALUES ('Fixture_0371/None', %s, 'draft')"
            " RETURNING id::text;", (Json(definition("Fixture_0342/NAME")),))[0][0]
        self.edit(draft, template_version="1.0.0")
        self.assertEqual(self.version(draft)[:2], (None, None))


class Removing(Base):
    def test_the_refusal_names_the_release_each_version_is_built_from_where_it_is_an_earlier_one(self):
        site_id = self.add()["id"]
        self.build("Fixture_0371/Robot", FILLS_THE_FIRST)
        self.later()
        self.build("Fixture_0371/Arm", [*FILLS_THE_FIRST, SERIAL])
        said = self.refused("23503", self.remove, site_id)
        self.assertEqual(said, "Fixture Template 1.1.0 stays: schema versions are built from it (Fixture_0371/Arm v1, "
                               "Fixture_0371/Robot v1 from 1.0.0). A template a version is built from is not removed.")

    def test_a_removal_takes_the_earlier_releases_and_counts_them(self):
        site_id = self.add()["id"]
        self.later()
        self.assertEqual(self.remove(site_id), {"id": site_id, "name": "Fixture Template", "version": "1.1.0",
                                                "elements": len(later_release())})
        self.cur.execute("SELECT count(*) FROM public.site_template_releases WHERE template_id = %s;", (TEMPLATE_ID,))
        self.assertEqual(self.cur.fetchone(), (0,))
        removed = self.trail(site_id)[-1]
        self.assertEqual((removed[0], removed[3]["earlier_releases"], removed[3]["version"]),
                         ("SITE_TEMPLATE_REMOVED", 1, "1.1.0"))


class Replay(Base):
    def test_the_migration_replays_to_the_same_objects_and_keeps_every_row(self):
        site_id = self.add()["id"]
        built = self.build("Fixture_0371/Robot", FILLS_THE_FIRST)
        self.later()
        self.cur.execute("SELECT xmin::text, * FROM public.site_template_releases ORDER BY id;")
        releases = self.cur.fetchall()
        version = self.version(built)
        self.cur.execute(
            "SELECT 'constraint', conname FROM pg_constraint WHERE conrelid = 'public.site_template_releases'::regclass"
            " UNION ALL SELECT 'policy', polname FROM pg_policy WHERE polrelid = 'public.site_template_releases'::regclass"
            " UNION ALL SELECT 'trigger', tgname || ' ' || tgtype FROM pg_trigger"
            "  WHERE tgrelid = 'public.schemas'::regclass AND tgname LIKE 'trg_schemas_template%' ORDER BY 1, 2;")
        objects = self.cur.fetchall()
        self.assertEqual(len(objects), 7)

        text = MIGRATION.read_text(encoding="utf-8")
        self.assertNotIn("\r", text)
        self.cur.execute(text)

        self.cur.execute("SELECT xmin::text, * FROM public.site_template_releases ORDER BY id;")
        self.assertEqual(self.cur.fetchall(), releases)
        self.assertEqual(self.version(built), version)
        self.cur.execute(
            "SELECT 'constraint', conname FROM pg_constraint WHERE conrelid = 'public.site_template_releases'::regclass"
            " UNION ALL SELECT 'policy', polname FROM pg_policy WHERE polrelid = 'public.site_template_releases'::regclass"
            " UNION ALL SELECT 'trigger', tgname || ' ' || tgtype FROM pg_trigger"
            "  WHERE tgrelid = 'public.schemas'::regclass AND tgname LIKE 'trg_schemas_template%' ORDER BY 1, 2;")
        self.assertEqual(self.cur.fetchall(), objects)
        self.assertEqual(len(self.trail(site_id)), 2, "a replay writes no Audit Trail row")


if __name__ == "__main__":
    unittest.main()
