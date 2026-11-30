import React from 'react'
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { CellsTab } from '../components/tabs/CellsTab'
import { AreasTab } from '../components/tabs/AreasTab'
import { SchemasTab } from '../components/tabs/SchemasTab'
import { useArrivalSelection } from '../hooks/useArrivalSelection'
import { api } from '../api'
import { areaHistoryUrl, cellHistoryUrl, cellUrl, deviceUrl, gatewayUrl, schemaUrl } from '../routes'

/**
 * Cross-drawer navigation: the hops between the pages' context drawers. Two halves have to work and
 * fail independently: the chip has to call the hand-over with the right identifier (the first
 * block, per drawer), and the destination has to open that entity rather than merely filter to it
 * (useArrivalSelection, in its own block).
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() }, auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) } }
}))

const NOW = Date.parse('2026-08-17T12:00:00Z')

const SCHEMA = {
  schema_uuid: 'sch-machining',
  schema_name: 'Machining_Cell_Schema',
  version: 1,
  status: 'PUBLISHED',
  definition: { metrics: [{ name: 'Systems/TEMPERATURE', datatype: 10 }] }
}

const gateway = {
  gateway_id: 'gw-1',
  gateway_name: 'Sim_Gateway_CNC',
  sparkplug_id: 'gwy120000000000400080000',
  cell_id: 'cell-1',
  location_scope: 'cell',
  status: 'ONLINE',
  is_archived: false,
  last_heartbeat: new Date(NOW - 20_000).toISOString(),
  device_count: 1,
  devices: [{ asset_id: 'dev-1', asset_name: 'Sim_CNC_Mill_01', status: 'ONLINE' }]
}

/** The device carries its schema through `submodel_schema_ids`, as /api/v1/devices returns it. */
const device = {
  asset_id: 'dev-1',
  asset_name: 'Sim_CNC_Mill_01',
  status: 'ONLINE',
  sparkplug_id: 'dev220000000000400080000',
  active_gateway_id: 'gw-1',
  submodel_schema_ids: ['sch-machining'],
  connection_method: 'Modbus TCP',
  cell_id: null,
  location_scope: 'cell',
  effective_cell_id: 'cell-1',
  gateway_cell_id: 'cell-1',
  location_source: 'inherited'
}

/** What a device admitted from Quarantine under its own Sparkplug id carries. */
const PUBLISHES_OWN_ID = { reported_identity: 'Vendor_Mill_07', identity_source: 'reported_identity' }

const cell = { cell_id: 'cell-1', cell_name: 'Assembly Line 1', is_archived: false, gateways: [gateway], gateway_count: 1 }

const routeGet = (overrides = {}) => (path) => {
  if (path.includes('/telemetry')) return Promise.resolve(overrides.telemetry ?? [])
  if (path.includes('/config')) return Promise.resolve(overrides.config ?? [])
  if (path.startsWith('/api/v1/cells')) return Promise.resolve(overrides.cells ?? [cell])
  if (path.startsWith('/api/v1/areas')) return Promise.resolve(overrides.areas ?? [])
  if (path.startsWith('/api/v1/gateways')) return Promise.resolve(overrides.gateways ?? [gateway])
  if (path.startsWith('/api/v1/devices')) return Promise.resolve(overrides.devices ?? [device])
  if (path.startsWith('/api/v1/schemas')) return Promise.resolve(overrides.schemas ?? [SCHEMA])
  if (path.startsWith('/api/v1/metric-catalog')) return Promise.resolve(overrides.catalog ?? [])
  return Promise.resolve([])
}

beforeEach(() => {
  vi.clearAllMocks()
  window.history.pushState({}, '', '/')
  api.get.mockImplementation(routeGet())
})

afterEach(() => { vi.useRealTimers?.() })

const panel = () => document.querySelector('.context-panel')
const isOpen = () => panel()?.classList.contains('context-panel-open')
// The card, not the page: a page's banner above it may name the same records as chips.
const list = () => within(document.querySelector('.page-main .card'))
const openRow = async (name) => {
  await waitFor(() => expect(list().getByText(name)).toBeInTheDocument())
  fireEvent.click(list().getByText(name))
  await waitFor(() => expect(isOpen()).toBe(true))
}
/** A chip is a LINK to the other page's address, which is what separates it from the text it
 *  replaced, and lets Ctrl-click open it in a new tab. */
const chip = (name) => within(panel()).getByRole('link', { name: new RegExp(name, 'i') })

describe('a drawer names its neighbours, and each one is a way to reach them', () => {
  it('cell drawer -> gateway chip hands over the gateway id', async () => {
    const onSelectGateway = vi.fn()
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectDevice={vi.fn()} onSelectGateway={onSelectGateway} />)
    await openRow('Assembly Line 1')

    expect(chip('Sim_Gateway_CNC')).toHaveAttribute('href', '/gateways?search=gw-1')
    fireEvent.click(chip('Sim_Gateway_CNC'))
    expect(onSelectGateway).toHaveBeenCalledWith('gw-1')
  })

  it('cell drawer -> device chip hands over the device id', async () => {
    const onSelectDevice = vi.fn()
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectDevice={onSelectDevice} onSelectGateway={vi.fn()} />)
    await openRow('Assembly Line 1')

    // Under its gateway in the cell's tree.
    fireEvent.click(within(panel()).getByRole('button', { name: 'Show the devices on Sim_Gateway_CNC' }))
    expect(chip('Sim_CNC_Mill_01')).toHaveAttribute('href', '/devices?search=dev-1')
    fireEvent.click(chip('Sim_CNC_Mill_01'))
    expect(onSelectDevice).toHaveBeenCalledWith('dev-1')
  })

  it('keeps the cell\'s online figure on the label, so the chips did not cost the summary', async () => {
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await openRow('Assembly Line 1')

    // "how big is this cell and is it healthy" is answered at a glance by a figure and slowly by
    // counting chips, so the label keeps it.
    expect(within(panel()).getByText(/Devices \(1\/1 online\)/)).toBeTruthy()
  })

  it('gateway drawer -> device chip hands over the device id', async () => {
    const onSelectDevice = vi.fn()
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectDevice={onSelectDevice} />)
    await openRow('Sim_Gateway_CNC')

    fireEvent.click(chip('Sim_CNC_Mill_01'))
    expect(onSelectDevice).toHaveBeenCalledWith('dev-1')
  })

  it('device drawer -> schema chip hands over the schema uuid', async () => {
    const onSelectSchema = vi.fn()
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectSchema={onSelectSchema} />)
    await openRow('Sim_CNC_Mill_01')

    expect(chip('Machining_Cell_Schema')).toHaveAttribute('href', '/schemas?search=sch-machining')
    fireEvent.click(chip('Machining_Cell_Schema'))
    expect(onSelectSchema).toHaveBeenCalledWith('sch-machining')
  })

  it("device drawer -> View in History opens the History page's Device tab on that device", async () => {
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await openRow('Sim_CNC_Mill_01')

    const action = within(panel()).getByRole('link', { name: /View in History/ })
    expect(action).toHaveAttribute('href', '/history/device/dev-1')
    fireEvent.click(action)
    expect(window.location.pathname).toBe('/history/device/dev-1')
  })

  it("cell drawer -> View in History opens the History page's Cell tab on that cell, as the device drawer's does", async () => {
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await openRow('Assembly Line 1')

    const action = within(panel()).getByRole('link', { name: /View in History/ })
    expect(action).toHaveAttribute('href', '/history/cell/cell-1')
    expect(cellHistoryUrl('cell-1')).toBe('/history/cell/cell-1')
    fireEvent.click(action)
    expect(window.location.pathname).toBe('/history/cell/cell-1')
  })

  it("area drawer -> View in History opens the History page's Area tab on that area, as the cell drawer's does", async () => {
    api.get.mockImplementation(routeGet({ areas: [{ area_id: 'area-1', area_name: 'Hall B', description: null, icon: 'Factory', cells: [], plan_path: null, plan_aspect: null }] }))
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await openRow('Hall B')

    const action = within(panel()).getByRole('link', { name: /View in History/ })
    expect(action).toHaveAttribute('href', '/history/area/area-1')
    expect(areaHistoryUrl('area-1')).toBe('/history/area/area-1')
    fireEvent.click(action)
    expect(window.location.pathname).toBe('/history/area/area-1')
  })

  it('schema drawer -> device chip hands over the device id', async () => {
    const onSelectDevice = vi.fn()
    render(<SchemasTab showToast={vi.fn()} hasPermission={() => true} onSelectSchema={vi.fn()}
      onSelectDevice={onSelectDevice} />)
    await openRow('Machining_Cell_Schema')

    fireEvent.click(chip('Sim_CNC_Mill_01'))
    expect(onSelectDevice).toHaveBeenCalledWith('dev-1')
  })
})

/** The device drawer's schema field, which was the defect rather than a missing convenience. */
describe('the device drawer resolves every attached schema', () => {
  const renderDevices = (extra = {}) => render(
    <DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectSchema={vi.fn()} {...extra} />
  )

  it('finds a schema attached through device_submodels', async () => {
    renderDevices()
    await openRow('Sim_CNC_Mill_01')
    expect(chip('Machining_Cell_Schema')).toBeTruthy()
  })

  it('says nothing rather than inventing a chip when no schema is attached', async () => {
    api.get.mockImplementation(routeGet({
      devices: [{ ...device, submodel_schema_ids: [] }]
    }))
    renderDevices()
    await openRow('Sim_CNC_Mill_01')
    expect(within(panel()).queryByRole('link', { name: /Machining_Cell_Schema/i })).toBeNull()
  })

  it('renders every attached schema, not just the first', async () => {
    const second = { ...SCHEMA, schema_uuid: 'sch-oee', schema_name: 'ISO22400_OEE_Schema' }
    api.get.mockImplementation(routeGet({
      schemas: [SCHEMA, second],
      devices: [{ ...device, submodel_schema_ids: ['sch-machining', 'sch-oee'] }]
    }))
    renderDevices()
    await openRow('Sim_CNC_Mill_01')
    expect(chip('Machining_Cell_Schema')).toBeTruthy()
    expect(chip('ISO22400_OEE_Schema')).toBeTruthy()
  })

  /**
   * Connection method is gone from the drawer as well as the form: ingestion is a Sparkplug B MQTT
   * subscriber with no other transport, so a row reading "Modbus TCP" describes nothing that
   * happens.
   */
  it('does not state a connection method the platform contradicts', async () => {
    renderDevices()
    await openRow('Sim_CNC_Mill_01')
    expect(within(panel()).queryByText(/Connection Method/i)).toBeNull()
    expect(within(panel()).queryByText(/Modbus TCP/i)).toBeNull()
  })

  /** The edit form's schema checkboxes, named by their schema. */
  const openEditPicker = async () => {
    await openRow('Sim_CNC_Mill_01')
    fireEvent.click(within(panel()).getByRole('button', { name: /Edit Details/i }))
    return within(await screen.findByRole('group', { name: /Schemas/i }))
  }

  it('ticks the attached schema when the edit form opens', async () => {
    renderDevices()
    const picker = await openEditPicker()
    expect(picker.getByRole('checkbox', { name: 'Machining_Cell_Schema' }).checked).toBe(true)
  })

  it('offers every attached schema in the picker, with no note about extra submodels', async () => {
    const second = { ...SCHEMA, schema_uuid: 'sch-oee', schema_name: 'ISO22400_OEE_Schema' }
    api.get.mockImplementation(routeGet({
      schemas: [SCHEMA, second],
      devices: [{ ...device, submodel_schema_ids: ['sch-machining', 'sch-oee'] }]
    }))
    renderDevices()
    const picker = await openEditPicker()
    expect(picker.getAllByRole('checkbox').filter(cb => cb.checked)).toHaveLength(2)
    expect(screen.queryByText(/schemas attached/i)).toBeNull()
  })
})

/**
 * The destination half. Without this the chips merely filter, and a hop still ends in a click.
 */
describe('the device drawer names both of a device\'s Sparkplug ids', () => {
  const ISSUED = 'dev220000000000400080000'
  const labels = () => [...panel().querySelectorAll('.context-field-label')].map(l => l.textContent)
  const copy = (name) => within(panel()).getByRole('button', { name })
  const openWith = async (over) => {
    api.get.mockImplementation(routeGet({ devices: [{ ...device, ...over }] }))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await openRow('Sim_CNC_Mill_01')
  }

  it('shows the issued id, and under it the id the device publishes under', async () => {
    await openWith(PUBLISHES_OWN_ID)
    expect(copy(`Copy sparkplug device id ${ISSUED}`)).toBeInTheDocument()
    expect(copy('Copy published id Vendor_Mill_07')).toBeInTheDocument()
    expect(labels().indexOf('Published ID')).toBe(labels().indexOf('Sparkplug Device ID') + 1)
    // The topic is the one the device publishes on.
    expect(copy('Copy sparkplug topic path spBv1.0/+/DDATA/gwy120000000000400080000/Vendor_Mill_07'))
      .toBeInTheDocument()
  })

  it('shows the UUID as the Published ID for a device addressed by its Instance_UUID', async () => {
    const uuid = '22000000-0000-4000-8000-000000000001'
    await openWith({ asset_id: uuid, id: uuid, identity_source: 'instance_uuid' })
    expect(copy(`Copy sparkplug device id ${ISSUED}`)).toBeInTheDocument()
    expect(copy(`Copy published id ${uuid}`)).toBeInTheDocument()
  })

  it('shows no Published ID once the device publishes its issued id', async () => {
    await openWith({ ...PUBLISHES_OWN_ID, identity_source: 'sparkplug_id' })
    expect(labels()).not.toContain('Published ID')
    expect(copy(`Copy sparkplug topic path spBv1.0/+/DDATA/gwy120000000000400080000/${ISSUED}`))
      .toBeInTheDocument()
  })
})

describe('useArrivalSelection', () => {
  const rows = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }]
  const byId = (row, term) => row.id === term

  const run = (initial) => {
    const onArrive = vi.fn()
    const view = renderHook(
      ({ term, list }) => useArrivalSelection(term, list, byId, onArrive),
      { initialProps: { term: initial, list: rows } }
    )
    return { onArrive, ...view }
  }

  it('opens the entity a hand-over named', () => {
    const { onArrive } = run('b')
    expect(onArrive).toHaveBeenCalledWith(rows[1])
  })

  it('opens nothing for a term that is not an identifier', () => {
    // The pages' own search predicates match names with `includes`; this one matches ids with
    // `===`. Typing "Alpha" narrows the table and must NOT force a drawer open.
    const { onArrive } = run('Alpha')
    expect(onArrive).not.toHaveBeenCalled()
  })

  it('opens nothing on an empty term', () => {
    const { onArrive } = run('')
    expect(onArrive).not.toHaveBeenCalled()
  })

  it('waits for rows that have not loaded yet', () => {
    const onArrive = vi.fn()
    const { rerender } = renderHook(
      ({ term, list }) => useArrivalSelection(term, list, byId, onArrive),
      { initialProps: { term: 'a', list: [] } }
    )
    // The first render always precedes the fetch, so a one-shot read in the tab's initial state
    // would miss every hand-over. This is why it is a hook.
    expect(onArrive).not.toHaveBeenCalled()

    rerender({ term: 'a', list: rows })
    expect(onArrive).toHaveBeenCalledWith(rows[0])
  })

  it('does not re-open on a poll, so closing the drawer is permanent', () => {
    const onArrive = vi.fn()
    const { rerender } = renderHook(
      ({ term, list }) => useArrivalSelection(term, list, byId, onArrive),
      { initialProps: { term: 'a', list: rows } }
    )
    expect(onArrive).toHaveBeenCalledTimes(1)

    // Every refresh hands down a FRESH ARRAY. Without the memo this effect re-runs and re-opens the
    // panel the operator just dismissed, roughly every three seconds.
    rerender({ term: 'a', list: [...rows] })
    rerender({ term: 'a', list: [...rows] })
    expect(onArrive).toHaveBeenCalledTimes(1)
  })

  it('opens again when a SECOND hand-over names a different entity', () => {
    const onArrive = vi.fn()
    const { rerender } = renderHook(
      ({ term, list }) => useArrivalSelection(term, list, byId, onArrive),
      { initialProps: { term: 'a', list: rows } }
    )
    rerender({ term: 'b', list: rows })
    expect(onArrive).toHaveBeenNthCalledWith(2, rows[1])
  })

  it('re-opens the same entity after the filter has been cleared in between', () => {
    // Clearing is the only thing that resets the memory: navigate away, come back to the same
    // device, and it must open again rather than being remembered as already handled.
    const onArrive = vi.fn()
    const { rerender } = renderHook(
      ({ term, list }) => useArrivalSelection(term, list, byId, onArrive),
      { initialProps: { term: 'a', list: rows } }
    )
    rerender({ term: '', list: rows })
    rerender({ term: 'a', list: rows })
    expect(onArrive).toHaveBeenCalledTimes(2)
  })

  it('survives a malformed row rather than taking the page down over a convenience', () => {
    const onArrive = vi.fn()
    renderHook(() => useArrivalSelection('a', [null, ...rows], (r, t) => r.id === t, onArrive))
    expect(onArrive).toHaveBeenCalledWith(rows[0])
  })
})

/** The four pages, each opening the entity it was handed. */
describe('arriving with an identifier opens that entity\'s drawer', () => {
  it('Devices, by asset id', async () => {
    window.history.replaceState(null, '', deviceUrl('dev-1'))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
    expect(within(panel()).getByText('Sim_CNC_Mill_01')).toBeTruthy()
    // The open drawer joins the address, so a reload keeps it open.
    expect(new URLSearchParams(window.location.search).get('device')).toBe('dev-1')
  })

  it('Devices, by sparkplug id -- which is what an alert row carries', async () => {
    window.history.replaceState(null, '', deviceUrl('dev220000000000400080000'))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
  })

  // A device admitted from Quarantine under its own id. The alert webhook resolves it, and so names
  // it in the link, by the issued id.
  it('Devices, one that publishes under its own id, by its issued id', async () => {
    api.get.mockImplementation(routeGet({ devices: [{ ...device, ...PUBLISHES_OWN_ID }] }))
    window.history.replaceState(null, '', deviceUrl('dev220000000000400080000'))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
  })

  it('Devices, one that publishes under its own id, by that id', async () => {
    api.get.mockImplementation(routeGet({ devices: [{ ...device, ...PUBLISHES_OWN_ID }] }))
    window.history.replaceState(null, '', deviceUrl('Vendor_Mill_07'))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
  })

  it('Gateways, by gateway id', async () => {
    window.history.replaceState(null, '', gatewayUrl('gw-1'))
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
  })

  it('Cells, by cell id', async () => {
    window.history.replaceState(null, '', cellUrl('cell-1'))
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()}
      onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
  })

  it('Schemas, by schema uuid', async () => {
    // The device drawer's Schema chip must land on that one schema, not on an unfiltered list of
    // every schema in the registry.
    window.history.replaceState(null, '', schemaUrl('sch-machining'))
    render(<SchemasTab showToast={vi.fn()} hasPermission={() => true} onSelectSchema={vi.fn()}
      onSelectDevice={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
    expect(within(panel()).getByText('Machining_Cell_Schema')).toBeTruthy()
  })

  // A notification about an archived device or gateway links here (#1019); the list hides
  // archived rows by default, so the arrival shows them as well as opening the drawer.
  it('Devices, an archived one: the list shows the archived as well', async () => {
    api.get.mockImplementation(routeGet({ devices: [{ ...device, is_archived: true }] }))
    window.history.replaceState(null, '', deviceUrl('dev-1'))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
    expect(new URLSearchParams(window.location.search).get('lifecycle')).toBe('active,archived')
    await waitFor(() => expect(list().getByText('Sim_CNC_Mill_01')).toBeInTheDocument())
  })

  it('Gateways, an archived one: the list shows the archived as well', async () => {
    api.get.mockImplementation(routeGet({ gateways: [{ ...gateway, is_archived: true }] }))
    window.history.replaceState(null, '', gatewayUrl('gw-1'))
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(isOpen()).toBe(true))
    expect(new URLSearchParams(window.location.search).get('lifecycle')).toBe('active,archived')
    await waitFor(() => expect(list().getByText('Sim_Gateway_CNC')).toBeInTheDocument())
  })

  it('opens nothing when the page is merely searched', async () => {
    window.history.replaceState(null, '', deviceUrl('Mill'))
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Sim_CNC_Mill_01')).toBeInTheDocument())
    expect(isOpen()).toBe(false)
  })
})
