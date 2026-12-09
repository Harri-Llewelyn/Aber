/**
 * What notification-dispatch does with one of the platform's events (0373): an event_outbox row
 * queued for one subscription. It goes as a CloudEvents 1.0 event in structured JSON mode, signed as
 * every webhook message is (dispatch.ts), to the subscription's own address, whose host must be on
 * the webhook's allowed hosts. It is retried, and dead after the last attempt, as an alert's message
 * is. Kept free of the database client, as dispatch.ts is.
 */
import { afterFailure, type Deps, hostAllowed, hostOf, type Outcome, post, type Posted, signedHeaders } from "./dispatch.ts";

/** The event, as notification_event_deliveries_due() returns it. */
export interface OutboxEvent {
  /** The CloudEvents id: the same on every retry and for every subscription. */
  id: string;
  /** Its place in the outbox: for one entity, a later change has a larger one. */
  position: number;
  /** As event_outbox_vocabulary() names it, such as device.quarantined. */
  type: string;
  entity_type: string;
  entity_id: string;
  name: string | null;
  causation_id: number | null;
  recorded_at: string;
  /** The audit row: its id, entity, action, actor source, author, time and snapshots. */
  data: Record<string, unknown>;
}

/** One due delivery of an event. `url` is null once its subscription is removed. */
export interface EventDue {
  id: string;
  attempts: number;
  created_at: string;
  url: string | null;
  event: OutboxEvent;
}

/** What an event's delivery needs of the pass: the record, the key and hosts, the network and the clock. */
export type EventDeps = Pick<Deps, "record" | "destination" | "fetch" | "now" | "source" | "dashboard" | "timeoutMs">;

/**
 * Where the dashboard shows what the event is about, as routes.js writes it: a device in Quarantine
 * on that tab, an archived one under the Archived filter. A deleted one has no page.
 */
export function eventPath(event: Pick<OutboxEvent, "type" | "entity_id">): string | null {
  const [kind, what] = event.type.split(".");
  const id = encodeURIComponent(event.entity_id);
  const archived = what === "archived" ? "&lifecycle=archived" : "";
  if (what === "deleted") return null;
  if (kind === "device" && what === "quarantined") return `/devices/quarantine?device=${id}`;
  if (kind === "device") return `/devices?search=${id}${archived}`;
  if (kind === "gateway") return `/gateways?search=${id}${archived}`;
  if (kind === "schema") return `/schemas?search=${id}`;
  return null;
}

function iso(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

/**
 * The event as CloudEvents 1.0 in structured JSON mode. `subject` is the entity's id; `time` is
 * when its audit row was recorded; `causationid`, an extension, is the transaction that wrote it,
 * shared by every event one change made. `data` is the audit row, with the entity's name, the
 * event's position and a link.
 */
export function eventCloudEvent(event: OutboxEvent, source: string, dashboard: string | null): Record<string, unknown> {
  const path = eventPath(event);
  return {
    specversion: "1.0",
    id: event.id,
    source,
    type: `aber.${event.type}`,
    subject: event.entity_id,
    time: iso(event.recorded_at),
    datacontenttype: "application/json",
    ...(event.causation_id == null ? {} : { causationid: String(event.causation_id) }),
    data: {
      ...event.data,
      name: event.name,
      position: event.position,
      link: path && dashboard ? `${dashboard}${path}` : null,
    },
  };
}

/** Why an event cannot go to this address, or null when it can. Never names the address. */
export function eventDestinationProblem(url: string, destination: EventDeps["destination"]): string | null {
  if (!destination.signing_key) return "The webhook has no signing key: issue one on the Settings page.";
  if (hostOf(url) === null) return "The subscription's address is not an http or https URL.";
  if (!hostAllowed(url, destination.allowed_hosts ?? [])) {
    return "The subscription's host is not on the webhook's allowed hosts, so the event was refused.";
  }
  return null;
}

/**
 * One delivery: posted, then recorded. One whose subscription was removed has no address and is
 * dropped. A host not allowed is a failure, retried, so allowing it lets the event through.
 */
export async function deliverEvent(due: EventDue, deps: EventDeps): Promise<Outcome> {
  if (!due.url) {
    await deps.record(due.id, { outcome: "dropped" });
    return "dropped";
  }
  const url = due.url;
  const problem = eventDestinationProblem(url, deps.destination);
  const posted: Posted = problem
    ? { ok: false, status: null, error: problem }
    : await (async () => {
      const body = JSON.stringify(eventCloudEvent(due.event, deps.source, deps.dashboard));
      const timestamp = Math.floor(deps.now().getTime() / 1000);
      const headers = await signedHeaders(deps.destination.signing_key!, due.event.id, timestamp, body);
      return post(url, headers, body, deps.fetch, deps.timeoutMs);
    })();

  if (posted.ok) {
    await deps.record(due.id, { outcome: "sent", status: posted.status });
    return "sent";
  }
  const next = afterFailure("event", due.attempts);
  await deps.record(due.id, { ...next, status: posted.status, error: posted.error });
  return next.outcome;
}
