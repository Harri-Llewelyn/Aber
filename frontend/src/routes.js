import { pageUrl } from './hooks/useUrlState'
import { ENTITY_KIND_BY_TABLE, isAutomationAlert } from './constants'

/*
 * The addresses one page links to on another. A drill-down is a link to one of these, so it opens
 * in a new tab with Ctrl-click and survives a reload; the page at the other end reads the same
 * query parameters it writes when somebody sets the filter by hand.
 */

/**
 * One device: its id (or Sparkplug id) in the page's search, which opens its drawer. `archived` sets the
 * page's lifecycle filter too, which opens on what is in service.
 */
export const deviceUrl = (id, archived = false) => pageUrl('devices', { search: id, lifecycle: archived && 'archived' })
/** A device held in Quarantine: the Devices page's Quarantine tab, with its drawer open. */
export const heldDeviceUrl = (id) => pageUrl('devices', { device: id }, 'quarantine')
export const gatewayUrl = (id, archived = false) => pageUrl('gateways', { search: id, lifecycle: archived && 'archived' })
/** The gateways that should be reporting and are not, by the Gateways page's Status filter: Stale and Offline. */
export const offlineGatewaysUrl = () => pageUrl('gateways', { status: ['STALE', 'OFFLINE'] })
export const cellUrl = (id, archived = false) => pageUrl('cells', { search: id, lifecycle: archived && 'archived' })
export const areaUrl = (id, archived = false) => pageUrl('areas', { search: id, lifecycle: archived && 'archived' })
export const schemaUrl = (uuid) => pageUrl('schemas', { search: uuid })
/** The Schemas page listing every version that models a metric or names a derived one, superseded ones too. */
export const schemasUsingMetricUrl = (name) => pageUrl('schemas', { metric: [name], status: 'all' })
/** The Schemas page listing every version built from a submodel template, by its id, superseded ones too. */
export const schemasBuiltFromTemplateUrl = (templateId) => pageUrl('schemas', { search: templateId, status: 'all' })

/** Build Schema from Template on the Schemas page, with one template chosen, by its id. */
export const schemaFromTemplateUrl = (templateId) => pageUrl('schemas', { template: templateId })

/** The submodel templates, on the Vocabulary page's Templates tab. */
export const templatesUrl = () => pageUrl('vocabulary', {}, 'templates')

/** One device's readings over time on the History page, at the window it opens on. */
export const deviceHistoryUrl = (id) => `/history/device/${encodeURIComponent(id)}`

/** One cell's machines compared on the History page, at the window it opens on. */
export const cellHistoryUrl = (id) => `/history/cell/${encodeURIComponent(id)}`

/** One area's cells compared on the History page, at the window it opens on. */
export const areaHistoryUrl = (id) => `/history/area/${encodeURIComponent(id)}`

/** One metric across every device that reports it on the History page, at the window it opens on. A name holds slashes, so it is one encoded segment. */
export const metricHistoryUrl = (name) => `/history/metric/${encodeURIComponent(name)}`

/** Every device provisioned with one schema. */
export const devicesForSchemaUrl = (uuid) => pageUrl('devices', { schema: uuid })

/** Every device in one cell, archived ones included: the Devices page hides those by default. */
export const devicesInCellUrl = (id) => pageUrl('devices', { cell: id, lifecycle: ['active', 'archived'] })

/** The devices in service in some cells: what History's pickers count as a cell's or an area's machines. */
export const devicesInServiceInCellsUrl = (ids) => pageUrl('devices', { cell: ids })

/** The devices that resolve to no cell and no lane: the Cell filter's Unassigned (DevicesTab's CELL_FILTER_UNASSIGNED). */
export const unassignedDevicesUrl = () => pageUrl('devices', { cell: '__unassigned__' })

/** The devices in service in one area: in its cells, Area-Wide in it, or following an Area-Wide gateway there. */
export const devicesInAreaUrl = (id) => pageUrl('devices', { area: id })

/** The devices whose schemas model one metric group: the Devices page's Metric groups filter set to it alone. */
export const devicesInGroupUrl = (group) => pageUrl('devices', { group: [group] })

/**
 * Every device on one gateway, archived ones included, as its row on the Gateways page lists them. `lanes`
 * is the Playback gateway's: its devices are the replay lanes, on the Devices page's Replay tab.
 */
export const devicesOnGatewayUrl = (id, lanes = false) => (lanes
  ? pageUrl('devices', { lifecycle: ['active', 'archived'] }, 'replay')
  : pageUrl('devices', { gateway: id, lifecycle: ['active', 'archived'] }))

/** The replay lanes: the Devices page's Replay tab. Every lane is on the one Playback gateway. */
export const replayLanesUrl = () => tabUrl('devices', 'replay')

/** One replay lane, on the Replay tab with its drawer open, as `heldDeviceUrl()` opens a held device. */
export const replayLaneUrl = (id) => pageUrl('devices', { device: id }, 'replay')

/** The Site Map, scrolled to one area. */
export const siteMapAreaUrl = (id) => pageUrl('site-map', { area: id })

/**
 * One entity's history. A device's trail includes its nameplate and schema rows, which carry the
 * device's id, so a device sets no kind: the id in the search selects every row keyed by it.
 * `deleted` shows entities no live table holds, for a tombstone's hand-over. `event` opens one of
 * its rows in the drawer, by the row's id: an approval's, from its proposal.
 */
export const trailKindFilter = (type) => {
  const kind = ENTITY_KIND_BY_TABLE[type] || String(type || '').toUpperCase()
  return kind === 'DEVICE' ? '' : kind
}
export const trailUrl = (id, type = '', deleted = false, event = '') =>
  pageUrl('audit-trail', { search: id, type: trailKindFilter(type), deleted, event })

/** One Audit Trail event with its drawer open, by the id its row has: an export's, in a toast. */
export const auditEventUrl = (eventId) => pageUrl('audit-trail', { event: eventId })

/** Every change one person or machine identity made, by their user id: the trail's Changed by. */
export const changesByUrl = (userId) => pageUrl('audit-trail', { changed_by: userId })

/** The readings ingestion refused or flagged for one device: its SCHEMA_REJECTION rows. */
export const schemaRejectionsUrl = (deviceId) =>
  pageUrl('audit-trail', { search: deviceId, action: 'SCHEMA_REJECTION' })

/** The open proposals about one entity. */
export const approvalsForUrl = (subject) => pageUrl('approvals', { search: subject })

/**
 * The page that owns a proposal's subject, where its Propose a Change dialog seeds itself from the
 * proposal. Areas are tested before cells: the device fallthrough would otherwise take them.
 */
export const proposalSubjectUrl = (proposal) => {
  const type = proposal.entity_type || ''
  if (type.startsWith('area')) return areaUrl(proposal.entity_id)
  if (type.startsWith('cell')) return cellUrl(proposal.entity_id)
  if (type.startsWith('gateway')) return gatewayUrl(proposal.entity_id)
  return deviceUrl(proposal.entity_id)
}

/*
 * The kinds whose address takes more than an id. `variant` is what entity_directory (0321) says sets the
 * record apart within its kind: a metric's tab, a capture's kind of subject, an identity withdrawn and a
 * person removed. `state` is whether it is archived, which four kinds can be.
 */
const deviceEntityUrl = (id, variant, state) => deviceUrl(id, state === 'archived')
const gatewayEntityUrl = (id, variant, state) => gatewayUrl(id, state === 'archived')
const cellEntityUrl = (id, variant, state) => cellUrl(id, state === 'archived')
const areaEntityUrl = (id, variant, state) => areaUrl(id, state === 'archived')
const metricEntityUrl = (id, variant) => metricUrl(id, variant === 'deprecated', variant === 'derived')
const captureEntityUrl = (id, variant) => captureSubjectUrl(variant, id)
const identityEntityUrl = (id, variant) => machineIdentityUrl(id, variant === 'withdrawn')
const personEntityUrl = (id, variant) => personUrl(id, variant === 'removed')
const recordingEntityUrl = (id) => captureJobUrl('capture', id)
const playbackEntityUrl = (id) => captureJobUrl('playback', id)
// The broker's accounts are one tab, read live, with no search of their own.
const brokerAccountEntityUrl = () => tabUrl('access-control', 'accounts')
const proposalEntityUrl = (id, variant) => proposalUrl(id, variant === 'decided')
// An automation's address takes its id alone: its second argument is what the address adds.
const automationEntityUrl = (id) => automationUrl(id)
const blueprintEntityUrl = (id) => blueprintUrl(id)

/**
 * One record by its kind, or null for a kind with no page or a record with no id to open it by. The id is
 * the one its own page finds it by: a capture's subject, a backup's run, an automation's key, a setting's
 * key; a proposal is on the queue its state puts it in; the broker's accounts and the notification
 * channels are one tab each.
 */
export const entityUrl = (type, id, variant = null, state = null) => {
  const url = { device: deviceEntityUrl, gateway: gatewayEntityUrl, cell: cellEntityUrl, area: areaEntityUrl, schema: schemaUrl, metric: metricEntityUrl,
    capture: captureEntityUrl, backup: backupUrl, automation: automationEntityUrl, blueprint: blueprintEntityUrl, identity: identityEntityUrl, person: personEntityUrl,
    recording: recordingEntityUrl, playback: playbackEntityUrl, vocabulary: siteVocabularyUrl, app: appUrl, broker: brokerAccountEntityUrl,
    setting: settingUrl, notifications: notificationsUrl, proposal: proposalEntityUrl }[type]
  return url && id ? url(id, variant, state) : null
}

/** The Entities page searched by a text. A whole id that names one entity opens that entity, whatever its state. */
export const findEntityUrl = (text) => pageUrl('entities', { find: text })

/** One proposal with its drawer open, on the queue that holds it: Awaiting a decision or Decided. */
export const proposalUrl = (id, decided = false) => pageUrl('approvals', { proposal: id }, decided ? 'decided' : '')

/** One metric with its drawer open, in the catalog or on the Deprecated Metrics tab. */
export const metricUrl = (uuid, deprecated = false, derived = false) =>
  pageUrl('metrics', { metric: uuid }, deprecated ? 'deprecated' : derived ? 'derived' : '')
/** The Metric Catalog searched for a text, as a metric's name: the groups it matches open. */
export const metricSearchUrl = (text) => pageUrl('metrics', { search: text })
/** A name devices declare that the catalog lacks: the Metrics page's Uncatalogued tab, its drawer open. */
export const uncataloguedMetricUrl = (name) => pageUrl('metrics', { declared: name }, 'uncatalogued')

/** One imported vocabulary on the Vocabulary page's Imported tab, its concepts open; the tab with no id. */
export const siteVocabularyUrl = (id = '') => pageUrl('vocabulary', { file: id }, 'imported')

/** A gateway or a device on the Capture page, with its captures open. */
export const captureSubjectUrl = (kind, id) => pageUrl('capture', { subject: id }, kind === 'device' ? 'device' : '')

/** One recording or playback (`kind` 'capture' or 'playback') on its tab of the Capture page: the only job listed there. */
export const captureJobUrl = (kind, id) => pageUrl('capture', { job: id }, `${kind}s`)

/** One backup run on the Backups page, or the page itself. */
export const backupUrl = (runId = '') => pageUrl('backups', { run: runId })

/**
 * One person on Access Control › People with their drawer open, by their user id, which survives a
 * change of address. People opens it whatever its filters show, and shows the removed when the id
 * names a removed person, so a caller that cannot know may leave `removed` off.
 */
export const personUrl = (userId, removed = false) =>
  pageUrl('access-control', { removed, person: userId }, 'people')

/**
 * One machine identity on Access Control › Machine identities, found by name or principal id;
 * likewise the withdrawn.
 */
export const identityUrl = (name, withdrawn = false) => pageUrl('access-control', { search: name, withdrawn }, 'identities')

/**
 * One machine identity on Access Control › Machine identities with its drawer open, by its principal
 * id. The tab opens it whatever its filters show; a withdrawn one is shown with the withdrawn.
 */
export const machineIdentityUrl = (principalId, withdrawn = false) =>
  pageUrl('access-control', { withdrawn, identity: principalId }, 'identities')

/**
 * One gateway's broker credential on Access Control › Broker credentials, found by its MQTT username;
 * an archived gateway's with the archived shown, as the tab hides them.
 */
export const brokerCredentialUrl = (username, archived = false) => pageUrl('access-control', { search: username, archived }, 'credentials')

/** One app that signs people in, on Access Control › Apps, with its drawer open. */
export const appUrl = (id) => pageUrl('access-control', { app: id }, 'apps')

/** One setting, by its key, on the category that holds it. */
export const settingUrl = (key) => pageUrl('settings', { setting: key })

/** Settings › Notifications: the webhook, its routes and the delivery log. */
export const notificationsUrl = () => pageUrl('settings', {}, 'notifications')

/** Settings › Notifications with the delivery log open; with a message's id, at its row, highlighted. */
export const deliveryLogUrl = (deliveryId = '') => pageUrl('settings', { log: true, delivery: deliveryId }, 'notifications')

/** The Metric Catalog with Unmapped on. */
export const unmappedMetricsUrl = () => pageUrl('metrics', { unmapped: true })

/**
 * Help alone, in a window of its own (HelpWindow.jsx), which main.jsx draws in place of the
 * dashboard: Home, or a file of help/ such as `site/install`, scrolled to a heading's id.
 */
export const HELP_PATH = '/help'
export const helpUrl = (file = '', heading = '') =>
  `${HELP_PATH}${file ? `/${file.split('/').map(encodeURIComponent).join('/')}` : ''}${heading ? `#${encodeURIComponent(heading)}` : ''}`
/** Help's search results for `query`, in the help window. */
export const helpSearchUrl = (query) => `${HELP_PATH}?${new URLSearchParams({ q: query })}`
/** Whether a path is the help window's. */
export const isHelpAddress = (pathname) => pathname === HELP_PATH || pathname.startsWith(`${HELP_PATH}/`)

/** One tab of a page, as the search's cards and the rail's signals open it. */
export const tabUrl = (page, tab = '') => pageUrl(page, {}, tab)

/** The Automations page's list, with `params` such as its `search`. */
export const automationsUrl = (params = {}) => pageUrl('automations', params)
/** A new automation: the list, with the YAML editor open on the example. No `?open=1`, which names a saved automation whose id is `new`. */
export const newAutomationUrl = (params = {}) => pageUrl('automations', params, 'new')
/** A new automation made from a blueprint: the YAML editor open on `use_blueprint:` with its inputs to fill in. */
export const newAutomationFromBlueprintUrl = (key) => newAutomationUrl({ from: key })
/**
 * One automation, by its `id:` in the file, in its drawer beside the list; `params` add to the address,
 * as `{ edit: true }` opens its YAML. `new` opens the starter, `blueprints` the Blueprints tab and
 * `built-in` the Built-in tab, so an automation with one of those ids opens with `?open=1` to say it is that one.
 */
export const automationUrl = (key, params = {}) =>
  pageUrl('automations', { open: key === 'new' || key === 'blueprints' || key === 'built-in', ...params }, encodeURIComponent(key))
/** Every automation that applies to one device (or any entity), and why. */
export const automationsForEntityUrl = (id) => pageUrl('automations', { entity: id })
/** Every automation made from one blueprint, by the blueprint's id: Blueprints' View in Automations. */
export const automationsForBlueprintUrl = (key) => pageUrl('automations', { blueprint: key })
/** The automation that owns a trigger, by the trigger's id: the page opens its drawer, its name in the search. */
export const automationForTriggerUrl = (triggerId) => pageUrl('automations', { trigger: triggerId })

/** The Automations page's Blueprints tab: one rule with inputs, used for many machines. Its id is navigation.jsx's. */
export const blueprintsUrl = (params = {}) => pageUrl('automations', params, 'blueprints')
/** One blueprint, by its `id:` in the file, with its drawer open on the Blueprints tab; `params` add to the address. */
export const blueprintUrl = (key, params = {}) => blueprintsUrl({ ...params, blueprint: key })

/** The Automations page's Built-in tab: the alerts Aber raises about itself. Its id is navigation.jsx's. */
export const builtInAlertsUrl = () => tabUrl('automations', 'built-in')
/** One built-in alert, by its rule's uid, with its drawer open; with its title, the search holds that. */
export const builtInRuleUrl = (uid, title = '') => pageUrl('automations', { rule: uid, search: title }, 'built-in')

/**
 * Where an alert a built-in rule raised opens in the dashboard: the rule's drawer on the Built-in
 * tab, by the `rule_uid` the row keeps, with the search set to the rule's title, so the list beside it
 * holds that rule. An instance Grafana could not evaluate carries the title in `labels.rulename`, as
 * its name says it could not be evaluated. A row written before the uid was kept opens the tab
 * searched by the title. An alert an automation raised is no built-in rule's, and answers null:
 * alertPage() names its page.
 */
export const builtInAlertUrl = (alert) => {
  if (isAutomationAlert(alert)) return null
  const { rule_uid: uid, alert_name: name, labels } = alert ?? {}
  const title = labels?.rulename || name || ''
  if (uid) return builtInRuleUrl(uid, title)
  return title ? pageUrl('automations', { search: title }, 'built-in') : builtInAlertsUrl()
}

/**
 * The trigger id in the fingerprint of an alert an automation raised, `condition:<trigger
 * id>:<device id>:<metric>` (automation_alert_fingerprint(), 0255), or null for any other alert.
 */
export const triggerIdOfFingerprint = (fingerprint) =>
  /^condition:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/.exec(String(fingerprint ?? ''))?.[1] ?? null

/** The capture and playback rules (0226), which name their job in the `job` label. */
const JOB_RULES = new Set(['aber-job-failed', 'aber-job-stuck'])
const JOB_LABEL = /^(capture|playback) job (\S+)$/

/** The job a capture or playback rule's alert names in its `job` label, as `{ kind, id }`, or null. */
export const alertJob = (alert) => {
  const job = JOB_RULES.has(alert?.rule_uid) ? JOB_LABEL.exec(alert.labels?.job ?? '') : null
  return job ? { kind: job[1], id: job[2] } : null
}

/**
 * The page in the dashboard for a Grafana alert whose subject has one, as `{ to, title }`, or null
 * for any other alert. Each is where the alert is acknowledged: the alert counter and the alert
 * toasts both link by this, so they agree.
 *
 * - A machine identity's token: the identity's drawer on Access Control, where a new token is issued.
 *   The alert names one identity, by its principal id, so it opens that one rather than a search.
 * - A capture or playback job: the Capture page on the tab of its kind, narrowed to that job, both
 *   read from the `job` label, with the job's alerts above it. The strip above every tab shows a job
 *   in flight, with Stop; the tab lists a failed one.
 * - An alert an automation raised: that automation, found by the trigger id its fingerprint names.
 *
 * The playback worker's alert has none: its rule's drawer on Built-in is where it is acknowledged.
 * Nor does an alert whose page the viewer may not open: `canOpen` is called with the page's id, as
 * an Operator may not open Capture, and the caller falls back to the alert's subject or its rule.
 */
export const alertPage = (alert, canOpen = () => true) => {
  const open = (page, to, title) => (canOpen(page) ? { to, title } : null)
  if (alert?.entity_type === 'service_identity' && alert.entity_id) {
    return open('access-control', machineIdentityUrl(alert.entity_id), 'Show this machine identity on Access Control')
  }
  const trigger = triggerIdOfFingerprint(alert?.fingerprint)
  if (trigger) return open('automations', automationForTriggerUrl(trigger), 'Show the automation that raised this alert')
  const job = alertJob(alert)
  if (!job) return null
  return open('capture', captureJobUrl(job.kind, job.id), `Show this ${job.kind} on the Capture page`)
}
