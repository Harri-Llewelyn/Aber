/**
 * A label that names a record draws it as a chip that opens it, in a table's cell as in a drawer: the
 * Gateways table's cell, the Cells table's area and gateways, the Devices table's cell or Area-Wide area,
 * the Capture Devices table's gateway, the Devices drawer's derived metrics and the Imported drawer's
 * Imported by. Each was found naming its record in plain text.
 */
import React from 'react'
import { render, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CaptureTab } from '../components/tabs/CaptureTab'
import { CellsTab } from '../components/tabs/CellsTab'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { VocabularyTab } from '../components/tabs/VocabularyTab'
import { api } from '../api'
import { areaUrl, cellUrl, deviceUrl, gatewayUrl, metricUrl, personUrl, siteVocabularyUrl } from '../routes'
import { tooltipOf } from '../test/tooltips'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(), post: vi.fn(), put: vi.fn(), automationsForEntity: vi.fn(), readDerivedCurrent: vi.fn(),
      listCaptures: vi.fn(), activeCaptureJob: vi.fn(), recentCaptureJobs: vi.fn(), playbackTargets: vi.fn(),
      activePlaybackJob: vi.fn(), recentPlaybackJobs: vi.fn(), playbackWorkerStatus: vi.fn(),
      playbackStaleCredentials: vi.fn(), jobHistory: vi.fn(), displayNamesFor: vi.fn(),
    },
  }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() }, auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) } }
}))

let routes = {}

beforeEach(() => {
  vi.clearAllMocks()
  routes = {}
  api.get.mockImplementation((path) => {
    const key = Object.keys(routes).find(r => path.startsWith(r))
    return Promise.resolve(key ? routes[key] : [])
  })
  api.automationsForEntity.mockResolvedValue([])
  api.readDerivedCurrent.mockResolvedValue([])
  api.listCaptures.mockResolvedValue([])
  api.activeCaptureJob.mockResolvedValue(null)
  api.recentCaptureJobs.mockResolvedValue([])
  api.playbackTargets.mockResolvedValue([])
  api.activePlaybackJob.mockResolvedValue(null)
  api.recentPlaybackJobs.mockResolvedValue([])
  api.playbackWorkerStatus.mockResolvedValue({ held_edge_nodes: [], reported_at: new Date().toISOString() })
  api.playbackStaleCredentials.mockResolvedValue([])
  api.jobHistory.mockResolvedValue({ rows: [], remaining: 0, more: false })
  api.displayNamesFor.mockResolvedValue(new Map())
})

afterEach(() => window.history.replaceState(null, '', '/'))

const AREA = { area_id: 'area-a', area_name: 'North Shop', icon: 'Factory' }
const CELL = { cell_id: 'cell-1', cell_name: 'Bay 1', area_id: 'area-a', icon: 'Factory', is_archived: false, gateways: [], gateway_count: 0 }
const gateway = (over = {}) => ({
  gateway_id: 'gw-1', gateway_name: 'Line_A_Gateway', sparkplug_id: 'gwy100000000000400080000', cell_id: 'cell-1',
  location_scope: 'cell', status: 'ONLINE', deployment: 'remote', is_archived: false,
  last_heartbeat: new Date().toISOString(), device_count: 0, devices: [], ...over,
})
const device = (over = {}) => ({
  asset_id: 'dev-1', asset_name: 'CNC_01', sparkplug_id: 'dev100000000000400080000', status: 'ONLINE',
  is_quarantined: false, is_archived: false, active_gateway_id: 'gw-1', cell_id: null, location_scope: 'cell',
  effective_cell_id: 'cell-1', effective_area_id: 'area-a', gateway_cell_id: 'cell-1', location_source: 'inherited',
  first_dbirth_at: '2026-11-01T08:00:00Z', ...over,
})

const tableRow = async (name) => waitFor(() => {
  const cell = [...document.querySelectorAll('.table-wrap tbody td')].find(td => td.textContent.includes(name))
  expect(cell).toBeTruthy()
  return cell.closest('tr')
})

describe('a table cell names another record as a chip that opens it', () => {
  it("the Gateways table's Location opens the gateway's cell, and an Area-Wide one's its area", async () => {
    routes['/api/v1/areas'] = [AREA]
    routes['/api/v1/cells'] = [CELL]
    routes['/api/v1/gateways'] = [
      gateway(),
      gateway({ gateway_id: 'gw-2', gateway_name: 'Hall_Gateway', sparkplug_id: 'gwy200000000000400080000', cell_id: null, area_id: 'area-a', location_scope: 'area_wide' }),
    ]
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} />)

    const row = await tableRow('Line_A_Gateway')
    const chip = within(row).getByRole('link', { name: 'Bay 1' })
    expect(chip).toHaveAttribute('href', cellUrl('cell-1'))
    expect(tooltipOf(chip)).toBe('Open Bay 1 on the Cells page')

    const wide = await tableRow('Hall_Gateway')
    expect(within(wide).getByRole('link', { name: 'North Shop' })).toHaveAttribute('href', areaUrl('area-a'))
    expect(within(wide).getByText('Area-Wide')).toBeInTheDocument()
  })

  it("the Cells table's Area opens the area, and its gateways open, an archived one flagged", async () => {
    routes['/api/v1/areas'] = [AREA]
    routes['/api/v1/cells'] = [{
      ...CELL, gateways: [gateway(), gateway({ gateway_id: 'gw-old', gateway_name: 'Old_Gateway', is_archived: true })], gateway_count: 2,
    }]
    routes['/api/v1/devices'] = [device()]
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} />)

    const row = await tableRow('Bay 1')
    expect(within(row).getByRole('link', { name: 'North Shop' })).toHaveAttribute('href', areaUrl('area-a'))
    const live = within(row).getByRole('link', { name: 'Line_A_Gateway' })
    expect(live).toHaveAttribute('href', gatewayUrl('gw-1'))
    expect(tooltipOf(live)).toBe('Open Line_A_Gateway on the Gateways page. Its status is ONLINE.')
    // Pinned first among the gateways, and flagged in words.
    const old = within(row).getByRole('link', { name: /Old_Gateway/ })
    expect(old.querySelector('.chip-flag-warning')).toHaveTextContent('ARCHIVED')
    expect(within(row).getByRole('link', { name: 'CNC_01' })).toHaveAttribute('href', deviceUrl('dev-1'))
  })

  it("the Devices table's Cell opens the cell, and an Area-Wide device's its area beside the lane", async () => {
    routes['/api/v1/areas'] = [AREA]
    routes['/api/v1/cells'] = [CELL]
    routes['/api/v1/gateways'] = [gateway()]
    routes['/api/v1/devices'] = [
      device(),
      device({ asset_id: 'dev-2', asset_name: 'Hall_Meter', sparkplug_id: 'dev200000000000400080000', effective_cell_id: null, location_scope: 'area_wide', location_source: 'area_wide' }),
    ]
    window.history.replaceState(null, '', '/devices')
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} />)

    const row = await tableRow('CNC_01')
    expect(within(row).getByRole('link', { name: 'Bay 1' })).toHaveAttribute('href', cellUrl('cell-1'))
    const wide = await tableRow('Hall_Meter')
    expect(within(wide).getByRole('link', { name: 'North Shop' })).toHaveAttribute('href', areaUrl('area-a'))
    expect(within(wide).getByText('Area-Wide')).toBeInTheDocument()
  })

  it("the Capture Devices table's Gateway opens the gateway, and says Unbound in words", async () => {
    routes['/api/v1/gateways'] = [{ id: 'gw-1', name: 'Line 1 Gateway', sparkplug_id: 'gwy120000000000400080000', is_archived: false, is_simulated: false, deployment: 'remote' }]
    routes['/api/v1/devices'] = [
      { id: 'dev-1', name: 'CNC Spindle', sparkplug_id: 'dev270000000000400080000', gateway_id: 'gw-1', is_archived: false },
      // Filed under a gateway that is no capture subject, so it reads Unbound.
      { id: 'dev-2', name: 'Loose Sensor', sparkplug_id: 'dev280000000000400080000', gateway_id: 'gw-gone', is_archived: false },
    ]
    window.history.replaceState(null, '', '/capture/device')
    render(<CaptureTab showToast={vi.fn()} userRole="Administrator" />)

    const row = await tableRow('CNC Spindle')
    const chip = within(row).getByRole('link', { name: 'Line 1 Gateway' })
    expect(chip).toHaveAttribute('href', gatewayUrl('gw-1'))
    expect(tooltipOf(chip)).toBe('Open Line 1 Gateway on the Gateways page')
    const loose = await tableRow('Loose Sensor')
    expect(within(loose).queryByRole('link')).toBeNull()
    expect(within(loose).getByText('Unbound')).toBeInTheDocument()
  })
})

describe('a drawer names another record as a chip that opens it', () => {
  it("the Devices drawer's derived metrics open each on the Metrics page's Derived tab", async () => {
    routes['/api/v1/cells'] = [CELL]
    routes['/api/v1/devices'] = [device({ submodel_schema_ids: ['s1'], last_birth_metrics: ['Controller/PART_COUNT'] })]
    routes['/api/v1/schemas'] = [{ schema_uuid: 's1', schema_name: 'Press_Schema', schema_definition: { type: 'object', properties: {} }, derived_metrics: ['Controller/PARTS_PER_HOUR'] }]
    routes['/api/v1/metric-catalog'] = [
      { metric_uuid: 'm-count', name: 'Controller/PART_COUNT', units: 'COUNT', datatype: 10 },
      { metric_uuid: 'm-rate', name: 'Controller/PARTS_PER_HOUR', units: 'COUNT/HOUR', datatype: 10, derivation: { kind: 'counter_rate', input: 'Controller/PART_COUNT' } },
    ]
    window.history.replaceState(null, '', '/devices?device=dev-1')
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} />)

    const list = await waitFor(() => {
      const ul = document.querySelector('.context-panel-open .derived-values')
      expect(ul).toBeTruthy()
      return ul
    })
    const chip = within(list).getByRole('link', { name: 'Controller/PARTS_PER_HOUR' })
    expect(chip).toHaveAttribute('href', metricUrl('m-rate', false, true))
    expect(tooltipOf(chip)).toBe('Open Controller/PARTS_PER_HOUR on the Metrics page')
  })

  const FILE = {
    id: 'v-own', name: 'Group naming standard', source_format: 'aas-json', kind: 'site_own', sha256: 'b'.repeat(64),
    version: null, licence_note: null, definitions_shareable: false, imported_by: 'u-admin',
    imported_at: '2026-11-09T09:30:00Z', concept_count: 0,
  }
  const openImported = async (userRole) => {
    routes['/api/v1/site-vocabularies'] = [FILE]
    api.displayNamesFor.mockResolvedValue(new Map([['u-admin', 'Ada Admin']]))
    window.history.replaceState(null, '', '/vocabulary/imported?file=v-own')
    render(<VocabularyTab hasPermission={() => false} onUseEntry={vi.fn()} showToast={vi.fn()} userRole={userRole} />)
    return waitFor(() => {
      const field = [...document.querySelectorAll('.context-panel-open .context-field')].find(f => f.querySelector('dt')?.textContent === 'Imported by')
      expect(field).toBeTruthy()
      expect(field).toHaveTextContent('Ada Admin')
      return field
    })
  }

  it("the Imported drawer's Imported by opens the person on Access Control, for an Administrator", async () => {
    const field = await openImported('Administrator')
    const chip = within(field).getByRole('link', { name: 'Ada Admin' })
    expect(chip).toHaveAttribute('href', personUrl('u-admin'))
    expect(tooltipOf(chip)).toBe('Open Ada Admin on the Access Control page')
    // The files table's column draws the same chip.
    expect(within(document.querySelector('.table-wrap tbody')).getByRole('link', { name: 'Ada Admin' })).toHaveAttribute('href', personUrl('u-admin'))
  })

  it("the Imported table's In use draws the metrics that use the file, and links the rest to its drawer", async () => {
    routes['/api/v1/site-vocabularies'] = [{ ...FILE, concept_count: 1 }]
    routes['/api/v1/site-vocabulary-concepts'] = [{ vocabulary_id: 'v-own', semantic_id: 'https://example.test/g/1', preferred_name: 'G1' }]
    routes['/api/v1/metric-catalog'] = [1, 2, 3, 4].map(n => ({ metric_uuid: `m${n}`, name: `Group/M${n}`, site_vocabulary_id: 'v-own', further_semantic_ids: [] }))
    window.history.replaceState(null, '', '/vocabulary/imported')
    render(<VocabularyTab hasPermission={() => false} onUseEntry={vi.fn()} showToast={vi.fn()} userRole="Operator" />)
    const cell = await waitFor(() => {
      const row = document.querySelector('.table-wrap tbody tr')
      expect(row).toBeTruthy()
      return row.querySelectorAll('td')[6]
    })
    expect([...cell.querySelectorAll('a.chip-link')].map(a => a.textContent)).toEqual(['Group/M1', 'Group/M2', 'Group/M3'])
    expect(within(cell).getByRole('link', { name: 'Group/M1' })).toHaveAttribute('href', metricUrl('m1'))
    expect(within(cell).getByRole('link', { name: 'and 1 more metrics' })).toHaveAttribute('href', siteVocabularyUrl('v-own'))
  })

  it('stays a name for a role that may not open Access Control', async () => {
    const field = await openImported('Operator')
    expect(within(field).queryByRole('link')).toBeNull()
  })
})
