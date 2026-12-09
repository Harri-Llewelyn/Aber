/**
 * Every link to an alert leads where the viewer can act on it, and all of them agree: the counter's
 * row, the toast when it fires and resolves, the acknowledgement's toast and the desktop
 * notification. A page the viewer may not open is passed over (an Operator may not open Capture, so
 * a job's alert leads to its rule). An alert's own page comes first, as an automation's alert leads
 * to the automation; then a device's or a gateway's drawer; then its rule, which an alert with no
 * device falls back to.
 */
import React from 'react'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlertPill } from '../components/common/AlertPill'
import { AlertBanner } from '../components/common/ContextPanel'
import { AlertActsContext } from '../components/common/AlertActs'
import { alertToastUrl, POLL_INTERVAL_MS, usePlatformAlerts } from '../hooks/usePlatformAlerts'
import { alertSubjectUrl } from '../utils/alertAcknowledgement'
import { alertOpener } from '../utils/desktopNotifications'
import { visiblePages } from '../navigation'
import { alertPage, automationForTriggerUrl, builtInRuleUrl, captureJobUrl, deviceUrl, gatewayUrl, machineIdentityUrl } from '../routes'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { acknowledgeAlert: vi.fn(() => Promise.resolve({})), withdrawAlertAcknowledgement: vi.fn() } }
})

/** Which pages a role may open, as App asks. */
const pagesOf = (role) => (page) => visiblePages(() => true, role).some(t => t.id === page)
const OPERATOR = pagesOf('Operator')
const MANAGER = pagesOf('Shopfloor_Manager')

const JOB = '7d2c0000-0000-4000-8000-000000001728'
const PRINCIPAL = 'b0000000-0000-4000-8000-000000001728'
const TRIGGER = 'c0000000-0000-4000-8000-000000001728'
const base = { severity: 'warning', starts_at: '2026-12-09T09:00:00Z', summary: '', labels: {}, acknowledged_at: null }
const jobAlert = { ...base, id: 'j1', fingerprint: 'fp-job', alert_name: 'Capture or Playback Failed', entity_type: 'platform',
  sparkplug_id: null, rule_uid: 'aber-job-failed', labels: { job: `playback job ${JOB}` } }
const jobRule = builtInRuleUrl('aber-job-failed', 'Capture or Playback Failed')
const deviceAlert = { ...base, id: 'd1', fingerprint: 'fp-dev', alert_name: 'Press Running Hot', entity_type: 'device',
  sparkplug_id: 'devaaaaaaaa000040001728', rule_uid: 'site-press-hot' }
const gatewayAlert = { ...base, id: 'g1', fingerprint: 'fp-gw', alert_name: 'Gateway Stale', entity_type: 'gateway',
  sparkplug_id: 'gwy7000000100004000801728', rule_uid: 'aber-gateway-stale' }

/** Where the counter's row leads. */
function counterLeads(alert, canOpen) {
  const view = render(<AlertPill alerts={[alert]} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} canOpen={canOpen} />)
  fireEvent.click(screen.getByRole('button', { name: /firing alerts?$/i }))
  const href = document.querySelector('a.alert-pill-item-link')?.getAttribute('href') ?? null
  view.unmount()
  return href
}

/** Where a click on the alert's desktop notification leads. */
function notificationLeads(alert, canOpen) {
  const navigate = (to) => to
  const showDevice = (id) => deviceUrl(id)
  const showGateway = (id) => gatewayUrl(id)
  return alertOpener({ showDevice, showGateway, navigate, canOpen })(alert)
}

describe('a page the viewer may not open is passed over', () => {
  it('names no page for an alert whose page the viewer may not open', () => {
    expect(OPERATOR('capture')).toBe(false)
    expect(alertPage(jobAlert, OPERATOR)).toBeNull()
    expect(alertPage(jobAlert, MANAGER)).toEqual({ to: captureJobUrl('playback', JOB), title: 'Show this playback on the Capture page' })
    const token = { ...base, entity_type: 'service_identity', entity_id: PRINCIPAL }
    expect(alertPage(token, pagesOf('Administrator'))?.to).toBe(machineIdentityUrl(PRINCIPAL))
    expect(alertPage(token, MANAGER)).toBeNull()
    // Asked nothing, every page is open.
    expect(alertPage(jobAlert)?.to).toBe(captureJobUrl('playback', JOB))
  })

  it.each([
    ['an Operator', OPERATOR, jobRule],
    ['a Shopfloor Manager', MANAGER, captureJobUrl('playback', JOB)],
  ])("leads %s's every link to a job's alert to one place", (_, canOpen, want) => {
    expect(counterLeads(jobAlert, canOpen)).toBe(want)
    expect(alertToastUrl(jobAlert, canOpen)).toBe(want)
    expect(alertSubjectUrl(jobAlert, canOpen)).toBe(want)
    expect(notificationLeads(jobAlert, canOpen)).toBe(want)
  })

  it("links an Operator's acknowledgement toast to the rule, where they acknowledged it", async () => {
    const showToast = vi.fn()
    render(
      <AlertActsContext.Provider value={{ alerts: [jobAlert], userRole: 'Operator', userId: 'u1', showToast, canOpen: OPERATOR }}>
        <AlertBanner alert={jobAlert} open />
      </AlertActsContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }))
    const dialog = screen.getByRole('dialog', { name: /^Acknowledge Alert — / })
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Reason' }), { target: { value: 'investigating' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Acknowledge Alert' })) })
    expect(showToast).toHaveBeenCalledWith('Alert acknowledged: Capture or Playback Failed', 'success', { to: jobRule })
  })
})

describe("a device's or a gateway's alert leads to its drawer before its rule", () => {
  it.each([
    ['a device', deviceAlert, deviceUrl(deviceAlert.sparkplug_id)],
    ['a gateway', gatewayAlert, gatewayUrl(gatewayAlert.sparkplug_id)],
    ['a device that matched no row', { ...deviceAlert, sparkplug_id: null }, builtInRuleUrl('site-press-hot', 'Press Running Hot')],
    ['a gateway that matched no row', { ...gatewayAlert, sparkplug_id: null }, builtInRuleUrl('aber-gateway-stale', 'Gateway Stale')],
  ])('leads the toast for %s where the counter does', (_, alert, want) => {
    expect(alertToastUrl(alert)).toBe(want)
    expect(counterLeads(alert)).toBe(want)
    expect(notificationLeads(alert)).toBe(want)
  })

  it.each([
    ['a device', deviceAlert],
    ['a gateway', gatewayAlert],
  ])("leads every link to an automation's alert on %s to the automation first", (_, subject) => {
    const alert = { ...subject, fingerprint: `condition:${TRIGGER}:${subject.sparkplug_id}:Spindle/LOAD`, rule_uid: null }
    const want = automationForTriggerUrl(TRIGGER)
    expect(alertToastUrl(alert)).toBe(want)
    expect(counterLeads(alert)).toBe(want)
    expect(notificationLeads(alert)).toBe(want)
  })
})

describe('the toasts the alerts hook raises', () => {
  let current = []
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const { supabase } = await import('../lib/supabaseClient')
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: {} } })
    vi.spyOn(supabase, 'from').mockImplementation(() => ({
      select: () => ({ order: () => Promise.resolve({ data: current, error: null }) }),
    }))
    vi.spyOn(supabase, 'channel').mockReturnValue({ on() { return this }, subscribe() { return this } })
    vi.spyOn(supabase, 'removeChannel').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** The toasts' links as `alerts` start firing and then resolve, for a viewer who may open `canOpen`'s pages. */
  async function toastLinks(alerts, canOpen) {
    current = []
    const showToast = vi.fn()
    const { unmount } = renderHook(() => usePlatformAlerts(showToast, undefined, canOpen))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    current = alerts
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    current = []
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    unmount()
    return showToast.mock.calls.map(([msg, , options]) => [msg, options.to])
  }

  it("links an Operator's job toasts to the rule, firing and resolved, and a Shopfloor Manager's to the job", async () => {
    expect(await toastLinks([jobAlert], OPERATOR)).toEqual([
      ['Capture or Playback Failed', jobRule],
      ['Resolved — Capture or Playback Failed', jobRule],
    ])
    expect(await toastLinks([jobAlert], MANAGER)).toEqual([
      ['Capture or Playback Failed', captureJobUrl('playback', JOB)],
      ['Resolved — Capture or Playback Failed', captureJobUrl('playback', JOB)],
    ])
  })

  it("links a device's toasts to its drawer, firing and resolved", async () => {
    expect(await toastLinks([deviceAlert], OPERATOR)).toEqual([
      ['Press Running Hot', deviceUrl(deviceAlert.sparkplug_id)],
      ['Resolved — Press Running Hot', deviceUrl(deviceAlert.sparkplug_id)],
    ])
  })
})
