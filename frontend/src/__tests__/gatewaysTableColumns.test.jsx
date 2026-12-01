import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'

/**
 * The Gateways table's columns: Gateway Name, Type, Location, Status and Devices. The gateway's UUID
 * is the drawer's first field and not a column, and the search still finds a gateway by it. Status is
 * the badge with the last heartbeat's age under it, quiet unless the gateway has gone stale, and it
 * sorts by status, then by that age.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const SECOND = 1000
const ago = (ms) => new Date(Date.now() - ms).toISOString()
const at = (id, name, overrides = {}) => ({
  gateway_id: id,
  gateway_name: name,
  sparkplug_id: `gwy${id.replace(/\D/g, '').padStart(21, '0')}`,
  cell_id: 'cell-1',
  location_scope: 'cell',
  status: 'ONLINE',
  deployment: 'remote',
  is_archived: false,
  last_heartbeat: ago(10 * SECOND),
  device_count: 0,
  devices: [],
  ...overrides
})

const CELLS = [{ cell_id: 'cell-1', cell_name: 'Boiler Bay' }, { cell_id: 'cell-2', cell_name: 'Assembly Line 1' }]
const AREAS = [{ area_id: 'area-1', area_name: 'Machine Shop' }]

const show = async (gateways, url = '/gateways') => {
  window.history.replaceState(null, '', url)
  api.get.mockImplementation((path) => {
    if (path.startsWith('/api/v1/cells')) return Promise.resolve(CELLS)
    if (path.startsWith('/api/v1/areas')) return Promise.resolve(AREAS)
    if (path.startsWith('/api/v1/gateways')) return Promise.resolve(gateways)
    return Promise.resolve([])
  })
  render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} />)
  await waitFor(() => expect(document.querySelectorAll('.table-wrap tbody tr').length).toBeGreaterThan(0))
}
const headers = () => [...document.querySelectorAll('.table-wrap thead th')].map(th => th.textContent.trim())
const rowOf = (name) => screen.getByText(name, { selector: 'td strong .overflow-text-inner' }).closest('tr')
const statusOf = (name) => rowOf(name).children[headers().indexOf('Status')]
const names = () => [...document.querySelectorAll('.table-wrap tbody tr strong')].map(el => el.textContent)

beforeEach(() => vi.clearAllMocks())

describe('the Gateways table\'s columns', () => {
  it('are the name, Type, Location, Status and Devices: no UUID column and no Last Heartbeat', async () => {
    await show([at('gw-1', 'Line_A_Gateway')])
    expect(headers()).toEqual(['Gateway Name', 'Type', 'Location', 'Status', 'Devices'])
    expect(rowOf('Line_A_Gateway').children).toHaveLength(5)
    expect(rowOf('Line_A_Gateway')).not.toHaveTextContent('gw-1')
  })

  it('find a gateway by its UUID in the search, and the drawer shows the UUID first', async () => {
    const uuid = 'cccccccc-0000-4000-8000-000000001227'
    await show([at(uuid, 'Line_A_Gateway'), at('dddddddd-0000-4000-8000-000000001227', 'Line_B_Gateway')])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: uuid.slice(0, 13) } })
    await waitFor(() => expect(names()).toEqual(['Line_A_Gateway']))

    fireEvent.click(rowOf('Line_A_Gateway'))
    const panel = await waitFor(() => {
      const open = document.querySelector('.context-panel[aria-hidden="false"]')
      expect(open).toBeTruthy()
      return open
    })
    expect(panel.querySelector('.context-field-label')).toHaveTextContent('Gateway UUID')
    expect(within(panel).getByText(uuid)).toBeInTheDocument()
  })
})

describe('the Status column', () => {
  it('shows the badge and, under it, the last heartbeat\'s age in the quiet line, with the time on hover', async () => {
    const beat = ago(10 * SECOND)
    await show([at('gw-1', 'Line_A_Gateway', { last_heartbeat: beat })])
    const cell = statusOf('Line_A_Gateway')
    expect(within(cell).getByText('ONLINE')).toBeInTheDocument()
    const age = within(cell).getByText('10s ago')
    expect(age).toHaveClass('cell-meta')
    expect(age).not.toHaveClass('gateway-cell-warning')
    expect(tooltipOf(age)).toBe(new Date(beat).toLocaleString())
  })

  it('says a stale gateway\'s age in the warning colour, and Never for one never heard from', async () => {
    await show([
      at('gw-1', 'Stale_Gateway', { last_heartbeat: ago(5 * 60 * SECOND) }),
      at('gw-2', 'Pending_Gateway', { status: 'PENDING_ENROLLMENT', last_heartbeat: null }),
    ])
    expect(within(statusOf('Stale_Gateway')).getByText('5m ago')).toHaveClass('cell-meta', 'gateway-cell-warning')
    expect(within(statusOf('Pending_Gateway')).getByText('Never')).not.toHaveClass('gateway-cell-warning')
  })

  it('shows an archived gateway as a dash, with no age', async () => {
    await show([at('gw-1', 'Archived_Gateway', { is_archived: true, last_heartbeat: ago(2 * 86_400 * SECOND) })], '/gateways?lifecycle=active,archived')
    expect(statusOf('Archived_Gateway').textContent.trim()).toBe('—')
  })

  it('sorts by status, then by the heartbeat\'s age, the newest first and none last', async () => {
    await show([
      at('gw-1', 'Online_Old', { last_heartbeat: ago(40 * SECOND) }),
      at('gw-2', 'Offline_Quiet', { status: 'OFFLINE', last_heartbeat: null }),
      at('gw-3', 'Online_New', { last_heartbeat: ago(5 * SECOND) }),
      at('gw-4', 'Offline_Recent', { status: 'OFFLINE', last_heartbeat: ago(60 * SECOND) }),
      at('gw-5', 'Online_Mid', { last_heartbeat: ago(20 * SECOND) }),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Status' }))
    expect(names()).toEqual(['Offline_Recent', 'Offline_Quiet', 'Online_New', 'Online_Mid', 'Online_Old'])
    fireEvent.click(screen.getByRole('button', { name: 'Status' }))
    expect(names()).toEqual(['Online_Old', 'Online_Mid', 'Online_New', 'Offline_Quiet', 'Offline_Recent'])
    expect(window.location.search).toContain('sort=-status')
  })
})

describe('the Location column', () => {
  it('sorts by the name its chip shows: a cell\'s, or an Area-Wide gateway\'s area', async () => {
    await show([
      at('gw-1', 'In_Boiler_Bay', { cell_id: 'cell-1' }),
      at('gw-2', 'Area_Wide', { cell_id: null, location_scope: 'area_wide', area_id: 'area-1' }),
      at('gw-3', 'In_Assembly', { cell_id: 'cell-2' }),
      at('gw-4', 'No_Cell', { cell_id: null }),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Location' }))
    // Assembly Line 1, Boiler Bay, Machine Shop; no location last.
    expect(names()).toEqual(['In_Assembly', 'In_Boiler_Bay', 'Area_Wide', 'No_Cell'])
  })
})
