# suite:
#   lanes: db
#   why: 0361 -- display_names_for() names the person who approved, rejected or withdrew a change
#     proposal to every caller who may read that proposal (its proposer, an Administrator, a
#     Shopfloor Manager) and to nobody else, so the Approvals drawer draws the decider by name beside
#     the address 0222 stamps; an expiry names nobody, and a replay of 0290 before 0361 leaves the
#     decider named.

"""
A proposal's decider is named, as its proposer is (0361).

    python supabase/migrations/test_a_proposals_decider_is_named.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here:

  * display_names_for() names the person who decided a change proposal to a caller who may read
    that proposal (change_proposals_select_own_or_approver): its proposer, an Administrator and a
    Shopfloor Manager. An Operator who did not file it, an Auditor and a signed-in person with no
    role are not told. The decider need never have proposed anything themselves.
  * For each role, the deciders its own read of change_proposals shows are the deciders it is named,
    so the arm cannot drift from the policy unseen.
  * After an approval, a rejection and a withdrawal, the proposer reads the drawer's whole evidence:
    the decider's id, the address their token carried (0222), and their name.
  * An expiry names no decider, and so nobody. A decider with no name is left out.
  * The address stays what the token carried: the proposer cannot rewrite it once the proposal is
    decided.
  * A replay of 0290, which declares the function without the decider, and then of 0361, as every
    boot replays them, leaves the decider named.

What 0222 holds (the stamp itself, an expiry, a token with no email, a client write) is in
test_a_decision_keeps_its_decider_s_address_and_the_trail_filters_by_actor.py; the other arms of
display_names_for() are in test_a_person_can_have_a_display_name.py and
test_an_acknowledger_is_shown_by_name.py.

EVERY TEST ROLLS BACK. An approval writes an Audit Trail row, which is permanent.
"""
import json
import os
import unittest
from pathlib import Path

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", os.getenv("DB_PORT", "54322"))
DB_NAME = os.getenv("SUPABASE_DB_NAME", os.getenv("DB_NAME", "postgres"))
DB_USER = os.getenv("SUPABASE_DB_USER", os.getenv("DB_USER", "postgres"))
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

HERE = Path(__file__).resolve().parent
MIGRATION = HERE / "0361_a_proposals_decider_is_named.sql"
EARLIER = HERE / "0290_an_acknowledger_is_shown_by_name.sql"

ADMIN = "a0d17361-0000-4000-8000-0000000361a1"
MANAGER = "a0d17361-0000-4000-8000-0000000361a2"
OPERATOR = "a0d17361-0000-4000-8000-0000000361a3"        # files the proposals
OTHER_OPERATOR = "a0d17361-0000-4000-8000-0000000361a4"  # filed none of them
AUDITOR = "a0d17361-0000-4000-8000-0000000361a5"
NO_ROLE = "a0d17361-0000-4000-8000-0000000361a6"
DECIDER = "a0d17361-0000-4000-8000-0000000361b1"         # a Shopfloor Manager who never proposes
NAMELESS = "a0d17361-0000-4000-8000-0000000361b2"        # a Shopfloor Manager with no display name
AREA = "a0d17361-0000-4000-8000-0000000361c1"

ROLES = {
    ADMIN: "Administrator", MANAGER: "Shopfloor_Manager", OPERATOR: "Operator",
    OTHER_OPERATOR: "Operator", AUDITOR: "Auditor", NO_ROLE: None,
    DECIDER: "Shopfloor_Manager", NAMELESS: "Shopfloor_Manager",
}
NAMES = {
    ADMIN: "Ada Admin", MANAGER: "Mair Manager", OPERATOR: "Owain Operator",
    OTHER_OPERATOR: "Olwen Operator", AUDITOR: "Aled Auditor", NO_ROLE: "Nia NoRole",
    DECIDER: "Dafydd Decider",
}
# Who may read a proposal Owain filed, by change_proposals_select_own_or_approver.
MAY_READ = {ADMIN: True, MANAGER: True, OPERATOR: True, OTHER_OPERATOR: False, AUDITOR: False, NO_ROLE: False}


def email_of(user_id):
    return f"{user_id[-4:]}@decider-named.test"


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class Base(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT prosrc FROM pg_proc WHERE oid = 'public.display_names_for(uuid[])'::regprocedure;")
        if "cp.decided_by = p.user_id" not in self.cur.fetchone()[0]:
            self.skipTest("0361 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in ROLES.items():
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at, last_sign_in_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now(), now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, email_of(user_id)),
            )
            if role:
                self.cur.execute(
                    "INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                    " ON CONFLICT (user_id, role_id) DO NOTHING;",
                    (user_id, roles[role]),
                )
        for user_id, name in NAMES.items():
            self.cur.execute(
                "INSERT INTO public.person_profiles (user_id, display_name) VALUES (%s, %s)"
                " ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name;",
                (user_id, name),
            )
        self.cur.execute("INSERT INTO public.areas (id, name) VALUES (%s, 'Decider Named Hall');", (AREA,))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def as_person(self, user_id, sql, args=()):
        """Run `sql` as PostgREST would for this person's token, with its email claim. A refusal rolls
        back to the savepoint and is raised. Returns the rows, or None for no result."""
        self.cur.execute("SAVEPOINT decider_named;")
        try:
            self.cur.execute("SELECT set_config('role', 'authenticated', true);")
            self.cur.execute(
                "SELECT set_config('request.jwt.claims', %s, true);",
                (json.dumps({"sub": user_id, "role": "authenticated", "email": email_of(user_id)}),),
            )
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT decider_named;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT decider_named;")
        return rows

    def propose(self, description):
        """An open proposal Owain files about the area. One open proposal per subject per person, so
        each is decided before the next is filed."""
        rows = self.as_person(
            OPERATOR,
            "INSERT INTO public.change_proposals (entity_type, entity_id, patch, rationale)"
            " VALUES ('areas', %s, %s::jsonb, 'decider named test') RETURNING id;",
            (AREA, json.dumps({"description": description})),
        )
        return rows[0][0]

    def named(self, caller, ids):
        rows = self.as_person(caller, "SELECT user_id::text, display_name FROM public.display_names_for(%s::uuid[]);",
                              (ids,))
        return dict(rows)


class TheDeciderIsNamedToWhoeverMayReadTheProposal(Base):
    def setUp(self):
        super().setUp()
        self.proposal = self.propose("Approved by Dafydd")
        self.as_person(DECIDER, "SELECT public.approve_proposal(%s);", (self.proposal,))

    def test_a_decider_who_never_proposed_is_named_to_each_caller_who_may_read_the_proposal(self):
        for caller, may in MAY_READ.items():
            with self.subTest(caller=NAMES[caller]):
                self.assertEqual(self.named(caller, [DECIDER]), {DECIDER: NAMES[DECIDER]} if may else {},
                                 "the decider's name does not follow who may read the proposal")

    def test_the_deciders_a_caller_reads_are_the_deciders_it_is_named(self):
        """Whoever a role's own read of change_proposals shows as a decider is named to it, and nobody
        else is named because of a decision."""
        for caller in MAY_READ:
            with self.subTest(caller=NAMES[caller]):
                seen = {r[0] for r in self.as_person(
                    caller, "SELECT DISTINCT decided_by::text FROM public.change_proposals"
                            " WHERE entity_id = %s AND decided_by IS NOT NULL;", (AREA,))}
                self.assertEqual(set(self.named(caller, [DECIDER])), seen)

    def test_a_decider_with_no_name_is_left_out(self):
        second = self.propose("Approved by somebody with no name")
        self.as_person(NAMELESS, "SELECT public.approve_proposal(%s);", (second,))
        for caller in (ADMIN, MANAGER, OPERATOR):
            with self.subTest(caller=NAMES[caller]):
                self.assertEqual(self.named(caller, [NAMELESS]), {})


class TheDrawersEvidence(Base):
    """What the Approvals drawer draws for the decider, as the proposer reads it: the id, the address
    the token carried, and the name."""

    def evidence(self, proposal):
        status, decided_by, email = self.as_person(
            OPERATOR, "SELECT status, decided_by::text, decided_by_email FROM public.change_proposals WHERE id = %s;",
            (proposal,))[0]
        return status, decided_by, email, self.named(OPERATOR, [decided_by]).get(decided_by) if decided_by else None

    def test_an_approval_names_the_approver(self):
        proposal = self.propose("Approved")
        self.as_person(DECIDER, "SELECT public.approve_proposal(%s);", (proposal,))
        self.assertEqual(self.evidence(proposal), ("applied", DECIDER, email_of(DECIDER), NAMES[DECIDER]))

    def test_a_rejection_names_the_rejecter(self):
        proposal = self.propose("Rejected")
        self.as_person(ADMIN, "SELECT public.reject_proposal(%s, 'not this quarter');", (proposal,))
        self.assertEqual(self.evidence(proposal), ("rejected", ADMIN, email_of(ADMIN), NAMES[ADMIN]))

    def test_a_withdrawal_names_the_proposer(self):
        proposal = self.propose("Withdrawn")
        self.as_person(OPERATOR, "SELECT public.withdraw_proposal(%s);", (proposal,))
        self.assertEqual(self.evidence(proposal), ("withdrawn", OPERATOR, email_of(OPERATOR), NAMES[OPERATOR]))

    def test_an_expiry_names_nobody(self):
        proposal = self.propose("Expired")
        # Backdated as the owner, past the guard, further than any expiry setting reaches.
        self.cur.execute("SELECT set_config('aber.proposal_transition', 'on', true);")
        self.cur.execute("UPDATE public.change_proposals SET proposed_at = now() - interval '10 years' WHERE id = %s;",
                         (proposal,))
        self.cur.execute("SELECT set_config('aber.proposal_transition', '', true);")
        self.cur.execute("SELECT public.expire_open_proposals();")
        self.assertEqual(self.evidence(proposal), ("expired", None, None, None))
        self.assertEqual(self.named(OPERATOR, [DECIDER, ADMIN, MANAGER]), {})

    def test_the_address_cannot_be_rewritten_once_decided(self):
        proposal = self.propose("Held")
        self.as_person(DECIDER, "SELECT public.approve_proposal(%s);", (proposal,))
        # The proposer's update policy admits their own row while it is open, and no longer.
        rows = self.as_person(OPERATOR, "UPDATE public.change_proposals SET decided_by_email = 'spoof@decider-named.test'"
                                        " WHERE id = %s RETURNING id;", (proposal,))
        self.assertEqual(rows, [])
        # Past the policy, outside the transition functions, guard_change_proposal_transition()
        # refuses any write to a decided proposal. The approval's flag lasts to the end of its
        # transaction, which a request ends and this test does not.
        self.cur.execute("SELECT set_config('aber.proposal_transition', '', true);")
        self.cur.execute("SAVEPOINT owner_write;")
        with self.assertRaises(psycopg2.errors.CheckViolation):
            self.cur.execute("UPDATE public.change_proposals SET decided_by_email = 'spoof@decider-named.test'"
                             " WHERE id = %s;", (proposal,))
        self.cur.execute("ROLLBACK TO SAVEPOINT owner_write;")
        self.assertEqual(self.evidence(proposal)[2], email_of(DECIDER))


class EveryBoot(Base):
    def test_a_replay_of_0290_then_0361_leaves_the_decider_named(self):
        proposal = self.propose("Replayed")
        self.as_person(DECIDER, "SELECT public.approve_proposal(%s);", (proposal,))
        self.cur.execute(EARLIER.read_text(encoding="utf-8"))
        self.assertEqual(self.named(OPERATOR, [DECIDER]), {}, "0290's own body names no decider")
        self.cur.execute(MIGRATION.read_text(encoding="utf-8"))
        self.assertEqual(self.named(OPERATOR, [DECIDER]), {DECIDER: NAMES[DECIDER]})
        # A second run of the file changes nothing.
        self.cur.execute(MIGRATION.read_text(encoding="utf-8"))
        self.assertEqual(self.named(OPERATOR, [DECIDER]), {DECIDER: NAMES[DECIDER]})

    def test_the_comment_names_the_decider_and_this_file(self):
        self.cur.execute("SELECT obj_description('public.display_names_for(uuid[])'::regprocedure, 'pg_proc');")
        comment = self.cur.fetchone()[0] or ""
        self.assertIn("proposer and the decider of a change proposal", comment)
        self.assertIn("0361", comment)


if __name__ == "__main__":
    unittest.main()
