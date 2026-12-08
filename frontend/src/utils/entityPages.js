import {
  IconClipboardList, IconCpu, IconFactory, IconFileCode, IconGlobe, IconHardDrive, IconInbox, IconLayoutDashboard, IconLock, IconRadio,
  IconRecord, IconRefreshCw, IconSettings, IconTag, IconUser, IconZap,
} from '../components/common/Icons'
import { entityUrl, findEntityUrl } from '../routes'

/**
 * Each kind's own page, as `entityUrl` names the kind and as the rail names the page. The kinds after the
 * entity_directory's are those only the Audit Trail names: a device's nameplate and schemas open the
 * device, a metric's further ids the metric, a recording or a playback its tab of the Capture page, a
 * backup job its run, a change proposal its queue on Approvals.
 */
export const ENTITY_PAGES = {
  areas: { type: 'area', page: 'Areas' },
  cells: { type: 'cell', page: 'Cells' },
  gateways: { type: 'gateway', page: 'Gateways' },
  devices: { type: 'device', page: 'Devices' },
  schemas: { type: 'schema', page: 'Schemas' },
  metric_catalog: { type: 'metric', page: 'Metrics' },
  automations: { type: 'automation', page: 'Automations' },
  automation_blueprints: { type: 'blueprint', page: 'Automations' },
  captures: { type: 'capture', page: 'Capture' },
  backups: { type: 'backup', page: 'Backups' },
  service_principals: { type: 'identity', page: 'Access Control' },
  user_roles: { type: 'person', page: 'Access Control' },
  device_nameplate: { type: 'device', page: 'Devices' },
  device_submodels: { type: 'device', page: 'Devices' },
  metric_semantic_ids: { type: 'metric', page: 'Metrics' },
  capture_jobs: { type: 'recording', page: 'Capture' },
  playback_jobs: { type: 'playback', page: 'Capture' },
  site_vocabularies: { type: 'vocabulary', page: 'Vocabulary' },
  backup_jobs: { type: 'backup', page: 'Backups' },
  broker_accounts: { type: 'broker', page: 'Access Control' },
  oauth_clients: { type: 'app', page: 'Access Control' },
  system_settings: { type: 'setting', page: 'Settings' },
  notification_channels: { type: 'notifications', page: 'Settings' },
  change_proposals: { type: 'proposal', page: 'Approvals' },
}

/** Each kind's glyph, as its own page and the Audit Trail's sections draw it. */
export const KIND_ICONS = {
  areas: IconFactory,
  cells: IconLayoutDashboard,
  gateways: IconRadio,
  devices: IconCpu,
  schemas: IconClipboardList,
  metric_catalog: IconTag,
  automations: IconZap,
  automation_blueprints: IconFileCode,
  captures: IconRecord,
  backups: IconHardDrive,
  service_principals: IconLock,
  user_roles: IconUser,
  device_nameplate: IconCpu,
  device_submodels: IconCpu,
  metric_semantic_ids: IconTag,
  capture_jobs: IconRecord,
  playback_jobs: IconRefreshCw,
  site_vocabularies: IconFileCode,
  backup_jobs: IconHardDrive,
  broker_accounts: IconRadio,
  oauth_clients: IconGlobe,
  system_settings: IconSettings,
  notification_channels: IconSettings,
  change_proposals: IconInbox,
}

/**
 * Where the search bar opens a row: its own page where `pages` (visiblePages()) holds that page, else its
 * row on the Entities page, which every role may open. A deleted entity has no page of its own.
 */
export function recordUrl(row, pages) {
  const own = ENTITY_PAGES[row.kind]
  const mayOpen = Boolean(own) && pages.some(page => page.label === own.page)
  return (mayOpen && entityUrl(own.type, row.page_id, row.variant)) || findEntityUrl(row.id)
}

/** The kinds that are part of another record, and that record's kind: its existence is theirs. */
const PART_OF = { device_nameplate: 'devices', device_submodels: 'devices', metric_semantic_ids: 'metric_catalog' }

/** The kinds a page's own lookups hold, so it knows whether one still exists and in what state. */
const LOOKED_UP = new Set(['areas', 'cells', 'gateways', 'devices', 'schemas', 'metric_catalog', 'user_roles', 'service_principals'])

/** The kinds entity_directory gives the id their page finds them by (`page_id`), as `variant` says how. */
const BY_PAGE_ID = new Set(['captures', 'backups', 'automations'])

/** What an event's row held, where the page finds the record by a field of it rather than by its id. */
const pageIdOf = (table, event) => {
  const read = (field) => event?.new_data?.[field] ?? event?.old_data?.[field]
  if (table === 'automations') return read('key')
  if (table === 'automation_blueprints') return read('key')
  if (table === 'captures') return read('device_id') ?? read('gateway_id')
  if (table === 'backups') return read('job_id')
  if (table === 'system_settings') return read('key')
  return event?.entity_id
}

/**
 * What an event's row says sets the record apart on its page, where nothing looked it up: a proposal no
 * longer open is on Approvals' Decided queue. A row that does not say opens it as awaiting a decision.
 */
const variantOf = (table, event) => {
  if (table !== 'change_proposals') return null
  const status = event?.new_data?.status ?? event?.old_data?.status
  return (status && status !== 'open') || event?.event_type === 'PROPOSAL_EXPIRED' ? 'decided' : null
}

/**
 * Where the Audit Trail opens the record an event is about, `{ to, page }`, or null to leave it text: the
 * List view's Entity chip and the drawer's View in <page> both ask this, so they always agree.
 *
 * Its own page while it still exists and the viewer may open that page, by the id that page finds it by;
 * else its row on the Entities page, where entity_directory lists it, retired ones included; else nothing,
 * so no link opens an empty page. `ctx`:
 *   - `live(table, id)`: `{ variant, state }` for a record a lookup holds, else null;
 *   - `directory`: the entity_directory rows the page read, by `${kind}:${id}`;
 *   - `gone(table, id)`: whether an event the page holds deleted it, for a kind nothing looks up;
 *   - `mayOpen(page)`: whether this viewer may open the page, as the rail decides.
 */
export function trailRecordLink(event, { live, directory, gone, mayOpen }) {
  if (!event?.entity_id) return null
  const table = String(event.entity_type || '').toLowerCase()
  const id = String(event.entity_id)
  const recordTable = PART_OF[table] || table
  const listed = directory.get(`${recordTable}:${id}`) || null
  const own = ENTITY_PAGES[table]
  if (own && mayOpen(own.page)) {
    let to = null
    if (LOOKED_UP.has(recordTable)) {
      const held = live(recordTable, id)
      if (held) to = entityUrl(own.type, id, held.variant, held.state)
    } else if (BY_PAGE_ID.has(table)) {
      if (listed?.state === 'active') to = entityUrl(own.type, listed.page_id || pageIdOf(table, event), listed.variant)
    } else if (!gone(table, id)) {
      to = entityUrl(own.type, pageIdOf(table, event), variantOf(table, event))
    }
    if (to) return { to, page: own.page }
  }
  return listed ? { to: findEntityUrl(id), page: 'Entities' } : null
}
