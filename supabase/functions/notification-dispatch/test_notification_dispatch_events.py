# suite:
#   lanes: stack
#   why: The platform's events end to end (0373): a device added with psql is written to the outbox
#     in its transaction, queued for the subscription that names it, and reaches a receiver pod as a
#     CloudEvents event signed with the Standard Webhooks headers; a change rolled back sends
#     nothing, and a change no subscription names is not sent. Subscribes the receiver as the
#     database owner and puts back what the stack held. Needs kubectl, the functions image with
#     events.ts, and NetworkPolicies off.

"""
The platform's events (0373), against the live stack: an event reaches its subscription, signed.

WHAT IS UNDER TEST, end to end: a device written with psql writes its Audit Trail row, whose trigger
writes the event to event_outbox and queues a delivery for each subscription that names it; the
queued row asks notification-dispatch for a pass, and the pass posts the event to the subscription's
address, signed under the webhook's key. A transaction rolled back leaves no event to send.

THE RECEIVER is a pod of the ingestion image, as test_notification_dispatch.py's is, under another
name. The functions pod reaches it by its pod IP, which is also the one allowed host. A stack with
networkPolicy.enabled needs an extraEgress rule from supabase-functions to that pod, and is skipped.

THE SUBSCRIPTION IS WRITTEN AS THE DATABASE OWNER, with psql in the database's pod: the dev
Administrator has a second factor, so no script signs in as one to call save_event_subscription().
What the stack held (the signing key and the allowed hosts) is put back afterwards, and every device
and subscription this file wrote is deleted, with its events and their deliveries. The settings
change and its restoration each leave an Audit Trail row, as any change of a setting does, and so
does each device this file adds and deletes.

    SUPABASE_PUBLISHABLE_KEY=... SUPABASE_SERVICE_ROLE_KEY=... \\
      python supabase/functions/notification-dispatch/test_notification_dispatch_events.py
"""
import base64
import json
import os
import secrets
import sys
import time
import unittest
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "test-harness"))
import stack_exec  # noqa: E402  -- kubectl exec into the release's pods
from test_notification_dispatch import (  # noqa: E402  -- the receiver and the helpers, as that suite has them
    PUBLISHABLE_KEY, RECEIVER_PY, SERVICE_ROLE_KEY, kubectl, literal, psql, signature,
)

RECEIVER = "notification-dispatch-events-receiver"
PORT = 8080
PREFIX = "Outbox stack test"
WAIT_SECONDS = int(os.getenv("NOTIFICATION_WAIT_SECONDS", "60"))
HOSTS_KEY = "notifications.webhook_allowed_hosts"
KEY_NAME = "notification_webhook_signing_key"
TYPES = ["device.created", "device.archived"]


@unittest.skipIf(not SERVICE_ROLE_KEY or not PUBLISHABLE_KEY, "SUPABASE_SERVICE_ROLE_KEY and SUPABASE_PUBLISHABLE_KEY must be set")
class AnEventReachesItsSubscription(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not stack_exec.running("supabase-db"):
            raise unittest.SkipTest(f"{stack_exec.describe('supabase-db')} is not running")
        if psql("SELECT to_regclass('public.event_outbox') IS NOT NULL") != "t":
            raise unittest.SkipTest("0373 is not applied on this stack")
        if "default-deny" in kubectl("get", "networkpolicy", "-o", "name", check=False):
            raise unittest.SkipTest("NetworkPolicies are on: the functions pod needs an extraEgress rule to the receiver")

        cls.saved_hosts = psql(f"SELECT value::text FROM public.system_settings WHERE key = {literal(HOSTS_KEY)}")
        cls.saved_key = psql(f"SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = {literal(KEY_NAME)}") or None
        cls.subscription = None

        # Class clean-ups, last first, which Python also runs when setUpClass raises.
        cls.addClassCleanup(stack_exec.remove_probe, RECEIVER)
        started = stack_exec.run_probe(
            RECEIVER, stack_exec.default_probe_image(),
            "python -c \"import base64; exec(base64.b64decode('" + base64.b64encode(RECEIVER_PY.encode()).decode() + "'))\"",
            component="ingestion")
        if started.returncode != 0:
            raise unittest.SkipTest(f"the receiver pod did not start: {started.stderr.strip()}")
        kubectl("wait", "--for=condition=Ready", f"pod/{RECEIVER}", "--timeout=120s")
        cls.receiver_ip = kubectl("get", f"pod/{RECEIVER}", "-o", "jsonpath={.status.podIP}").strip()

        # The key every post is signed with, the receiver's host allowed, and one subscription to it.
        cls.key = "whsec_" + base64.b64encode(secrets.token_bytes(32)).decode()
        cls.url = f"http://{cls.receiver_ip}:{PORT}/events/{uuid.uuid4().hex}"
        cls.addClassCleanup(cls.put_back)
        cls.set_key(cls.key)
        psql("UPDATE public.system_settings SET value = " + literal(json.dumps([cls.receiver_ip]))
             + f"::jsonb WHERE key = {literal(HOSTS_KEY)}")
        cls.subscription = psql(
            "INSERT INTO public.event_subscriptions (name, event_types)"
            f" VALUES ({literal(PREFIX + ' ' + uuid.uuid4().hex[:8])}, ARRAY[{', '.join(literal(t) for t in TYPES)}])"
            " RETURNING id").splitlines()[0]
        psql(f"SELECT vault.create_secret({literal(cls.url)}, public.event_subscription_url_name({literal(cls.subscription)}),"
             " 'test_notification_dispatch_events.py')")

    @classmethod
    def put_back(cls):
        # A device deleted writes its own event, so the events go after the devices.
        psql(f"DELETE FROM public.devices WHERE name LIKE {literal(PREFIX + '%')}")
        psql(f"DELETE FROM public.event_outbox WHERE subject_name LIKE {literal(PREFIX + '%')}")
        if cls.subscription:
            psql(f"DELETE FROM vault.secrets WHERE name = public.event_subscription_url_name({literal(cls.subscription)})")
            psql(f"DELETE FROM public.event_subscriptions WHERE id = {literal(cls.subscription)}")
        if cls.saved_hosts:
            psql(f"UPDATE public.system_settings SET value = {literal(cls.saved_hosts)}::jsonb WHERE key = {literal(HOSTS_KEY)}"
                 f" AND value IS DISTINCT FROM {literal(cls.saved_hosts)}::jsonb")
        cls.set_key(cls.saved_key)

    @classmethod
    def set_key(cls, value):
        psql(f"DELETE FROM vault.secrets WHERE name = {literal(KEY_NAME)}")
        if value:
            psql(f"SELECT vault.create_secret({literal(value)}, {literal(KEY_NAME)}, 'test_notification_dispatch_events.py')")

    # -- helpers -------------------------------------------------------------------------------
    def device(self, label):
        name = f"{PREFIX} {label} {uuid.uuid4().hex[:8]}"
        return psql(f"INSERT INTO public.devices (name) VALUES ({literal(name)}) RETURNING id").splitlines()[0], name

    def received(self, subject=None, event_type=None):
        out = []
        for line in kubectl("logs", f"pod/{RECEIVER}", check=False).splitlines():
            try:
                request = json.loads(line)
                event = json.loads(request["body"])
            except (ValueError, KeyError):
                continue
            if subject and event.get("subject") != subject:
                continue
            if event_type and event.get("type") != event_type:
                continue
            out.append((request, event))
        return out

    def wait_for(self, subject, event_type):
        deadline = time.time() + WAIT_SECONDS
        while time.time() < deadline:
            got = self.received(subject, event_type)
            if got:
                return got
            time.sleep(2)
        self.fail(f"no {event_type} about {subject} reached the receiver in {WAIT_SECONDS}s; its deliveries are "
                  + psql("SELECT string_agg(o.type || ':' || d.state || ':' || coalesce(d.last_error, ''), ', ')"
                         " FROM public.notification_deliveries d JOIN public.event_outbox o ON o.id = d.outbox_id"
                         f" WHERE o.entity_id = {literal(subject)}"))

    # -- the tests -----------------------------------------------------------------------------
    def test_a_device_added_arrives_signed_as_its_audit_row(self):
        device_id, name = self.device("added")
        request, event = self.wait_for(device_id, "aber.device.created")[0]
        headers = request["headers"]
        self.assertTrue(request["path"].startswith("/events/"), "posted to the subscription's address, path and all")
        self.assertTrue(headers["content-type"].startswith("application/cloudevents+json"))
        self.assertEqual(headers["webhook-id"], event["id"])
        self.assertEqual(headers["webhook-signature"],
                         signature(self.key, headers["webhook-id"], headers["webhook-timestamp"], request["body"]))
        outbox = psql("SELECT event_id || '|' || causation_id || '|' || (data ->> 'audit_id') FROM public.event_outbox"
                      f" WHERE entity_id = {literal(device_id)} AND type = 'device.created'")
        event_id, causation, audit_id = outbox.split("|")
        self.assertEqual([event["id"], event["causationid"], str(event["data"]["audit_id"])], [event_id, causation, audit_id])
        self.assertEqual(psql(f"SELECT causation_id FROM public.audit_trail WHERE id = {audit_id}"), causation,
                         "the event and its audit row were written by one transaction")
        self.assertEqual([event["specversion"], event["datacontenttype"], event["data"]["action"], event["data"]["name"]],
                         ["1.0", "application/json", "INSERT", name])
        deadline = time.time() + WAIT_SECONDS
        while time.time() < deadline and psql(
                "SELECT d.state FROM public.notification_deliveries d JOIN public.event_outbox o ON o.id = d.outbox_id"
                f" WHERE o.entity_id = {literal(device_id)}") != "sent":
            time.sleep(2)
        self.assertEqual(psql("SELECT d.state FROM public.notification_deliveries d JOIN public.event_outbox o"
                              f" ON o.id = d.outbox_id WHERE o.entity_id = {literal(device_id)}"), "sent")

    def test_a_change_rolled_back_sends_nothing(self):
        name = f"{PREFIX} rolled back {uuid.uuid4().hex[:8]}"
        psql(f"BEGIN; INSERT INTO public.devices (name) VALUES ({literal(name)}); ROLLBACK;")
        # One that commits after it, so a pass has run past where the first would have been.
        later, _ = self.device("after the rollback")
        self.wait_for(later, "aber.device.created")
        self.assertEqual([e for _, e in self.received(event_type="aber.device.created") if e["data"].get("name") == name], [])
        self.assertEqual(psql(f"SELECT count(*) FROM public.event_outbox WHERE subject_name = {literal(name)}"), "0")

    def test_only_the_events_a_subscription_names_are_sent(self):
        device_id, _ = self.device("renamed and archived")
        self.wait_for(device_id, "aber.device.created")
        psql(f"UPDATE public.devices SET name = name || ' renamed' WHERE id = {literal(device_id)}")
        psql(f"UPDATE public.devices SET is_archived = true WHERE id = {literal(device_id)}")
        _, archived = self.wait_for(device_id, "aber.device.archived")[0]
        self.assertTrue(archived["data"]["link"] is None or archived["data"]["link"].endswith("&lifecycle=archived"))
        self.assertEqual([e["type"] for _, e in self.received(device_id)], ["aber.device.created", "aber.device.archived"],
                         "a rename is no event, and each event arrives once")


if __name__ == "__main__":
    unittest.main(verbosity=2)
