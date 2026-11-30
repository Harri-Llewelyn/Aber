import React from 'react'
import { render, screen, waitFor, fireEvent, within, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { api } from '../api'
import { supabase } from '../lib/supabaseClient'
import { tabLink } from '../test/tabBar'
import { filterList, offered, pick } from '../test/listFilters'
import { helpTipText, tooltipOf } from '../test/tooltips'
import { pressHeld } from '../test/dialogs'

/**
 * The Devices tab's location UI. The distinction under test is between the resolved cell and the
 * device's own: they render the same name in the common case, so confusing them would look correct
 * on screen while pinning every device that follows its gateway to a cell of its own on save.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() } }
}))

const CELL_1 = 'cell-1'
const CELL_2 = 'cell-2'

const device = (overrides = {}) => ({
  asset_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  asset_name: 'CNC_01',
  sparkplug_id: 'devaaaaaaaa000040008000',
  status: 'ONLINE',
  is_quarantined: false,
  is_archived: false,
  active_gateway_id: 'gw-1',
  // Follows its gateway by default: no cell of its own, resolving to the gateway's cell.
  cell_id: null,
  location_scope: 'gateway',
  effective_cell_id: CELL_1,
  gateway_cell_id: CELL_1,
  location_source: 'followed_cell',
  cell_mismatch: false,
  first_dbirth_at: '2026-07-27T12:00:00Z',
  created_at: '2026-07-20T12:00:00Z',
  ...overrides
})

const GATEWAYS = [
  { gateway_id: 'gw-1', gateway_name: 'Line_A_Gateway', sparkplug_id: 'gwy-1-sparkplug', cell_id: CELL_1, location_scope: 'cell', status: 'ONLINE', is_archived: false, devices: [] },
  { gateway_id: 'gw-host', gateway_name: 'Host_Gateway', cell_id: null, location_scope: 'cell', deployment: 'host', status: 'ONLINE', is_archived: false, devices: [] },
  // `gateways_synthetic_has_no_cell` (0001_baseline_schema.sql) forbids a cell here, so cell_id is null by constraint
  // rather than by omission -- the fixture cannot be written any other way.
  { gateway_id: 'gw-sim', gateway_name: 'Sim_Gateway', cell_id: null, location_scope: 'cell', deployment: 'host', is_simulated: true, status: 'ONLINE', is_archived: false, devices: [] },
  // An Area-Wide and a Site-Wide gateway: no cell of their own, so a device following one is in no cell.
  { gateway_id: 'gw-area', gateway_name: 'AssemblyFlow', cell_id: null, area_id: 'area-1', location_scope: 'area_wide', deployment: 'host', status: 'ONLINE', is_archived: false, devices: [] },
  { gateway_id: 'gw-site', gateway_name: 'Campus_Gateway', cell_id: null, location_scope: 'site_wide', deployment: 'host', status: 'ONLINE', is_archived: false, devices: [] }
]

const CELLS = [
  { cell_id: CELL_1, cell_name: 'Assembly', is_archived: false },
  { cell_id: CELL_2, cell_name: 'Paint Shop', is_archived: false }
]

const routeGet = (rows, { quarantine = [], cells = CELLS, areas = [], topics = [] } = {}) => (path) => {
  if (path.startsWith('/api/v1/gateways')) return Promise.resolve(GATEWAYS)
  if (path.startsWith('/api/v1/areas')) return Promise.resolve(areas)
  if (path.startsWith('/api/v1/cells')) return Promise.resolve(cells)
  if (path.startsWith('/api/v1/quarantine')) return Promise.resolve(quarantine)
  if (path.startsWith('/api/v1/devices')) return Promise.resolve(rows)
  if (path.startsWith('/api/v1/sparkplug-topics')) return Promise.resolve(topics)
  return Promise.resolve([])
}

const show = async (rows, options = {}) => {
  api.get.mockImplementation(routeGet(rows, options))
  render(<DevicesTab showToast={vi.fn()} onSelectDevice={vi.fn()} hasPermission={() => true} />)
  if (options.tab) fireEvent.click(tabLink(options.tab))
  await waitFor(() => expect(screen.getByText(options.expect || 'CNC_01')).toBeTruthy())
}

/** Open the Registered tab's Filters popover, where all but search, status and attention live. */
const openFilters = () => {
  if (!screen.queryByRole('dialog', { name: 'Filters' })) fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
}

/** Open the edit form for a device: select the row, then Edit from the drawer. */
const openEdit = (name = 'CNC_01') => {
  fireEvent.click(within(document.querySelector('.page-main')).getByText(name))
  fireEvent.click(within(document.querySelector('.context-panel')).getByText('Edit Details'))
}

beforeEach(() => vi.clearAllMocks())

describe('the cell column', () => {
  // Scoped to the roster's Cell column. The only table is the roster while Registered is the tab.
  const cellColumn = () =>
    within(screen.getByRole('table')).getAllByRole('row')[1].querySelectorAll('td')[1]

  it('shows the resolved cell for a device that follows its gateway, with no "set on device" note', async () => {
    await show([device()])
    expect(within(cellColumn()).getByText('Assembly')).toBeInTheDocument()
    expect(within(cellColumn()).queryByText('Set on device')).not.toBeInTheDocument()
  })

  it('keeps an explicitly filed device to one line, and its drawer says the cell was set on the device', async () => {
    await show([device({ cell_id: CELL_2, location_scope: 'cell', effective_cell_id: CELL_2, location_source: 'explicit' })])
    expect(within(cellColumn()).getByText('Paint Shop')).toBeInTheDocument()
    expect(within(cellColumn()).queryByText(/set on device/i)).not.toBeInTheDocument()

    fireEvent.click(within(document.querySelector('.page-main')).getByText('CNC_01'))
    const location = [...document.querySelectorAll('.context-panel .context-field')]
      .find(f => f.querySelector('.context-field-label')?.textContent.startsWith('Location'))
    expect(location).toHaveTextContent('Paint Shop(set on device)')
  })

  it('flags a device filed in a cell its gateway does not serve on the cell chip, in the warning colour', async () => {
    await show([device({
      cell_id: CELL_2, location_scope: 'cell', effective_cell_id: CELL_2, location_source: 'explicit', cell_mismatch: true
    })])
    const flag = within(cellColumn()).getByText('GATEWAY ELSEWHERE')
    expect(flag).toHaveClass('chip-flag', 'chip-flag-warning')
    expect(tooltipOf(flag.closest('a'))).toBe('Open Paint Shop on the Cells page. Its gateway serves Assembly.')
  })

  it('renders Unassigned as a warning rather than an em dash', async () => {
    // An em dash reads as "nothing to see here". This is a work queue entry.
    await show([device({
      active_gateway_id: 'gw-host', effective_cell_id: null, gateway_cell_id: null,
      location_source: 'unassigned'
    })])
    expect(within(cellColumn()).getByText(/Unassigned/)).toBeInTheDocument()
  })

  it('renders Site-Wide distinctly from Unassigned', async () => {
    await show([device({
      location_scope: 'site_wide', effective_cell_id: null, location_source: 'site_wide'
    })])
    expect(within(cellColumn()).getByText('Site-Wide')).toBeInTheDocument()
    expect(within(cellColumn()).queryByText(/Unassigned/)).not.toBeInTheDocument()
  })

  it('shows a device behind an Area-Wide gateway as Area-Wide, and says it follows the gateway', async () => {
    await show([device({
      active_gateway_id: 'gw-area', effective_cell_id: null, gateway_cell_id: null, effective_area_id: 'area-1',
      location_source: 'followed_area'
    })], { areas: [{ area_id: 'area-1', area_name: 'North Shop', cells: [], cell_count: 0 }] })
    const badge = within(cellColumn()).getByText('Area-Wide')
    expect(within(cellColumn()).queryByText(/Unassigned/)).not.toBeInTheDocument()
    expect(badge).toHaveAccessibleDescription(/Follows its gateway, AssemblyFlow, which serves the whole of North Shop/)
  })

  it('shows a device behind a Site-Wide gateway as Site-Wide, not as Unassigned', async () => {
    await show([device({
      active_gateway_id: 'gw-site', effective_cell_id: null, gateway_cell_id: null, location_source: 'followed_site'
    })])
    expect(within(cellColumn()).getByText('Site-Wide')).toHaveAccessibleDescription(/Follows its gateway, Campus_Gateway/)
    expect(within(cellColumn()).queryByText(/Unassigned/)).not.toBeInTheDocument()
  })

  it('reports a simulated device as Simulated, not as Unassigned', async () => {
    // Unassigned and Simulated are not interchangeable: Unassigned means nobody has decided and
    // should empty; Simulated means the decision cannot be taken, because
    // gateways_synthetic_has_no_cell refuses the gateway a cell.
    await show([device({
      active_gateway_id: 'gw-sim', effective_cell_id: null, gateway_cell_id: null,
      location_source: 'simulated'
    })])
    expect(within(cellColumn()).getByText('Simulated')).toBeInTheDocument()
    expect(within(cellColumn()).queryByText(/Unassigned/)).not.toBeInTheDocument()
  })

  it('reports a replay lane as Replay lane rather than folding it into Simulated', async () => {
    // The precedence the view keeps and this column has to keep with it: a replayed reading DID
    // happen, which is the opposite answer to a generated one.
    await show([device({
      active_gateway_id: 'gw-sim', effective_cell_id: null, gateway_cell_id: null,
      location_source: 'shadow'
    })])
    expect(within(cellColumn()).getByText('Replay lane')).toBeInTheDocument()
  })

  it('does not offer unassigned advice to a simulated device', async () => {
    // unassignedHint() has no advice for a synthetic asset, because there is none to give.
    await show([device({
      active_gateway_id: 'gw-sim', effective_cell_id: null, gateway_cell_id: null,
      location_source: 'simulated'
    })])
    expect(within(cellColumn()).queryByText(/needs a cell|not assigned to a cell/i)).toBeNull()
  })
})

describe('the cell filter', () => {

  it('matches an inherited device when filtering by its resolved cell', async () => {
    // The regression this guards: filtering on cell_id would match only explicitly filed
    // devices and silently hide every inherited one.
    await show([device()])
    pick('Cell', CELL_1)
    expect(screen.getByText('CNC_01')).toBeInTheDocument()
  })

  it('offers Unassigned and Site-Wide as lanes beside the real cells', async () => {
    await show([device()])
    const options = offered(filterList('Cell'))
    expect(options).toEqual(expect.arrayContaining([
      'Unassigned (needs a cell)', 'Site-Wide', 'Assembly', 'Paint Shop'
    ]))
    // The two lanes are a group of their own, above the cells.
    expect(offered(within(filterList('Cell')).getByRole('group', { name: 'Not in a cell' })))
      .toEqual(['Unassigned (needs a cell)', 'Site-Wide'])
  })

  it('the Unassigned lane selects only devices with no resolved cell', async () => {
    await show([
      device(),
      device({ asset_id: 'bbbbbbbb-0000-4000-8000-000000000002', asset_name: 'AGV_01',
               effective_cell_id: null, gateway_cell_id: null, location_source: 'unassigned' })
    ])
    pick('Cell', '__unassigned__')
    expect(screen.getByText('AGV_01')).toBeInTheDocument()
    expect(screen.queryByText('CNC_01')).not.toBeInTheDocument()
  })

  it('the Site-Wide lane holds a device that follows a Site-Wide gateway', async () => {
    await show([
      device({ asset_name: 'Follower', active_gateway_id: 'gw-site', effective_cell_id: null, location_source: 'followed_site' }),
      device({ asset_id: 'bbbbbbbb-0000-4000-8000-000000000002', asset_name: 'AGV_01',
               effective_cell_id: null, gateway_cell_id: null, location_source: 'unassigned' })
    ], { expect: 'Follower' })
    pick('Cell', '__site_wide__')
    expect(screen.getByText('Follower')).toBeInTheDocument()
    expect(screen.queryByText('AGV_01')).not.toBeInTheDocument()
  })

  it('the Site-Wide lane does not pick up merely unassigned devices', async () => {
    // The two must not merge: Unassigned is a queue that should drain, Site-Wide is a home.
    await show([
      device({ asset_name: 'BMS', location_scope: 'site_wide', effective_cell_id: null, location_source: 'site_wide' }),
      device({ asset_id: 'bbbbbbbb-0000-4000-8000-000000000002', asset_name: 'AGV_01',
               effective_cell_id: null, gateway_cell_id: null, location_source: 'unassigned' })
    ], { expect: 'BMS' })
    pick('Cell', '__site_wide__')
    expect(screen.getByText('BMS')).toBeInTheDocument()
    expect(screen.queryByText('AGV_01')).not.toBeInTheDocument()
  })
})

describe('the edit form', () => {
  const cellPicker = () => document.getElementById('device-cell')

  it('says where Follow Gateway puts the device now, and that it moves with the gateway', async () => {
    await show([device()])
    openEdit()
    expect(screen.getByRole('radio', { name: /Follow Gateway/i })).toBeChecked()
    expect(screen.getByText('Cell Assembly, from Line_A_Gateway. It moves when the gateway does.')).toBeInTheDocument()
  })

  it('names the area of an Area-Wide gateway, and the gateway, for a device that follows it', async () => {
    // The case the line exists for: AssemblyFlow is Area-Wide in Assembly, and the device took
    // neither the area nor the site it names until it could follow.
    await show([device({
      active_gateway_id: 'gw-area', effective_cell_id: null, gateway_cell_id: null, location_source: 'followed_area'
    })], { areas: [{ area_id: 'area-1', area_name: 'Assembly', cells: [], cell_count: 0 }] })
    openEdit()
    expect(screen.getByText('Area-Wide in Assembly, from AssemblyFlow. It moves when the gateway does.')).toBeInTheDocument()
  })

  it('names a Site-Wide gateway for a device that follows it', async () => {
    await show([device({
      active_gateway_id: 'gw-site', effective_cell_id: null, gateway_cell_id: null, location_source: 'followed_site'
    })])
    openEdit()
    expect(screen.getByText('Site-Wide, from Campus_Gateway. It moves when the gateway does.')).toBeInTheDocument()
  })

  it('names the gateway that has no location, as a finding', async () => {
    await show([device({
      active_gateway_id: 'gw-host', effective_cell_id: null, gateway_cell_id: null, location_source: 'unassigned'
    })])
    openEdit()
    const line = screen.getByText(/Unassigned: Host_Gateway has no location\./)
    expect(line.closest('.form-hint')).toHaveClass('hint-warning')
    expect(line.textContent).toMatch(/Set a location on the gateway/)
  })

  it('has no cell picker while the device follows its gateway, so saving stores no cell of its own', async () => {
    await show([device()])
    openEdit()
    expect(cellPicker()).toBeNull()
  })

  it('changes the line when the gateway is changed in the same form', async () => {
    await show([device()])
    openEdit()
    fireEvent.change(document.getElementById('device-gateway') || screen.getByLabelText(/Serving Gateway/i), { target: { value: 'gw-site' } })
    expect(screen.getByText(/Site-Wide, from Campus_Gateway\./)).toBeInTheDocument()
  })

  it('preselects the explicit cell for a device that has one', async () => {
    await show([device({ cell_id: CELL_2, location_scope: 'cell', effective_cell_id: CELL_2, location_source: 'explicit' })])
    openEdit()
    expect(cellPicker().value).toBe(CELL_2)
  })

  it('sends the empty cell as inherit rather than writing the resolved value back', async () => {
    // The subtle regression: prefilling the picker with effective_cell_id would silently
    // convert every inherited device into an explicitly filed one on the next save.
    await show([device()])
    openEdit()
    fireEvent.change(screen.getByLabelText('Device Name'), { target: { value: 'CNC_01A' } })
    fireEvent.click(screen.getByRole('button', { name: /Save Device/i }))

    await waitFor(() => expect(api.put).toHaveBeenCalled())
    expect(api.put.mock.calls[0][1]).toMatchObject({ cell_id: '', area_id: '', location_scope: 'gateway' })
  })

  it('writes a cell of its own when In a cell is chosen and a cell picked', async () => {
    await show([device()])
    openEdit()
    fireEvent.click(screen.getByRole('radio', { name: /In a cell/i }))
    fireEvent.change(cellPicker(), { target: { value: CELL_2 } })
    fireEvent.click(screen.getByRole('button', { name: /Save Device/i }))

    await waitFor(() => expect(api.put).toHaveBeenCalled())
    expect(api.put.mock.calls[0][1]).toMatchObject({ cell_id: CELL_2, area_id: '', location_scope: 'cell' })
  })

  it('sends nothing for an edit that changes nothing, and says so', async () => {
    await show([device()])
    openEdit()
    pressHeld(screen.getByRole('dialog'), /Save Device/i, 'Nothing has changed.')
    expect(api.put).not.toHaveBeenCalled()
  })

  it('requires a cell once In a cell is chosen: the press says so, and the picker prompts for one', async () => {
    // `devices_cell_scope_names_a_cell` refuses it, so the form says it before the request.
    await show([device()])
    openEdit()
    fireEvent.click(screen.getByRole('radio', { name: /In a cell/i }))
    expect(within(cellPicker()).getByText('— Choose a cell —')).toBeInTheDocument()
    expect(cellPicker().value).toBe('')
    pressHeld(screen.getByRole('dialog'), /Save Device/i, 'Choose which cell the device is in')
    expect(cellPicker()).toHaveAccessibleDescription('Choose which cell the device is in')
    expect(cellPicker()).toHaveFocus()
    expect(api.put).not.toHaveBeenCalled()
    fireEvent.change(cellPicker(), { target: { value: CELL_2 } })
    expect(cellPicker()).not.toHaveAttribute('aria-invalid')
  })

  it('returns to following the gateway, and sends no cell, when Follow Gateway is chosen again', async () => {
    await show([device({ cell_id: CELL_2, location_scope: 'cell', effective_cell_id: CELL_2, location_source: 'explicit' })])
    openEdit()
    fireEvent.click(screen.getByRole('radio', { name: /Follow Gateway/i }))
    expect(cellPicker()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Save Device/i }))

    await waitFor(() => expect(api.put).toHaveBeenCalled())
    expect(api.put.mock.calls[0][1]).toMatchObject({ cell_id: '', area_id: '', location_scope: 'gateway' })
  })

  it('clears the cell when Site-Wide is chosen, mirroring the CHECK constraint', async () => {
    await show([device({ cell_id: CELL_2, location_scope: 'cell', effective_cell_id: CELL_2, location_source: 'explicit' })])
    openEdit()
    // One radio of three rather than a checkbox beside the cell picker:
    // `devices_site_wide_has_no_cell` makes the answers exclusive, and a radio group says so.
    fireEvent.click(screen.getByRole('radio', { name: /Site-Wide/i }))
    fireEvent.click(screen.getByRole('button', { name: /Save Device/i }))

    await waitFor(() => expect(api.put).toHaveBeenCalled())
    expect(api.put.mock.calls[0][1]).toMatchObject({ cell_id: '', location_scope: 'site_wide' })
  })

  it('keeps an archived cell selectable when the device already points at it', async () => {
    // Dropping it from the list would relocate the device on the next save.
    const cells = [...CELLS, { cell_id: 'cell-old', cell_name: 'Decommissioned Bay', is_archived: true }]
    await show([device({ cell_id: 'cell-old', location_scope: 'cell', effective_cell_id: 'cell-old', location_source: 'explicit' })], { cells })
    openEdit()
    expect(within(cellPicker()).getByText(/Decommissioned Bay \(archived\)/)).toBeInTheDocument()
  })

  it('offers the four choices as one exclusive group, Follow Gateway first, with the cell list only under In a cell', async () => {
    await show([device()])
    openEdit()
    const radios = screen.getAllByRole('radio').map(r => r.value)
    expect(radios).toEqual(['gateway', 'cell', 'area_wide', 'site_wide'])
    expect(screen.getByRole('radio', { name: /Follow Gateway/i })).toBeChecked()
    expect(cellPicker()).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /In a cell/i }))
    expect(screen.getByRole('radio', { name: /In a cell/i })).toBeChecked()
    // Site-Wide is not a checkbox reaching over to clear the select, and not an entry in it either:
    // the cell list holds cells.
    expect(screen.queryByRole('checkbox', { name: /Site-Wide/i })).toBeNull()
    expect(within(cellPicker()).queryByRole('option', { name: /Site-Wide/i })).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: /Site-Wide/i }))
    expect(document.querySelector('#device-cell')).toBeNull()
  })

  it('withholds Area-Wide until an area exists, and names the only one without asking', async () => {
    await show([device()])
    openEdit()
    expect(screen.getByRole('radio', { name: /Area-Wide/i })).toBeDisabled()
    cleanup()
    // The open drawer is in the address, which outlives the unmount.
    window.history.replaceState(null, '', '/')

    await show([device()], { areas: [{ area_id: 'area-1', area_name: 'Area 1', cells: [], cell_count: 0 }] })
    openEdit()
    fireEvent.click(screen.getByRole('radio', { name: /Area-Wide/i }))
    // One area: no dropdown, its name is stated and the save carries it.
    expect(document.querySelector('#device-area')).toBeNull()
    expect(screen.getByText('Area 1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Save Device/i }))
    await waitFor(() => expect(api.put).toHaveBeenCalled())
    expect(api.put.mock.calls[0][1]).toMatchObject({ cell_id: '', area_id: 'area-1', location_scope: 'area_wide' })
  })

  it('asks which area when there are several, and sends nothing until one is chosen', async () => {
    await show([device()], {
      areas: [
        { area_id: 'area-1', area_name: 'Area 1', cells: [], cell_count: 0 },
        { area_id: 'area-2', area_name: 'Area 2', cells: [], cell_count: 0 }
      ]
    })
    openEdit()
    fireEvent.click(screen.getByRole('radio', { name: /Area-Wide/i }))
    const areaPicker = document.querySelector('#device-area')
    expect(areaPicker.value).toBe('')
    // `devices_area_wide_names_its_area` would refuse the row, so the press says so instead.
    pressHeld(screen.getByRole('dialog'), /Save Device/i, 'Choose which area the device serves')
    expect(areaPicker).toHaveFocus()
    expect(api.put).not.toHaveBeenCalled()

    fireEvent.change(areaPicker, { target: { value: 'area-2' } })
    fireEvent.click(screen.getByRole('button', { name: /Save Device/i }))
    await waitFor(() => expect(api.put).toHaveBeenCalled())
    expect(api.put.mock.calls[0][1]).toMatchObject({ cell_id: '', area_id: 'area-2', location_scope: 'area_wide' })
  })

  it('shows the lane as a static field when the serving gateway is simulated, and says why', async () => {
    // There is no CHECK on the device side, so a cell chosen here would be accepted and then
    // ignored, since device_locations resolves `simulated` ahead of every cell arm. The gateway
    // decides, so the place is a value and not a control.
    await show([device({ active_gateway_id: 'gw-sim', effective_cell_id: null, location_source: 'simulated' })])
    openEdit()
    expect(screen.queryByRole('radiogroup', { name: 'Location' })).toBeNull()
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(cellPicker()).toBeNull()
    const location = within(document.querySelector('.modal')).getByText('Location', { selector: 'dt' }).closest('.static-field')
    expect(location.querySelector('.form-static')).toHaveTextContent(/^Simulated$/)
    expect(location).toHaveTextContent(/^Location.*Follows the gateway\. .*belong to the Simulated lane/i)
  })

  it('keeps a cell already stored on a device whose gateway went simulated', async () => {
    // Unlike the gateway form, which clears: nothing here would be refused on save, and the value
    // comes back into force if the gateway stops being synthetic.
    api.put.mockResolvedValue({})
    await show([device({
      active_gateway_id: 'gw-sim', cell_id: CELL_2, location_scope: 'cell', effective_cell_id: null, location_source: 'simulated'
    })])
    openEdit()
    fireEvent.change(screen.getByLabelText('Device Name'), { target: { value: 'CNC_01A' } })
    fireEvent.click(screen.getByRole('button', { name: /Save Device/i }))

    await waitFor(() => expect(api.put).toHaveBeenCalled())
    expect(api.put.mock.calls[0][1]).toMatchObject({ cell_id: CELL_2 })
  })
})

describe('the Sparkplug topic in the context panel', () => {
  // The topic is a copy control in the panel, not help text beneath a plain span. It is the one
  // device_sparkplug_topics names.
  const TOPIC = {
    device_id: 'aaaaaaaa-0000-4000-8000-000000000001',
    group_id: 'Aber',
    edge_node_id: 'gwy-1-sparkplug',
    topic_device_id: 'devaaaaaaaa000040008000',
    ddata_topic: 'spBv1.0/Aber/DDATA/gwy-1-sparkplug/devaaaaaaaa000040008000'
  }
  const NO_GATEWAY = { ...TOPIC, group_id: null, edge_node_id: null, ddata_topic: null }
  const topicButton = () =>
    within(document.querySelector('.context-panel')).getByRole('button', { name: /Copy sparkplug topic path/i })

  const openPanel = (name = 'CNC_01') => fireEvent.click(
    within(document.querySelector('.page-main')).getByText(name)
  )

  it('renders the topic as a copy button, not as prose', async () => {
    await show([device()], { topics: [TOPIC] })
    openPanel()
    expect(topicButton()).toBeInTheDocument()
    expect(screen.queryByText(/Click to copy/i, { ignore: '[role=tooltip]' })).not.toBeInTheDocument()
  })

  it('fills the edge node segment in from the serving gateway', async () => {
    // Copying a template with holes in it is barely worth the click, and both are known here.
    await show([device()], { topics: [TOPIC] })
    openPanel()
    expect(topicButton().getAttribute('aria-label'))
      .toMatch(/DDATA\/gwy-1-sparkplug\/devaaaaaaaa000040008000/)
  })

  it('falls back to a wildcard segment when no gateway is assigned', async () => {
    await show([device({ active_gateway_id: '', effective_cell_id: null, location_source: 'unassigned' })], { topics: [NO_GATEWAY] })
    openPanel()
    // `+` rather than a `<placeholder>`: it is a valid MQTT wildcard, so the topic stays paste-able.
    expect(topicButton().getAttribute('aria-label')).toMatch(/DDATA\/\+\//)
  })

  it('copies the topic when clicked', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    await show([device()], { topics: [TOPIC] })
    openPanel()
    fireEvent.click(topicButton())

    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(writeText.mock.calls[0][0]).toMatch(
      /^spBv1\.0\/.+\/DDATA\/gwy-1-sparkplug\/devaaaaaaaa000040008000$/
    )
  })

  it('no longer duplicates the identifiers inside the edit dialog', async () => {
    await show([device()])
    openEdit()
    const modal = document.querySelector('.modal')
    expect(within(modal).queryByRole('button', { name: /Copy Sparkplug topic/i })).toBeNull()
    expect(within(modal).queryByText('Internal UUID')).toBeNull()
    expect(within(modal).queryByText('Sparkplug ID')).toBeNull()
    // And the transport picker, which offered protocols ingestion cannot read.
    expect(within(modal).queryByText('Connection Method')).toBeNull()
    // What replaced them.
    expect(within(modal).getByText('Description')).toBeInTheDocument()
  })
})

describe('the Location row in the context panel', () => {
  // One row in place of three. The cells are filed into areas here, so the area resolves.
  const FILED = [
    { cell_id: CELL_1, cell_name: 'Assembly', area_id: 'area-1', is_archived: false },
    { cell_id: CELL_2, cell_name: 'Paint Shop', area_id: 'area-1', is_archived: false }
  ]
  const AREAS = [{ area_id: 'area-1', area_name: 'North Shop' }]

  const location = async (overrides) => {
    await show([device(overrides)], { cells: FILED, areas: AREAS })
    fireEvent.click(within(document.querySelector('.page-main')).getByText('CNC_01'))
    const field = [...document.querySelectorAll('.context-panel .context-field')]
      .find(f => f.querySelector('.context-field-label').textContent === 'Location')
    return field.querySelector('.context-field-value')
  }

  it('is one row: the area and the cell, marked as from the gateway when inherited', async () => {
    const value = await location()
    expect(value.textContent).toBe('North Shop›Assembly(from gateway)')
    expect(within(value).getByRole('link', { name: /North Shop/ })).toHaveAccessibleDescription('Open North Shop on the Areas page')
    expect(within(value).getByRole('link', { name: /Assembly/ })).toHaveAccessibleDescription('Open Assembly on the Cells page')
    const labels = [...document.querySelectorAll('.context-panel .context-field-label')].map(l => l.textContent)
    expect(labels).not.toContain('Area (resolved)')
    expect(labels).not.toContain('Location Source')
  })

  it('says a device that follows an Area-Wide gateway is Area-Wide in its area, from the gateway', async () => {
    const value = await location({
      active_gateway_id: 'gw-area', effective_cell_id: null, gateway_cell_id: null, effective_area_id: 'area-1',
      location_source: 'followed_area'
    })
    expect(value.textContent).toBe('North Shop›Area-Wide(from gateway)')
    expect(helpTipText('What Location means')).toMatch(/^Follows its gateway: Area-Wide in North Shop, from AssemblyFlow/)
  })

  it('says a device that follows a Site-Wide gateway is Site-Wide, from the gateway', async () => {
    const value = await location({
      active_gateway_id: 'gw-site', effective_cell_id: null, gateway_cell_id: null, location_source: 'followed_site'
    })
    expect(value.textContent).toBe('Site-Wide(from gateway)')
  })

  it('says (set on device), not (from gateway), for a device filed on itself', async () => {
    const value = await location({ cell_id: CELL_2, location_scope: 'cell', location_source: 'explicit' })
    expect(value.textContent).toBe('North Shop›Paint Shop(set on device)')
    expect(helpTipText('What Location means')).toMatch(/^Set on the device itself/)
  })

  it('says Unassigned, as a warning, when nothing supplies a cell', async () => {
    const value = await location({ active_gateway_id: 'gw-host', effective_cell_id: null, gateway_cell_id: null, location_source: 'unassigned' })
    expect(value.textContent).toBe('Unassigned')
    expect(value.querySelector('.badge-warning svg')).toBeTruthy()
  })

  it('names the area of an Area-Wide device, and Site-Wide alone', async () => {
    let value = await location({ location_scope: 'area_wide', area_id: 'area-1', effective_cell_id: null, location_source: 'area_wide' })
    expect(value.textContent).toBe('North Shop›Area-Wide')
    cleanup()
    window.history.replaceState(null, '', '/')
    value = await location({ location_scope: 'site_wide', effective_cell_id: null, location_source: 'site_wide' })
    expect(value.textContent).toBe('Site-Wide')
  })
})

describe('needs attention', () => {
  const attentionButton = () => screen.getByRole('button', { name: /Needs attention/i })

  it('counts an unassigned device', async () => {
    await show([device({
      active_gateway_id: 'gw-host', effective_cell_id: null, gateway_cell_id: null,
      location_source: 'unassigned'
    })])
    expect(attentionButton().textContent).toMatch(/\(1\)/)
  })

  it('counts a device filed against its gateway', async () => {
    await show([
      device({ cell_id: CELL_2, location_scope: 'cell', effective_cell_id: CELL_2, location_source: 'explicit', cell_mismatch: true })
    ])
    expect(attentionButton().textContent).toMatch(/\(1\)/)
  })

  /* The database refuses to archive a cell while a device resolves to it, so the state this
     finding described cannot arise, and the list no longer names it. */
  it('has no archived-cell finding', async () => {
    const cells = [...CELLS, { cell_id: 'cell-old', cell_name: 'Decommissioned Bay', is_archived: true }]
    await show([
      device({ cell_id: 'cell-old', location_scope: 'cell', effective_cell_id: 'cell-old', location_source: 'explicit' })
    ], { cells })
    expect(attentionButton().textContent).toMatch(/\(0\)/)
  })

  it('does not count a Site-Wide device: that is an answer, not an omission', async () => {
    await show([device({
      location_scope: 'site_wide', effective_cell_id: null, location_source: 'site_wide'
    })])
    expect(attentionButton().textContent).toMatch(/\(0\)/)
  })
})

describe('approving a quarantined device', () => {
  // quarantine_id is the row's identity and the React key DevicesTab renders it under.
  const quarantined = {
    quarantine_id: 'qtn-0000-4000-8000-000000000003',
    asset_id: 'cccccccc-0000-4000-8000-000000000003',
    asset_name: 'Unknown_Robot',
    reported_identity: 'devffffffffffffffffffff1',
    quarantine_reason: 'UNKNOWN_DEVICE',
    gateway_id: 'gw-host',
    entity_type: 'DEVICE'
  }

  // The row's button and the dialog's submit share a label; the dialog's is the one inside it.
  const approveButton = () =>
    within(screen.getByRole('dialog')).getByRole('button', { name: /Approve & Onboard/i })

  const openApproval = async (options = {}) => {
    await show([], { quarantine: [quarantined], expect: 'Unknown_Robot', tab: /^Quarantine/, ...options })
    fireEvent.click(screen.getAllByRole('button', { name: /Approve/i })[0])
    await waitFor(() => expect(screen.getByRole('heading', { name: /^Approve & Onboard — / })).toBeTruthy())
  }

  it('offers the four choices as the Devices form does, defaulting to Follow Gateway with no cell picker', async () => {
    await openApproval()
    expect(screen.getAllByRole('radio').map(r => r.value)).toEqual(['gateway', 'cell', 'area_wide', 'site_wide'])
    expect(screen.getByRole('radio', { name: /Follow Gateway/i })).toBeChecked()
    expect(document.getElementById('approve-cell')).toBeNull()
  })

  it('warns that a gateway with no location leaves the device Unassigned', async () => {
    await openApproval()
    expect(screen.getByText(/Unassigned: Host_Gateway has no location\./)).toBeInTheDocument()
  })

  it('says where Follow Gateway puts the device once a gateway that has a place is chosen', async () => {
    await openApproval({ areas: [{ area_id: 'area-1', area_name: 'Assembly', cells: [], cell_count: 0 }] })
    fireEvent.change(document.getElementById('approve-gateway'), { target: { value: 'gw-area' } })
    expect(screen.getByText(/Area-Wide in Assembly, from AssemblyFlow\. It moves when the gateway does\./)).toBeInTheDocument()
  })

  it('asks for a cell once In a cell is chosen, and sends nothing without one', async () => {
    await openApproval()
    fireEvent.click(screen.getByRole('radio', { name: /In a cell/i }))
    pressHeld(screen.getByRole('dialog'), /Approve & Onboard/, 'Choose which cell the device is in')
    expect(document.getElementById('approve-cell')).toHaveFocus()
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
  })

  it('forwards the chosen cell to the edge function', async () => {
    supabase.functions.invoke.mockResolvedValue({ data: { success: true }, error: null })
    await openApproval()
    fireEvent.click(screen.getByRole('radio', { name: /In a cell/i }))
    fireEvent.change(document.getElementById('approve-cell'), { target: { value: CELL_2 } })
    fireEvent.click(approveButton())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled())
    expect(supabase.functions.invoke.mock.calls[0][1].body).toMatchObject({
      device_id: quarantined.asset_id, cell_id: CELL_2, location_scope: 'cell'
    })
  })

  it('forwards Area-Wide with its area, and sends nothing until an area is named', async () => {
    supabase.functions.invoke.mockResolvedValue({ data: { success: true }, error: null })
    api.get.mockImplementation(routeGet([], {
      quarantine: [quarantined],
      areas: [
        { area_id: 'area-1', area_name: 'Area 1', cells: [], cell_count: 0 },
        { area_id: 'area-2', area_name: 'Area 2', cells: [], cell_count: 0 }
      ]
    }))
    render(<DevicesTab showToast={vi.fn()} onSelectDevice={vi.fn()} hasPermission={() => true} />)
    fireEvent.click(tabLink(/^Quarantine/))
    await waitFor(() => expect(screen.getByText('Unknown_Robot')).toBeTruthy())
    fireEvent.click(screen.getAllByRole('button', { name: /Approve/i })[0])
    await waitFor(() => expect(screen.getByRole('heading', { name: /^Approve & Onboard — / })).toBeTruthy())

    fireEvent.click(screen.getByRole('radio', { name: /Area-Wide/i }))
    pressHeld(screen.getByRole('dialog'), /Approve & Onboard/, 'Choose which area the device serves')
    expect(supabase.functions.invoke).not.toHaveBeenCalled()
    fireEvent.change(document.querySelector('#approve-area'), { target: { value: 'area-2' } })
    fireEvent.click(approveButton())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled())
    expect(supabase.functions.invoke.mock.calls[0][1].body).toMatchObject({
      device_id: quarantined.asset_id, cell_id: '', area_id: 'area-2', location_scope: 'area_wide'
    })
  })

  it('forwards Follow Gateway as an empty cell and area rather than omitting the keys', async () => {
    // The edge function distinguishes absent (do not write) from empty (write NULL); the modal
    // always answers, so it always sends the keys.
    supabase.functions.invoke.mockResolvedValue({ data: { success: true }, error: null })
    await openApproval()
    fireEvent.click(approveButton())

    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled())
    const body = supabase.functions.invoke.mock.calls[0][1].body
    expect(body.cell_id).toBe('')
    expect(body.area_id).toBe('')
    expect(body.location_scope).toBe('gateway')
  })
})


/**
 * Replay lanes on the Devices page. `ensure_shadow_devices()` mints one per captured device when
 * a playback starts, so the first playback doubles the list; a replay lane's values did happen, on
 * the real device, on the day of the capture, which is worth a badge rather than a filter alone.
 */
describe('replay lanes', () => {
  const shadow = (overrides = {}) => device({
    asset_id: 'ssssssss-0000-4000-8000-000000000001',
    asset_name: 'CNC_01 (replay)',
    shadow_of: 'aaaaaaaa-0000-4000-8000-000000000001',
    active_gateway_id: 'gw-sim',
    effective_cell_id: null,
    location_source: 'shadow',
    ...overrides,
  })

  it('hides them by default, so a playback does not double the device list', async () => {
    await show([device(), shadow()])
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeInTheDocument())
    expect(screen.queryByText('CNC_01 (replay)')).toBeNull()
  })

  it('offers a toggle counting what is hidden', async () => {
    // COUNTED ACROSS EVERY DEVICE, not the filtered list -- counting the rows on screen would
    // report zero exactly when the button is worth pressing.
    await show([device(), shadow()])
    openFilters()
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Show replay lanes 1' })).toBeInTheDocument())
  })

  it('shows them when asked, marked as what they are', async () => {
    await show([device(), shadow()])
    openFilters()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Show replay lanes 1' }))
    await waitFor(() => expect(screen.getByText('CNC_01 (replay)')).toBeInTheDocument())
    // The badge is on the ROW, not only implied by the filter: filters are forgotten, and the row
    // may be read later from a link or a screenshot.
    expect(within(screen.getByText('CNC_01 (replay)').closest('td')).getByText('Replay lane')).toBeInTheDocument()
  })

  it('does not offer the toggle on a stack that has never replayed', async () => {
    // Most stacks. A permanent "Show replay lanes (0)" would be a control that does nothing.
    await show([device()])
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeInTheDocument())
    openFilters()
    expect(screen.queryByText(/Show replay lanes/)).toBeNull()
  })

  it('is orthogonal to the archived filter, which is why it is not a filterMode', async () => {
    // A replay lane can be archived or not. Folding it into active/archived/all would make one of
    // those combinations unreachable.
    await show([device(), shadow({ is_archived: true })])
    openFilters()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Show replay lanes 1' }))
    pick('Lifecycle', 'active', 'archived')
    await waitFor(() => expect(screen.getByText('CNC_01 (replay)')).toBeInTheDocument())
    expect(screen.getAllByText('ARCHIVED').length).toBeGreaterThan(0)
  })
})


/**
 * Actions withdrawn from a shadow device: no nameplate, because a serial number identifies one
 * physical object and a copy would export two shells asserting the same asset identity; no links,
 * because a copy goes stale and `shadow_of` resolves them at read time.
 */
describe('the actions a shadow device does not offer', () => {
  const shadowDevice = () => device({
    asset_id: 'ssssssss-0000-4000-8000-000000000001',
    asset_name: 'CNC_01 (replay)',
    shadow_of: 'aaaaaaaa-0000-4000-8000-000000000001',
    active_gateway_id: 'gw-sim',
    effective_cell_id: null,
    location_source: 'shadow',
  })

  const openShadowPanel = async () => {
    await show([device(), shadowDevice()])
    openFilters()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Show replay lanes 1' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(await screen.findByText('CNC_01 (replay)'))
    return within(document.querySelector('.context-panel'))
  }

  it('offers no Digital Nameplate', async () => {
    const panel = await openShadowPanel()
    expect(panel.queryByText(/Digital Nameplate/)).toBeNull()
  })

  it('offers no Attached Links', async () => {
    const panel = await openShadowPanel()
    expect(panel.queryByText('Attached Links')).toBeNull()
  })

  it('still offers the export on a replay lane', async () => {
    // A replay lane exports without a Nameplate submodel: a shell with no asset identity. The
    // dialog withholds only the bundle (aasExport.test.jsx).
    const panel = await openShadowPanel()
    expect(panel.queryByText(/Export…/)).not.toBeNull()
  })

  it('leaves all three on an ordinary device', async () => {
    // The guard is about `shadow_of`, not about devices in general.
    await show([device()])
    fireEvent.click(within(document.querySelector('.page-main')).getByText('CNC_01'))
    const panel = within(document.querySelector('.context-panel'))
    expect(panel.queryByText(/Digital Nameplate/)).not.toBeNull()
    expect(panel.queryByText('Attached Links')).not.toBeNull()
    expect(panel.queryByText(/Export…/)).not.toBeNull()
  })
})
