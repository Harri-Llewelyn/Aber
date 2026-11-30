/**
 * The Areas and Cells pages match: the same chip columns in the hierarchy's order, and drawers that
 * start with the record's id and description, then the place's tree (common/PlaceTree.jsx), then the
 * Unified Namespace filter, with the area's plan as a section of its own after the fields.
 */
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { render, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AreasTab } from '../components/tabs/AreasTab'
import { CellsTab } from '../components/tabs/CellsTab'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    loadAreaPlanUrl: vi.fn().mockResolvedValue('blob:plan-1'),
    api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), uploadAreaPlan: vi.fn(), removeAreaPlan: vi.fn() }
  }
})

const area = { area_id: 'area-a', area_name: 'North Shop', description: 'The main hall', icon: 'Factory', plan_path: null, plan_aspect: null, is_archived: false }
const gateway = (id, name, extra = {}) => ({
  gateway_id: id, gateway_name: name, cell_id: 'cell-1', area_id: null, location_scope: 'cell', status: 'ONLINE',
  deployment: 'remote', is_archived: false, last_heartbeat: new Date().toISOString(), device_count: 0, devices: [], ...extra
})
// Five gateways in Bay 1, one Area-Wide.
const GATEWAYS = [
  ...[1, 2, 3, 4, 5].map(n => gateway(`gw-${n}`, `Gateway_${n}`)),
  gateway('gw-wide', 'Hall_Gateway', { cell_id: null, location_scope: 'area_wide', area_id: 'area-a' }),
]
const cell = (id, name, extra = {}) => ({
  cell_id: id, cell_name: name, area_id: 'area-a', plan_x: 0.3, plan_y: 0.3, is_archived: false, description: null,
  gateways: GATEWAYS.filter(g => g.cell_id === id), ...extra
})
const CELLS = [cell('cell-1', 'Bay 1', { description: 'Five-axis machining' }), cell('cell-2', 'Bay 2', { plan_x: null, plan_y: null }), cell('cell-3', 'Loose End', { area_id: null, plan_x: null, plan_y: null })]
const device = (id, name, extra = {}) => ({
  asset_id: id, asset_name: name, sparkplug_id: `spb-${id}`, status: 'ONLINE', is_quarantined: false, is_archived: false,
  active_gateway_id: 'gw-1', cell_id: null, location_scope: 'gateway', effective_cell_id: 'cell-1',
  location_source: 'followed_cell', effective_area_id: 'area-a', ...extra
})
const DEVICES = [
  device('dev-1', 'CNC_01'),
  device('dev-2', 'CNC_02'),
  device('dev-q', 'Unknown_09', { is_quarantined: true }),
]
const ALERT = { alert_name: 'Spindle Hot', summary: 'Above the limit', severity: 'critical', entity_type: 'device', entity_id: 'dev-2', sparkplug_id: 'spb-dev-2' }

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
  api.get.mockImplementation((path) => {
    if (path.startsWith('/api/v1/areas')) return Promise.resolve([area])
    if (path.startsWith('/api/v1/cells')) return Promise.resolve(CELLS)
    if (path.startsWith('/api/v1/gateways')) return Promise.resolve(GATEWAYS)
    if (path.startsWith('/api/v1/devices')) return Promise.resolve(DEVICES)
    return Promise.resolve([])
  })
})

const props = { showToast: vi.fn(), hasPermission: () => true, onSelectCell: vi.fn(), onSelectDevice: vi.fn(), onSelectGateway: vi.fn(), activeAlerts: [ALERT] }
const panel = () => document.querySelector('.context-panel')
const labels = () => [...panel().querySelectorAll('.context-field-label')].map(l => l.textContent)
const rowFor = (name) => within(document.querySelector('.table-wrap table')).getByText(name).closest('tr')

describe('the Areas table', () => {
  it('names each gateway in service, the Area-Wide one flagged, and opens the drawer for the rest', async () => {
    render(<AreasTab {...props} />)
    const row = await waitFor(() => rowFor('North Shop'))
    const gateways = row.querySelectorAll('td')[3]
    // Its cell's gateways first, then the Area-Wide one; unmeasured, three are shown.
    expect([...gateways.querySelectorAll('a.chip-link')].map(a => a.textContent)).toEqual(['Gateway_1', 'Gateway_2', 'Gateway_3'])
    const more = within(gateways).getByRole('link', { name: 'and 3 more gateways' })
    fireEvent.click(more)
    await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
    expect(window.location.search).toMatch(/area=area-a/)
  })

  it('puts a quarantined device first and flags a device\'s alert in words', async () => {
    render(<AreasTab {...props} />)
    const row = await waitFor(() => rowFor('North Shop'))
    const devices = [...row.querySelectorAll('td')[4].querySelectorAll('a.chip-link')]
    expect(devices[0]).toHaveTextContent('Unknown_09QUARANTINED')
    const alerting = devices.find(a => a.textContent.startsWith('CNC_02'))
    expect(alerting).toHaveTextContent('ALARM')
    expect(tooltipOf(alerting)).toContain('Alert firing: Spindle Hot — Above the limit.')
  })
})

describe('every row one height', () => {
  /* The chip columns are one line, so the name column is too: the name and the description a line
     each, cut and sliding, and the description's line kept in a row that has none. */
  it('cuts the name and the description to a line each, and keeps the line in a row with no description', async () => {
    render(<AreasTab {...props} />)
    const row = await waitFor(() => rowFor('North Shop'))
    const name = row.querySelector('td.fit-name')
    expect(name.querySelector('strong .overflow-text')).toHaveTextContent('North Shop')
    expect(name.querySelector(':scope > .overflow-text.cell-meta')).toHaveTextContent('The main hall')
    expect(document.querySelector('thead th.fit-name')).toHaveTextContent('Area')
    const css = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
    expect(css).toContain('.table-fit td.fit-name { max-width: 0; }')
  })

  it('keeps the description\'s line on the Cells page for a cell that has none', async () => {
    render(<CellsTab {...props} />)
    const bay2 = await waitFor(() => rowFor('Bay 2'))
    // Bay 1 has a description, so Bay 2 keeps an empty line where its own would be.
    expect(bay2.querySelector('td.fit-name > .overflow-text.cell-meta').textContent).toBe('\u00a0')
  })
})

describe('the Areas and Cells drawers', () => {
  it('starts the area\'s with its id and description, then the tree, the filter, and the plan after the fields', async () => {
    window.history.replaceState(null, '', '/areas?area=area-a')
    render(<AreasTab {...props} />)
    await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
    expect(labels()).toEqual(['Area UUID', 'Description', 'Cells, Gateways and Devices (2/3 online · 1 quarantined)', 'Unified Namespace Filter'])
    const tree = within(panel()).getByRole('list', { name: /^North Shop: its cells/ })
    expect([...tree.querySelectorAll(':scope > li > .place-tree-row')].map(r => r.querySelector('a, .place-tree-group').textContent))
      .toEqual(['Bay 1', 'Bay 2NOT PLACED', 'Area-Wide'])
    expect(within(panel().querySelector('.context-panel-facts')).getByText('Area plan')).toBeInTheDocument()
  })

  it('starts the cell\'s the same way, with its area, its branch of the tree, and the area\'s plan after the fields', async () => {
    window.history.replaceState(null, '', '/cells?cell=cell-1')
    render(<CellsTab {...props} />)
    await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
    expect(labels()).toEqual(['Cell UUID', 'Description', 'Area', 'Gateways and Devices (2/3 online · 1 quarantined)', 'Unified Namespace Filter'])
    const tree = within(panel()).getByRole('list', { name: 'Bay 1: its gateways and devices' })
    expect(within(tree).getByRole('button', { name: 'Show the devices on Gateway_1' })).toHaveAttribute('aria-expanded', 'false')
    // A gateway with nothing here has no chevron.
    expect(within(tree).queryByRole('button', { name: 'Show the devices on Gateway_2' })).toBeNull()
    const plan = panel().querySelector('.context-panel-facts')
    expect(within(plan).getByText('Area plan')).toBeInTheDocument()
    expect(plan.querySelector('.area-plan-preview .area-plan-pin-selected')).toHaveTextContent('Bay 1')
    // Expand is on the card's corner; the plan is no link, and its turns and file are the area's.
    expect(within(plan).getByRole('button', { name: /Expand/ })).toBeInTheDocument()
    expect(within(plan).queryByRole('link')).toBeNull()
    expect(within(plan).queryByRole('button', { name: /Turn|Replace|Remove/ })).toBeNull()
  })

  it('says an unplaced cell has no place in its plan section, and gives an unfiled cell none', async () => {
    window.history.replaceState(null, '', '/cells?cell=cell-2')
    const { unmount } = render(<CellsTab {...props} />)
    await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
    expect(within(panel().querySelector('.context-panel-facts')).getByText('Not placed — set a place in Edit Details')).toBeInTheDocument()
    unmount()

    window.history.replaceState(null, '', '/cells?cell=cell-3')
    render(<CellsTab {...props} />)
    await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
    expect(panel().querySelector('.context-panel-facts')).toBeNull()
  })
})

describe('the plan in a drawer', () => {
  /* The plan sits just above the actions, which stay at the drawer's foot while the rest scrolls: as
     the band passes over the plan, its pins and Expand must not show through it. */
  it('lies under the pinned actions', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
    // The z-index of the rule that starts a line with `selector {`, found without building a regex.
    const zIndexOf = (selector) => {
      const at = css.indexOf(`\n${selector} {`) >= 0 ? css.indexOf(`\n${selector} {`) : css.indexOf(`  ${selector} {`)
      const rule = css.slice(at, css.indexOf('}', at))
      return Number(/z-index:\s*(\d+)/.exec(rule)?.[1])
    }
    const band = zIndexOf('.context-panel-actions-pinned')
    expect(band).toBeGreaterThan(zIndexOf('.area-plan-pin'))
    expect(band).toBeGreaterThan(zIndexOf('.btn-icon.expand-corner'))
  })
})
