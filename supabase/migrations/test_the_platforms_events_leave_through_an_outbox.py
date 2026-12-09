# suite:
#   lanes: db
#   why: 0373 -- that an event is written to the outbox in the transaction of its audit row, so it
#     exists exactly when its change commits and a rolled-back change leaves none; that each audit
#     row the vocabulary names is its event and nothing else is one; that a subscription is queued
#     only the types it names, and only once the signing key is issued; that only an Administrator
#     adds, changes or removes one, audited without its address; who reads the outbox, the
#     subscriptions and an event's delivery; what the dispatcher reads; and that the prune keeps an
#     event for its retention whether a reader has passed it or not.

"""
The platform's events leave through an outbox (0373).

    python supabase/migrations/test_the_platforms_events_leave_through_an_outbox.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here:

  * The outbox row is written by the trigger on audit_trail, in the audit row's transaction: another
    session sees it only once that transaction commits, and never when it rolls back. Each audit
    row the vocabulary names is its event (a device or gateway added, archived, restored or deleted,
    a device held or approved, a gateway's credential issued, a schema added), with its causation id
    and the audit row's own data; a status change, a flow deployed or a cell is none.
  * A subscription is queued a delivery for each event it names and for no other, once the webhook's
    signing key is issued. Removing one drops what waits for it, and the log keeps its rows.
  * Only an Administrator saves or removes a subscription. Each act is one row in the notification
    channels' lane, in the security lane, and never holds the address, which is a vault secret.
  * Every role reads the subscriptions; the outbox and an event's delivery log row are read as the
    audit row is, so an Operator reads neither.
  * The dispatcher reads an event's due deliveries apart from an alert's, with the address and the
    event; removing the webhook's address leaves them.
  * The prune removes an event after event_outbox_retention(), its deliveries with it, and keeps a
    younger one, read or not. Ids increase in the order events are written.

EVERY TEST ROLLS BACK but the two that prove a commit, which delete what they committed; the audit
rows they wrote stay, as audit_trail is append-only.
"""
import json
import os
import unittest

import psycopg2
import psycopg2.errors

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

OPERATOR_ID = "a0d17373-0000-4000-8000-0000000373a1"
MANAGER_ID = "a0d17373-0000-4000-8000-0000000373a2"
ADMIN_ID = "a0d17373-0000-4000-8000-0000000373a3"
AUDITOR_ID = "a0d17373-0000-4000-8000-0000000373a4"
PEOPLE = ((OPERATOR_ID, "Operator"), (MANAGER_ID, "Shopfloor_Manager"), (ADMIN_ID, "Administrator"),
          (AUDITOR_ID, "Auditor"))
NON_ADMINS = (OPERATOR_ID, MANAGER_ID, AUDITOR_ID)
ERP_URL = "https://erp.example.net/hooks/path-issued-by-the-receiver"
CMMS_URL = "https://cmms.example.net/in/another-path"

VOCABULARY = ["device.created", "device.quarantined", "device.approved", "device.archived", "device.restored",
              "device.deleted", "gateway.created", "gateway.archived", "gateway.restored", "gateway.deleted",
              "gateway.credential_issued", "schema.created"]


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


class OutboxBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regclass('public.event_outbox') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0373 is not applied to this database")
        self.cur.execute("SELECT id, name FROM public.roles;")
        roles = {name: rid for rid, name in self.cur.fetchall()}
        for user_id, role in PEOPLE:
            self.cur.execute(
                "INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                " VALUES (%s, %s, 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;",
                (user_id, f"{user_id[-4:]}@outbox.test"))
            self.cur.execute(
                "INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s)"
                " ON CONFLICT (user_id, role_id) DO NOTHING;", (user_id, roles[role]))
        # A clean slate inside the transaction: no key, no subscription.
        self.cur.execute("DELETE FROM vault.secrets WHERE name = 'notification_webhook_signing_key'"
                         " OR name LIKE 'event_subscription_url_%%';")
        self.cur.execute("DELETE FROM public.event_subscriptions;")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    # -- people --------------------------------------------------------------------------------
    def as_person(self, user_id, sql, args=()):
        """Run `sql` as PostgREST would for a person's token. A refusal rolls back to the
        savepoint, so the test can go on, and is raised."""
        self.cur.execute("SAVEPOINT as_person;")
        try:
            self.cur.execute("SELECT set_config('role', 'authenticated', true);")
            claims = {"sub": user_id, "role": "authenticated", "email": f"{user_id[-4:]}@outbox.test"}
            self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (json.dumps(claims),))
            self.cur.execute(sql, args)
            rows = self.cur.fetchall() if self.cur.description else None
        except psycopg2.Error:
            self.cur.execute("ROLLBACK TO SAVEPOINT as_person;")
            raise
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")
        self.cur.execute("RELEASE SAVEPOINT as_person;")
        return rows

    def assertRefused(self, code, fn, *args, **kwargs):
        with self.assertRaises(psycopg2.Error) as caught:
            fn(*args, **kwargs)
        self.assertEqual(caught.exception.pgcode, code, caught.exception.pgerror)
        return caught.exception

    # -- what is planted -----------------------------------------------------------------------
    def issue_key(self):
        return self.as_person(ADMIN_ID, "SELECT public.issue_notification_signing_key();")[0][0]

    def subscribe(self, name, types, url=ERP_URL, user_id=ADMIN_ID, sub_id=None):
        return self.as_person(user_id, "SELECT public.save_event_subscription(%s, %s, %s, %s);",
                              (sub_id, name, types, url))[0][0]

    def device(self, name="Outbox Lathe", quarantined=False):
        self.cur.execute("INSERT INTO public.devices (name, is_quarantined) VALUES (%s, %s) RETURNING id;",
                         (name, quarantined))
        return self.cur.fetchone()[0]

    def gateway(self, name="Outbox Gateway"):
        self.cur.execute("INSERT INTO public.gateways (name) VALUES (%s) RETURNING id;", (name,))
        return self.cur.fetchone()[0]

    def events(self, entity_id):
        self.cur.execute("SELECT type FROM public.event_outbox WHERE entity_id = %s ORDER BY id;", (entity_id,))
        return [t for (t,) in self.cur.fetchall()]

    def deliveries(self, entity_id):
        self.cur.execute(
            "SELECT o.type, s.name, d.event, d.channel, d.state FROM public.notification_deliveries d"
            "  JOIN public.event_outbox o ON o.id = d.outbox_id"
            "  LEFT JOIN public.event_subscriptions s ON s.id = d.subscription_id"
            " WHERE o.entity_id = %s ORDER BY o.id, s.name;", (entity_id,))
        return self.cur.fetchall()


class TheVocabulary(OutboxBase):
    def test_the_vocabulary_is_the_twelve_events_in_its_order(self):
        self.cur.execute("SELECT type FROM public.event_outbox_vocabulary();")
        self.assertEqual([t for (t,) in self.cur.fetchall()], VOCABULARY)

    def test_a_device_s_life_is_its_events(self):
        held = self.device("Outbox Held", quarantined=True)
        self.cur.execute("UPDATE public.devices SET is_quarantined = false WHERE id = %s;", (held,))
        self.cur.execute("UPDATE public.devices SET is_quarantined = true WHERE id = %s;", (held,))
        self.cur.execute("UPDATE public.devices SET is_quarantined = false WHERE id = %s;", (held,))
        self.cur.execute("UPDATE public.devices SET is_archived = true WHERE id = %s;", (held,))
        self.cur.execute("UPDATE public.devices SET is_archived = false WHERE id = %s;", (held,))
        self.cur.execute("DELETE FROM public.devices WHERE id = %s;", (held,))
        self.assertEqual(self.events(held), ["device.quarantined", "device.approved", "device.quarantined",
                                             "device.approved", "device.archived", "device.restored",
                                             "device.deleted"])
        self.assertEqual(self.events(self.device("Outbox Added")), ["device.created"])

    def test_a_gateway_s_life_is_its_events(self):
        gw = self.gateway()
        self.cur.execute("UPDATE public.gateways SET is_archived = true WHERE id = %s;", (gw,))
        self.cur.execute("UPDATE public.gateways SET is_archived = false WHERE id = %s;", (gw,))
        self.cur.execute(
            "INSERT INTO public.audit_trail (entity_type, entity_id, action, new_data, actor_source, causation_id)"
            " VALUES ('gateways', %s, 'CREDENTIAL_ISSUED', '{\"name\": \"Outbox Gateway\"}', 'user', txid_current());",
            (gw,))
        self.cur.execute("DELETE FROM public.gateways WHERE id = %s;", (gw,))
        self.assertEqual(self.events(gw), ["gateway.created", "gateway.archived", "gateway.restored",
                                           "gateway.credential_issued", "gateway.deleted"])

    def test_a_schema_added_is_an_event_and_a_change_to_it_is_not(self):
        self.cur.execute("INSERT INTO public.schemas (schema_name, schema_definition)"
                         " VALUES ('Outbox schema', '{}') RETURNING id;")
        schema_id = self.cur.fetchone()[0]
        self.cur.execute("UPDATE public.schemas SET description = 'changed' WHERE id = %s;", (schema_id,))
        self.assertEqual(self.events(schema_id), ["schema.created"])

    def test_what_the_vocabulary_does_not_name_is_no_event(self):
        dev = self.device()
        self.cur.execute("UPDATE public.devices SET status = 'OFFLINE' WHERE id = %s;", (dev,))
        self.cur.execute("UPDATE public.devices SET name = 'Outbox Lathe 2' WHERE id = %s;", (dev,))
        self.assertEqual(self.events(dev), ["device.created"])
        self.cur.execute("INSERT INTO public.cells (name) VALUES ('Outbox Cell') RETURNING id;")
        self.assertEqual(self.events(self.cur.fetchone()[0]), [])
        gw = self.gateway()
        self.cur.execute(
            "INSERT INTO public.audit_trail (entity_type, entity_id, action, new_data, actor_source, causation_id)"
            " VALUES ('gateways', %s, 'FLOW_DEPLOYED', '{\"flow_hash\": \"b\"}', 'ingestion', txid_current());", (gw,))
        self.assertEqual(self.events(gw), ["gateway.created"])

    def test_an_event_carries_its_audit_row(self):
        dev = self.device("Outbox Press", quarantined=True)
        self.cur.execute(
            "SELECT a.id, a.causation_id, a.recorded_at, a.audit_domain FROM public.audit_trail a"
            " WHERE a.entity_type = 'devices' AND a.entity_id = %s;", (dev,))
        audit_id, causation, recorded_at, lane = self.cur.fetchone()
        self.cur.execute(
            "SELECT type, entity_type, subject_name, audit_domain, causation_id, recorded_at, data, event_id IS NOT NULL"
            "  FROM public.event_outbox WHERE entity_id = %s;", (dev,))
        type_, kind, name, domain, cause, at, data, has_id = self.cur.fetchone()
        self.assertEqual((type_, kind, name, domain, cause, at, has_id),
                         ("device.quarantined", "devices", "Outbox Press", lane, causation, recorded_at, True))
        self.cur.execute("SELECT txid_current();")
        self.assertEqual(cause, self.cur.fetchone()[0], "the causation id is the writing transaction")
        self.assertEqual(sorted(data), ["action", "actor_source", "audit_id", "changed_by", "entity_id", "entity_type",
                                        "new_data", "old_data", "recorded_at"])
        self.assertEqual((data["audit_id"], data["action"], data["entity_id"], data["new_data"]["name"]),
                         (audit_id, "INSERT", str(dev), "Outbox Press"))

    def test_ids_increase_in_the_order_events_are_written(self):
        first = self.device("Outbox One")
        second = self.device("Outbox Two")
        self.cur.execute("SELECT id FROM public.event_outbox WHERE entity_id = %s;", (first,))
        after = self.cur.fetchone()[0]
        self.cur.execute("SELECT entity_id FROM public.event_outbox WHERE id > %s ORDER BY id;", (after,))
        self.assertEqual([e for (e,) in self.cur.fetchall()], [second], "a reader resuming after the first reads the second")


class TheTransaction(OutboxBase):
    """The two that commit: each deletes what it committed, in tearDown's place."""

    def setUp(self):
        super().setUp()
        self.conn.rollback()  # This class works in sessions of its own.
        self.writer = get_connection()
        self.reader = get_connection()
        self.reader.autocommit = True
        self.committed = []

    def tearDown(self):
        self.writer.rollback()
        cur = self.writer.cursor()
        for dev in self.committed:
            cur.execute("DELETE FROM public.devices WHERE id = %s;", (dev,))
            cur.execute("DELETE FROM public.event_outbox WHERE entity_id = %s;", (dev,))
        self.writer.commit()
        self.writer.close()
        self.reader.close()
        super().tearDown()

    def seen(self, dev):
        cur = self.reader.cursor()
        cur.execute("SELECT type FROM public.event_outbox WHERE entity_id = %s ORDER BY id;", (dev,))
        return [t for (t,) in cur.fetchall()]

    def test_an_event_exists_once_its_change_commits(self):
        cur = self.writer.cursor()
        cur.execute("INSERT INTO public.devices (name) VALUES ('Outbox Committed') RETURNING id;")
        dev = cur.fetchone()[0]
        self.committed.append(dev)
        cur.execute("SELECT count(*) FROM public.event_outbox WHERE entity_id = %s;", (dev,))
        self.assertEqual(cur.fetchone()[0], 1, "the writing transaction sees its own event")
        self.assertEqual(self.seen(dev), [], "no other session sees it before the commit")
        self.writer.commit()
        self.assertEqual(self.seen(dev), ["device.created"])

    def test_a_rolled_back_change_leaves_no_event(self):
        cur = self.writer.cursor()
        cur.execute("INSERT INTO public.devices (name) VALUES ('Outbox Rolled Back') RETURNING id;")
        dev = cur.fetchone()[0]
        self.writer.rollback()
        self.assertEqual(self.seen(dev), [])
        # A savepoint undone takes its event with it, and the rest of the transaction keeps its own.
        cur.execute("INSERT INTO public.devices (name) VALUES ('Outbox Kept') RETURNING id;")
        kept = cur.fetchone()[0]
        self.committed.append(kept)
        cur.execute("SAVEPOINT undone;")
        cur.execute("UPDATE public.devices SET is_archived = true WHERE id = %s;", (kept,))
        cur.execute("ROLLBACK TO SAVEPOINT undone;")
        self.writer.commit()
        self.assertEqual(self.seen(kept), ["device.created"])


class TheSubscriptions(OutboxBase):
    def test_a_subscription_is_queued_only_the_types_it_names(self):
        self.issue_key()
        self.subscribe("ERP", ["device.created", "device.deleted"])
        self.subscribe("CMMS", ["device.archived"], url=CMMS_URL)
        dev = self.device()
        self.cur.execute("UPDATE public.devices SET is_archived = true WHERE id = %s;", (dev,))
        self.cur.execute("UPDATE public.devices SET name = 'Renamed' WHERE id = %s;", (dev,))
        self.assertEqual(self.deliveries(dev), [("device.created", "ERP", "event", "webhook", "pending"),
                                                ("device.archived", "CMMS", "event", "webhook", "pending")])

    def test_two_subscriptions_to_one_event_are_two_deliveries_of_one_event(self):
        self.issue_key()
        self.subscribe("ERP", ["device.created"])
        self.subscribe("CMMS", ["device.created"], url=CMMS_URL)
        dev = self.device()
        self.assertEqual([s for _, s, _, _, _ in self.deliveries(dev)], ["CMMS", "ERP"])
        self.cur.execute("SELECT count(DISTINCT outbox_id) FROM public.notification_deliveries d"
                         " JOIN public.event_outbox o ON o.id = d.outbox_id WHERE o.entity_id = %s;", (dev,))
        self.assertEqual(self.cur.fetchone()[0], 1)

    def test_nothing_is_queued_until_the_signing_key_is_issued(self):
        self.subscribe("ERP", ["device.created"])
        dev = self.device()
        self.assertEqual(self.events(dev), ["device.created"], "the event is written all the same")
        self.assertEqual(self.deliveries(dev), [])

    def test_a_queued_event_asks_for_a_pass(self):
        self.issue_key()
        self.subscribe("ERP", ["device.created"])
        self.cur.execute("SELECT set_config('aber.notification_dispatch_requested', '', true);")
        self.device()
        self.cur.execute("SELECT current_setting('aber.notification_dispatch_requested', true);")
        self.assertEqual(self.cur.fetchone()[0], "on")

    def test_removing_one_drops_what_waits_and_the_log_keeps_it(self):
        self.issue_key()
        sub = self.subscribe("ERP", ["device.created"])
        dev = self.device()
        for user_id in NON_ADMINS:
            self.assertRefused("42501", self.as_person, user_id, "SELECT public.remove_event_subscription(%s);", (sub,))
        self.assertEqual(self.as_person(ADMIN_ID, "SELECT public.remove_event_subscription(%s);", (sub,)), [(1,)])
        self.cur.execute("SELECT d.state, d.subscription_id, d.finished_at IS NOT NULL FROM public.notification_deliveries d"
                         " JOIN public.event_outbox o ON o.id = d.outbox_id WHERE o.entity_id = %s;", (dev,))
        self.assertEqual(self.cur.fetchall(), [("dropped", None, True)])
        self.cur.execute("SELECT count(*) FROM vault.secrets WHERE name = public.event_subscription_url_name(%s);", (sub,))
        self.assertEqual(self.cur.fetchone()[0], 0, "its address is deleted")
        self.assertRefused("PGRST", self.as_person, ADMIN_ID, "SELECT public.remove_event_subscription(%s);", (sub,))


class AnAdministratorsAct(OutboxBase):
    def trail(self, sub_id):
        self.cur.execute("SELECT action, audit_domain, old_data, new_data, changed_by FROM public.audit_trail"
                         " WHERE entity_type = 'notification_channels' AND entity_id = %s ORDER BY id;", (sub_id,))
        return self.cur.fetchall()

    def test_only_an_administrator_saves_one(self):
        for user_id in NON_ADMINS:
            self.assertRefused("42501", self.subscribe, "ERP", ["device.created"], user_id=user_id)
        sub = self.subscribe("ERP", ["device.created"])
        for user_id in NON_ADMINS:
            self.assertRefused("42501", self.subscribe, "ERP", ["device.archived"], user_id=user_id, sub_id=sub)

    def test_no_role_writes_the_tables_directly(self):
        sub = self.subscribe("ERP", ["device.created"])
        for user_id in (OPERATOR_ID, ADMIN_ID):
            self.assertRefused("42501", self.as_person, user_id,
                               "INSERT INTO public.event_subscriptions (name, event_types) VALUES ('X', '{device.created}');")
            self.assertRefused("42501", self.as_person, user_id,
                               "UPDATE public.event_subscriptions SET event_types = '{device.deleted}' WHERE id = %s;", (sub,))
            self.assertRefused("42501", self.as_person, user_id, "DELETE FROM public.event_outbox;")

    def test_the_address_is_a_vault_secret_and_each_act_is_audited_without_it(self):
        sub = self.subscribe("ERP", ["device.deleted", "device.created"])
        self.cur.execute("SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = public.event_subscription_url_name(%s);", (sub,))
        self.assertEqual(self.cur.fetchone()[0], ERP_URL)
        self.cur.execute("SELECT name, event_types FROM public.event_subscriptions WHERE id = %s;", (sub,))
        self.assertEqual(self.cur.fetchone(), ("ERP", ["device.created", "device.deleted"]), "in the vocabulary's order")

        self.subscribe("ERP", ["device.created", "device.deleted"], url=None, sub_id=sub)  # Nothing changed.
        self.subscribe("ERP Live", ["device.archived"], url=CMMS_URL, sub_id=sub)
        self.cur.execute("SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = public.event_subscription_url_name(%s);", (sub,))
        self.assertEqual(self.cur.fetchone()[0], CMMS_URL)
        self.as_person(ADMIN_ID, "SELECT public.remove_event_subscription(%s);", (sub,))

        rows = self.trail(sub)
        self.assertEqual([(a, d) for a, d, _, _, _ in rows], [("EVENT_SUBSCRIPTION_ADDED", "security"),
                                                             ("EVENT_SUBSCRIPTION_CHANGED", "security"),
                                                             ("EVENT_SUBSCRIPTION_REMOVED", "security")])
        self.assertEqual(rows[1][2], {"name": "ERP", "event_types": ["device.created", "device.deleted"]})
        self.assertEqual(rows[1][3], {"name": "ERP Live", "event_types": ["device.archived"], "address_replaced": True})
        self.assertEqual({str(c) for _, _, _, _, c in rows}, {ADMIN_ID})
        for _, _, old, new, _ in rows:
            self.assertNotIn("example.net", json.dumps([old, new]))
        self.cur.execute("SELECT DISTINCT public.audit_event_class(action, entity_type, audit_domain, old_data, new_data)"
                         "  FROM public.audit_trail WHERE entity_id = %s;", (sub,))
        self.assertEqual(self.cur.fetchall(), [("configuration",)])
        self.assertEqual(self.as_person(OPERATOR_ID, "SELECT count(*) FROM public.audit_trail WHERE entity_id = %s;", (sub,)),
                         [(0,)], "the security lane is not an Operator's")

    def test_what_is_refused_and_why(self):
        cases = [
            (("", ["device.created"], ERP_URL), "22023"),
            (("x" * 81, ["device.created"], ERP_URL), "22023"),
            (("ERP", [], ERP_URL), "22023"),
            (("ERP", ["device.exploded"], ERP_URL), "22023"),
            (("ERP", ["device.created", None], ERP_URL), "22023"),
            (("ERP", ["device.created"], "ftp://erp.example.net/x"), "22023"),
            (("ERP", ["device.created"], "https://user:pw@erp.example.net/x"), "22023"),
            (("ERP", ["device.created"], None), "22023"),
        ]
        for (name, types, url), code in cases:
            with self.subTest(name=name[:10], types=types, url=url):
                self.assertRefused(code, self.subscribe, name, types, url=url)
        self.subscribe("ERP", ["device.created"])
        self.assertRefused("23505", self.subscribe, "ERP", ["device.archived"], url=CMMS_URL)
        self.assertRefused("PGRST", self.subscribe, "Gone", ["device.archived"], url=None,
                           sub_id="00000000-0000-4000-8000-000000000373")


class WhoReads(OutboxBase):
    def test_every_role_reads_the_subscriptions(self):
        self.subscribe("ERP", ["device.created"])
        for user_id, _ in PEOPLE:
            self.assertEqual(self.as_person(user_id, "SELECT name FROM public.event_subscriptions;"), [("ERP",)])
            self.assertEqual(len(self.as_person(user_id, "SELECT type FROM public.event_outbox_vocabulary();")), 12)

    def test_the_outbox_and_an_event_s_delivery_are_read_as_the_audit_row_is(self):
        self.issue_key()
        self.subscribe("ERP", ["device.created"])
        dev = self.device()
        outbox = "SELECT count(*) FROM public.event_outbox WHERE entity_id = %s;"
        log = ("SELECT count(*) FROM public.notification_deliveries d"
               " JOIN LATERAL (SELECT id FROM public.event_outbox WHERE entity_id = %s) o ON o.id = d.outbox_id;")
        logged = ("SELECT count(*) FROM public.notification_deliveries WHERE event = 'event';")
        seen = {u: (self.as_person(u, outbox, (dev,))[0][0], self.as_person(u, logged)[0][0])
                for u in (OPERATOR_ID, MANAGER_ID, ADMIN_ID, AUDITOR_ID)}
        self.assertEqual(seen, {OPERATOR_ID: (0, 0), MANAGER_ID: (1, 1), ADMIN_ID: (1, 1), AUDITOR_ID: (1, 1)})
        self.assertEqual(self.as_person(MANAGER_ID, log, (dev,)), [(1,)])

    def test_a_test_s_row_is_still_every_role_s(self):
        self.cur.execute("INSERT INTO public.notification_deliveries (event, channel, requested_by)"
                         " VALUES ('test', 'webhook', %s) RETURNING id;", (ADMIN_ID,))
        test_id = self.cur.fetchone()[0]
        sql = "SELECT count(*) FROM public.notification_deliveries WHERE id = %s;"
        self.assertEqual([self.as_person(u, sql, (test_id,))[0][0] for u, _ in PEOPLE], [1, 1, 1, 1])


class TheDispatcher(OutboxBase):
    def setUp(self):
        super().setUp()
        self.issue_key()
        self.cur.execute("UPDATE public.notification_dispatch_lease SET holder = NULL, held_until = '-infinity';")
        self.cur.execute("SELECT public.claim_notification_dispatch(60);")
        self.holder = self.cur.fetchone()[0]

    def test_an_event_s_due_delivery_carries_its_address_and_its_event(self):
        self.subscribe("ERP", ["device.created"])
        dev = self.device("Outbox Mill")
        self.cur.execute("SELECT id, attempts, url, event FROM public.notification_event_deliveries_due(%s, 100);",
                         (self.holder,))
        rows = self.cur.fetchall()
        self.assertEqual(len(rows), 1)
        _, attempts, url, event = rows[0]
        self.assertEqual((attempts, url), (0, ERP_URL))
        self.assertEqual(sorted(event), ["causation_id", "data", "entity_id", "entity_type", "id", "name", "position",
                                         "recorded_at", "type"])
        self.assertEqual((event["type"], event["entity_id"], event["name"]), ("device.created", str(dev), "Outbox Mill"))
        self.cur.execute("SELECT count(*) FROM public.notification_deliveries_due(%s, 100);", (self.holder,))
        self.assertEqual(self.cur.fetchone()[0], 0, "an alert's read never shows an event")

    def test_only_the_holder_reads_them(self):
        self.assertRefused("55P03", self.cur.execute,
                           "SELECT * FROM public.notification_event_deliveries_due(gen_random_uuid(), 10);")

    def test_an_event_s_delivery_records_as_any_message_does(self):
        self.subscribe("ERP", ["device.created"])
        self.device()
        self.cur.execute("SELECT id FROM public.notification_event_deliveries_due(%s, 100);", (self.holder,))
        row_id = self.cur.fetchone()[0]
        self.cur.execute("SELECT public.record_notification_delivery(%s, %s, 'failed', 30, 503, 'The receiver answered 503.');",
                         (self.holder, row_id))
        self.cur.execute("SELECT state, attempts, last_error FROM public.notification_deliveries WHERE id = %s;", (row_id,))
        self.assertEqual(self.cur.fetchone(), ("pending", 1, "The receiver answered 503."))
        self.cur.execute("SELECT public.record_notification_delivery(%s, %s, 'dead', NULL, 503, 'The receiver answered 503.');",
                         (self.holder, row_id))
        self.cur.execute("SELECT state, attempts FROM public.notification_deliveries WHERE id = %s;", (row_id,))
        self.assertEqual(self.cur.fetchone(), ("dead", 2))

    def test_a_removed_subscription_s_delivery_has_no_address(self):
        sub = self.subscribe("ERP", ["device.created"])
        self.device()
        self.cur.execute("DELETE FROM vault.secrets WHERE name = public.event_subscription_url_name(%s);", (sub,))
        self.cur.execute("SELECT url FROM public.notification_event_deliveries_due(%s, 100);", (self.holder,))
        self.assertEqual(self.cur.fetchall(), [(None,)])

    def test_removing_the_webhook_s_address_leaves_the_events(self):
        self.as_person(ADMIN_ID, "SELECT public.set_notification_webhook_url(%s);", ("https://hooks.example.net/x",))
        self.subscribe("ERP", ["device.created"])
        dev = self.device()
        self.as_person(ADMIN_ID, "SELECT public.clear_notification_webhook_url();")
        self.assertEqual([state for *_, state in self.deliveries(dev)], ["pending"])

    def test_the_dispatcher_s_read_is_the_service_role_s(self):
        fn = "public.notification_event_deliveries_due(uuid, integer)"
        self.cur.execute("SELECT has_function_privilege('service_role', %s, 'EXECUTE'),"
                         "       has_function_privilege('authenticated', %s, 'EXECUTE'),"
                         "       has_function_privilege('anon', %s, 'EXECUTE');", (fn, fn, fn))
        self.assertEqual(self.cur.fetchone(), (True, False, False))


class ThePrune(OutboxBase):
    def age(self, entity_id, days):
        self.cur.execute("UPDATE public.event_outbox SET recorded_at = now() - make_interval(days => %s)"
                         " WHERE entity_id = %s;", (days, entity_id))

    def test_an_event_is_kept_for_its_retention_read_or_not(self):
        self.cur.execute("SELECT public.event_outbox_retention();")
        self.assertEqual(str(self.cur.fetchone()[0]), "30 days, 0:00:00")
        self.issue_key()
        self.subscribe("ERP", ["device.created"])
        old, young = self.device("Outbox Old"), self.device("Outbox Young")
        self.age(old, 31)
        self.age(young, 29)
        # A reader that passed neither, and one delivery sent: neither changes what is kept.
        self.cur.execute("UPDATE public.notification_deliveries d SET state = 'sent', finished_at = now()"
                         "  FROM public.event_outbox o WHERE o.id = d.outbox_id AND o.entity_id = %s;", (young,))
        self.cur.execute("SELECT public.prune_event_outbox();")
        self.assertGreaterEqual(self.cur.fetchone()[0], 1)
        self.assertEqual((self.events(old), self.events(young)), ([], ["device.created"]))
        self.assertEqual(self.deliveries(old), [], "its deliveries go with it")
        self.assertEqual(len(self.deliveries(young)), 1)

    def test_the_prune_is_scheduled_nightly(self):
        self.cur.execute("SELECT schedule, command FROM cron.job WHERE jobname = 'prune_event_outbox';")
        self.assertEqual(self.cur.fetchone(), ("25 3 * * *", "SELECT public.prune_event_outbox()"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
