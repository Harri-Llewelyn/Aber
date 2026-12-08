import { MAX_ATTEMPTS, type Recorded, signature } from "./dispatch.ts";
import { deliverEvent, eventCloudEvent, type EventDeps, type EventDue, eventPath, type OutboxEvent } from "./events.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
  ok(value: unknown, message = "") {
    if (!value) throw new Error(message || `expected a truthy value, got ${JSON.stringify(value)}`);
  },
};

/** A key written as Standard Webhooks writes one, from plain words so it reads as the fixture it is. */
const KEY = `whsec_${btoa("aber-event-test-key-not-a-real-key")}`;
const ERP = "https://erp.example.net/hooks/receiver-path";
const DASHBOARD = "https://aber.example.net";
const DEVICE = "a0d17373-0000-4000-8000-0000000373d1";

const AUDIT = {
  audit_id: 4711,
  entity_type: "devices",
  entity_id: DEVICE,
  action: "UPDATE",
  actor_source: "user",
  changed_by: "a0d17373-0000-4000-8000-0000000373a3",
  recorded_at: "2026-12-08T09:00:00.123456+00:00",
  old_data: { name: "Press 4", is_archived: false },
  new_data: { name: "Press 4", is_archived: true },
};

function event(over: Partial<OutboxEvent> = {}): OutboxEvent {
  return {
    id: "a0d17373-0000-4000-8000-0000000373e1",
    position: 42,
    type: "device.archived",
    entity_type: "devices",
    entity_id: DEVICE,
    name: "Press 4",
    causation_id: 918273,
    recorded_at: "2026-12-08T09:00:00.123456+00:00",
    data: AUDIT,
    ...over,
  };
}

function due(over: Partial<EventDue> = {}): EventDue {
  return {
    id: "a0d17373-0000-4000-8000-0000000373f1",
    attempts: 0,
    created_at: "2026-12-08T09:00:01+00:00",
    url: ERP,
    event: event(),
    ...over,
  };
}

interface Harness {
  deps: EventDeps;
  recorded: Array<{ id: string } & Recorded>;
  posts: Array<{ url: string; init: RequestInit }>;
}

/** A dispatcher with a fake database and a fake network. `answer` is what each post gets back. */
function harness(
  { answer = () => new Response("ok", { status: 202 }), hosts = ["erp.example.net"], key = KEY as string | null }:
    { answer?: () => Response; hosts?: string[]; key?: string | null } = {},
): Harness {
  const h: Harness = { recorded: [], posts: [], deps: null as unknown as EventDeps };
  h.deps = {
    record: (id, r) => {
      h.recorded.push({ id, ...r });
      return Promise.resolve();
    },
    // The webhook's own address is not where an event goes.
    destination: { url: "https://hooks.example.net/x", signing_key: key, allowed_hosts: hosts },
    fetch: ((input: string | URL | Request, init?: RequestInit) => {
      h.posts.push({ url: String(input), init: init ?? {} });
      return Promise.resolve(answer());
    }) as typeof fetch,
    now: () => new Date("2026-12-08T09:00:10Z"),
    source: DASHBOARD,
    dashboard: DASHBOARD,
  };
  return h;
}

Deno.test("an event is a CloudEvents 1.0 event in structured JSON, its subject the entity and its data the audit row", () => {
  assert.equal(eventCloudEvent(event(), DASHBOARD, DASHBOARD), {
    specversion: "1.0",
    id: "a0d17373-0000-4000-8000-0000000373e1",
    source: DASHBOARD,
    type: "aber.device.archived",
    subject: DEVICE,
    time: "2026-12-08T09:00:00.123Z",
    datacontenttype: "application/json",
    causationid: "918273",
    data: { ...AUDIT, name: "Press 4", position: 42, link: `${DASHBOARD}/devices?search=${DEVICE}&lifecycle=archived` },
  });
});

Deno.test("without a dashboard address the source is the caller's and there is no link; without a causation id, no extension", () => {
  const ce = eventCloudEvent(event({ causation_id: null }), "urn:aber", null);
  assert.equal([ce.source, (ce.data as { link: unknown }).link, "causationid" in ce], ["urn:aber", null, false]);
});

Deno.test("each event links to the page routes.js shows it on, and a deleted one to none", () => {
  const path = (type: string) => eventPath({ type, entity_id: DEVICE });
  assert.equal(path("device.created"), `/devices?search=${DEVICE}`);
  assert.equal(path("device.quarantined"), `/devices/quarantine?device=${DEVICE}`);
  assert.equal(path("device.restored"), `/devices?search=${DEVICE}`);
  assert.equal(path("gateway.archived"), `/gateways?search=${DEVICE}&lifecycle=archived`);
  assert.equal(path("gateway.credential_issued"), `/gateways?search=${DEVICE}`);
  assert.equal(path("schema.created"), `/schemas?search=${DEVICE}`);
  assert.equal([path("device.deleted"), path("gateway.deleted")], [null, null]);
});

Deno.test("an event is posted once to its subscription's address, signed with the event's id, and recorded sent", async () => {
  const h = harness();
  assert.equal(await deliverEvent(due(), h.deps), "sent");
  assert.equal(h.posts.length, 1);
  const { url, init } = h.posts[0];
  assert.equal([url, init.method, init.redirect], [ERP, "POST", "manual"]);
  const headers = init.headers as Record<string, string>;
  const body = init.body as string;
  assert.equal(headers["Content-Type"], "application/cloudevents+json; charset=utf-8");
  // The id a receiver drops a repeat by is the event's, the same on each retry and for each subscription.
  assert.equal([headers["webhook-id"], headers["webhook-timestamp"]], ["a0d17373-0000-4000-8000-0000000373e1", "1796720410"]);
  assert.equal(headers["webhook-signature"], await signature(KEY, "a0d17373-0000-4000-8000-0000000373e1", 1796720410, body));
  assert.equal(JSON.parse(body).type, "aber.device.archived");
  assert.equal(h.recorded, [{ id: "a0d17373-0000-4000-8000-0000000373f1", outcome: "sent", status: 202 }]);
});

Deno.test("a host not on the allowed hosts is refused before anything is posted, and retried", async () => {
  const h = harness({ hosts: ["hooks.example.net"] });
  assert.equal(await deliverEvent(due(), h.deps), "failed");
  assert.equal(h.posts.length, 0, "nothing posted");
  assert.equal(h.recorded[0], {
    id: "a0d17373-0000-4000-8000-0000000373f1",
    outcome: "failed",
    retrySeconds: 30,
    status: null,
    error: "The subscription's host is not on the webhook's allowed hosts, so the event was refused.",
  });
});

Deno.test("no signing key is a failure that says so, and nothing is posted", async () => {
  const h = harness({ key: null });
  await deliverEvent(due(), h.deps);
  assert.equal([h.posts.length, h.recorded[0].error], [0, "The webhook has no signing key: issue one on the Settings page."]);
});

Deno.test("a removed subscription's delivery has no address and is dropped unposted", async () => {
  const h = harness();
  assert.equal(await deliverEvent(due({ url: null }), h.deps), "dropped");
  assert.equal([h.posts.length, h.recorded], [0, [{ id: "a0d17373-0000-4000-8000-0000000373f1", outcome: "dropped" }]]);
});

Deno.test("a failed event backs off as an alert's message does, and is dead after the tenth attempt", async () => {
  const h = harness({ answer: () => new Response("down", { status: 503 }) });
  const outcomes: string[] = [];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    outcomes.push(await deliverEvent(due({ attempts: attempt }), h.deps));
  }
  assert.equal(outcomes, [...Array(MAX_ATTEMPTS - 1).fill("failed"), "dead"]);
  assert.equal(h.recorded.map((r) => r.retrySeconds ?? null), [30, 60, 120, 240, 480, 960, 1920, 3600, 3600, null]);
  assert.equal(h.recorded[0].error, "The receiver answered 503.");
  assert.equal(h.posts.length, MAX_ATTEMPTS);
  const ids = new Set(h.posts.map((p) => (p.init.headers as Record<string, string>)["webhook-id"]));
  assert.ok(ids.size === 1, "every retry carries the same id");
});
