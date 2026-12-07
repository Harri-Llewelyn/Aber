# suite:
#   lanes: db
#   why: 0365 -- that Remove Picture's database half decides before the object is deleted and writes
#     nothing then, and afterwards clears avatar_path and writes one PICTURE_REMOVED row in the
#     person's lane naming the Administrator; that only an Administrator may call it; that your own
#     picture, an unknown person and a machine identity are refused with nothing changed; and that the
#     person may set another picture afterwards.

"""
An Administrator removes a person's picture, recorded in their lane (0365).

    python supabase/migrations/test_an_administrator_removes_a_person_s_picture.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).
The db lane has no storage-api: the object's deletion through manage-people, and every role reading
a picture through the real bucket, are test_account_pictures_stack.py's, in the stack lane. The
bucket's policies on a stand-in table are test_a_person_can_put_a_picture_on_their_account.py's.

What is held here: remove_person_picture() is the database half of Remove Picture, which
manage-people calls around its deletion of the object. With p_check_only true (or NULL) it decides
and writes nothing. With false it clears person_profiles.avatar_path, deletes a row that holds no
name, and writes one PICTURE_REMOVED row in the person's lane naming the Administrator, with the
person's email. Only an Administrator may call it; your own picture, an unknown person and a
machine identity are refused with nothing changed. The person may set another picture afterwards.

EVERY TEST ROLLS BACK. The acts write Audit Trail rows, and the audit table cannot be pruned.
"""
import json
import os
import unittest
import uuid

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

ADMIN_ID = "a0d17070-0000-4000-8000-0000000365a1"
MANAGER_ID = "a0d17070-0000-4000-8000-0000000365a2"
PERSON_ID = "a0d17070-0000-4000-8000-0000000365a3"
AUDITOR_ID = "a0d17070-0000-4000-8000-0000000365a4"
NO_ROLE_ID = "a0d17070-0000-4000-8000-0000000365c1"
MACHINE_ID = "a0d17070-0000-4000-8000-0000000365d1"

REMOVE = "SELECT public.remove_person_picture(%s, %s);"


def email_of(user_id):
    return f"{user_id}@picture.test"


def picture_of(user_id):
    return f"{user_id}/avatar"


def get_connection():
    conn = psycopg2.connect(
        host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD
    )
    conn.autocommit = False
    return conn


class PictureRemovalBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.remove_person_picture(uuid, boolean)');")
        if self.cur.fetchone()[0] is None:
            self.skipTest("0365 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        people = [
            (ADMIN_ID, "Administrator"), (MANAGER_ID, "Shopfloor_Manager"), (PERSON_ID, "Operator"),
            (AUDITOR_ID, "Auditor"), (NO_ROLE_ID, None),
        ]
        for user_id, role in people:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, email_of(user_id)),
            )
            if role:
                self.cur.execute(
                    "INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                    " ON CONFLICT (user_id, role_id) DO NOTHING;",
                    (user_id, roles[role]),
                )
        # A machine identity: no email, no password, no identity provider, and so no role.
        self.cur.execute(
            "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
            " VALUES (%s, NULL, NULL, now()) ON CONFLICT (id) DO NOTHING;",
            (MACHINE_ID,),
        )
        # The person has a picture and no name; the Administrator has a picture too.
        for user_id in (PERSON_ID, ADMIN_ID):
            self.cur.execute(
                "INSERT INTO public.person_profiles (user_id, avatar_path) VALUES (%s, %s)"
                " ON CONFLICT (user_id) DO UPDATE SET avatar_path = EXCLUDED.avatar_path;",
                (user_id, picture_of(user_id)),
            )

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    # -- helpers ----------------------------------------------------------------------------------

    def call(self, user_id, sql, args=(), role="authenticated"):
        """Run `sql` as PostgREST would for a token naming `user_id`. A refusal rolls back to the
        savepoint, so the test can go on, and is raised."""
        claims = {"sub": user_id, "role": role}
        self.cur.execute("SAVEPOINT picture_call;")
        try:
            self.cur.execute("SELECT set_config('role', %s, true);", (role,))
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(claims),))
            self.cur.execute(sql, args)
            result = self.cur.fetchall()
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT picture_call;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT picture_call;")
        return result

    def remove(self, target=PERSON_ID, check_only=False, caller=ADMIN_ID):
        self.call(caller, REMOVE, (target, check_only))

    def profile(self, user_id=PERSON_ID):
        self.cur.execute("SELECT display_name, avatar_path FROM public.person_profiles WHERE user_id = %s;",
                         (user_id,))
        return self.cur.fetchone()

    def rows(self, user_id=PERSON_ID):
        self.cur.execute(
            "SELECT entity_type, old_data, new_data, changed_by::text, actor_source, audit_domain, causation_id"
            "  FROM public.audit_trail WHERE entity_id = %s AND action = 'PICTURE_REMOVED' ORDER BY id;",
            (user_id,),
        )
        return self.cur.fetchall()

    def txid(self):
        self.cur.execute("SELECT txid_current();")
        return self.cur.fetchone()[0]


class Deciding(PictureRemovalBase):
    def test_a_check_writes_nothing(self):
        for check_only in (True, None):
            with self.subTest(check_only=check_only):
                self.remove(check_only=check_only)
                self.assertEqual(self.profile(), (None, picture_of(PERSON_ID)))
                self.assertEqual(self.rows(), [])

    def test_only_an_administrator_may_call_it(self):
        for caller in (MANAGER_ID, PERSON_ID, AUDITOR_ID, NO_ROLE_ID, MACHINE_ID):
            for check_only in (True, False):
                with self.subTest(caller=caller, check_only=check_only):
                    with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                        self.remove(ADMIN_ID if caller == PERSON_ID else PERSON_ID, check_only, caller=caller)
        self.assertEqual(self.profile(), (None, picture_of(PERSON_ID)))
        self.assertEqual(self.profile(ADMIN_ID), (None, picture_of(ADMIN_ID)))
        self.assertEqual(self.rows(), [])

    def test_your_own_picture_is_refused_and_points_at_your_profile(self):
        for check_only in (True, False):
            with self.subTest(check_only=check_only):
                with self.assertRaises(psycopg2.errors.InsufficientPrivilege) as refused:
                    self.remove(ADMIN_ID, check_only)
                self.assertIn("Profile page's Account tab", refused.exception.diag.message_primary)
        self.assertEqual(self.profile(ADMIN_ID), (None, picture_of(ADMIN_ID)))
        self.assertEqual(self.rows(ADMIN_ID), [])

    def test_an_unknown_person_is_not_found(self):
        # raise_not_found() answers as PostgREST's 404, with P0002 in the body.
        with self.assertRaises(psycopg2.Error) as refused:
            self.remove(str(uuid.uuid4()), True)
        self.assertEqual(refused.exception.pgcode, "PGRST")
        self.assertEqual(json.loads(refused.exception.diag.message_primary)["code"], "P0002")

    def test_a_machine_identity_is_not_a_person(self):
        with self.assertRaises(psycopg2.errors.InvalidParameterValue):
            self.remove(MACHINE_ID, False)
        self.assertEqual(self.rows(MACHINE_ID), [])

    def test_anon_and_service_role_may_not_execute_it(self):
        for role in ("anon", "service_role"):
            with self.subTest(role=role):
                with self.assertRaises(psycopg2.errors.InsufficientPrivilege):
                    self.call(ADMIN_ID, REMOVE, (PERSON_ID, True), role=role)


class Recording(PictureRemovalBase):
    def test_the_picture_is_forgotten_and_one_row_names_the_administrator(self):
        self.remove()
        self.assertIsNone(self.profile(), "a row with no name stays after its picture is removed")
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        entity_type, old, new, changed_by, actor_source, domain, causation = rows[0]
        self.assertEqual(entity_type, "user_roles")
        self.assertIsNone(old)
        self.assertEqual(new, {"email": email_of(PERSON_ID)})
        self.assertEqual(changed_by, ADMIN_ID)
        self.assertEqual(actor_source, "user")
        self.assertEqual(domain, "security")
        self.assertEqual(causation, self.txid())
        self.assertEqual(self.profile(ADMIN_ID), (None, picture_of(ADMIN_ID)), "another person's picture went")

    def renames(self):
        self.cur.execute(
            "SELECT count(*) FROM public.audit_trail WHERE entity_id = %s AND action = 'DISPLAY_NAME_CHANGED';",
            (PERSON_ID,),
        )
        return self.cur.fetchone()[0]

    def test_the_name_stays_and_writes_no_rename_row(self):
        self.cur.execute("UPDATE public.person_profiles SET display_name = 'Owain Operator' WHERE user_id = %s;",
                         (PERSON_ID,))
        before = self.renames()
        self.remove()
        self.assertEqual(self.profile(), ("Owain Operator", None))
        self.assertEqual(self.renames(), before, "removing a picture wrote a rename row")

    def test_removing_again_records_again_and_changes_nothing_more(self):
        # The object may be deleted and the record fail: selecting Remove Picture again finishes.
        self.remove()
        self.remove()
        self.assertIsNone(self.profile())
        self.assertEqual(len(self.rows()), 2)

    def test_the_person_may_set_another_picture(self):
        self.remove()
        self.assertEqual(self.call(PERSON_ID, "SELECT public.set_own_picture(true);"), [(picture_of(PERSON_ID),)])
        self.assertEqual(self.profile(), (None, picture_of(PERSON_ID)))

    def test_the_action_is_in_the_map_of_kinds(self):
        self.cur.execute(
            "SELECT entity_type, classes FROM public.audit_trail_action_kinds() WHERE action = 'PICTURE_REMOVED';"
        )
        self.assertEqual(self.cur.fetchall(), [("user_roles", ["configuration"])])


if __name__ == "__main__":
    unittest.main()
