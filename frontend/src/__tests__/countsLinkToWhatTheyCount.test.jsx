/**
 * A label that counts records shows the records, and past a handful one link to the page filtered to
 * them: the Areas and Schemas tables' devices, the callouts over the Gateways and Cells pages, and a
 * broker role's Held by on Access Control.
 */
import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { AreasTab } from '../components/tabs/AreasTab'
import { CellsTab } from '../components/tabs/CellsTab'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { SchemasTab } from '../components/tabs/SchemasTab'
import { api } from '../api'
import { brokerCredentialUrl, devicesForSchemaUrl, devicesInAreaUrl, offlineGatewaysUrl, tabUrl, unassignedDevicesUrl } from '../routes'
import { tooltipOf } from '../test/tooltips'
import { openFiltersPanel } from '../test/listFilters'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    loadAreaPlanUrl: vi.fn().mockResolvedValue('blob:plan-1'),
    api: {
      get: vi.fn(), post: vi.fn(), put: vi.fn(), automationsForEntity: vi.fn(),
      listGatewayCredentials: vi.fn(), listBrokerInventory: vi.fn(), listServicePrincipals: vi.fn(),
      listServiceTokens: vi.fn(), listRevokedServiceTokens: vi.fn(), listRevokedServicePrincipals: vi.fn(),
    },
  }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() }, auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) } }
}))

const AREAS = [
  { area_id: 'area-a', area_name: 'North Shop', icon: 'Factory', plan_path: null, plan_aspect: null },
  { area_id: 'area-b', area_name: 'Press Hall', icon: 'Warehouse', plan_path: null, plan_aspect: null },
]
const CELLS = [
  { cell_id: 'cell-1', cell_name: 'Bay 1', area_id: 'area-a', is_archived: false, gateways: [], gateway_count: 0 },
  { cell_id: 'cell-2', cell_name: 'Paint Shop', area_id: 'area-b', is_archived: false, gateways: [], gateway_count: 0 },
]
const device = (id, name, over = {}) => ({
  asset_id: id, asset_name: name, sparkplug_id: `dev${id.padEnd(21, '0')}`, status: 'ONLINE', is_quarantined: false,
  is_archived: false, active_gateway_id: null, cell_id: 'cell-1', location_scope: 'cell', effective_cell_id: 'cell-1',
  effective_area_id: 'area-a', location_source: 'explicit', first_dbirth_at: '2026-11-01T08:00:00Z', ...over,
})
// Two in North Shop's cell, one Area-Wide in it, and one in Press Hall's cell.
const DEVICES = [
  device('d1', 'CNC_01'),
  device('d2', 'CNC_02'),
  device('d3', 'Hall_Meter', { cell_id: null, effective_cell_id: null, location_scope: 'area_wide', location_source: 'area_wide' }),
  device('d4', 'Paint_Robot', { cell_id: 'cell-2', effective_cell_id: 'cell-2', effective_area_id: 'area-b' }),
]

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation((path) => Promise.resolve(
    path.startsWith('/api/v1/areas') ? AREAS
      : path.startsWith('/api/v1/cells') ? CELLS
        : path.startsWith('/api/v1/devices') ? DEVICES : []))
  api.automationsForEntity.mockResolvedValue([])
  api.listServicePrincipals.mockResolvedValue([])
  api.listServiceTokens.mockResolvedValue(new Map())
  api.listRevokedServiceTokens.mockResolvedValue(new Set())
  api.listRevokedServicePrincipals.mockResolvedValue(new Map())
})

afterEach(() => window.history.replaceState(null, '', '/'))

const rowOf = async (name) => waitFor(() => {
  const strong = [...document.querySelectorAll('.table-wrap tbody td strong')].find(s => s.textContent === name)
  expect(strong).toBeTruthy()
  return strong.closest('tr')
})

describe("the Areas table's devices", () => {
  it('draws the devices in an area, its cells’ and the Area-Wide ones, and links the rest to the Devices page on the area', async () => {
    const more = [device('d5', 'CNC_03'), device('d6', 'CNC_04')]
    api.get.mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/areas') ? AREAS
        : path.startsWith('/api/v1/cells') ? CELLS
          : path.startsWith('/api/v1/devices') ? [...DEVICES, ...more] : []))
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} />)
    const row = await rowOf('North Shop')
    const cell = row.querySelector('td:last-child')
    // Five devices: the cells' first, then the Area-Wide one; three chips and one link to the rest.
    expect([...cell.querySelectorAll('a.chip-link')].map(a => a.querySelector('.chip-name').textContent)).toEqual(['CNC_01', 'CNC_02', 'CNC_03'])
    const rest = within(cell).getByRole('link', { name: 'and 2 more devices' })
    expect(rest).toHaveAttribute('href', devicesInAreaUrl('area-a'))
    expect(devicesInAreaUrl('area-a')).toBe('/devices?area=area-a')
    expect(tooltipOf(rest)).toBe('Show every device in North Shop on the Devices page')
    // No number stands for them.
    expect(cell.querySelector('.count-link:not([href="/devices?area=area-a"])')).toBeNull()
  })

  it('draws the quiet dash where an area has none', async () => {
    api.get.mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/areas') ? AREAS : path.startsWith('/api/v1/cells') ? CELLS : []))
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} />)
    const row = await rowOf('Press Hall')
    expect(row.querySelector('td:last-child')).toHaveTextContent(/^—$/)
  })
})

describe("the Schemas table's devices", () => {
  it('draws three of a version’s devices, and links the rest to the Devices page on the version', async () => {
    const schema = { schema_uuid: 's-press', schema_name: 'Press', version: 1, status: 'active', parent_schema_id: null, schema_definition: { properties: {} } }
    const on = (n) => device(`p${n}`, `Press_0${n}`, { submodel_schema_ids: ['s-press'] })
    api.get.mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/schemas') ? [schema] : path.startsWith('/api/v1/devices') ? [1, 2, 3, 4, 5].map(on) : []))
    render(<SchemasTab showToast={vi.fn()} hasPermission={() => true} />)
    const row = await rowOf('Press')
    const cell = row.querySelector('td:last-child')
    expect([...cell.querySelectorAll('a.chip-link')].map(a => a.textContent)).toEqual(['Press_01', 'Press_02', 'Press_03'])
    expect(within(cell).getByRole('link', { name: 'and 2 more devices' })).toHaveAttribute('href', devicesForSchemaUrl('s-press'))
  })
})

describe('the callouts over the Gateways and Cells pages', () => {
  const quiet = (id, name) => ({
    gateway_id: id, gateway_name: name, sparkplug_id: `gwy${id}`.padEnd(24, '0'), cell_id: null, location_scope: 'site_wide',
    status: 'OFFLINE', deployment: 'remote', is_archived: false, last_heartbeat: null, devices: [],
  })

  it('names each offline gateway as a chip, and past five links the rest to the Status filter', async () => {
    const gateways = [1, 2, 3, 4, 5, 6].map(n => quiet(`g${n}`, `Quiet_${n}`))
    api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/gateways') ? gateways : []))
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} />)
    const callout = await waitFor(() => {
      const c = [...document.querySelectorAll('.callout-page')].find(el => el.textContent.includes('gateways offline'))
      expect(c).toBeTruthy()
      return c
    })
    expect(callout.querySelectorAll('a.chip-link')).toHaveLength(5)
    expect(within(callout).getByRole('link', { name: 'Quiet_1' })).toHaveAttribute('href', '/gateways?search=g1')
    expect(within(callout).getByRole('link', { name: 'and 1 more gateways offline' })).toHaveAttribute('href', offlineGatewaysUrl())
    expect(offlineGatewaysUrl()).toBe('/gateways?status=STALE,OFFLINE')
  })

  it('names each device with no gateway as a chip, the rest in place, as no list holds them', async () => {
    const loose = [1, 2, 3, 4, 5, 6].map(n => device(`l${n}`, `Loose_${n}`, { active_gateway_id: null }))
    api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/devices') ? loose : []))
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} />)
    const callout = await waitFor(() => {
      const c = [...document.querySelectorAll('.callout-page')].find(el => el.textContent.includes('not assigned to any gateway'))
      expect(c).toBeTruthy()
      return c
    })
    expect(callout.querySelectorAll('a.chip-link')).toHaveLength(5)
    expect(within(callout).getByRole('button', { name: '+1' })).toBeInTheDocument()
  })

  it("names each device with no cell as a chip, and past five links the rest to the Devices page's Unassigned", async () => {
    const loose = [1, 2, 3, 4, 5, 6].map(n => device(`u${n}`, `Unfiled_${n}`, { cell_id: null, effective_cell_id: null, location_source: 'unassigned' }))
    api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/devices') ? loose : []))
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} />)
    const callout = await waitFor(() => {
      const c = [...document.querySelectorAll('.callout-page')].find(el => el.textContent.includes('not linked to any cell'))
      expect(c).toBeTruthy()
      return c
    })
    expect(callout.querySelectorAll('a.chip-link')).toHaveLength(5)
    expect(within(callout).getByRole('link', { name: 'and 1 more devices' })).toHaveAttribute('href', unassignedDevicesUrl())
    expect(unassignedDevicesUrl()).toBe('/devices?cell=__unassigned__')
  })
})

describe('a chip column is one line high', () => {
  it('draws the chips and the link in one row that adds nothing to its column', async () => {
    api.get.mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/areas') ? AREAS : path.startsWith('/api/v1/cells') ? CELLS
        : path.startsWith('/api/v1/devices') ? [...DEVICES, device('d5', 'CNC_03'), device('d6', 'CNC_04')] : []))
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} />)
    const row = await rowOf('North Shop')
    const line = row.querySelector('td:last-child .tag-list-line')
    expect(line).toBeTruthy()
    // Unmeasured in jsdom, the three it asks room for.
    expect(line.querySelectorAll('.tag-list-shown > a.chip-link')).toHaveLength(3)
    expect(line.querySelector('.tag-list-shown > .tag-list-more')).toHaveTextContent('and 2 more')
    expect(line.querySelector('.tag-list-sizer')).toBeTruthy()
  })

  it("opens a cell's other gateways in its drawer, as no page lists them", async () => {
    const gw = (n, archived = false) => ({ gateway_id: `gw-${n}`, gateway_name: `Gateway_${n}`, cell_id: 'cell-1', status: 'ONLINE', is_archived: archived, last_heartbeat: new Date().toISOString() })
    api.get.mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/areas') ? AREAS
        : path.startsWith('/api/v1/cells') ? [{ ...CELLS[0], gateways: [1, 2, 3, 4].map(n => gw(n)), gateway_count: 4 }] : []))
    window.history.replaceState(null, '', '/cells')
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} />)
    const row = await rowOf('Bay 1')
    const more = within(row).getByRole('link', { name: 'and 1 more gateways' })
    expect(tooltipOf(more)).toBe("Open Bay 1's details, which list every gateway in it")
    fireEvent.click(more)
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeTruthy())
    expect(within(document.querySelector('.context-panel-open')).getByRole('link', { name: 'Gateway_4' })).toBeInTheDocument()
  })
})

describe("the Devices page's Area filter", () => {
  const names = () => [...document.querySelectorAll('.table-wrap tbody td strong')].map(s => s.textContent)

  it('lists the devices in an area: in its cells, and Area-Wide in it', async () => {
    window.history.replaceState(null, '', devicesInAreaUrl('area-a'))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} />)
    await waitFor(() => expect(names()).toEqual(['CNC_01', 'CNC_02', 'Hall_Meter']))
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeInTheDocument()
  })

  it('is a list under Filters, beside Cell, with a count for each area', async () => {
    window.history.replaceState(null, '', '/devices')
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} />)
    await waitFor(() => expect(names()).toHaveLength(4))
    const panel = openFiltersPanel()
    const headings = [...panel.querySelectorAll('.filter-section .group-heading-label')].map(l => l.textContent)
    expect(headings.slice(-2)).toEqual(['Area', 'Cell'])
    fireEvent.click(within(panel).getByRole('button', { name: /^Area/ }))
    const north = within(panel).getByRole('checkbox', { name: /North Shop/ })
    expect(north.closest('label')).toHaveTextContent('3')
    fireEvent.click(within(panel).getByRole('checkbox', { name: /Press Hall/ }))
    await waitFor(() => expect(names()).toEqual(['Paint_Robot']))
    expect(window.location.search).toBe('?area=area-b')
  })
})

describe("a broker role's Held by", () => {
  const gatewayRow = (n) => ({
    id: `0000000${n}-0000-4000-8000-000000000001`, name: `Line ${n} Gateway`, sparkplug_id: `gwy${n}`.padEnd(24, '0'),
    deployment: 'remote', is_archived: n === 2, status: 'ONLINE', enrolled_at: null, credential_revoked_at: null, issued_at: null,
  })
  const ROWS = [1, 2, 3, 4, 5, 6, 7, 8].map(gatewayRow)
  const openRole = async (rolename, clients) => {
    api.listGatewayCredentials.mockResolvedValue(ROWS)
    api.listBrokerInventory.mockResolvedValue({
      clients, read_at: '2026-11-29T00:00:00Z',
      roles: [{ rolename, acls: [{ acltype: 'subscribePattern', topic: 'spBv1.0/#', allow: true }] }],
    })
    window.history.replaceState(null, '', `/access-control/roles?broker-role=${rolename}`)
    render(<AccessControlTab showToast={vi.fn()} />)
    return waitFor(() => {
      const field = [...document.querySelectorAll('.context-panel-open .context-field')].find(f => f.querySelector('dt')?.textContent === 'Held by')
      expect(field).toBeTruthy()
      expect(within(field).queryAllByRole('link').length).toBeGreaterThan(0)
      return field
    })
  }

  it("draws six gateways' accounts by their gateways' names, each opening its credential, and one link to the rest", async () => {
    const field = await openRole('gateway', ROWS.map(r => ({ username: r.sparkplug_id, roles: ['gateway'], disabled: false })))
    const chips = [...field.querySelectorAll('a.chip-link')]
    expect(chips.map(c => c.textContent)).toEqual(['Line 1 Gateway', 'Line 2 Gateway', 'Line 3 Gateway', 'Line 4 Gateway', 'Line 5 Gateway', 'Line 6 Gateway'])
    expect(chips[0]).toHaveAttribute('href', brokerCredentialUrl(ROWS[0].sparkplug_id))
    // An archived gateway's opens with the archived shown, as the tab hides them.
    expect(chips[1]).toHaveAttribute('href', brokerCredentialUrl(ROWS[1].sparkplug_id, true))
    expect(brokerCredentialUrl(ROWS[1].sparkplug_id, true)).toBe(`/access-control/credentials?search=${ROWS[1].sparkplug_id}&archived=1`)
    expect(tooltipOf(chips[0])).toBe('Open Line 1 Gateway on the Access Control page')
    const more = within(field).getByRole('link', { name: 'and 2 more' })
    expect(more).toHaveAttribute('href', tabUrl('access-control', 'credentials'))
  })

  it("draws a platform account by its username, opening Broker accounts", async () => {
    const field = await openRole('monitor', [{ username: 'aber_monitor', roles: ['monitor'], disabled: false }])
    expect(within(field).getByRole('link', { name: 'aber_monitor' })).toHaveAttribute('href', '/access-control/accounts')
    expect(within(field).queryByRole('link', { name: /more/ })).toBeNull()
  })
})
