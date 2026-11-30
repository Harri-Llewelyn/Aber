import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CellsTab } from '../components/tabs/CellsTab'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { api } from '../api'
import { devicesForSchemaUrl, devicesInCellUrl, schemaRejectionsUrl } from '../routes'
import { PERMISSION_UUIDS } from '../constants'
import { dropdownButton, pick, picked, valuesShown } from '../test/listFilters'
import { tabLink } from '../test/tabBar'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), put: vi.fn() }
  }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() } }
}))

const NOW = Date.parse('2026-07-28T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000

const onlineGateway = {
  gateway_id: 'gw-1', gateway_name: 'Line_A_Gateway', sparkplug_id: 'gwy100000000000400080000',
  cell_id: 'cell-1', status: 'ONLINE', deployment: 'remote', is_archived: false,
  last_heartbeat: new Date(NOW - 20_000).toISOString(), device_count: 2, devices: []
}
// Heartbeat older than the 90s staleness threshold, so gatewayLiveStatus() reports STALE even
// though the stored status column still says ONLINE.
const staleHostGateway = {
  ...onlineGateway,
  gateway_id: 'gw-2', gateway_name: 'Sim_Gateway', sparkplug_id: 'gwy200000000000400080000',
  cell_id: 'cell-2', deployment: 'host',
  last_heartbeat: new Date(NOW - 10 * 60_000).toISOString(), device_count: 1
}

const healthyDevice = {
  asset_id: 'aaaaaaaa-0000-4000-8000-000000000001', asset_name: 'CNC_01',
  sparkplug_id: 'devaaaaaaaa000040008000', status: 'ONLINE', is_quarantined: false,
  is_archived: false, active_gateway_id: 'gw-1', cell_id: 'cell-1',
  submodel_schema_ids: ['schema-cnc'], first_dbirth_at: new Date(NOW - DAY).toISOString(),
  created_at: new Date(NOW - 5 * DAY).toISOString(), identity_source: 'sparkplug_id'
}
const offlineDevice = {
  ...healthyDevice,
  asset_id: 'aaaaaaaa-0000-4000-8000-000000000002', asset_name: 'CNC_02',
  sparkplug_id: 'devaaaaaaaa000040008001', status: 'OFFLINE', submodel_schema_ids: ['schema-robot']
}
// Provisioned 5 days ago, never sent a birth -> overdue, and therefore "needs attention".
const neverBornDevice = {
  ...healthyDevice,
  asset_id: 'aaaaaaaa-0000-4000-8000-000000000003', asset_name: 'Robot_03',
  sparkplug_id: 'devaaaaaaaa000040008002', status: 'OFFLINE', first_dbirth_at: null,
  submodel_schema_ids: ['schema-robot'], active_gateway_id: 'gw-2', cell_id: 'cell-2'
}
const quarantinedDevice = {
  ...healthyDevice,
  asset_id: 'aaaaaaaa-0000-4000-8000-000000000004', asset_name: 'Unknown_Thing',
  sparkplug_id: 'devaaaaaaaa000040008003', is_quarantined: true, submodel_schema_ids: [],
  active_gateway_id: 'gw-2', cell_id: 'cell-2', quarantine_id: 'aaaaaaaa-0000-4000-8000-000000000004',
  reported_identity: 'devfffffffffffffffffffff', quarantine_reason: 'UNKNOWN_DEVICE',
  discovered_at: new Date(NOW - 60_000).toISOString(), reported_metrics: []
}

const ALL_DEVICES = [healthyDevice, offlineDevice, neverBornDevice, quarantinedDevice]

const SCHEMAS = [
  { schema_uuid: 'schema-cnc', schema_name: 'CNC-Standard', schema_definition: {} },
  { schema_uuid: 'schema-robot', schema_name: 'Robot-Arm-Standard', schema_definition: {} }
]

const CATALOG = [
  { metric_uuid: 'm1', name: 'temperature', datatype: 10, deprecated: false },
  { metric_uuid: 'm2', name: 'vibration', datatype: 10, deprecated: false },
  { metric_uuid: 'm3', name: 'legacy_rpm', datatype: 10, deprecated: true }
]

const cells = [
  // Healthy: online gateway, devices attached.
  { cell_id: 'cell-1', cell_name: 'Assembly Line 1', is_archived: false,
    gateways: [onlineGateway], devices: [healthyDevice, offlineDevice] },
  // Attention: stale gateway AND a quarantined device.
  { cell_id: 'cell-2', cell_name: 'Weld Cell 2', is_archived: false,
    gateways: [staleHostGateway], devices: [neverBornDevice, quarantinedDevice] },
  // Empty: no gateways at all.
  { cell_id: 'cell-3', cell_name: 'Spare Bay 3', is_archived: false, gateways: [], devices: [] }
]

const routeGet = (overrides = {}) => (path) => {
  if (path.startsWith('/api/v1/cells'))          return Promise.resolve(overrides.cells ?? cells)
  if (path.startsWith('/api/v1/gateways'))       return Promise.resolve(overrides.gateways ?? [onlineGateway, staleHostGateway])
  if (path.startsWith('/api/v1/quarantine'))     return Promise.resolve(overrides.quarantine ?? [quarantinedDevice])
  if (path.startsWith('/api/v1/metric-catalog')) return Promise.resolve(overrides.catalog ?? CATALOG)
  if (path.startsWith('/api/v1/schemas'))        return Promise.resolve(overrides.schemas ?? SCHEMAS)
  if (path.startsWith('/api/v1/devices'))        return Promise.resolve(overrides.devices ?? ALL_DEVICES)
  if (path.startsWith('/api/v1/telemetry'))      return Promise.resolve(overrides.telemetry ?? [])
  return Promise.resolve([])
}

const allowAll = () => true
const queryOf = (key) => new URLSearchParams(window.location.search).get(key)
const noop = () => {}

/**
 * The devices table, found by a column only it has, so a table on the other tab would fail rather
 * than be selected by position.
 */
const deviceTableRows = () => {
  const table = [...document.querySelectorAll('table')]
    .find(t => within(t).queryByText('Metric groups'))
  if (!table) throw new Error('no table on the page carries a Metric groups column')
  return within(table.querySelector('tbody')).queryAllByRole('row')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
  window.history.replaceState({}, '', '/devices')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('DevicesTab filters', () => {
  const renderDevices = (props = {}) =>
    render(<DevicesTab showToast={noop} onSelectDevice={noop} hasPermission={allowAll} {...props} />)

  it('narrows to a single schema when handed one from the Schemas page', async () => {
    api.get.mockImplementation(routeGet())
    // The Schemas page's device count links here.
    window.history.replaceState({}, '', devicesForSchemaUrl('schema-robot'))
    renderDevices()

    await waitFor(() => expect(screen.getByText('Robot_03')).toBeTruthy())
    // CNC_01 carries schema-cnc and must be filtered out.
    expect(screen.queryByText('CNC_01')).toBeNull()
    expect(screen.getByText('CNC_02')).toBeTruthy()
    expect(screen.getByText(/provisioned with schema/i).textContent).toContain('Robot-Arm-Standard')
    // The schema select is in the Filters popover, whose button counts it.
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeTruthy()
  })

  it('lists every device in a cell, archived ones included, when handed one from the Cells page', async () => {
    // View in Devices links here: an archived device still holds its cell, and the Active
    // default would hide it.
    const inCell = (d, cellId) => ({ ...d, effective_cell_id: cellId })
    api.get.mockImplementation(routeGet({
      devices: [
        inCell(healthyDevice, 'cell-1'),
        inCell({ ...offlineDevice, is_archived: true }, 'cell-1'),
        inCell(neverBornDevice, 'cell-2')
      ]
    }))
    window.history.replaceState({}, '', devicesInCellUrl('cell-1'))
    renderDevices()

    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())
    expect(screen.getByText('CNC_02')).toBeTruthy()
    expect(screen.queryByText('Robot_03')).toBeNull()
  })

  it('takes two statuses at once, any of which a device may be in, and keeps them in the address', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    pick('Status', 'online', 'unborn')
    await waitFor(() => expect(screen.queryByText('CNC_02')).toBeNull())
    expect(screen.getByText('CNC_01')).toBeTruthy()
    expect(screen.getByText('Robot_03')).toBeTruthy()
    expect(dropdownButton('Status')).toHaveTextContent('2 statuses')
    expect(queryOf('status')).toBe('online,unborn')
  })

  it('counts each value among the devices the other filters let through', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    expect(valuesShown('Gateway')).toEqual(['Line_A_Gateway 2', 'Sim_Gateway 1'])
    pick('Status', 'offline')
    // CNC_02 is the offline device, on Line_A_Gateway; Robot_03 has never spoken.
    expect(valuesShown('Gateway')).toEqual(['Line_A_Gateway 1', 'Sim_Gateway 0'])
  })

  it('opens on the lists an address names, and a link written with one value', async () => {
    window.history.replaceState({}, '', '/devices?gateway=gw-1,gw-2&schema=schema-robot')
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('Robot_03')).toBeTruthy())
    expect(screen.getByText('CNC_02')).toBeTruthy()
    expect(screen.queryByText('CNC_01')).toBeNull()
    expect(picked('Gateway')).toEqual(['gw-1', 'gw-2'])
    expect(picked('Schema')).toEqual(['schema-robot'])
  })

  it('reads an older link\'s lifecycle=all as Active and Archived, and writes it so', async () => {
    window.history.replaceState({}, '', '/devices?lifecycle=all')
    api.get.mockImplementation(routeGet({ devices: [...ALL_DEVICES, { ...offlineDevice, asset_id: 'aaaaaaaa-0000-4000-8000-000000000009', asset_name: 'Old_CNC', is_archived: true }] }))
    renderDevices()
    await waitFor(() => expect(screen.getByText('Old_CNC')).toBeTruthy())
    expect(queryOf('lifecycle')).toBe('active,archived')
    expect(picked('Lifecycle')).toEqual(['active', 'archived'])
  })

  it('reads the schema filter from the ?schema= query parameter', async () => {
    window.history.replaceState({}, '', '/devices?schema=schema-cnc')
    api.get.mockImplementation(routeGet())
    renderDevices()

    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())
    expect(screen.queryByText('Robot_03')).toBeNull()
  })

  /* A device admitted from Quarantine under its own Sparkplug id. Ingestion stores its readings,
     and Grafana labels its alerts, under the issued id; its topic carries the published one. */
  const publishesOwnId = {
    ...healthyDevice,
    asset_id: 'aaaaaaaa-0000-4000-8000-000000000005', asset_name: 'Press_04',
    sparkplug_id: 'devaaaaaaaa000040008004', reported_identity: 'VND-7731-AX',
    identity_source: 'reported_identity'
  }
  const rowOf = (name) => deviceTableRows().find(r => within(r).queryByText(name))

  it('finds a device by the id it publishes under, and by its issued one', async () => {
    for (const term of ['VND-7731', 'devaaaaaaaa000040008004']) {
      window.history.replaceState({}, '', `/devices?search=${term}`)
      api.get.mockImplementation(routeGet({ devices: [healthyDevice, publishesOwnId] }))
      const { unmount } = renderDevices()
      await waitFor(() => expect(rowOf('Press_04')).toBeTruthy())
      expect(rowOf('CNC_01')).toBeUndefined()
      unmount()
    }
  })

  it('shows the Out of vocabulary finding of a device that publishes under its own id', async () => {
    const catalog = [...CATALOG, {
      metric_uuid: 'm4', name: 'Controller/EXECUTION', datatype: 12, deprecated: false,
      permitted_values: ['READY', 'ACTIVE', 'STOPPED']
    }]
    const telemetry = [
      { asset_id: 'devaaaaaaaa000040008004', metric_name: 'Controller/EXECUTION', val_string: 'RUNNING' }
    ]
    api.get.mockImplementation(routeGet({ devices: [healthyDevice, publishesOwnId], catalog, telemetry }))
    renderDevices()
    await waitFor(() => expect(rowOf('Press_04')?.textContent).toContain('Out of vocabulary'))
    expect(rowOf('CNC_01').textContent).not.toContain('Out of vocabulary')
  })

  /* Where ingestion recorded a schema rejection for the device, the tag opens the Audit Trail on
     that device's rejections; with none recorded there is nothing to open. */
  describe('the Out of vocabulary tag', () => {
    const catalog = [...CATALOG, {
      metric_uuid: 'm4', name: 'Controller/EXECUTION', datatype: 12, deprecated: false,
      permitted_values: ['READY', 'ACTIVE', 'STOPPED']
    }]
    const telemetry = [
      { asset_id: healthyDevice.sparkplug_id, metric_name: 'Controller/EXECUTION', val_string: 'RUNNING' }
    ]
    const trailCalls = () => api.get.mock.calls.map(([p]) => p).filter(p => p.startsWith('/api/v1/audit-trail'))
    const withTrail = (rowsFor) => (path) => (path.startsWith('/api/v1/audit-trail')
      ? Promise.resolve(rowsFor(path))
      : routeGet({ devices: [healthyDevice, offlineDevice], catalog, telemetry })(path))

    it('links to the device’s schema rejections when the Audit Trail holds one', async () => {
      api.get.mockImplementation(withTrail(path => (path.includes(healthyDevice.asset_id) ? [{ id: 7 }] : [])))
      renderDevices()

      const link = await waitFor(() => within(rowOf('CNC_01')).getByRole('link', { name: 'Out of vocabulary' }))
      expect(link.getAttribute('href')).toBe(schemaRejectionsUrl(healthyDevice.asset_id))
      expect(link.getAttribute('href')).toBe(`/audit-trail?search=${healthyDevice.asset_id}&action=SCHEMA_REJECTION`)
      // Asked about the device carrying the tag only, one row at most.
      expect(trailCalls()).toEqual([
        `/api/v1/audit-trail?limit=1&action=SCHEMA_REJECTION&entity_ids=${healthyDevice.asset_id}`
      ])
    })

    it('stays a plain tag, naming the value, when no rejection is recorded', async () => {
      api.get.mockImplementation(withTrail(() => []))
      renderDevices()

      await waitFor(() => expect(trailCalls()).toHaveLength(1))
      await waitFor(() => expect(rowOf('CNC_01')?.textContent).toContain('Out of vocabulary'))
      expect(within(rowOf('CNC_01')).queryByRole('link', { name: 'Out of vocabulary' })).toBeNull()
      expect(within(rowOf('CNC_01')).getByText('Out of vocabulary').closest('span'))
        .toHaveAccessibleDescription(/Controller\/EXECUTION = RUNNING/)
    })

    it('asks the Audit Trail nothing for a role that may not read it', async () => {
      api.get.mockImplementation(withTrail(() => [{ id: 7 }]))
      renderDevices({ hasPermission: (p) => p !== PERMISSION_UUIDS.AUDIT_TRAIL_READ })

      await waitFor(() => expect(rowOf('CNC_01')?.textContent).toContain('Out of vocabulary'))
      expect(trailCalls()).toEqual([])
      expect(within(rowOf('CNC_01')).queryByRole('link', { name: 'Out of vocabulary' })).toBeNull()
    })
  })

  it('filters by operational status', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    pick('Status', 'online')
    await waitFor(() => expect(screen.queryByText('CNC_02')).toBeNull())
    expect(screen.getByText('CNC_01')).toBeTruthy()
  })

  it('distinguishes "never sent a birth" from plain offline', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    pick('Status', 'unborn')
    // CNC_02 is OFFLINE but has a first_dbirth_at, so it is not "never seen".
    await waitFor(() => expect(screen.queryByText('CNC_02')).toBeNull())
    expect(screen.getByText('Robot_03')).toBeTruthy()
  })

  it('keeps a device that has never spoken out of the "Offline / DDEATH" lane', async () => {
    // The two are neighbouring options with different meanings, and the label of this one is a
    // claim: a DDEATH is something a device sends, and Robot_03 has never sent anything. Before
    // the status fix the question could not even arise -- a never-born device was stored ONLINE.
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    pick('Status', 'offline')
    await waitFor(() => expect(screen.getByText('CNC_02')).toBeTruthy())
    expect(screen.queryByText('Robot_03')).toBeNull()
  })

  it('draws a registered device as awaiting its first birth, never as running', async () => {
    // The defect, at the render site: Robot_03 has never sent a DBIRTH, and the row must not carry
    // an Online badge for it under any status the database happens to hold.
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    pick('Status', 'unborn')
    await waitFor(() => expect(screen.getByText('Robot_03')).toBeTruthy())

    // Scoped to the row: "Online" is also the text of an option in the filter above it.
    const row = screen.getByText('Robot_03').closest('tr')
    expect(within(row).getByText(/^awaiting first birth$/i)).toBeTruthy()
    expect(within(row).queryByText('Online')).toBeNull()
    expect(row.querySelector('.badge-online')).toBeNull()
  })

  it('surfaces only devices needing operator action', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    // Selected by its visible label rather than its title text, so rewording the tooltip does not
    // break the test.
    fireEvent.click(screen.getByRole('button', { name: /Needs attention/i }))

    await waitFor(() => expect(screen.queryByText('CNC_01')).toBeNull())
    // Robot_03 is overdue its first birth; the quarantined device is on the Quarantine tab.
    expect(screen.getByText('Robot_03')).toBeTruthy()
  })

  // A quarantined device renders on the Quarantine tab only, not in the roster with edit/archive
  // actions that do not apply to it.
  it('lists a quarantined device on the Quarantine tab but not in the devices table', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    // Not in the roster...
    expect(screen.queryByText('Unknown_Thing')).toBeNull()
    const tableNames = deviceTableRows().map(r => r.textContent)
    expect(tableNames.some(t => t.includes('CNC_01'))).toBe(true)

    // ...and exactly once on the Quarantine tab.
    fireEvent.click(tabLink(/^Quarantine/))
    expect(screen.getAllByText('Unknown_Thing')).toHaveLength(1)
  })

  it('keeps quarantined devices out of the table even when a filter would match them', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    // gw-2 / cell-2 is the quarantined device's gateway. Only Robot_03 should surface.
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
    pick('Gateway', 'gw-2')

    await waitFor(() => expect(screen.queryByText('CNC_01')).toBeNull())
    const tableNames = deviceTableRows().map(r => r.textContent)
    expect(tableNames.some(t => t.includes('Robot_03'))).toBe(true)
    expect(tableNames.some(t => t.includes('Unknown_Thing'))).toBe(false)
  })

  // The badge must agree with what switching the filter on reveals. Quarantined devices are counted
  // by the Quarantine tab's attention number.
  it('excludes quarantined devices from the needs-attention count', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    // Of the four fixtures only Robot_03 (overdue) qualifies once the quarantined one is out.
    expect(screen.getByRole('button', { name: /Needs attention \(1\)/i })).toBeTruthy()
  })

  it('filters by serving gateway', async () => {
    api.get.mockImplementation(routeGet())
    renderDevices()
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
    pick('Gateway', 'gw-2')
    await waitFor(() => expect(screen.queryByText('CNC_01')).toBeNull())
    expect(screen.getByText('Robot_03')).toBeTruthy()
  })

  it('clears every filter at once and reports how many were active', async () => {
    api.get.mockImplementation(routeGet())
    window.history.replaceState({}, '', devicesForSchemaUrl('schema-robot'))
    renderDevices()
    await waitFor(() => expect(screen.getByText('Robot_03')).toBeTruthy())

    pick('Status', 'offline')
    const clear = await screen.findByRole('button', { name: /Clear filters/ })
    expect(clear.textContent).toContain('2')

    fireEvent.click(clear)
    await waitFor(() => expect(screen.getByText('CNC_01')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /Clear filters/ })).toBeNull()
  })
})

describe('GatewaysTab filters', () => {
  const renderGateways = () =>
    render(<GatewaysTab showToast={noop} hasPermission={allowAll} />)
  // The card, not the page: the offline banner above it names every offline gateway, filtered or not.
  const inTable = () => within(document.querySelector('.page-main .card'))

  it('filters on live heartbeat status rather than the stored status column', async () => {
    api.get.mockImplementation(routeGet())
    renderGateways()
    await waitFor(() => expect(inTable().getByText('Line_A_Gateway')).toBeTruthy())

    // Both rows have status: 'ONLINE' stored; only one is live.
    pick('Status', 'STALE')
    await waitFor(() => expect(inTable().queryByText('Line_A_Gateway')).toBeNull())
    expect(inTable().getByText('Sim_Gateway')).toBeTruthy()
  })

  it('separates gateways by the type the column reports', async () => {
    // The filter reads the derived type through the same helper that prints the column: a simulated
    // gateway is host-run, so filtering on `deployment` alone cannot separate it from the real
    // connectors.
    api.get.mockImplementation(routeGet())
    renderGateways()
    await waitFor(() => expect(inTable().getByText('Line_A_Gateway')).toBeTruthy())

    pick('Type', 'remote')
    await waitFor(() => expect(inTable().queryByText('Sim_Gateway')).toBeNull())
    expect(inTable().getByText('Line_A_Gateway')).toBeTruthy()
  })

  it('tells a simulated gateway apart from the host-run connector it shares a deployment with', async () => {
    // The case a `deployment` filter cannot express: both are `deployment: 'host'`, which
    // gateways_simulated_is_host requires of the simulated one.
    api.get.mockImplementation(routeGet({
      gateways: [
        { ...staleHostGateway, gateway_name: 'Host_Connector', is_simulated: false },
        { ...staleHostGateway, gateway_id: 'gw-3', gateway_name: 'Sim_Fleet', is_simulated: true }
      ]
    }))
    renderGateways()
    await waitFor(() => expect(inTable().getByText('Host_Connector')).toBeTruthy())

    pick('Type', 'simulated')
    await waitFor(() => expect(inTable().queryByText('Host_Connector')).toBeNull())
    expect(inTable().getByText('Sim_Fleet')).toBeTruthy()
  })

  it('takes two statuses and two types, any of each, and keeps them in the address', async () => {
    api.get.mockImplementation(routeGet())
    renderGateways()
    await waitFor(() => expect(inTable().getByText('Line_A_Gateway')).toBeTruthy())

    pick('Status', 'ONLINE', 'STALE')
    expect(inTable().getByText('Line_A_Gateway')).toBeTruthy()
    expect(inTable().getByText('Sim_Gateway')).toBeTruthy()
    pick('Type', 'host')
    await waitFor(() => expect(inTable().queryByText('Line_A_Gateway')).toBeNull())
    expect(queryOf('status')).toBe('ONLINE,STALE')
    expect(queryOf('type')).toBe('host')
    expect(dropdownButton('Status')).toHaveTextContent('2 statuses')
    expect(screen.getByRole('button', { name: /Clear filters \(2\)/ })).toBeTruthy()
  })

  it('opens a link written with one status, and an older lifecycle=all', async () => {
    window.history.replaceState({}, '', '/gateways?status=STALE&lifecycle=all')
    api.get.mockImplementation(routeGet())
    renderGateways()
    await waitFor(() => expect(inTable().getByText('Sim_Gateway')).toBeTruthy())
    expect(inTable().queryByText('Line_A_Gateway')).toBeNull()
    expect(picked('Lifecycle')).toEqual(['active', 'archived'])
    expect(queryOf('lifecycle')).toBe('active,archived')
  })

  it('points at the gateway reporting quarantined devices', async () => {
    api.get.mockImplementation(routeGet())
    renderGateways()
    await waitFor(() => expect(inTable().getByText('Line_A_Gateway')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /Has quarantined devices/ }))
    await waitFor(() => expect(inTable().queryByText('Line_A_Gateway')).toBeNull())
    expect(inTable().getByText('Sim_Gateway')).toBeTruthy()
  })
})

describe('CellsTab filters', () => {
  const renderCells = () =>
    render(<CellsTab showToast={noop} onSelectDevice={noop} hasPermission={allowAll} />)

  it('rolls gateway and device condition up to the cell', async () => {
    api.get.mockImplementation(routeGet())
    renderCells()
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /Needs attention/ }))
    await waitFor(() => expect(screen.queryByText('Assembly Line 1')).toBeNull())
    expect(screen.getByText('Weld Cell 2')).toBeTruthy()
  })

  it('takes Active and Archived at once, and opens a link written with one of them', async () => {
    const withArchived = [...cells, { cell_id: 'cell-9', cell_name: 'Old Bay 9', is_archived: true, gateways: [], devices: [] }]
    api.get.mockImplementation(routeGet({ cells: withArchived }))
    window.history.replaceState({}, '', '/cells?lifecycle=archived')
    const first = renderCells()
    await waitFor(() => expect(screen.getByText('Old Bay 9')).toBeTruthy())
    expect(screen.queryByText('Assembly Line 1')).toBeNull()
    first.unmount()

    window.history.replaceState({}, '', '/cells')
    renderCells()
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeTruthy())
    pick('Lifecycle', 'active', 'archived')
    expect(screen.getByText('Old Bay 9')).toBeTruthy()
    expect(queryOf('lifecycle')).toBe('active,archived')
    expect(dropdownButton('Lifecycle')).toHaveTextContent('Any lifecycle')
  })

  it('finds cells with no gateways or no devices', async () => {
    api.get.mockImplementation(routeGet())
    renderCells()
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /^Empty/ }))
    await waitFor(() => expect(screen.queryByText('Assembly Line 1')).toBeNull())
    expect(screen.getByText('Spare Bay 3')).toBeTruthy()
  })
})

// A device's metric filter is History's (historyPage.test.jsx), not a fleet-wide one.
