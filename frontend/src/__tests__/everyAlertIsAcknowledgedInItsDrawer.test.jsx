/**
 * Every firing alert is acknowledged somewhere, and that place is where the alert counter's row leads,
 * as the acknowledgement's own toast does: a device's or a gateway's alert in that drawer, a machine
 * identity's in the identity's drawer, a capture or playback job's at the top of the Capture page
 * narrowed to the job, an automation's on the automation's Firing now rows, and any other, a built-in
 * rule's or a site's own, on its rule's Firing now rows on Automations › Built-in. Each kind is followed
 * from the counter to that page, which must offer Acknowledge for it; and the kinds cover every
 * entity_type platform_alerts admits and every rule this release ships.
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AlertPill } from '../components/common/AlertPill'
import { AlertActsContext } from '../components/common/AlertActs'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { CaptureTab } from '../components/tabs/CaptureTab'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { BuiltInAlertDrawer } from '../components/tabs/BuiltInAlertDrawer'
import { MachineIdentityDrawer } from '../components/tabs/MachineIdentityDrawer'
import { BUILT_IN_RULES } from '../utils/builtInAlerts'
import { describePrincipal, tokenStatus } from '../utils/serviceIdentities'
import { alertSubjectUrl } from '../utils/alertAcknowledgement'
import { gatewaySparkplugId } from '../utils/sparkplugId'
import { builtInRuleUrl, captureJobUrl, deviceUrl, gatewayUrl, machineIdentityUrl } from '../routes'
import { visiblePages } from '../navigation'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  // Every read the pages here make answers nothing unless a case says otherwise.
  const fns = {}
  const api = new Proxy(fns, {
    get: (target, key) => (typeof key === 'string' && key !== 'then'
      ? (target[key] ??= vi.fn(() => Promise.resolve([])))
      : undefined),
  })
  return { ...actual, api }
})
vi.mock('../lib/supabaseClient', () => ({ supabase: { functions: { invoke: vi.fn() } } }))
vi.mock('../hooks/useRealtimeTable', () => ({ useRealtimeTable: vi.fn() }))

const { api } = await import('../api')

const ROOT = path.resolve(__dirname, '../../..')
const OPERATOR = 'a0d17231-0000-4000-8000-000000001728'

const DEVICE = {
  asset_id: 'aaaaaaaa-0000-4000-8000-000000001728', asset_name: 'Press_04', sparkplug_id: 'devaaaaaaaa000040001728',
  status: 'ONLINE', is_quarantined: false, is_archived: false, active_gateway_id: null, cell_id: null,
  created_at: '2026-12-01T00:00:00Z',
}
const gatewayRow = (id, over = {}) => ({
  gateway_id: id, gateway_name: 'Line_4_Gateway', sparkplug_id: gatewaySparkplugId(id), sparkplug_group: 'Plant-A',
  cell_id: null, location_scope: 'site_wide', status: 'ONLINE', deployment: 'host', is_simulated: false, is_shadow: false,
  is_archived: false, access_url: null, last_heartbeat: new Date().toISOString(), device_count: 0, devices: [], ...over,
})
const GATEWAY = gatewayRow('70000001-0000-4000-8000-000000001728')
const PLAYBACK = gatewayRow('70000009-0000-4000-8000-000000001728', {
  gateway_name: 'Playback', is_simulated: true, is_shadow: true, status: 'OFFLINE', last_heartbeat: null,
})
const PRINCIPAL = 'b0000000-0000-4000-8000-000000001728'
const IDENTITY = { principal_id: PRINCIPAL, name: 'Line 4 OEE report', permissions: ['telemetry:read'], can_sign_in: false }
const JOB = '7d2c0000-0000-4000-8000-000000001728'
const TRIGGER = 'aaaaaaaa-0000-4000-8000-000000001729'
const AUTOMATION = {
  id: 'press-4-hot', alias: 'Press 4 running hot', enabled: true,
  triggers: [{ trigger: 'threshold', device: DEVICE.asset_id, metric: 'Press/TEMPERATURE', above: 80 }],
  actions: [{ action: 'alert', severity: 'warning' }],
}

let seq = 0
const alert = (over = {}) => ({
  id: `alert-${++seq}`, fingerprint: `fp-${seq}`, alert_name: 'Press Running Hot', severity: 'warning',
  summary: 'Something is wrong', starts_at: '2026-12-08T09:00:00Z', acknowledged_at: null, labels: {}, ...over,
})
const ruleAlert = (uid, over = {}) => {
  const rule = BUILT_IN_RULES.find(r => r.uid === uid)
  return alert({ rule_uid: uid, alert_name: rule.title, labels: { alertname: rule.title }, entity_type: rule.subject, ...over })
}

/** A page, read by an Operator through App's alerts, as every page is. */
const withActs = (ui, alerts) => (
  <AlertActsContext.Provider value={{ alerts, userRole: 'Operator', userId: OPERATOR, showToast: vi.fn() }}>{ui}</AlertActsContext.Provider>
)

/** Where the counter's row for this alert leads, for a viewer who may open `canOpen`'s pages. */
function counterLeads(a, canOpen) {
  const view = render(<AlertPill alerts={[a]} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} canOpen={canOpen} />)
  fireEvent.click(screen.getByRole('button', { name: /firing alerts?$/i }))
  const href = document.querySelector('a.alert-pill-item-link')?.getAttribute('href') ?? null
  // The counter itself offers no act.
  expect(within(document.querySelector('.alert-pill-panel')).queryByRole('button', { name: /^(Acknowledge|Withdraw)$/ })).toBeNull()
  view.unmount()
  return href
}

/** The one alert a page shows, a drawer's banner or a Firing now row, once it has read. */
const shown = () => waitFor(() => {
  const held = document.querySelectorAll('.context-alert, .firing-now-item')
  expect(held).toHaveLength(1)
  return held[0]
})

// Each page, opened where the counter's row leads: a device's or a gateway's drawer by its row's id, as
// the row's click opens it in App.
const PAGES = {
  device: async (alerts) => {
    api.get.mockImplementation(p => Promise.resolve(p.startsWith('/api/v1/devices') ? [DEVICE] : []))
    window.history.replaceState(null, '', `/devices?device=${DEVICE.asset_id}`)
    render(withActs(<DevicesTab showToast={vi.fn()} hasPermission={() => true} activeAlerts={alerts} />, alerts))
  },
  gateway: (gateway) => async (alerts) => {
    api.get.mockImplementation(p => Promise.resolve(p.startsWith('/api/v1/gateways') ? [GATEWAY, PLAYBACK] : []))
    window.history.replaceState(null, '', `/gateways?gateway=${gateway.gateway_id}`)
    render(withActs(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} userRole="Operator" activeAlerts={alerts} />, alerts))
  },
  identity: async (alerts) => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    window.history.replaceState(null, '', machineIdentityUrl(PRINCIPAL))
    render(withActs(
      <MachineIdentityDrawer identity={IDENTITY} meta={describePrincipal(PRINCIPAL, IDENTITY)} status={tokenStatus([], now, new Set())} revocation={null} now={now} onClose={() => {}} />,
      alerts,
    ))
  },
  capture: (to) => async (alerts) => {
    window.history.replaceState(null, '', to)
    await act(async () => { render(withActs(<CaptureTab showToast={vi.fn()} userRole="Administrator" />, alerts)) })
  },
  automations: (to) => async (alerts) => {
    api.readBuiltInAlerts.mockResolvedValue(alerts)
    api.readAutomations.mockResolvedValue({
      automations: [AUTOMATION], devices: { [DEVICE.asset_id]: { name: 'Press_04' } },
      rows: [{ id: 'row-1', key: AUTOMATION.id, updated_at: '2026-12-01T00:00:00Z', automation_triggers: [{ id: TRIGGER, is_archived: false }] }],
      active: alerts, history: [],
    })
    window.history.replaceState(null, '', to)
    await act(async () => { render(withActs(<AutomationsTab showToast={vi.fn()} userRole="Operator" hasPermission={() => true} />, alerts)) })
  },
}

const deviceAlert = alert({ entity_type: 'device', sparkplug_id: DEVICE.sparkplug_id, rule_uid: 'site-press-hot' })
const KINDS = [
  { kind: 'a device alert', alert: deviceAlert, leads: deviceUrl(DEVICE.sparkplug_id), page: PAGES.device },
  {
    kind: 'a device alert from a row with no entity_type, read as a device',
    alert: alert({ entity_type: null, sparkplug_id: DEVICE.sparkplug_id }), leads: deviceUrl(DEVICE.sparkplug_id), page: PAGES.device,
  },
  {
    kind: 'a gateway alert',
    alert: ruleAlert('aber-gateway-stale', { sparkplug_id: GATEWAY.sparkplug_id }),
    leads: gatewayUrl(GATEWAY.sparkplug_id), page: PAGES.gateway(GATEWAY),
  },
  {
    kind: "a machine identity's token alert",
    alert: ruleAlert('aber-service-token-expiring', { entity_id: PRINCIPAL }),
    leads: machineIdentityUrl(PRINCIPAL), page: PAGES.identity,
  },
  ...['aber-job-failed', 'aber-job-stuck'].flatMap(uid => ['capture', 'playback'].map(kind => ({
    kind: `${uid} on a ${kind} job`,
    alert: ruleAlert(uid, { labels: { alertname: 'x', job: `${kind} job ${JOB}` } }),
    leads: captureJobUrl(kind, JOB), page: PAGES.capture(captureJobUrl(kind, JOB)),
  }))),
  {
    kind: 'a job rule\'s alert that names no job, as a row written before 0220 does',
    alert: ruleAlert('aber-job-failed', { labels: null }),
    leads: builtInRuleUrl('aber-job-failed', 'Capture or Playback Failed'), page: PAGES.automations(builtInRuleUrl('aber-job-failed')),
  },
  {
    kind: "the playback worker's alert, which is no job's",
    alert: ruleAlert('aber-playback-worker-stale'),
    leads: builtInRuleUrl('aber-playback-worker-stale', BUILT_IN_RULES.find(r => r.uid === 'aber-playback-worker-stale').title),
    page: PAGES.automations(builtInRuleUrl('aber-playback-worker-stale')),
  },
  {
    kind: 'a platform alert',
    alert: ruleAlert('aber-backup-stale'),
    leads: builtInRuleUrl('aber-backup-stale', BUILT_IN_RULES.find(r => r.uid === 'aber-backup-stale').title),
    page: PAGES.automations(builtInRuleUrl('aber-backup-stale')),
  },
  {
    kind: 'an alert a site rule raised about the platform',
    alert: alert({ entity_type: 'platform', rule_uid: 'site-chiller', alert_name: 'Chiller Warm' }),
    leads: builtInRuleUrl('site-chiller', 'Chiller Warm'), page: PAGES.automations(builtInRuleUrl('site-chiller')),
  },
  {
    kind: 'a device alert whose subject matched no device',
    alert: alert({ entity_type: 'device', sparkplug_id: null, rule_uid: 'site-press-hot' }),
    leads: builtInRuleUrl('site-press-hot', 'Press Running Hot'), page: PAGES.automations(builtInRuleUrl('site-press-hot')),
  },
  {
    kind: 'a gateway alert whose subject matched no gateway',
    alert: ruleAlert('aber-gateway-clock-skew', { sparkplug_id: null }),
    leads: builtInRuleUrl('aber-gateway-clock-skew', BUILT_IN_RULES.find(r => r.uid === 'aber-gateway-clock-skew').title),
    page: PAGES.automations(builtInRuleUrl('aber-gateway-clock-skew')),
  },
  {
    kind: 'an alert an automation raised',
    alert: alert({ entity_type: 'device', entity_id: DEVICE.asset_id, sparkplug_id: DEVICE.sparkplug_id, rule_uid: null, fingerprint: `condition:${TRIGGER}:${DEVICE.asset_id}:Press/TEMPERATURE` }),
    leads: `/automations?trigger=${TRIGGER}`, page: PAGES.automations(`/automations?trigger=${TRIGGER}`),
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockResolvedValue([])
  api.activeCaptureJob.mockResolvedValue(null)
  api.activePlaybackJob.mockResolvedValue(null)
  api.playbackWorkerStatus.mockResolvedValue({ held_edge_nodes: [], reported_at: new Date().toISOString() })
  api.jobHistory.mockResolvedValue({ rows: [], total: 0, more: false })
  api.displayNamesFor.mockResolvedValue(new Map())
  api.automationsDocument.mockResolvedValue({ automations: [AUTOMATION], devices: {} })
  api.automationOfTrigger.mockResolvedValue({ key: AUTOMATION.id, alias: AUTOMATION.alias })
})

describe('every alert is acknowledged where the counter leads', () => {
  it.each(KINDS)('$kind', async ({ alert: a, leads, page }) => {
    expect(counterLeads(a)).toBe(leads)
    // The acknowledgement's toast leads to the same place.
    expect(alertSubjectUrl(a)).toBe(leads)

    await page([a])
    const held = await shown()
    fireEvent.click(within(held).getByRole('button', { name: 'Acknowledge' }))
    const dialog = screen.getByRole('dialog', { name: `Acknowledge Alert — ${a.alert_name}` })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Acknowledge Alert/ })).toBeNull())
  })

  it("leads a job's alert to its rule's drawer for an Operator, who cannot open the Capture page", async () => {
    const a = ruleAlert('aber-job-stuck', { labels: { alertname: 'x', job: `capture job ${JOB}` } })
    // As App asks: the pages the viewer may see.
    const canOpen = (page) => visiblePages(() => true, 'Operator').some(t => t.id === page)
    expect(canOpen('capture')).toBe(false)
    const leads = counterLeads(a, canOpen)
    expect(leads).toBe(builtInRuleUrl('aber-job-stuck', BUILT_IN_RULES.find(r => r.uid === 'aber-job-stuck').title))
    expect(canOpen('automations')).toBe(true)
    await PAGES.automations(leads)([a])
    expect(within(await shown()).getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument()
  })

  it('lists a job or the worker on the playback gateway too, with its acts', async () => {
    const job = ruleAlert('aber-job-failed', { labels: { alertname: 'x', job: `playback job ${JOB}` } })
    const worker = ruleAlert('aber-playback-worker-stale', { severity: 'critical' })
    await PAGES.gateway(PLAYBACK)([job, worker])
    await waitFor(() => expect(document.querySelectorAll('.context-alert')).toHaveLength(2))
    // Worst first, each with its own buttons.
    const banners = [...document.querySelectorAll('.context-alert')]
    expect(banners.map(b => b.querySelector('.context-alert-name').textContent)).toEqual([worker.alert_name, job.alert_name])
    for (const b of banners) expect(within(b).getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument()
  })

  it('lists every alert on a device in its drawer, worst first, each with its own state and acts', async () => {
    const acked = { ...deviceAlert, id: 'acked', fingerprint: 'fp-acked', alert_name: 'Press Door Open', severity: 'critical',
      acknowledged_at: '2026-12-08T09:05:00Z', acknowledged_by: OPERATOR, acknowledged_by_email: 'op@aber.local', acknowledgement_reason: 'investigating' }
    const critical = { ...deviceAlert, id: 'crit', fingerprint: 'fp-crit', alert_name: 'Press Overload', severity: 'critical' }
    await PAGES.device([deviceAlert, acked, critical])
    await waitFor(() => expect(document.querySelectorAll('.context-alert')).toHaveLength(3))
    // An acknowledged alert after the others, as the counter lists it.
    const banners = [...document.querySelectorAll('.context-alert')]
    expect(banners.map(b => b.querySelector('.context-alert-name').textContent))
      .toEqual(['Press Overload', 'Press Running Hot', 'Press Door Open'])
    expect(banners.map(b => within(b).getByRole('button', { name: /^(Acknowledge|Withdraw)$/ }).textContent.trim()))
      .toEqual(['Acknowledge', 'Acknowledge', 'Withdraw'])
    expect(banners[2]).toHaveTextContent('Acknowledged by op@aber.local')
  })
})

describe('the kinds are every kind', () => {
  it('cover every entity_type platform_alerts admits', () => {
    // The newest definition of the CHECK, across the migrations in order.
    const dir = path.join(ROOT, 'supabase', 'migrations')
    const defined = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
      .map(f => fs.readFileSync(path.join(dir, f), 'utf8'))
      .flatMap(sql => sql.split('platform_alerts_entity_type_valid CHECK').slice(1).map(rest => rest.slice(0, rest.indexOf(']'))))
      .at(-1)
    const admitted = [...defined.matchAll(/'([a-z_]+)'::text/g)].map(m => m[1]).sort()
    expect(admitted).toEqual(['device', 'gateway', 'platform', 'service_identity'])
    const covered = new Set(KINDS.map(k => k.alert.entity_type ?? 'device'))
    for (const type of admitted) expect(covered, type).toContain(type)
  })

  it.each(BUILT_IN_RULES.map(r => [r.uid, r]))("lead %s's alerts to a page this file follows", (uid, rule) => {
    const subject = {
      gateway: { sparkplug_id: GATEWAY.sparkplug_id }, service_identity: { entity_id: PRINCIPAL },
    }[rule.subject] ?? {}
    // A job rule's alert names its job in a label, followed above; without one it is any other alert.
    expect(counterLeads(ruleAlert(uid, subject))).toBe({
      gateway: gatewayUrl(GATEWAY.sparkplug_id), service_identity: machineIdentityUrl(PRINCIPAL),
    }[rule.subject] ?? builtInRuleUrl(uid, rule.title))
  })

  it.each(BUILT_IN_RULES.map(r => [r.uid, r]))("list %s's alerts firing now in its drawer, with Acknowledge", (uid, rule) => {
    const a = ruleAlert(uid, { sparkplug_id: rule.subject === 'gateway' ? GATEWAY.sparkplug_id : null })
    render(withActs(
      <BuiltInAlertDrawer rule={rule} state={null} firing={[{ id: a.id, severity: a.severity, startsAt: a.starts_at }]} onFirings={() => {}} onClose={() => {}} />,
      [a],
    ))
    const row = within(screen.getByRole('region', { name: 'Firing now' })).getByRole('listitem')
    expect(within(row).getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument()
    cleanup()
  })
})
