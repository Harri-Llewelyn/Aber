/**
 * A device's lifecycle status, and how it is drawn: one definition for every render site (the
 * Site Map, the Devices table and the context drawer). It reads only what the platform knows about
 * the device, from the database; threshold and condition alerting belongs in Grafana.
 */
import { isNeverSeen, isProvisioningOverdue } from './deviceProvisioning';
import { isAcknowledged } from './alertAcknowledgement';
import { deviceUrl, replayLaneUrl } from '../routes';

/**
 * The three lifecycle states, in the order of precedence they are resolved in. QUARANTINED
 * outranks OFFLINE: a quarantined device is waiting to be admitted, and OFFLINE would say "this
 * went away" about something never let in.
 */
export const DEVICE_STATUS = {
  ONLINE: 'ONLINE',
  OFFLINE: 'OFFLINE',
  QUARANTINED: 'QUARANTINED',
};

/**
 * Resolve a device row to one of DEVICE_STATUS. Reads only database-backed fields:
 * `is_quarantined` (set by ingestion) and `status` (DBIRTH sets ONLINE, as does DDATA after a
 * watchdog timeout; DDEATH and the liveness watchdog set OFFLINE). Archived is a separate axis
 * drawn as its own badge, so a decommissioned device is distinguishable from one that went quiet.
 */
export function deviceLifecycleStatus(device) {
  if (!device) return DEVICE_STATUS.OFFLINE;
  if (device.is_quarantined) return DEVICE_STATUS.QUARANTINED;
  // Anything that is not the string ONLINE is offline. Defaulting the other way would paint a row
  // with a null status -- a device provisioned but never seen -- as running.
  return device.status === DEVICE_STATUS.ONLINE ? DEVICE_STATUS.ONLINE : DEVICE_STATUS.OFFLINE;
}

/** Chip class for the Site Map. */
export function deviceStatusChipClass(status) {
  if (status === DEVICE_STATUS.ONLINE) return 'chip-success';
  if (status === DEVICE_STATUS.QUARANTINED) return 'chip-warning';
  return 'chip-offline';
}

/**
 * The chip class for a device on the Site Map, alert state included.
 *
 * Red is allowed here and nowhere else in this file: `deviceStatusChipClass` never returns a
 * danger treatment, because this dashboard has no authority over process conditions. An alert is
 * Grafana's verdict, posted to grafana-alert-webhook and landed in `platform_alerts`, so painting
 * it red relays a judgement rather than making one.
 *
 * Precedence: archived (a decommissioned machine reads inert), then alerting (an OFFLINE device
 * with a firing alert is the most urgent thing on the page), then status. An acknowledged alert is
 * the hollow chip: still red, since it still fires, but somebody has it.
 *
 * @param {object} device  a device row
 * @param {object|null} alert  the alert that decides its state -- see utils/alertSubjects.js
 */
export function deviceChipClass(device, alert) {
  if (device?.is_archived) return 'chip-offline';
  if (alert) return isAcknowledged(alert) ? 'chip-acknowledged' : 'chip-danger';
  return deviceStatusChipClass(deviceLifecycleStatus(device));
}
/**
 * The status dot's colour for a device, alert state included: the same decision as
 * deviceChipClass() rendered as a colour rather than a class, for the Cells and Gateways pages.
 */
export function deviceDotColor(device, alert) {
  if (device?.is_archived) return 'var(--text-muted)';
  if (alert) return 'var(--danger)';
  return deviceStatusDotColor(deviceLifecycleStatus(device));
}
/**
 * The status dot's style: deviceDotColor() filled, or a ring of it once the alert that decides the
 * device's state is acknowledged, so the two alert states differ by shape as well as by words.
 */
export function deviceDotStyle(device, alert) {
  const colour = deviceDotColor(device, alert);
  if (alert && !device?.is_archived && isAcknowledged(alert)) {
    return { background: 'transparent', boxShadow: `inset 0 0 0 1.5px ${colour}` };
  }
  return { background: colour };
}
/** Badge class for the Devices table and the context drawer. */
export function deviceStatusBadgeClass(status) {
  if (status === DEVICE_STATUS.ONLINE) return 'badge-online';
  if (status === DEVICE_STATUS.QUARANTINED) return 'badge-warning';
  return 'badge-neutral';
}

/**
 * The dot colour, as a CSS custom property reference, so the two themes stay in step in inline
 * styles the stylesheet's light-mode block cannot reach.
 */
export function deviceStatusDotColor(status) {
  if (status === DEVICE_STATUS.ONLINE) return 'var(--success)';
  if (status === DEVICE_STATUS.QUARANTINED) return 'var(--warning)';
  return 'var(--text-muted)';
}

/**
 * The badge one device wears: the lifecycle state, plus the distinction the three states cannot
 * draw between a device that went quiet and one never heard from. Read `first_dbirth_at`, which is
 * write-once, so the answer does not flicker with the last message. `tone` is a <Badge> tone;
 * `badgeClass` is the same choice as a CSS class.
 *
 * Not a fourth DEVICE_STATUS: the rollup, the map chip and the cell tile ask whether the cell is
 * talking to the platform, and for that question the two are one answer. `status` here is that
 * answer, and `overdue` (deviceProvisioning.js) changes only how loudly the badge is drawn.
 */
export function deviceStatusBadge(device) {
  if (isNeverSeen(device)) {
    const overdue = isProvisioningOverdue(device);
    return {
      label: 'AWAITING FIRST BIRTH',
      status: DEVICE_STATUS.OFFLINE,
      awaitingBirth: true,
      overdue,
      badgeClass: overdue ? 'badge-warning' : 'badge-neutral',
      tone: overdue ? 'warning' : 'neutral',
      title: overdue
        ? 'Awaiting first birth — provisioned more than 24h ago and has never sent a Sparkplug B '
          + 'DBIRTH. Check that the device is powered, reachable and publishing under the Sparkplug '
          + 'ID this platform issued it'
        : device.shadow_of
        ? 'Awaiting first birth — a replay lane publishes only while a playback plays it, and none '
          + 'has yet. Nothing is wrong'
        : 'Awaiting first birth — registered here and has never sent a Sparkplug B DBIRTH. Nothing '
          + 'is wrong yet: the device has not connected for the first time',
    };
  }

  const status = deviceLifecycleStatus(device);
  return {
    label: status,
    status,
    awaitingBirth: false,
    overdue: false,
    badgeClass: deviceStatusBadgeClass(status),
    tone: status === DEVICE_STATUS.ONLINE ? 'success' : status === DEVICE_STATUS.QUARANTINED ? 'warning' : 'neutral',
    title: deviceStatusTitle(status),
  };
}

/**
 * Where a device sits in a panel's devices label: `online`, `offline` (heard from, then gone quiet),
 * `awaitingBirth` (never heard from), or `quarantined`. The Devices page's status filters draw the
 * same lines.
 */
export function deviceSummaryState(device) {
  const status = deviceLifecycleStatus(device)
  if (status === DEVICE_STATUS.QUARANTINED) return 'quarantined'
  if (status === DEVICE_STATUS.ONLINE) return 'online'
  return isNeverSeen(device) ? 'awaitingBirth' : 'offline'
}

/** How many of `devices` are in each summary state. */
export function deviceSummaryCounts(devices = []) {
  const counts = { online: 0, offline: 0, awaitingBirth: 0, quarantined: 0 }
  for (const device of devices) counts[deviceSummaryState(device)]++
  return counts
}

/**
 * The label over a drawer's devices (the Cells and Areas drawers, the Site Map's area and lane panels):
 * online by deviceSummaryState(), out of all of `devices`, then the quarantined and those awaiting
 * a first birth while there are any. The caller passes the devices it counts, those in service, and
 * `noun`, what the field holds ("Gateways and Devices" over a tree).
 */
export function devicesOnlineLabel(devices = [], noun = 'Devices') {
  if (!devices.length) return noun
  const { online, quarantined, awaitingBirth } = deviceSummaryCounts(devices)
  const parts = [
    `${online}/${devices.length} online`,
    quarantined && `${quarantined} quarantined`,
    awaitingBirth && `${awaitingBirth} awaiting first birth`
  ]
  return `${noun} (${parts.filter(Boolean).join(' · ')})`
}

/**
 * A devices column's entries for <TagList> (the Gateways, Cells and Areas tables): each of `devices` as
 * the chip `chipFor(device)` draws, a RecordChip that opens it, whose dot and flags say its state. A
 * quarantined one in service is pinned, because it calls for action.
 */
export function deviceColumnTags(devices = [], chipFor = () => null) {
  return devices.map(d => ({
    key: d.asset_id,
    // The overflow tooltip reads names; the entries are keyed by UUID.
    label: d.asset_name,
    priority: !d.is_archived && !!d.is_quarantined,
    chip: chipFor(d)
  }))
}

/**
 * The words a device's chip carries after its name, where its dot and tooltip are not enough to say
 * it: ARCHIVED; or, for one in service, the alert that colours its dot (ALARM, WARNING, or ACKNOWLEDGED
 * once somebody has it), then QUARANTINED in amber.
 */
export function deviceChipFlags(device, alert = null) {
  if (device?.is_archived) return ['ARCHIVED']
  return [
    alert && { text: isAcknowledged(alert) ? 'ACKNOWLEDGED' : alert.severity === 'critical' ? 'ALARM' : 'WARNING', tone: 'danger' },
    device?.is_quarantined && { text: 'QUARANTINED', tone: 'warning' },
  ].filter(Boolean)
}

/**
 * A device's RecordChip in a table's cell, as `<RecordChip {...deviceChipProps(d, alert)} />`: it opens
 * the device on the Devices page, a replay lane on its Replay tab, with the drawer's dot and tooltip
 * and its state in words.
 */
export const deviceChipProps = (device, alert = null) => ({
  kind: 'devices',
  to: device.shadow_of ? replayLaneUrl(device.asset_id) : deviceUrl(device.asset_id),
  name: device.asset_name,
  note: deviceChipNote(device, alert),
  dot: deviceDotStyle(device, alert),
  flag: deviceChipFlags(device, alert),
})

/** Hover text explaining what the state means and where it came from. */
export function deviceStatusTitle(status) {
  if (status === DEVICE_STATUS.ONLINE) {
    return 'Online — the device has sent a Sparkplug B DBIRTH and has not since gone quiet';
  }
  if (status === DEVICE_STATUS.QUARANTINED) {
    return 'Quarantined — held until somebody approves it on the Quarantine tab, which says why. '
      + 'Its telemetry is being dropped until then';
  }
  return 'Offline — a Sparkplug B DDEATH was received, or the liveness watchdog timed the device out';
}

/**
 * The sentence a device's record chip says after where it opens (RecordChip's `note`): the alert
 * that colours its dot, by name and summary, else its lifecycle state.
 */
export function deviceChipNote(device, alert) {
  if (alert) return `${isAcknowledged(alert) ? 'Alert acknowledged' : 'Alert firing'}: ${alert.alert_name}${alert.summary ? ` — ${String(alert.summary).replace(/\.$/, '')}` : ''}.`;
  return `${deviceStatusTitle(deviceLifecycleStatus(device))}.`;
}

/**
 * The tile roll-up for a cell or lane. `attention` when anything there is waiting to be admitted,
 * `normal` when at least one device is live, `idle` when nothing is. Archived devices are
 * skipped. There is no 'alarm': a tile reports whether the cell is talking to the platform.
 */
export function rollupDeviceStatus(devices = []) {
  let sawQuarantined = false;
  let sawOnline = false;

  for (const device of devices) {
    if (device?.is_archived) continue;
    const status = deviceLifecycleStatus(device);
    if (status === DEVICE_STATUS.QUARANTINED) sawQuarantined = true;
    else if (status === DEVICE_STATUS.ONLINE) sawOnline = true;
  }

  if (sawQuarantined) return 'attention';
  return sawOnline ? 'normal' : 'idle';
}
