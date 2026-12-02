/**
 * The replay lanes have a tab of their own on the Devices page, Replay, so the Registered tab, its
 * counts and the sidebar's red number cover the plant's devices only. A link to a lane opens the
 * Replay tab; the sidebar lists Replay under Devices, and a lane's firing alert flags that item and
 * never Devices' number. Quarantine's merge suggestions leave the lanes out.
 */
import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../components/common/Sidebar'
import { deviceAlertsByTab, navSignalsFrom } from '../hooks/useNavSignals'
import { currentUrl } from '../hooks/useUrlState'
import { DEFAULT_ROLE_PERMISSIONS_MAP } from '../hooks/usePermissions'
import { DEVICES_TABS, TABS, signalTabOf, tabHref, tabIsVisible } from '../navigation'
import { deviceUrl, devicesOnGatewayUrl, replayLaneUrl, replayLanesUrl } from '../routes'
import { deviceChipProps } from '../utils/deviceStatus'
import { leadKey, signalFromParts } from '../utils/navSignal'
import { suggestMatches } from '../utils/quarantineMatching'
import { currentTabLink, tabLink } from '../test/tabBar'
import { filterList, offered, openFiltersPanel, valuesShown } from '../test/listFilters'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), automationsForEntity: vi.fn().mockResolvedValue([]) } }
})
vi.mock('../lib/supabaseClient', () => ({ supabase: { functions: { invoke: vi.fn() } } }))
vi.mock('../hooks/useRealtimeTable', () => ({ useRealtimeTable: vi.fn() }))

const { api } = await import('../api')
const { DevicesTab } = await import('../components/tabs/DevicesTab')

const MACHINE_ID = 'aaaaaaaa-0000-4000-8000-000000000001'
const LANE_ID = 'bbbbbbbb-0000-4000-8000-000000000002'
const OLD_LANE_ID = 'bbbbbbbb-0000-4000-8000-000000000003'

const device = (over = {}) => ({
  asset_id: MACHINE_ID, asset_name: 'Lathe_01', sparkplug_id: 'devaaaaaaaa000040008000', status: 'ONLINE',
  is_archived: false, is_quarantined: false, active_gateway_id: 'gw-1', location_scope: 'gateway',
  location_source: 'followed_cell', effective_cell_id: 'cell-1', gateway_cell_id: 'cell-1',
  first_dbirth_at: '2026-11-01T10:00:00Z', created_at: '2026-10-01T10:00:00Z', last_birth_metrics: [], submodel_schema_ids: [], ...over,
})
const MACHINE = device()
const LANE = device({
  asset_id: LANE_ID, asset_name: 'Lathe_01 (replay)', sparkplug_id: 'devbbbbbbbb000040008000', shadow_of: MACHINE_ID,
  active_gateway_id: 'gw-play', location_source: 'shadow', effective_cell_id: null, gateway_cell_id: null, status: 'OFFLINE',
})
const ARCHIVED_LANE = { ...LANE, asset_id: OLD_LANE_ID, asset_name: 'Press_02 (replay)', sparkplug_id: 'devbbbbbbbb000040008003', is_archived: true }

function reads(devices, quarantine = []) {
  api.get.mockImplementation(async (path) => {
    if (path.startsWith('/api/v1/devices')) return devices
    if (path.startsWith('/api/v1/quarantine')) return quarantine
    if (path.startsWith('/api/v1/gateways')) return [
      { gateway_id: 'gw-1', gateway_name: 'Line_A', cell_id: 'cell-1', location_scope: 'cell', status: 'ONLINE', is_archived: false },
      { gateway_id: 'gw-play', gateway_name: 'Playback', is_shadow: true, location_scope: 'cell', status: 'OFFLINE', is_archived: false },
    ]
    if (path.startsWith('/api/v1/cells')) return [{ cell_id: 'cell-1', cell_name: 'Turning' }]
    return []
  })
}

async function visit(address, first) {
  window.history.replaceState(null, '', address)
  render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} userRole="Administrator" activeAlerts={[]} />)
  await waitFor(() => expect(screen.getAllByText(first).length).toBeGreaterThan(0))
}

const rowNames = () => [...document.querySelectorAll('tbody td.fit-name')].map(td => td.textContent)
const pathAndQuery = () => { const u = new URL(currentUrl(), 'http://x'); return `${u.pathname}${u.search}` }

beforeEach(() => {
  vi.clearAllMocks()
  reads([MACHINE, LANE, ARCHIVED_LANE])
})

describe('the Replay tab', () => {
  it('is the Devices page\'s third tab, after Registered and Quarantine', () => {
    expect(DEVICES_TABS.map(t => t.label)).toEqual(['Registered', 'Quarantine', 'Replay'])
    expect(tabHref('devices', 'replay')).toBe('/devices/replay')
  })

  it('lists the lanes in service and nothing else, each with its machine and its status', async () => {
    await visit('/devices/replay', 'Lathe_01 (replay)')
    expect(currentTabLink()).toHaveTextContent('Replay')
    expect(rowNames()).toEqual(['Lathe_01 (replay)'])
    expect([...document.querySelectorAll('thead th')].map(th => th.textContent)).toEqual(['Name', 'Machine', 'Status'])
    const row = screen.getByText('Lathe_01 (replay)').closest('tr')
    expect(within(row).getByRole('link', { name: /Lathe_01/ })).toHaveAttribute('href', deviceUrl(MACHINE_ID))
    expect(within(row).getByText('OFFLINE')).toBeInTheDocument()
  })

  it('has the search and Filters in its toolbar, and no other filter or New button', async () => {
    await visit('/devices/replay', 'Lathe_01 (replay)')
    const bar = document.querySelector('.filter-bar')
    expect(within(bar).getByRole('searchbox', { name: 'Search replay lanes' })).toBeInTheDocument()
    expect(within(bar).queryByRole('button', { name: /Needs attention/ })).toBeNull()
    expect(within(bar).queryByRole('button', { name: /^Status:/ })).toBeNull()
    expect(within(bar).queryByRole('button', { name: /New Device/ })).toBeNull()
    openFiltersPanel()
    expect(valuesShown('Lifecycle')).toEqual(['Active 1', 'Archived 1'])
    expect(offered(filterList('Status'))).toEqual(
      ['Online', 'Offline / DDEATH', 'Awaiting first birth', 'Publishing unmodelled metrics', 'Out of vocabulary'])
  })

  it('opens the lane\'s drawer on a row, as the roster does, which names the Machine the column does', async () => {
    await visit('/devices/replay', 'Lathe_01 (replay)')
    fireEvent.click(screen.getByText('Lathe_01 (replay)'))
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeTruthy())
    expect(pathAndQuery()).toBe(`/devices/replay?device=${LANE_ID}`)
    // The column goes at the narrowest step (fit-520), so the drawer has it.
    expect(screen.getByRole('columnheader', { name: /Machine/ })).toHaveClass('fit-520')
    const field = within(document.querySelector('.context-panel-open')).getByText('Machine').closest('div')
    expect(within(field.parentElement).getByRole('link', { name: /Lathe_01/ })).toHaveAttribute('href', deviceUrl(MACHINE_ID))
  })

  it('names no Machine in a device\'s drawer on the Registered tab', async () => {
    await visit(`/devices?device=${MACHINE_ID}`, 'Lathe_01')
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeTruthy())
    expect(within(document.querySelector('.context-panel-open')).queryByText('Machine')).toBeNull()
  })
})

describe('the Registered tab', () => {
  it('lists no lane, and counts none in Needs attention or Status', async () => {
    await visit('/devices', 'Lathe_01')
    expect(rowNames()).toEqual(['Lathe_01'])
    expect(screen.getByRole('button', { name: /Needs attention/ })).toHaveTextContent('(0)')
    // The lane is offline and has never been late: neither count holds it.
    // The offline lane is not among them: Offline counts none.
    expect(valuesShown('Status').slice(0, 2)).toEqual(['Online 1', 'Offline / DDEATH 0'])
  })
})

describe('a link to a lane', () => {
  it('opens the Replay tab with its drawer, from the address every page builds for a device', async () => {
    await visit(deviceUrl(LANE.sparkplug_id), 'Lathe_01 (replay)')
    await waitFor(() => expect(pathAndQuery()).toBe(`/devices/replay?device=${LANE_ID}`))
    expect(currentTabLink()).toHaveTextContent('Replay')
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeTruthy())
  })

  it('shows an archived lane in the list as well as its drawer', async () => {
    await visit(deviceUrl(OLD_LANE_ID, true), 'Press_02 (replay)')
    await waitFor(() => expect(pathAndQuery()).toBe(`/devices/replay?lifecycle=active,archived&device=${OLD_LANE_ID}`))
    expect(rowNames()).toContain('Press_02 (replay)ARCHIVED')
  })

  it('names the Replay tab where the link knows it is a lane', () => {
    expect(replayLaneUrl(LANE_ID)).toBe(`/devices/replay?device=${LANE_ID}`)
    expect(replayLanesUrl()).toBe('/devices/replay')
    expect(devicesOnGatewayUrl('gw-play', true)).toBe('/devices/replay?lifecycle=active,archived')
    expect(devicesOnGatewayUrl('gw-1')).toBe('/devices?gateway=gw-1&lifecycle=active,archived')
    expect(deviceChipProps(LANE).to).toBe(replayLaneUrl(LANE_ID))
    expect(deviceChipProps(MACHINE).to).toBe(deviceUrl(MACHINE_ID))
  })

  it('from before the tab, ?replay=1, opens the Replay tab', async () => {
    await visit('/devices?gateway=gw-play&replay=1', 'Lathe_01 (replay)')
    await waitFor(() => expect(pathAndQuery()).toBe('/devices/replay'))
    expect(rowNames()).toEqual(['Lathe_01 (replay)'])
  })

  it('never opens a lane\'s drawer on the Registered tab, nor a device\'s on Replay', async () => {
    await visit(`/devices/replay?device=${MACHINE_ID}`, 'Lathe_01 (replay)')
    await waitFor(() => expect(pathAndQuery()).toBe('/devices/replay'))
    expect(document.querySelector('.context-panel-open')).toBeNull()
  })
})

describe('Quarantine\'s merge suggestions', () => {
  it('leave out a lane that has never played, which a device of the same name would be offered as', () => {
    const held = { asset_id: 'q-1', asset_name: 'Lathe_01 (replay)', reported_metrics: [] }
    const unplayed = { ...LANE, first_dbirth_at: null }
    const unborn = { ...MACHINE, asset_id: 'cccccccc-0000-4000-8000-000000000004', asset_name: 'Lathe_01 (replay)', first_dbirth_at: null }
    expect(suggestMatches(held, [unplayed], [])).toEqual([])
    expect(suggestMatches(held, [unplayed, unborn], []).map(s => s.candidateId)).toEqual([unborn.asset_id])
  })
})

describe('the sidebar', () => {
  const viewerOf = (role) => ({ userRole: role, userId: 'me', hasPermission: (p) => (DEFAULT_ROLE_PERMISSIONS_MAP[role] || []).includes(p) })
  const manager = viewerOf('Shopfloor_Manager')
  let n = 0
  const alertOn = (d, over = {}) => ({
    id: `a-${++n}`, fingerprint: `fp-${n}`, entity_type: 'device', entity_id: d.asset_id, sparkplug_id: d.sparkplug_id,
    alert_name: 'Spindle hot', severity: 'critical', acknowledged_at: null, suppressed: false, ...over,
  })
  const archived = device({ asset_id: 'dddddddd-0000-4000-8000-000000000005', sparkplug_id: 'devdddddddd000040008000', is_archived: true })
  const held = device({ asset_id: 'eeeeeeee-0000-4000-8000-000000000006', sparkplug_id: 'deveeeeeeee000040008000', is_quarantined: true })

  it('splits the device alerts by the tab that lists their device, and leaves out the archived and the held', () => {
    const alerts = [alertOn(MACHINE), alertOn(LANE), alertOn(ARCHIVED_LANE), alertOn(archived), alertOn(held)]
    const { registered, replay } = deviceAlertsByTab(alerts, [MACHINE, LANE, ARCHIVED_LANE, archived, held])
    expect(registered).toEqual([alerts[0]])
    expect(replay).toEqual([alerts[1]])
    // An alert on a device the list does not hold yet still counts, by its UUID or its Sparkplug id.
    expect(deviceAlertsByTab([alertOn({ asset_id: 'new', sparkplug_id: 'devnew' })], []).registered).toHaveLength(1)
    expect(deviceAlertsByTab([alertOn(LANE, { entity_id: null })], [LANE]).replay).toHaveLength(1)
  })

  it('counts only the devices Registered lists in Devices\' red number, and a lane\'s alert on Replay alone', () => {
    const devices = [MACHINE, LANE, archived]
    const signals = navSignalsFrom({ devices, alerts: [alertOn(LANE), alertOn(archived)] }, manager)
    expect(signals.devices.parts).toEqual({
      replay: { tone: 'danger', count: 1, note: '1 replay lane with a firing alert', tabNote: '1 with a firing alert', tabOnly: true },
    })
    // Nothing on the page's own row: no tone, no number, no words, and the rail opens the bare page.
    expect(signals.devices).toMatchObject({ tone: null, count: 0, note: '' })
    expect(leadKey(signals.devices)).toBeNull()
    expect(tabHref('devices', signalTabOf(TABS.find(t => t.id === 'devices'), signals.devices))).toBe('/devices')
    // A device's alert beside it leads, alone.
    const both = navSignalsFrom({ devices, alerts: [alertOn(LANE), alertOn(MACHINE)] }, manager).devices
    expect(both).toMatchObject({ tone: 'danger', count: 1, note: '1 device with a firing alert' })
    expect(Object.keys(both.parts).sort()).toEqual(['alerts', 'replay'])
  })

  const adminTabs = () => TABS.filter(t => t.group && tabIsVisible(t, () => true, 'Administrator'))
  const LANE_ONLY = signalFromParts({ replay: { tone: 'danger', count: 2, note: '2 replay lanes with a firing alert', tabNote: '2 with a firing alert', tabOnly: true } })
  const numbers = () => [...document.querySelectorAll('.sidebar-item-count, .sidebar-tab-count')].filter(el => !el.closest('[hidden]'))
  const devicesLink = () => [...document.querySelectorAll('a.sidebar-item')].find(a => a.getAttribute('aria-label')?.startsWith('Devices'))

  it('lists Replay under Devices, and puts a lane\'s alert on it while the list shows', () => {
    window.history.replaceState(null, '', '/devices')
    render(<Sidebar tabs={adminTabs()} currentTab="devices" mode="expanded" signals={{ devices: LANE_ONLY }} />)
    const list = document.getElementById('sidebar-tabs-devices')
    const replay = within(list).getByRole('link', { name: 'Replay, 2 with a firing alert' })
    expect(replay).toHaveAttribute('href', '/devices/replay')
    expect(replay).toHaveClass('sidebar-tab-danger')
    expect(devicesLink()).toHaveAttribute('aria-label', 'Devices')
    expect(devicesLink()).not.toHaveClass('sidebar-item-danger')
    expect(numbers().map(el => el.textContent)).toEqual(['2'])
  })

  it('never shows a lane\'s alert on Devices\' own entry, where the list is shut or the rail collapsed', () => {
    window.history.replaceState(null, '', '/site-map')
    const { unmount } = render(<Sidebar tabs={adminTabs()} currentTab="site-map" mode="expanded" signals={{ devices: LANE_ONLY }} />)
    expect(devicesLink()).toHaveAttribute('aria-label', 'Devices')
    expect(numbers()).toEqual([])
    unmount()
    render(<Sidebar tabs={adminTabs()} currentTab="site-map" mode="collapsed" signals={{ devices: LANE_ONLY }} />)
    expect(devicesLink()).toHaveAttribute('aria-label', 'Devices')
    expect(numbers()).toEqual([])
  })
})

describe('the tab bar', () => {
  it('opens the Replay tab from its link', async () => {
    await visit('/devices', 'Lathe_01')
    fireEvent.click(tabLink('Replay'))
    await waitFor(() => expect(rowNames()).toEqual(['Lathe_01 (replay)']))
    expect(pathAndQuery()).toBe('/devices/replay')
  })
})
