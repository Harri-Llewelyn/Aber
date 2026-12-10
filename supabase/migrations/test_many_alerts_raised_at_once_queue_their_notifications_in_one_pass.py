# suite:
#   lanes: db
#   why: 0383 -- one statement of many alerts queues one firing message for each channel that carries
#     each, and one statement that resolves them a resolve on each channel each was queued its firing
#     message on, as 0247 and 0262 queued them row by row; the channels are asked once for each kind of
#     alert, not once for each row (counted, not timed); a status that did not change queues nothing;
#     and while a boot has put the per-row body back, before 0383 runs again, each message is queued
#     once.

"""
Many alerts raised at once queue their notifications in one pass (0383).

    python supabase/migrations/test_many_alerts_raised_at_once_queue_their_notifications_in_one_pass.py

Requires a migrated Supabase database (54322 by default; `npm run test:db` starts a throwaway one).

What is held here:

  * One statement, many alerts. Each new firing alert is queued a firing message on each channel that
    carries it: the webhook unless it is about a machine identity, email when a role is told (about a
    machine identity only if Administrators are), each on its own route. A row that arrives resolved
    queues nothing. One UPDATE that resolves them queues a resolve on each channel each was queued its
    firing message on, though the route has been raised since. One that fires an occurrence again
    queues its firing message once.
  * Asked once. Through 200 alerts of two kinds in one statement, the queue's function runs once and
    notification_channel_reaches() four times: once for each channel and kind. Counted with
    track_functions, which counts each call of a function that is not inlined.
  * Nothing changed, nothing queued: a repeat upsert, a stamp and an acknowledgement.
  * A boot. 0247 and 0262 declare the row trigger's function with its old body before this file runs
    again, so for that while a row is queued by both. Each message is still queued once, and email,
    which 0247's body does not know, is not missed.
  * The row trigger 0247 keeps queues nothing: with the statement triggers off, nothing is queued.

EVERY TEST ROLLS BACK. platform_alerts is in the realtime publication, and a committed queue row
would ask pg_net for a pass.
"""
import json
import os
import pathlib
import re
import unittest

import psycopg2
from psycopg2.extras import Json

DB_HOST = os.getenv("SUPABASE_DB_HOST", os.getenv("DB_HOST", "localhost"))
DB_PORT = os.getenv("SUPABASE_DB_PORT", "54322")
DB_NAME = os.getenv("SUPABASE_DB_NAME", "postgres")
DB_USER = os.getenv("SUPABASE_DB_USER", "postgres")
DB_PASSWORD = os.getenv("SUPABASE_DB_PASSWORD", os.getenv("DB_PASSWORD", "postgres"))

ADMIN_ID = "a0d17383-0000-4000-8000-0000000383a3"
PRINCIPAL_ID = "a0d17383-0000-4000-8000-0000000383d1"
WEBHOOK_URL = "https://hooks.example.net/receiver/path-issued-by-the-receiver"
MIGRATIONS = pathlib.Path(__file__).resolve().parent

# Many alerts in one statement, each row given as (fingerprint, entity_type, severity, status).
MANY = """
    INSERT INTO public.platform_alerts (fingerprint, entity_type, entity_id, sparkplug_id, alert_name, severity,
                                        status, summary, starts_at, ends_at, labels)
    SELECT a.fingerprint, a.entity_type, CASE WHEN a.entity_type = 'service_identity' THEN %(principal)s::uuid END,
           CASE WHEN a.entity_type IN ('device', 'gateway') THEN 'dev0383000000000400080000' END,
           'Test_0383', a.severity, a.status, 'summary', '2026-12-10T09:00:00Z',
           CASE WHEN a.status = 'resolved' THEN '2026-12-10T09:30:00Z'::timestamptz END, '{}'::jsonb
      FROM jsonb_to_recordset(%(alerts)s) AS a(fingerprint text, entity_type text, severity text, status text)
    RETURNING fingerprint, id;
"""

# What grafana-alert-webhook upserts, as PostgREST's merge-duplicates writes it.
UPSERT = """
    INSERT INTO public.platform_alerts (fingerprint, entity_type, sparkplug_id, alert_name, severity, status, summary,
                                        starts_at, ends_at, rule_uid, labels, last_confirmed_at)
    VALUES (%(fingerprint)s, 'device', 'dev0383000000000400080000', 'Device Offline', 'warning', %(status)s, 'summary',
            '2026-12-10T09:00:00Z', %(ends_at)s, 'aber-device-offline', '{}'::jsonb, now())
    ON CONFLICT (fingerprint, starts_at) DO UPDATE SET
        severity = EXCLUDED.severity, status = EXCLUDED.status, summary = EXCLUDED.summary,
        ends_at = EXCLUDED.ends_at, labels = EXCLUDED.labels, last_confirmed_at = EXCLUDED.last_confirmed_at
    RETURNING id
"""


def get_connection():
    conn = psycopg2.connect(host=DB_HOST, port=DB_PORT, dbname=DB_NAME, user=DB_USER, password=DB_PASSWORD)
    conn.autocommit = False
    return conn


def released_body(prefix):
    """The row trigger's function as a released file declares it, which a boot puts back before 0383."""
    text = next(MIGRATIONS.glob(f"{prefix}_*.sql")).read_text(encoding="utf-8")
    return re.search(r"^CREATE OR REPLACE FUNCTION public\.queue_platform_alert_notifications\(\).*?^\$\$;$",
                     text, re.M | re.S).group(0)


class QueueBase(unittest.TestCase):
    def setUp(self):
        self.conn = get_connection()
        self.cur = self.conn.cursor()
        self.cur.execute("SELECT to_regprocedure('public.queue_platform_alerts_inserted()') IS NOT NULL;")
        if not self.cur.fetchone()[0]:
            self.skipTest("0383 is not applied to this database")
        self.cur.execute("SELECT id FROM public.roles WHERE name = 'Administrator';")
        role = self.cur.fetchone()[0]
        self.cur.execute("INSERT INTO auth.users (id, email, encrypted_password, created_at)"
                         " VALUES (%s, 'admin@queue.test', 'not-a-real-hash', now()) ON CONFLICT (id) DO NOTHING;", (ADMIN_ID,))
        self.cur.execute("INSERT INTO public.user_roles (user_id, role_id) VALUES (%s, %s) ON CONFLICT DO NOTHING;",
                         (ADMIN_ID, role))
        # A clean slate inside the transaction: no webhook, email off, and the seeded routes.
        self.cur.execute("DELETE FROM vault.secrets WHERE name IN"
                         " ('notification_webhook_url', 'notification_webhook_signing_key');")
        self.cur.execute("UPDATE public.system_settings SET value = '\"warning\"'"
                         " WHERE key IN ('notifications.email_min_severity', 'notifications.webhook_min_severity');")
        self.cur.execute("UPDATE public.system_settings SET value = '[]' WHERE key = 'notifications.email_roles';")
        self.cur.execute("UPDATE public.system_settings SET value = '[\"hooks.example.net\"]'"
                         " WHERE key = 'notifications.webhook_allowed_hosts';")

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def as_admin(self, sql, args=()):
        self.cur.execute("SELECT set_config('role', 'authenticated', true);")
        self.cur.execute("SELECT set_config('request.jwt.claims', %s, true);",
                         (json.dumps({"sub": ADMIN_ID, "role": "authenticated", "email": "admin@queue.test"}),))
        self.cur.execute(sql, args)
        self.cur.execute("RESET ROLE;")
        self.cur.execute("SELECT set_config('request.jwt.claims', '', true);")

    def configure_webhook(self):
        self.as_admin("SELECT public.set_notification_webhook_url(%s);", (WEBHOOK_URL,))
        self.as_admin("SELECT public.issue_notification_signing_key();")

    def tell(self, *roles):
        self.cur.execute("UPDATE public.system_settings SET value = %s WHERE key = 'notifications.email_roles';",
                         (Json(list(roles)),))

    def route(self, channel, severity):
        self.cur.execute("UPDATE public.system_settings SET value = %s WHERE key = %s;",
                         (Json(severity), f"notifications.{channel}_min_severity"))

    def raise_many(self, alerts):
        """alerts: (fingerprint, entity_type, severity, status) each, in one statement. Returns {fingerprint: id}."""
        rows = [dict(zip(("fingerprint", "entity_type", "severity", "status"), a)) for a in alerts]
        self.cur.execute(MANY, {"alerts": Json(rows), "principal": PRINCIPAL_ID})
        return dict(self.cur.fetchall())

    def upsert(self, fingerprint, status="firing"):
        self.cur.execute(UPSERT, {"fingerprint": fingerprint, "status": status,
                                  "ends_at": "2026-12-10T09:30:00Z" if status == "resolved" else None})
        return self.cur.fetchone()[0]

    def queued(self, ids):
        """{id: sorted (channel, event)} for each alert given."""
        self.cur.execute("SELECT alert_id, channel, event FROM public.notification_deliveries WHERE alert_id = ANY (%s::uuid[])"
                         " ORDER BY alert_id, channel, event;", (list(ids),))
        out = {i: [] for i in ids}
        for alert_id, channel, event in self.cur.fetchall():
            out[alert_id].append((channel, event))
        return out

    def every_channel(self):
        self.configure_webhook()
        self.tell("Shopfloor_Manager", "Administrator")


def kinds():
    """Every subject and severity, firing, and one of each subject that arrives resolved."""
    out = []
    for subject in ("device", "gateway", "platform", "service_identity"):
        for severity in ("info", "warning", "critical"):
            out.append((f"fp-0383-{subject}-{severity}", subject, severity, "firing"))
        out.append((f"fp-0383-{subject}-resolved", subject, "critical", "resolved"))
    return out


def expected(entity_type, severity, status, webhook_from="warning", email_from="warning", email=True):
    """What 0262's per-row queue gave one alert: the channels that carry it, each on its own route."""
    order = ["info", "warning", "critical"]
    if status != "firing":
        return []
    out = []
    if email and order.index(severity) >= order.index(email_from):
        out.append(("email", "firing"))
    if entity_type != "service_identity" and order.index(severity) >= order.index(webhook_from):
        out.append(("webhook", "firing"))
    return out


class OneStatementOfManyAlerts(QueueBase):
    def test_each_alert_is_queued_on_each_channel_that_carries_it(self):
        self.every_channel()
        self.route("webhook", "critical")
        ids = self.raise_many(kinds())
        queued = self.queued(ids.values())
        for fingerprint, subject, severity, status in kinds():
            with self.subTest(fingerprint=fingerprint):
                self.assertEqual(queued[ids[fingerprint]], expected(subject, severity, status, webhook_from="critical"))

    def test_a_machine_identity_s_alert_goes_by_email_only_when_administrators_are_told(self):
        self.configure_webhook()
        self.tell("Shopfloor_Manager")
        ids = self.raise_many(kinds())
        queued = self.queued(ids.values())
        machine = ids["fp-0383-service_identity-critical"]
        self.assertEqual(queued[machine], [], "no Administrator is told, so no one told may read it")
        self.assertEqual(queued[ids["fp-0383-device-critical"]], [("email", "firing"), ("webhook", "firing")])

    def test_nothing_is_queued_on_a_channel_that_is_not_configured(self):
        ids = self.raise_many(kinds())
        self.assertEqual({i: q for i, q in self.queued(ids.values()).items() if q}, {})

    def test_one_statement_that_resolves_them_follows_each_channel_s_firing_message(self):
        self.every_channel()
        ids = self.raise_many(kinds())
        before = self.queued(ids.values())
        # A route raised in between does not leave a receiver holding an alert that never ends.
        self.route("webhook", "critical")
        self.route("email", "critical")
        self.cur.execute("UPDATE public.platform_alerts SET status = 'resolved', ends_at = '2026-12-10T09:30:00Z'"
                         " WHERE id = ANY (%s::uuid[]) AND status = 'firing';", (list(ids.values()),))
        after = self.queued(ids.values())
        for fingerprint, alert_id in ids.items():
            with self.subTest(fingerprint=fingerprint):
                fired = [c for c, e in before[alert_id] if e == "firing"]
                self.assertEqual(after[alert_id], sorted([(c, "firing") for c in fired] + [(c, "resolved") for c in fired]))

    def test_an_occurrence_that_fires_again_is_queued_its_firing_message_once(self):
        self.every_channel()
        ids = self.raise_many([("fp-0383-again", "device", "warning", "firing"),
                               ("fp-0383-late", "device", "warning", "resolved")])
        for status in ("resolved", "firing", "resolved", "firing"):
            self.cur.execute("UPDATE public.platform_alerts SET status = %s,"
                             " ends_at = CASE WHEN %s = 'resolved' THEN '2026-12-10T09:30:00Z'::timestamptz END"
                             " WHERE id = ANY (%s::uuid[]);", (status, status, list(ids.values())))
        queued = self.queued(ids.values())
        both = [("email", "firing"), ("email", "resolved"), ("webhook", "firing"), ("webhook", "resolved")]
        self.assertEqual(queued[ids["fp-0383-again"]], both)
        # Never announced when it arrived resolved; announced once it fired.
        self.assertEqual(queued[ids["fp-0383-late"]], both)


class AskedOnce(QueueBase):
    def calls(self, signature):
        self.cur.execute("SELECT coalesce(pg_stat_get_xact_function_calls(%s::regprocedure::oid), 0);", (signature,))
        return self.cur.fetchone()[0]

    def test_the_channels_are_asked_once_for_each_kind_of_alert_not_each_row(self):
        self.every_channel()
        self.cur.execute("SET LOCAL track_functions = 'all';")
        counted = ("public.queue_platform_alerts_inserted()", "public.queue_platform_alerts_updated()",
                   "public.notification_channels_carrying(text, text)", "public.notification_channel_reaches(text, text)",
                   "public.notification_channel_is_configured(text)")
        start = {f: self.calls(f) for f in counted}
        ids = self.raise_many([(f"fp-0383-many-{n}", "device", "warning" if n % 2 else "critical", "firing")
                               for n in range(200)])
        self.cur.execute("UPDATE public.platform_alerts SET status = 'resolved', ends_at = '2026-12-10T09:30:00Z'"
                         " WHERE id = ANY (%s::uuid[]);", (list(ids.values()),))
        took = {f: self.calls(f) - start[f] for f in counted}
        self.assertEqual(sum(len(q) for q in self.queued(ids.values()).values()), 800, "four messages for each alert")
        self.assertEqual(took, {
            "public.queue_platform_alerts_inserted()": 1,
            "public.queue_platform_alerts_updated()": 1,
            # Two kinds (warning, critical), each asked once, each of two channels.
            "public.notification_channels_carrying(text, text)": 2,
            "public.notification_channel_reaches(text, text)": 4,
            "public.notification_channel_is_configured(text)": 4,
        })


class NothingChangedNothingQueued(QueueBase):
    def test_a_repeat_a_stamp_and_an_acknowledgement_queue_nothing(self):
        self.every_channel()
        alert_id = self.upsert("fp-0383-repeat")
        self.upsert("fp-0383-repeat")
        self.cur.execute("UPDATE public.platform_alerts SET last_confirmed_at = now() + interval '1 minute' WHERE id = %s;",
                         (alert_id,))
        self.cur.execute("UPDATE public.platform_alerts SET acknowledged_at = now(), acknowledged_by = %s,"
                         " acknowledgement_reason = 'investigating' WHERE id = %s;", (ADMIN_ID, alert_id))
        self.assertEqual(self.queued([alert_id])[alert_id], [("email", "firing"), ("webhook", "firing")])

    def test_an_upsert_that_resolves_queues_its_resolve_once(self):
        self.every_channel()
        alert_id = self.upsert("fp-0383-upsert")
        self.upsert("fp-0383-upsert", status="resolved")
        self.upsert("fp-0383-upsert", status="resolved")
        self.assertEqual(self.queued([alert_id])[alert_id],
                         [("email", "firing"), ("email", "resolved"), ("webhook", "firing"), ("webhook", "resolved")])


class ABoot(QueueBase):
    """A boot puts 0247's and then 0262's row body back, and this file empties it again."""

    def boot_to(self, prefix):
        self.cur.execute(released_body(prefix))

    def test_while_the_row_body_is_back_each_message_is_queued_once(self):
        self.every_channel()
        for prefix in ("0247", "0262"):
            with self.subTest(body=prefix):
                self.cur.execute("SAVEPOINT boot;")
                self.boot_to(prefix)
                ids = self.raise_many(kinds())
                self.cur.execute("UPDATE public.platform_alerts SET status = 'resolved', ends_at = '2026-12-10T09:30:00Z'"
                                 " WHERE id = ANY (%s::uuid[]) AND status = 'firing';", (list(ids.values()),))
                queued = self.queued(ids.values())
                for fingerprint, subject, severity, status in kinds():
                    fired = expected(subject, severity, status)
                    self.assertEqual(queued[ids[fingerprint]], sorted(fired + [(c, "resolved") for c, _ in fired]),
                                     fingerprint)
                self.cur.execute("ROLLBACK TO SAVEPOINT boot;")

    def test_the_row_trigger_0247_keeps_queues_nothing(self):
        self.every_channel()
        self.cur.execute("ALTER TABLE public.platform_alerts DISABLE TRIGGER trg_platform_alerts_queue_inserted;"
                         "ALTER TABLE public.platform_alerts DISABLE TRIGGER trg_platform_alerts_queue_updated;")
        ids = self.raise_many(kinds())
        self.assertEqual({i: q for i, q in self.queued(ids.values()).items() if q}, {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
