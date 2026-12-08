import React from 'react'
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { expect } from 'vitest'
import { EntitiesTab } from '../components/tabs/EntitiesTab'
import { ApprovalsTab } from '../components/tabs/ApprovalsTab'
import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { HistoryTab } from '../components/tabs/HistoryTab'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { SessionsSection } from '../components/tabs/SessionsSection'
import { AllowedAppsSection } from '../components/tabs/AllowedAppsSection'
import { SecondFactorSection } from '../components/tabs/SecondFactorSection'
import { SystemTab } from '../components/tabs/SystemTab'
import { api } from '../api'

/**
 * The tables outside the list pages that read as lists, drawn from fixtures, for the tests that hold
 * the tables (tablesFitTheirCards, tableRowsAreOneHeight), as test/listTables.jsx draws the list
 * pages'. A test file mocks `../api` with every read outsideReads.js names as a `vi.fn()`, and calls
 * primeOutsideReads() after primeListReads().
 */

const ME = 'aaaaaaaa-0000-4000-8000-000000000001'
const AT = '2026-11-20T09:00:00Z'
const LONG = 'With_A_Name_Longer_Than_Its_Column'
const PEOPLE = [
  { user_id: ME, email: 'ada@site.test', display_name: 'Ada Administrator', role: 'Administrator', status: 'active', last_sign_in_at: AT },
  { user_id: 'aaaaaaaa-0000-4000-8000-000000000002', email: 'manager@site.test', display_name: null, role: 'Shopfloor_Manager', status: 'active', last_sign_in_at: null },
]
const GATEWAY = {
  id: '12000000-0000-4000-8000-000000000001', name: `Line_A_Gateway_${LONG}`, sparkplug_id: 'gwy120000000000400080001',
  deployment: 'remote', is_archived: false, status: 'ONLINE', enrolled_at: AT, credential_revoked_at: null, issued_at: AT,
}
const ENTITY = { kind: 'devices', id: 'd0000001-0000-4000-8000-000000000001', name: `CNC_Mill_01_${LONG}`, second_ids: ['devd00000010000400080000'], state: 'active', variant: 'quarantined' }
const ARCHIVED = { entity_type: 'device', entity_id: 'd0000003-0000-4000-8000-000000000003', name: `Old_Press_${LONG}`, archived_at: AT, auto_delete_at: '2027-01-20T09:00:00Z' }
const RETIRED = { entity_type: 'device', entity_id: 'd0000004-0000-4000-8000-000000000004', name: `Gone_Lathe_${LONG}`, retired_at: AT, archived_at: AT, retired_by: ME, retired_by_email: 'ada@site.test', sparkplug_id: 'devd00000040000400080000' }
const PROPOSAL = {
  id: 'p1', entity_type: 'devices', entity_id: ENTITY.id, patch: { name: 'Cell 4 Lathe' }, rationale: null, status: 'open',
  proposed_by: ME, proposed_by_email: 'ada@site.test', proposed_at: AT, decided_by: null, decided_at: null, decision_reason: null,
  applied_trail_id: null, target_label: ENTITY.name, target_missing: true, current: { name: ENTITY.name },
}
const OCCURRENCE = {
  occurrence: {
    id: 'o1', fingerprint: 'fp-o1', entity_type: 'device', entity_id: ENTITY.id, sparkplug_id: 'devd00000010000400080000',
    alert_name: `Spindle Overload ${LONG}`, severity: 'warning', status: 'firing', summary: 'Load over 110 %', starts_at: AT, ends_at: null,
    acknowledged_at: null, acknowledged_by: null, acknowledged_by_email: null, acknowledgement_reason: null, acknowledgement_note: null,
  },
  ended_at: null,
  replaced: false,
}
const BLUEPRINT = {
  id: 'bb000000-0000-4000-8000-000000000001', key: 'bearing-hot', name: `Bearing too hot ${LONG}`, description: 'A bearing over its limit for a while.',
  inputs: [{ input: 'machines', name: 'Machines', selector: { device: { multiple: true } } }, { input: 'limit', selector: { number: {} }, default: 80 }],
  triggers: [{ trigger: 'threshold', device: { '!input': 'machines' }, metric: 'Spindle/TEMPERATURE', above: { '!input': 'limit' } }], conditions: [],
  actions: [{ action: 'alert', severity: 'warning' }], created_at: AT, updated_at: AT,
  automations: [{ key: 'lathe-hot', alias: `Lathe hot ${LONG}` }, { key: 'mill-hot', alias: 'Mill hot' }],
}
const SESSION = { id: 's1', user_agent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', created_at: AT, last_active_at: AT, is_current: false }
const LOG = { time: AT, ns: '1', level: 'ERROR', message: 'crashed\nTraceback (most recent call last):', fields: {}, line: '{"level":"ERROR"}', cut: false }
const SERVICE = { service_uuid: 'f1111111-0000-4000-8000-000000000006', service_name: 'Grafana Dashboards', service_type: 'MONITORING', endpoint_url: 'http://localhost:3002', exposure: 'NETWORK', image: null, status: 'ACTIVE', last_heartbeat: AT }

const ROUTES = [
  ['/api/v1/entities', [ENTITY]], ['/api/v1/archives/retired', [RETIRED]], ['/api/v1/archives/exports', []], ['/api/v1/archives', [ARCHIVED]],
  ['/api/v1/proposals', [PROPOSAL]], ['/api/v1/directory', [SERVICE]],
]

/** Every read these pages make, answered from the fixtures. */
export function primeOutsideReads() {
  api.get.mockImplementation((p) => Promise.resolve((ROUTES.find(([r]) => p.startsWith(r)) || [null, []])[1]))
  api.listPeople.mockResolvedValue(PEOPLE)
  api.listUserAccounts.mockResolvedValue(PEOPLE)
  api.personSessionSummary.mockResolvedValue(null)
  api.personSessions.mockResolvedValue([])
  api.listApps.mockResolvedValue([{ id: 'app-1', client_name: `Shift Reports ${LONG}`, client_type: 'public', part_of_stack: false, people_allowing: 1, created_at: AT, redirect_uris: ['https://reports.test/cb', 'https://reports.test/cb2'] }])
  api.appApprovals.mockResolvedValue([])
  api.listGatewayCredentials.mockResolvedValue([GATEWAY])
  api.listBrokerInventory.mockResolvedValue({
    clients: [{ username: GATEWAY.sparkplug_id, roles: ['gateway'], disabled: false }, { username: 'aber_ingestion', roles: ['ingestion'], disabled: false }],
    roles: [{ rolename: 'gateway', acls: [{ acltype: 'publishClientSend', topic: 'spBv1.0/#', allow: true }] }],
  })
  api.listServicePrincipals.mockResolvedValue([{ principal_id: 'b0000000-0000-4000-8000-000000000001', name: `Line 4 OEE report ${LONG}`, permissions: ['telemetry:read', 'audit_trail:read', 'archive:manage', 'proposal:create'], created_at: null, can_sign_in: false }])
  api.listServiceTokens.mockResolvedValue(new Map())
  api.listRevokedServiceTokens.mockResolvedValue(new Set())
  api.listRevokedServicePrincipals.mockResolvedValue(new Map())
  api.readAlertOccurrences.mockResolvedValue([OCCURRENCE])
  api.readAutomationBlueprints.mockResolvedValue([BLUEPRINT])
  api.readBuiltInAlerts.mockResolvedValue([])
  api.listMySessions.mockResolvedValue([SESSION])
  api.listMyAppApprovals.mockResolvedValue([{ client_id: 'app-1', client_name: `Shift Reports ${LONG}`, part_of_stack: true, granted_at: AT, scopes: ['openid', 'email'] }])
  api.listMyFactors.mockResolvedValue([{ id: 'f1', friendly_name: `Phone ${LONG}`, factor_type: 'totp', status: 'verified', created_at: AT }])
  api.assuranceLevel.mockResolvedValue({ currentLevel: 'aal2', nextLevel: 'aal2' })
  api.readServiceLogs.mockImplementation(async (params = {}) => (params.service
    ? { observability: true, services: ['ingestion'], service: params.service, level: 'any', filter: '', range: '1h', lines: [LOG], more: false, clamped: [] }
    : { observability: true, services: ['ingestion'], lines: [] }))
}

const props = { showToast: () => {}, hasPermission: () => true, userRole: 'Administrator', currentUserId: ME }
/** Each README row's page, at its address. */
export const OUTSIDE = {
  'Entities Active': ['/entities', () => <EntitiesTab {...props} />],
  'Entities Archived': ['/entities/archived', () => <EntitiesTab {...props} />],
  'Entities Retired': ['/entities/retired', () => <EntitiesTab {...props} />],
  'Approvals proposals': ['/approvals', () => <ApprovalsTab {...props} />],
  'Access Control People': ['/access-control', () => <AccessControlTab {...props} />],
  'Access Control Apps': ['/access-control/apps', () => <AccessControlTab {...props} />],
  'Access Control Broker credentials': ['/access-control/credentials', () => <AccessControlTab {...props} />],
  'Access Control Machine identities': ['/access-control/identities', () => <AccessControlTab {...props} />],
  'Access Control Broker accounts': ['/access-control/accounts', () => <AccessControlTab {...props} />],
  'Access Control Broker roles': ['/access-control/roles', () => <AccessControlTab {...props} />],
  'History Alerts': ['/history/alerts', () => <HistoryTab {...props} />],
  'Automations Blueprints': ['/automations/blueprints', () => <AutomationsTab {...props} />],
  'Automations Built-in': ['/automations/built-in', () => <AutomationsTab {...props} />],
  'Profile Sessions': ['/profile/sessions', () => <SessionsSection {...props} />],
  'Profile Allowed Apps': ['/profile/allowed-apps', () => <AllowedAppsSection {...props} />],
  'Profile MFA': ['/profile/mfa', () => <SecondFactorSection {...props} />],
  'System Logs': ['/system/logs', () => <SystemTab {...props} />],
}

/** The header of the README's table of them, which test/listTables.jsx's parser reads past: it comes first. */
const HEAD = '| Where | Table | Row opens | Stays |'

/** The README's table of the tables outside the list pages: `{ key, opens, stays, steps: { N: [labels] } }`. */
export function outsideRows(README) {
  const section = README.slice(README.indexOf('\n## Table and Row Conventions\n'))
  const lines = section.split('\n').filter(l => /^\s*\| /.test(l))
  const head = lines.findIndex(l => l.includes(HEAD))
  const cells = (l) => l.trim().slice(1, -1).split('|').map(c => c.trim())
  const steps = cells(lines[head]).slice(4).map(c => Number(c.replace(/\D/g, '')))
  const rows = []
  for (const l of lines.slice(head + 1)) {
    if (l.includes(':---')) continue
    const [where, table, opens, stays, ...rest] = cells(l)
    // The table ends where the list pages' begins.
    if (where === 'Page') break
    const list = (c) => (c ? c.split(',').map(s => s.trim()) : [])
    rows.push({ key: `${where} ${table}`, opens, stays: list(stays), steps: Object.fromEntries(steps.map((n, i) => [n, list(rest[i])])), headSteps: steps })
  }
  return rows
}

/** A README row's table, drawn, with every group open. */
export async function outsideTableOf(key) {
  const [address, draw] = OUTSIDE[key]
  window.history.replaceState(null, '', address)
  await act(async () => { render(draw()) })
  await waitFor(() => expect(document.querySelector('table.table-fit tbody tr')).toBeTruthy())
  for (const b of document.querySelectorAll('.table-group-button[aria-expanded="false"]')) fireEvent.click(b)
  await waitFor(() => expect(document.querySelector('table.table-fit tbody tr:not(.table-group-row)')).toBeTruthy())
  return document.querySelector('table.table-fit')
}
