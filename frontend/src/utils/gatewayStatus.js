/**
 * Gateway heartbeat helpers. Ingestion stamps `gateways.last_heartbeat` on every node-level
 * message; a gateway that stops beating never gets an OFFLINE write, so freshness is derived on
 * read. Mirrors public.gateway_status; check 2 of scripts/check-mirror-drift.mjs asserts that the
 * threshold and the PENDING states agree with ensure_gateway_status_view().
 */

import { formatBytes as formatBytesBase, formatDuration, NO_VALUE } from './format';
import { gatewayUrl } from '../routes';

// The gateway appliance's flow beats every 30s; allow three missed beats before calling it stale.
export const HEARTBEAT_STALE_MS = 90_000;

/**
 * The two states a remote gateway passes through before it has published: PENDING_ENROLLMENT (a
 * bundle issued, not redeemed) and AWAITING_BIRTH (enrolled and holding a credential, no NBIRTH
 * yet). Both are cleared by the first heartbeat, since process_node_message() writes `status`
 * unconditionally.
 */
export const GATEWAY_STATUS_PENDING_ENROLMENT = 'PENDING_ENROLLMENT';
export const GATEWAY_STATUS_AWAITING_BIRTH = 'AWAITING_BIRTH';

const PENDING_STATUSES = new Set([
  GATEWAY_STATUS_PENDING_ENROLMENT,
  GATEWAY_STATUS_AWAITING_BIRTH,
]);

/** Is this gateway mid-enrolment rather than in service or in trouble? */
export function isGatewayPending(gateway) {
  return PENDING_STATUSES.has(gateway?.status);
}

/**
 * The Playback gateway's two states, derived on read and never stored: it publishes only while a
 * playback runs, so between playbacks it is idle, not offline.
 */
export const GATEWAY_STATUS_PLAYING_BACK = 'PLAYING_BACK';
export const GATEWAY_STATUS_IDLE = 'IDLE';

/** Human labels for the SCREAMING_SNAKE wire values. */
export const GATEWAY_STATUS_LABELS = {
  [GATEWAY_STATUS_PENDING_ENROLMENT]: 'AWAITING SETUP',
  [GATEWAY_STATUS_AWAITING_BIRTH]: 'ENROLLED — NO DATA YET',
  [GATEWAY_STATUS_PLAYING_BACK]: 'PLAYING BACK',
  [GATEWAY_STATUS_IDLE]: 'IDLE',
  OFFLINE: 'OFFLINE',
};

export function isHeartbeatStale(lastHeartbeat, now = Date.now()) {
  if (!lastHeartbeat) return false;
  const ts = new Date(lastHeartbeat).getTime();
  if (Number.isNaN(ts)) return false;
  return now - ts > HEARTBEAT_STALE_MS;
}

/**
 * Status to display: the stored status, downgraded to STALE when the heartbeat has aged out. The
 * pending states short-circuit ahead of the staleness check: a re-enrolled gateway carries the old
 * heartbeat from its previous life and would otherwise render STALE while waiting for its first
 * message.
 */
export function gatewayLiveStatus(gateway, now = Date.now()) {
  const status = gateway?.status || 'OFFLINE';
  if (PENDING_STATUSES.has(status)) return status;
  if (status === 'OFFLINE') return 'OFFLINE';
  if (!gateway?.last_heartbeat) return status;
  return isHeartbeatStale(gateway.last_heartbeat, now) ? 'STALE' : status;
}

export function isGatewayOnline(gateway, now = Date.now()) {
  return gatewayLiveStatus(gateway, now) === 'ONLINE';
}

/**
 * The status the Gateways page prints and filters on. The Playback gateway reads PLAYING_BACK while
 * its heartbeat is fresh (the playback worker publishes as it only during a playback) and IDLE
 * otherwise; every other gateway reads gatewayLiveStatus().
 */
export function gatewayDisplayStatus(gateway, now = Date.now()) {
  const live = gatewayLiveStatus(gateway, now);
  if (!gateway?.is_shadow) return live;
  return live === 'ONLINE' ? GATEWAY_STATUS_PLAYING_BACK : GATEWAY_STATUS_IDLE;
}

/**
 * Whether this gateway wants an operator's attention. Not `live_status !== 'ONLINE'`: a gateway
 * waiting for its bundle to be carried to a machine is not a fault. Archived gateways are excluded.
 */
export function gatewayNeedsAttention(gateway, now = Date.now()) {
  if (!gateway || gateway.is_archived) return false;
  if (isGatewayPending(gateway)) return false;
  return gatewayLiveStatus(gateway, now) !== 'ONLINE';
}

/**
 * A gateway's RecordChip, as `<RecordChip {...gatewayChipProps(g)} />`: it opens the gateway on the
 * Gateways page, and its dot is its live status. One that needs attention says so in words as well
 * (OFFLINE, STALE); one still being set up is a ring, an unfinished task rather than a fault.
 */
export function gatewayChipProps(gateway, now = Date.now()) {
  const live = gatewayLiveStatus(gateway, now);
  const archived = !!gateway?.is_archived;
  const pending = !archived && PENDING_STATUSES.has(live);
  const colour = archived ? 'var(--text-muted)'
    : live === 'ONLINE' ? 'var(--success)'
      : pending ? 'var(--accent)'
        : live === 'STALE' ? 'var(--warning)' : 'var(--danger)';
  return {
    kind: 'gateways',
    to: gatewayUrl(gateway.gateway_id, archived),
    name: gateway.gateway_name,
    note: archived ? 'It is archived.' : `Its status is ${GATEWAY_STATUS_LABELS[live] ?? live}.`,
    dot: pending ? { background: 'transparent', boxShadow: `inset 0 0 0 1.5px ${colour}` } : { background: colour },
    flag: archived ? ['ARCHIVED']
      : gatewayNeedsAttention(gateway, now) ? [{ text: live, tone: live === 'STALE' ? 'warning' : 'danger' }] : [],
  };
}

/**
 * `{ observed, registered }` when a gateway last published under a Sparkplug group other than its
 * own `sparkplug_group`, else null. Ingestion writes `observed_sparkplug_group` when the group
 * changes, so a gateway that returns to its own group clears this with its next message. Null for an
 * archived gateway, whose traffic is refused, so the column only says what it did before.
 */
export function gatewayGroupMismatch(gateway) {
  if (!gateway || gateway.is_archived) return null;
  const observed = gateway.observed_sparkplug_group;
  const registered = gateway.sparkplug_group;
  if (!observed || !registered || observed === registered) return null;
  return { observed, registered };
}

/** Relative age of a heartbeat, e.g. "12s ago". */
export function formatHeartbeat(lastHeartbeat, now = Date.now()) {
  if (!lastHeartbeat) return 'Never';
  const ts = new Date(lastHeartbeat).getTime();
  if (Number.isNaN(ts)) return 'Never';

  const seconds = Math.max(0, Math.round((now - ts) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Date(ts).toLocaleString();
}

/** A length of time in seconds, e.g. "45s", "12m", "3h 5m" or "2d 4h"; null when it is not a number. */
export function formatUptime(seconds) {
  const text = formatDuration(seconds);
  return text === NO_VALUE ? null : text;
}

/**
 * Appliance health, reported by the gateway itself on the heartbeat. The columns are NULL on every
 * gateway that does not report them, so each helper returns null rather than a zero or a dash: a
 * zero disk figure and an unreported one must never render the same way.
 */

/**
 * The window the CA-expiry alert fires in. Mirrors `aber-gateway-ca-expiring` in
 * grafana/provisioning/alerting/alert-rules.yaml (`lt 30`); scripts/check-docs-drift.mjs asserts
 * the two agree.
 */
export const CERT_EXPIRY_WARN_DAYS = 30;

/** Days until the reported CA expires. Negative once it has. Null when nothing was reported. */
export function certExpiryDays(certExpiresAt, now = Date.now()) {
  if (!certExpiresAt) return null;
  const ts = new Date(certExpiresAt).getTime();
  if (Number.isNaN(ts)) return null;
  return (ts - now) / 86_400_000;
}

/**
 * The CA expiry as a person reads it, or null when unreported. Past is spelled out rather than
 * signed: an expired CA is the failure this column exists to catch.
 */
export function formatCertExpiry(certExpiresAt, now = Date.now()) {
  const days = certExpiryDays(certExpiresAt, now);
  if (days === null) return null;
  if (days < 0) return `EXPIRED ${Math.abs(Math.round(days))}d ago`;
  if (days < 1) return 'expires today';
  return `in ${Math.round(days)}d`;
}

/** True when the reported CA is inside the alert's window, or already gone. */
export function isCertExpiring(certExpiresAt, now = Date.now()) {
  const days = certExpiryDays(certExpiresAt, now);
  return days !== null && days < CERT_EXPIRY_WARN_DAYS;
}

/**
 * A gateway that has not been given the root the platform is publishing. An appliance that never
 * reported an expiry is not counted: unknown is not behind. The tolerance is a day, because the two
 * dates come from different clocks.
 */
const ROOT_LAG_TOLERANCE_DAYS = 1;

export function holdsOlderRoot(certExpiresAt, platformNotAfter) {
  if (!certExpiresAt || !platformNotAfter) return false;
  const held = new Date(certExpiresAt).getTime();
  const published = new Date(platformNotAfter).getTime();
  if (Number.isNaN(held) || Number.isNaN(published)) return false;
  return published - held > ROOT_LAG_TOLERANCE_DAYS * 86_400_000;
}

/**
 * Bytes at the precision an operator acts on, in binary units, because node_exporter counts in them
 * and `df -h` on the appliance agrees. Zero is a real reading; only null and undefined are absent.
 */
export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return null;
  const text = formatBytesBase(bytes);
  return text === NO_VALUE ? null : text;
}

/**
 * Milliseconds until an enrolment token expires, or null. Negative is not clamped: the modal
 * distinguishes expires in 4 minutes from expired 20 minutes ago.
 */
export function tokenTimeRemaining(expiresAt, now = Date.now()) {
  if (!expiresAt) return null;
  const ts = new Date(expiresAt).getTime();
  if (Number.isNaN(ts)) return null;
  return ts - now;
}

/** `mm:ss` for a countdown, or `Expired`. */
export function formatCountdown(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms <= 0) return 'Expired';
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
