/**
 * The Audit Trail links every kind of record it can (#1781): to the record's own page while it exists and the
 * viewer may open that page, by the id that page finds it by; else to its row on the Entities page, where
 * entity_directory lists it; else nothing. One rule, trailRecordLink(), decides it for the List view's
 * Entity chip and the drawer's View in <page>, so the two always agree.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import { AuditTrailTab } from '../components/tabs/AuditTrailTab'
import { trailRecordLink } from '../utils/entityPages'
import { TABS, tabIsVisible } from '../navigation'
import {
  appUrl, automationUrl, backupUrl, captureJobUrl, captureSubjectUrl, deviceUrl, findEntityUrl, machineIdentityUrl,
  metricUrl, notificationsUrl, personUrl, proposalUrl, settingUrl, siteVocabularyUrl, areaUrl, cellUrl, gatewayUrl, schemaUrl, tabUrl,
} from '../routes'
import { PERMISSION_UUIDS } from '../constants'
import { api } from '../api'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: { listUserAccounts: vi.fn(() => Promise.resolve([])), trailDirectory: vi.fn(), get: vi.fn(), post: vi.fn(), put: vi.fn() },
  }
})

/** What the page's lookups hold, by `${table}:${id}`. */
const LIVE = new Map([
  ['areas:a-1', {}], ['cells:c-1', {}], ['gateways:g-1', {}], ['devices:dev-1', {}], ['devices:dev-old', { state: 'archived' }],
  ['schemas:s-1', {}], ['metric_catalog:m-1', { variant: 'derived' }], ['metric_catalog:m-2', { variant: 'deprecated' }],
  ['user_roles:u-1', {}], ['service_principals:p-1', {}],
])
/** entity_directory's rows the page read: the kinds found by another id, an identity and a retired device. */
const DIRECTORY = new Map([
  ['captures:cap-1', { kind: 'captures', id: 'cap-1', state: 'active', variant: 'device', page_id: 'dev-1' }],
  ['backups:bk-1', { kind: 'backups', id: 'bk-1', state: 'active', variant: 'requested', page_id: 'job-1' }],
  ['automations:auto-1', { kind: 'automations', id: 'auto-1', state: 'active', variant: null, page_id: 'lathe-hot' }],
  ['service_principals:p-1', { kind: 'service_principals', id: 'p-1', state: 'active', variant: null, page_id: 'p-1' }],
  ['devices:dev-gone', { kind: 'devices', id: 'dev-gone', state: 'retired', variant: null, page_id: null }],
])
/** Records an event the page holds deleted. */
const GONE = new Set(['site_vocabularies:v-gone'])

/** The permissions each role holds that gate a page here: proposal:create, which Approvals needs (0002). */
const PROPOSES = new Set(['Administrator', 'Shopfloor_Manager', 'Operator'])
const mayOpenFor = (role) => (label) => {
  const page = TABS.find(t => t.label === label)
  return Boolean(page) && tabIsVisible(page, (p) => p !== PERMISSION_UUIDS.PROPOSAL_CREATE || PROPOSES.has(role), role)
}
const ctxFor = (role) => ({
  live: (table, id) => LIVE.get(`${table}:${id}`) || null,
  directory: DIRECTORY,
  gone: (table, id) => GONE.has(`${table}:${id}`),
  mayOpen: mayOpenFor(role),
})
const event = (entity_type, entity_id, data = null) => ({ entity_type, entity_id, event_type: 'UPDATE', new_data: data, old_data: null })

/**
 * Every kind the issue lists, with what opens it for an Administrator and for a Shopfloor Manager: its page,
 * the Entities page, or null for text. Backups and Access Control are an Administrator's.
 */
const KINDS = [
  ['areas', 'a-1', null, areaUrl('a-1'), areaUrl('a-1')],
  ['cells', 'c-1', null, cellUrl('c-1'), cellUrl('c-1')],
  ['gateways', 'g-1', null, gatewayUrl('g-1'), gatewayUrl('g-1')],
  ['devices', 'dev-1', null, deviceUrl('dev-1'), deviceUrl('dev-1')],
  ['devices', 'dev-old', null, deviceUrl('dev-old', true), deviceUrl('dev-old', true)],
  ['devices', 'dev-gone', null, findEntityUrl('dev-gone'), findEntityUrl('dev-gone')],
  ['schemas', 's-1', null, schemaUrl('s-1'), schemaUrl('s-1')],
  ['device_nameplate', 'dev-1', null, deviceUrl('dev-1'), deviceUrl('dev-1')],
  ['device_submodels', 'dev-1', null, deviceUrl('dev-1'), deviceUrl('dev-1')],
  ['captures', 'cap-1', null, captureSubjectUrl('device', 'dev-1'), captureSubjectUrl('device', 'dev-1')],
  ['capture_jobs', 'job-c', null, captureJobUrl('capture', 'job-c'), captureJobUrl('capture', 'job-c')],
  ['playback_jobs', 'job-p', null, captureJobUrl('playback', 'job-p'), captureJobUrl('playback', 'job-p')],
  ['metric_catalog', 'm-1', null, metricUrl('m-1', false, true), metricUrl('m-1', false, true)],
  ['metric_semantic_ids', 'm-2', null, metricUrl('m-2', true), metricUrl('m-2', true)],
  ['automations', 'auto-1', null, automationUrl('lathe-hot'), automationUrl('lathe-hot')],
  ['site_vocabularies', 'v-1', null, siteVocabularyUrl('v-1'), siteVocabularyUrl('v-1')],
  ['site_vocabularies', 'v-gone', null, null, null],
  ['backups', 'bk-1', null, backupUrl('job-1'), findEntityUrl('bk-1')],
  ['backup_jobs', 'job-1', null, backupUrl('job-1'), null],
  ['user_roles', 'u-1', null, personUrl('u-1'), null],
  ['service_principals', 'p-1', null, machineIdentityUrl('p-1'), findEntityUrl('p-1')],
  ['broker_accounts', 'ba-1', { username: 'reader-1' }, tabUrl('access-control', 'accounts'), null],
  ['oauth_clients', 'app-1', null, appUrl('app-1'), null],
  ['system_settings', 'set-1', { key: 'site.name' }, settingUrl('site.name'), settingUrl('site.name')],
  ['notification_channels', 'ch-1', null, notificationsUrl(), notificationsUrl()],
  ['change_proposals', 'pr-1', { status: 'open' }, proposalUrl('pr-1'), proposalUrl('pr-1')],
  ['change_proposals', 'pr-2', { status: 'applied' }, proposalUrl('pr-2', true), proposalUrl('pr-2', true)],
  ['change_proposals', 'pr-3', null, proposalUrl('pr-3'), proposalUrl('pr-3')],
  ['service_logs', 'log-1', null, null, null],
  ['platform_alerts', 'al-1', null, null, null],
  ['telemetry', 'ex-1', null, null, null],
]

describe('trailRecordLink', () => {
  it.each(KINDS)('opens %s %s on its page, the Entities page or nowhere, by role', (type, id, data, admin, manager) => {
    expect(trailRecordLink(event(type, id, data), ctxFor('Administrator'))?.to ?? null).toBe(admin)
    expect(trailRecordLink(event(type, id, data), ctxFor('Shopfloor_Manager'))?.to ?? null).toBe(manager)
  })

  it('names the page it opens, as View in <page> says it', () => {
    expect(trailRecordLink(event('captures', 'cap-1'), ctxFor('Administrator')).page).toBe('Capture')
    expect(trailRecordLink(event('backups', 'bk-1'), ctxFor('Shopfloor_Manager')).page).toBe('Entities')
    expect(trailRecordLink(event('notification_channels', 'ch-1'), ctxFor('Administrator')).page).toBe('Settings')
    expect(trailRecordLink(event('change_proposals', 'pr-1'), ctxFor('Shopfloor_Manager')).page).toBe('Approvals')
  })

  // An expiry says the proposal is decided by its action alone. An Auditor reads the trail but may not open
  // Approvals, and the Entities page lists no proposal, so it is text there.
  it('opens an expired proposal on Decided, and leaves a proposal as text for a viewer who may not open Approvals', () => {
    expect(trailRecordLink({ ...event('change_proposals', 'pr-4'), event_type: 'PROPOSAL_EXPIRED' }, ctxFor('Administrator'))?.to).toBe(proposalUrl('pr-4', true))
    expect(trailRecordLink(event('change_proposals', 'pr-1', { status: 'open' }), ctxFor('Auditor'))).toBeNull()
  })

  it('leaves a gone record the directory does not list as text', () => {
    expect(trailRecordLink(event('devices', 'dev-never'), ctxFor('Administrator'))).toBeNull()
    expect(trailRecordLink(event('automations', 'auto-gone', { key: 'old' }), ctxFor('Administrator'))).toBeNull()
  })
})

/** An event as mapAuditTrailRow leaves it. */
const row = (id, type, entity, newData) => ({
  event_id: id, id, entity_type: type, entity_id: entity, event_type: 'UPDATE', action: 'UPDATE',
  timestamp: '2026-11-20T10:00:00Z', recorded_at: '2026-11-20T10:00:00Z', changed_by: 'user-1', actor_source: 'user',
  causation_id: null, transaction_rows: 1, old_data: null, new_data: newData, class: 'operational',
})
const TRAIL = [row(2, 'captures', 'cap-1', { subject_kind: 'device', device_id: 'dev-1', note: 'Night shift' }), row(1, 'automations', 'auto-1', { key: 'lathe-hot', alias: 'Lathe hot' })]

describe('the List view and the drawer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.trailDirectory.mockResolvedValue([...DIRECTORY.values()])
    api.get.mockImplementation((url) => {
      const path = String(url)
      if (path.startsWith('/api/v1/audit-trail')) {
        const rows = [...TRAIL]
        Object.assign(rows, { nextCursor: null, truncated: false, purgedAssets: 0, totalMatching: rows.length, matchingEntities: 2 })
        return Promise.resolve(rows)
      }
      if (path.startsWith('/api/v1/devices')) return Promise.resolve([{ asset_id: 'dev-1', asset_name: 'Press_01', last_birth_metrics: [] }])
      return Promise.resolve([])
    })
  })
  afterEach(() => { window.history.replaceState(null, '', '/') })

  it('link a capture and an automation to their pages, the chip and the drawer alike', async () => {
    window.history.replaceState(null, '', '/audit-trail?view=list&event=2')
    render(<AuditTrailTab userRole="Shopfloor_Manager" />)
    await waitFor(() => expect(document.querySelector('table.trail-list a.chip-link')).toBeTruthy())
    const chips = [...document.querySelectorAll('table.trail-list a.chip-link')].map(a => a.getAttribute('href'))
    expect(chips).toContain(captureSubjectUrl('device', 'dev-1'))
    expect(chips).toContain(automationUrl('lathe-hot'))
    const drawer = await waitFor(() => {
      const open = document.querySelector('.context-panel-open')
      expect(open).toBeTruthy()
      return open
    })
    const action = await within(drawer).findByRole('link', { name: /View in Capture/ })
    expect(action).toHaveAttribute('href', captureSubjectUrl('device', 'dev-1'))
    expect(screen.queryByRole('link', { name: /View in Entities/ })).toBeNull()
  })
})
