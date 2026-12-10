import React, { useEffect, useState } from 'react'
import { api } from '../../api'
import { ContextPanel } from '../common/ContextPanel'
import { FiringNow } from '../common/FiringNow'
import { RecordChip } from '../common/RecordChip'
import { RouteLink } from '../common/RouteLink'
import { IconBell, IconBellOff, IconClipboardList, IconDownload, IconHistory, IconGitBranch, IconPencil, IconTrash, IconZap } from '../common/Icons'
import { ConfirmModal } from '../modals/ConfirmModal'
import { automationUrl, automationsUrl, blueprintUrl, deviceUrl, trailUrl } from '../../routes'
import { APPLIES_BECAUSE, AUTOMATION_WRITE_TITLE, fingerprintParts, silentDevices, triggerDevices, triggerWords } from '../../utils/automations'
import { listedParts } from '../../utils/drawerWarnings'
import { formatDateTime, formatRelative } from '../../utils/format'

/** The devices an automation's triggers name, each once, in name order, as `{ id, name }`. */
function namedDevices(entry, devices) {
  const ids = [...new Set((entry.triggers || []).flatMap(triggerDevices))]
  return ids.map(id => ({ id, name: devices?.[id]?.name || id }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
}

/**
 * The devices an automation names that have not reported a metric its triggers watch, read as the
 * drawer opens for it, and again when the devices it names change: a Map of device id to the metrics,
 * empty until it is read and when it cannot be. Not kept with the automation, because a device stops
 * being one the moment it reports.
 */
function useSilentDevices(entry, named) {
  const [silent, setSilent] = useState(() => new Map())
  const uuid = entry?.uuid ?? null
  const names = named.map(d => d.id).join(' ')
  useEffect(() => {
    setSilent(new Map())
    if (!uuid || !names) return undefined
    let live = true
    // A read the drawer can go without: no mark is shown when it fails.
    Promise.resolve()
      .then(() => api.automationDevicesNotReporting(uuid))
      .then(rows => { if (live) setSilent(silentDevices(rows)) }, () => {})
    return () => { live = false }
  }, [uuid, names])
  return silent
}

/**
 * What the drawer's top says of the devices it names that have not reported a metric it watches: one
 * warning for each metric, "<device> has not reported <metric>.", each device a link to it on the
 * Devices page, the first few and how many more. Each one's Applies To chip keeps its short mark.
 */
function notReportingWarnings(named, silent) {
  const byMetric = new Map()
  for (const d of named) {
    for (const metric of silent.get(d.id) || []) byMetric.set(metric, [...(byMetric.get(metric) || []), d])
  }
  return [...byMetric.keys()].sort().map(metric => {
    const list = byMetric.get(metric)
    return {
      id: `not-reporting:${metric}`,
      tone: 'warning',
      text: (
        <>
          {listedParts(list.map(d => <RouteLink key={d.id} to={deviceUrl(d.id)} title="Open this device">{d.name}</RouteLink>))}
          {list.length === 1 ? ' has' : ' have'} not reported {metric}.
        </>
      ),
    }
  })
}

/** Whether a trigger names no device, so watches every modelled device (automations_for_entity()). */
const isSiteWide = (entry) => (entry.triggers || []).some(t => triggerDevices(t).length === 0)

/** The alerts an automation is raising now, as FiringNow draws them: each one's device and metric. */
function firingRows(entry, devices) {
  return entry.firing.map(a => {
    const parts = fingerprintParts(a.fingerprint)
    const id = a.entity_id ?? parts?.deviceId
    const name = devices?.[id]?.name || a.sparkplug_id || id
    return {
      id: a.id,
      severity: a.severity,
      subject: id ? <RouteLink to={deviceUrl(id)} className="count-link" title="Open this device">{name}</RouteLink> : null,
      detail: parts?.metric ?? null,
      startsAt: a.starts_at,
    }
  })
}

/**
 * One automation's drawer, beside the Automations list, as a built-in rule's is beside its tab: its id
 * and description, what it watches, whether it is enabled, the devices it applies to and when it last
 * fired, then what it is firing now. One made from a blueprint says which, opening it on the Blueprints
 * tab. Its actions open its YAML (Edit YAML) and its recent firings, each a dialog the page draws, then
 * Disable or Enable, Export, Detach From Blueprint (for one made from a blueprint: it keeps its rows and
 * drops the link), View in Audit Trail (for a reader of the trail) and Delete Automation, which asks
 * for the name. A role that may not write has its write actions held, with who may. A device it names
 * that has not reported a metric it watches is named in a warning at the top, a link to the device, and
 * marked "not reporting it" in Applies To, its tooltip naming the metric; a device that reports carries
 * neither.
 *
 * @param {object|null} entry The automation as automationEntries() gives it, or null when closed.
 * @param {object} devices The name and place of each device the document names, by id.
 */
export function AutomationDrawer({
  entry, devices, canWrite, canReadTrail, toggling, showToast, onClose, onEdit, onFirings, onToggle, onExport, onDeleted, onDetached,
}) {
  const [deleting, setDeleting] = useState(null)
  const [detaching, setDetaching] = useState(null)

  const detach = async () => {
    await api.detachAutomationBlueprint(detaching.key)
    setDetaching(null)
    showToast(`Automation '${detaching.alias}' detached from its blueprint`, 'success', { to: automationUrl(detaching.key) })
    onDetached?.()
  }

  const remove = async () => {
    await api.deleteAutomation(deleting.key)
    setDeleting(null)
    showToast(`Automation '${deleting.alias}' deleted`, 'success', { to: automationsUrl() })
    onDeleted()
  }

  const named = entry ? namedDevices(entry, devices) : []
  const silent = useSilentDevices(entry, named)
  const blueprint = entry?.blueprint ?? null
  const fields = entry ? [
    blueprint && {
      label: 'Made From',
      value: (
        <div className="context-device-list">
          <RecordChip kind="automation_blueprints" to={blueprintUrl(blueprint.key)} name={blueprint.name || blueprint.key} />
        </div>
      ),
      full: true,
      help: "The blueprint it is made from. Its triggers and actions are the blueprint's, with the inputs it gives, and they change when the blueprint does. Edit YAML changes its inputs.",
    },
    {
      label: 'Watches',
      value: (entry.triggers || []).length === 0 ? null : (
        <div className="automation-watches">
          {entry.triggers.map((t, i) => <div key={i}>{triggerWords(t, devices)}</div>)}
        </div>
      ),
      full: true,
      help: 'What its triggers watch, in words. Edit YAML shows them in full.',
    },
    { label: 'Enabled', value: entry.enabled ? 'On' : 'Off', help: 'Whether it is evaluated. Turning one off resolves its open alerts.' },
    {
      label: 'Applies To',
      value: isSiteWide(entry) ? APPLIES_BECAUSE['site-wide'].label : named.length === 0 ? null : (
        <div className="context-device-list">
          {named.map(d => (
            <RecordChip
              key={d.id}
              kind="devices"
              to={deviceUrl(d.id)}
              name={d.name}
              flag={silent.has(d.id) ? { text: 'not reporting it', tone: 'warning' } : null}
              note={silent.has(d.id) ? `${d.name} has not reported ${silent.get(d.id).join(' or ')}.` : null}
            />
          ))}
        </div>
      ),
      full: true,
      help: 'The devices its triggers name, each opening on the Devices page and firing on its own. Site-wide when a trigger names no device. "Not reporting it": the device has never sent the metric it is watched for.',
    },
    {
      label: 'Last Fired',
      value: entry.lastFiredAt ? `${formatRelative(entry.lastFiredAt)} (${formatDateTime(entry.lastFiredAt)})` : 'Never',
    },
  ].filter(Boolean) : []

  const actions = entry ? [
    {
      label: 'Edit YAML',
      icon: <IconPencil size={13} />,
      primary: true,
      title: canWrite ? 'Change this automation as YAML, and try it against history' : 'Read this automation as YAML',
      onClick: onEdit,
    },
    {
      label: 'Recent Firings',
      icon: <IconClipboardList size={13} />,
      title: 'The latest times it raised an alert, with their labels and values',
      onClick: onFirings,
    },
    {
      label: entry.enabled ? 'Disable' : 'Enable',
      icon: entry.enabled ? <IconBellOff size={13} /> : <IconBell size={13} />,
      disabled: !canWrite,
      pending: toggling,
      pendingLabel: entry.enabled ? 'Disabling…' : 'Enabling…',
      title: !canWrite ? AUTOMATION_WRITE_TITLE
        : entry.enabled ? 'Turn this automation off. Its open alerts resolve.' : 'Turn this automation on. It needs a trigger that names a live device.',
      onClick: onToggle,
    },
    {
      label: 'Export',
      icon: <IconDownload size={13} />,
      title: 'Download this automation as automations.yaml',
      onClick: onExport,
    },
    blueprint && {
      label: 'Detach From Blueprint',
      icon: <IconGitBranch size={13} />,
      disabled: !canWrite,
      title: canWrite ? "Keep its triggers and actions as they are now, and edit them as any other automation's. A change of the blueprint no longer reaches it" : AUTOMATION_WRITE_TITLE,
      onClick: () => setDetaching(entry),
    },
    canReadTrail && entry.uuid && {
      label: 'View in Audit Trail', icon: <IconHistory size={13} />,
      to: trailUrl(entry.uuid, 'AUTOMATION'),
      title: "Open the Audit Trail on this automation's own history",
    },
    {
      label: 'Delete Automation',
      icon: <IconTrash size={13} />,
      danger: true,
      disabled: !canWrite,
      title: canWrite ? 'Delete this automation. Its open alerts resolve' : AUTOMATION_WRITE_TITLE,
      onClick: () => setDeleting(entry),
    },
  ].filter(Boolean) : []

  return (
    <>
      <ContextPanel
        open={Boolean(entry)}
        onClose={onClose}
        type="AUTOMATION"
        onCopy={showToast}
        title={entry?.alias || ''}
        icon={<IconZap size={16} />}
        recordId={entry && { label: 'Automation ID', value: entry.key }}
        description={entry && { value: entry.description }}
        warnings={entry ? notReportingWarnings(named, silent) : []}
        fields={fields}
        beforeActions={entry && <FiringNow rows={firingRows(entry, devices)} />}
        actions={actions}
      />
      {detaching && (
        <ConfirmModal
          title="Detach From Blueprint"
          subject={detaching.alias}
          icon={<IconGitBranch size={18} />}
          message={<>Detach <strong>{detaching.alias}</strong> from {detaching.blueprint?.name || detaching.blueprint?.key}? It keeps its triggers and actions as they are now, and Edit YAML then shows them in full. A change of the blueprint no longer reaches it. To make it from the blueprint again, write its <code>use_blueprint</code> in Edit YAML.</>}
          confirmLabel="Detach"
          pendingLabel="Detaching…"
          onConfirm={detach}
          onCancel={() => setDetaching(null)}
        />
      )}
      {deleting && (
        <ConfirmModal
          title="Delete Automation"
          subject={deleting.alias}
          icon={<IconTrash size={18} />}
          message={<>Delete <strong>{deleting.alias}</strong>? Its open alerts resolve and it stops watching every device it names. The Audit Trail keeps the record of it. This cannot be undone.</>}
          requireTyped={deleting.alias}
          requireTypedLabel="automation name"
          confirmLabel="Delete Automation"
          pendingLabel="Deleting…"
          onConfirm={remove}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  )
}
