/**
 * A place's equipment as a tree (common/PlaceTree.jsx), in the Site Map's area and lane panels: the
 * area's cells, under a cell its gateways, under a gateway its devices. Disclosure navigation, not an
 * ARIA tree. A device's cell is its own or its gateway's, so a gateway can serve a cell it is not filed
 * in: there it is muted, with where it is filed, and lists only the devices filed here.
 */
import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { SiteMapTab } from '../components/tabs/SiteMapTab'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const area = { area_id: 'area-a', area_name: 'North Shop', icon: 'Factory', plan_path: null, plan_aspect: null }
const cell = (id, name, extra = {}) => ({ cell_id: id, cell_name: name, area_id: 'area-a', plan_x: 0.2, plan_y: 0.2, is_archived: false, gateways: [], ...extra })
const cells = [cell('cell-1', 'Bay 1'), cell('cell-2', 'Bay 2', { plan_x: 0.8, plan_y: 0.8 })]

const gateway = (id, name, extra = {}) => ({
  gateway_id: id, gateway_name: name, cell_id: 'cell-1', area_id: null, location_scope: 'cell', status: 'ONLINE',
  deployment: 'remote', is_archived: false, is_simulated: false, is_shadow: false, last_heartbeat: new Date().toISOString(),
  device_count: 0, ...extra
})
const gateways = [gateway('gw-1', 'Line_Gateway'), gateway('gw-2', 'Spare_Gateway'), gateway('gw-sw', 'Yard_Gateway', { cell_id: null, location_scope: 'site_wide' })]

const device = (id, name, extra = {}) => ({
  asset_id: id, asset_name: name, status: 'ONLINE', is_quarantined: false, is_archived: false,
  active_gateway_id: 'gw-1', cell_id: null, location_scope: 'gateway', effective_cell_id: 'cell-1',
  location_source: 'followed_cell', effective_area_id: 'area-a', ...extra
})
const devices = [
  device('dev-1', 'CNC_01'),
  device('dev-2', 'CNC_02', { active_gateway_id: 'gw-2' }),
  // Behind Bay 1's gateway, filed in Bay 2 on its own.
  device('dev-3', 'Press_03', { cell_id: 'cell-2', location_scope: 'cell', effective_cell_id: 'cell-2', location_source: 'explicit' }),
  // No gateway at all, filed in Bay 2.
  device('dev-4', 'Scale_04', { active_gateway_id: null, cell_id: 'cell-2', location_scope: 'cell', effective_cell_id: 'cell-2', location_source: 'explicit' }),
  // Site-Wide by its own word, behind Bay 1's gateway.
  device('dev-5', 'Weather_05', { location_scope: 'site_wide', effective_cell_id: null, location_source: 'site_wide', effective_area_id: null }),
]

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
  api.get.mockImplementation((path) => {
    if (path.startsWith('/api/v1/cells')) return Promise.resolve(cells)
    if (path.startsWith('/api/v1/areas')) return Promise.resolve([area])
    if (path.startsWith('/api/v1/gateways')) return Promise.resolve(gateways)
    if (path.startsWith('/api/v1/devices')) return Promise.resolve(devices)
    return Promise.resolve([])
  })
})

const openArea = async () => {
  render(<SiteMapTab showToast={vi.fn()} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'North Shop' }))
  return screen.getByRole('list', { name: /^North Shop: its cells/ })
}
const chevron = (tree, name) => within(tree).getByRole('button', { name })

describe('the tree in the Site Map\'s area panel', () => {
  it('is disclosure navigation: Tab reaches the link, its chevron, then the list the chevron opens', async () => {
    const tree = await openArea()
    const link = within(tree).getByRole('link', { name: /^Bay 1/ })
    const toggle = chevron(tree, 'Show the gateways in Bay 1')
    const list = document.getElementById(toggle.getAttribute('aria-controls'))
    expect(list.tagName).toBe('UL')
    expect(list).toHaveAttribute('hidden')
    fireEvent.click(toggle)
    expect(list).not.toHaveAttribute('hidden')
    const order = [...tree.querySelectorAll('a[href], button')]
    expect(order.indexOf(toggle)).toBe(order.indexOf(link) + 1)
    expect(order.indexOf(within(list).getByRole('link', { name: /^Line_Gateway/ }))).toBe(order.indexOf(toggle) + 1)
    // No tree roles, and no arrow-key handling to go with them.
    expect(tree.querySelector('[role="tree"], [role="treeitem"]')).toBeNull()
  })

  it('opens one gateway at a time, and closes a cell\'s open gateway with the cell', async () => {
    const tree = await openArea()
    fireEvent.click(chevron(tree, 'Show the gateways in Bay 1'))
    fireEvent.click(chevron(tree, 'Show the devices on Line_Gateway'))
    expect(within(tree).getByRole('link', { name: /^CNC_01/ })).toBeInTheDocument()
    fireEvent.click(chevron(tree, 'Show the devices on Spare_Gateway'))
    expect(chevron(tree, 'Show the devices on Line_Gateway')).toHaveAttribute('aria-expanded', 'false')
    expect(within(tree).queryByRole('link', { name: /^CNC_01/ })).toBeNull()
    expect(within(tree).getByRole('link', { name: /^CNC_02/ })).toBeInTheDocument()
    // Closing the cell and opening it again starts its gateways closed.
    fireEvent.click(chevron(tree, 'Show the gateways in Bay 1'))
    fireEvent.click(chevron(tree, 'Show the gateways in Bay 1'))
    expect(chevron(tree, 'Show the devices on Spare_Gateway')).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows a gateway filed elsewhere muted, with where it is filed, holding only the devices filed here', async () => {
    const tree = await openArea()
    fireEvent.click(chevron(tree, 'Show the gateways and devices in Bay 2'))
    const borrowed = chevron(tree, 'Show the devices on Line_Gateway').closest('.place-tree-row')
    expect(borrowed).toHaveClass('is-muted')
    expect(within(borrowed).getByRole('link', { name: 'Bay 1' })).toHaveAttribute('href', '/cells?search=cell-1')
    expect(tooltipOf(within(borrowed).getByRole('link', { name: /^Line_Gateway/ }))).toMatch(/filed elsewhere \(in Bay 1\): only its devices here are listed/)
    fireEvent.click(chevron(tree, 'Show the devices on Line_Gateway'))
    const list = document.getElementById(chevron(tree, 'Show the devices on Line_Gateway').getAttribute('aria-controls'))
    expect(within(list).getAllByRole('link').map(a => a.textContent)).toEqual(['Press_03'])
    // A device with no gateway sits directly under its cell, after the gateways.
    const bay2 = document.getElementById(chevron(tree, 'Show the gateways and devices in Bay 2').getAttribute('aria-controls'))
    const rows = [...bay2.querySelectorAll(':scope > li > .place-tree-row')]
    expect(rows.map(r => r.querySelector('a').textContent)).toEqual(['Line_Gateway', 'Scale_04'])
  })

  it('says in a gateway\'s tooltip how many of its devices are filed elsewhere', async () => {
    const tree = await openArea()
    fireEvent.click(chevron(tree, 'Show the gateways in Bay 1'))
    // Press_03 is in Bay 2 and Weather_05 is Site-Wide; CNC_01 is the one here.
    const row = chevron(tree, 'Show the devices on Line_Gateway').closest('.place-tree-row')
    expect(row).not.toHaveClass('is-muted')
    expect(row).toHaveTextContent('1 device')
    expect(tooltipOf(within(row).getByRole('link', { name: /^Line_Gateway/ }))).toMatch(/2 of its devices are filed elsewhere\./)
  })
})

describe('the tree in a lane\'s panel', () => {
  it('lists the lane\'s gateways, and a device behind a gateway in a cell under that gateway, muted', async () => {
    render(<SiteMapTab showToast={vi.fn()} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
    await waitFor(() => expect(document.querySelector('.area-card')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /^Site-Wide/ }))
    const tree = screen.getByRole('list', { name: "The Site-Wide lane's gateways and devices" })
    // Its own gateway first, holding nothing; then Bay 1's gateway, which Weather_05 is behind.
    const rows = [...tree.querySelectorAll(':scope > li > .place-tree-row')]
    expect(rows.map(r => r.querySelector('a').textContent)).toEqual(['Yard_Gateway', 'Line_Gateway'])
    expect(rows[0]).not.toHaveClass('is-muted')
    expect(rows[1]).toHaveClass('is-muted')
    expect(rows[1]).toHaveTextContent('in Bay 1')
    fireEvent.click(chevron(tree, 'Show the devices on Line_Gateway'))
    expect(within(tree).getByRole('link', { name: /^Weather_05/ })).toBeInTheDocument()
  })
})
