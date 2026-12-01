import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { gatewayDotStyle } from '../components/common/StatusBadge'
import { api } from '../api'
import { gatewayUrl } from '../routes'
import { tooltipOf } from '../test/tooltips'
import { declaration } from '../test/themeColours'

/**
 * The Devices table's Registered columns: Name, Cell, Gateway, Status and Metric groups. Where a
 * device is comes before its state. The UUID is the drawer's first field and not a column. Gateway is
 * the serving gateway's chip, its dot the gateway's live status, and Metric groups are names in their
 * own case, one line of them, whose "and N more" opens the device's drawer.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() } }
}))

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '..', 'App.css'), 'utf8')
const SECOND = 1000
const ago = (ms) => new Date(Date.now() - ms).toISOString()

const SCHEMA = 'ssssssss-0000-4000-8000-000000001231'
const SCHEMAS = [{
  schema_uuid: SCHEMA, schema_name: 'Cell_Schema', status: 'active',
  schema_definition: {
    properties: Object.fromEntries(['MotionDevice/Speed', 'Systems/Uptime', 'OEE/Availability', 'AGV/Battery', 'Energy/kWh', 'Spindle/Load']
      .map(name => [name, {}]))
  }
}]

const gateway = (id, name, overrides = {}) => ({
  gateway_id: id, gateway_name: name, sparkplug_id: `gwy-${id}`, cell_id: 'cell-1', location_scope: 'cell',
  status: 'ONLINE', last_heartbeat: ago(5 * SECOND), is_archived: false, devices: [], ...overrides
})
const GATEWAYS = [
  gateway('gw-a', 'Boiler_Gateway', { last_heartbeat: ago(5 * 60 * SECOND) }),
  gateway('gw-b', 'Assembly_Gateway'),
  gateway('gw-c', 'Campus_Gateway', { status: 'OFFLINE' }),
]
const CELLS = [{ cell_id: 'cell-1', cell_name: 'Assembly', is_archived: false }]

let n = 0
const device = (name, overrides = {}) => {
  n += 1
  return {
    asset_id: `aaaaaaaa-0000-4000-8000-00000000${String(1230 + n).padStart(4, '0')}`,
    asset_name: name,
    sparkplug_id: `devaaaaaaaa00004000${String(8000 + n)}`,
    status: 'ONLINE', is_quarantined: false, is_archived: false,
    active_gateway_id: 'gw-b', cell_id: null, location_scope: 'gateway',
    effective_cell_id: 'cell-1', gateway_cell_id: 'cell-1', location_source: 'followed_cell',
    first_dbirth_at: '2026-07-27T12:00:00Z', created_at: '2026-07-20T12:00:00Z',
    submodel_schema_ids: [SCHEMA],
    ...overrides
  }
}

const show = async (rows, { onSelectGateway = vi.fn() } = {}) => {
  window.history.replaceState({}, '', '/devices')
  api.get.mockImplementation((p) => {
    if (p.startsWith('/api/v1/gateways')) return Promise.resolve(GATEWAYS)
    if (p.startsWith('/api/v1/cells')) return Promise.resolve(CELLS)
    if (p.startsWith('/api/v1/schemas')) return Promise.resolve(SCHEMAS)
    if (p.startsWith('/api/v1/devices')) return Promise.resolve(rows)
    return Promise.resolve([])
  })
  render(<DevicesTab showToast={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={onSelectGateway} hasPermission={() => true} />)
  await waitFor(() => expect(document.querySelectorAll('.page-main tbody tr').length).toBeGreaterThan(0))
}
const headers = () => [...document.querySelectorAll('.page-main thead th')].map(th => th.textContent.trim())
const rowOf = (name) => screen.getByText(name, { selector: '.page-main td strong .overflow-text-inner' }).closest('tr')
const cellOf = (name, header) => rowOf(name).children[headers().indexOf(header)]
const listed = () => [...document.querySelectorAll('.page-main tbody tr td strong')].map(el => el.textContent)
const drawerOpen = () => document.querySelector('.context-panel')?.getAttribute('aria-hidden') === 'false'

beforeEach(() => vi.clearAllMocks())

describe('the Registered table\'s columns', () => {
  it('are Name, Cell, Gateway, Status and Metric groups, with no UUID column', async () => {
    const press = device('Press_01')
    await show([press])
    expect(headers()).toEqual(['Name', 'Cell', 'Gateway', 'Status', 'Metric groups'])
    expect(rowOf('Press_01')).not.toHaveTextContent(press.asset_id)
  })

  it('still find a device by its UUID in the search', async () => {
    const press = device('Press_01')
    await show([press, device('Lathe_02')])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: press.asset_id } })
    await waitFor(() => expect(listed()).toEqual(['Press_01']))
  })
})

describe('the Gateway column', () => {
  it('is the serving gateway as a chip that opens it, its dot and its tooltip the gateway\'s live status', async () => {
    const onSelectGateway = vi.fn()
    await show([device('Press_01', { active_gateway_id: 'gw-a' })], { onSelectGateway })
    const chip = within(cellOf('Press_01', 'Gateway')).getByRole('link', { name: 'Boiler_Gateway' })
    expect(chip).toHaveAttribute('href', gatewayUrl('gw-a'))
    expect(tooltipOf(chip)).toBe('Open Boiler_Gateway on the Gateways page. Its status is STALE.')
    expect(chip.querySelector('.badge-dot').style.background).toBe('var(--warning)')
    fireEvent.click(chip)
    expect(onSelectGateway).toHaveBeenCalledWith('gw-a')
  })

  it('shows a muted dash for a device with no gateway', async () => {
    await show([device('Spare_09', { active_gateway_id: null, location_source: 'unassigned', effective_cell_id: null })])
    const cell = cellOf('Spare_09', 'Gateway')
    expect(cell.textContent).toBe('—')
    expect(cell.querySelector('.cell-meta')).toBeTruthy()
  })

  it('sorts by the gateway\'s name, a device with none last', async () => {
    await show([
      device('On_Campus', { active_gateway_id: 'gw-c' }),
      device('No_Gateway', { active_gateway_id: null, location_source: 'unassigned', effective_cell_id: null }),
      device('On_Assembly', { active_gateway_id: 'gw-b' }),
      device('On_Boiler', { active_gateway_id: 'gw-a' }),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }))
    expect(listed()).toEqual(['On_Assembly', 'On_Boiler', 'On_Campus', 'No_Gateway'])
    fireEvent.click(screen.getByRole('button', { name: 'Gateway' }))
    expect(listed()).toEqual(['On_Campus', 'On_Boiler', 'On_Assembly', 'No_Gateway'])
  })
})

describe('the Metric groups column', () => {
  it('names each group in its own case, as a tag and not a badge, and its "and N more" opens the device\'s drawer', async () => {
    await show([device('Press_01')])
    const cell = cellOf('Press_01', 'Metric groups')
    // Unmeasured in jsdom, the line shows three, in the order the groups sort. Each is a link to the
    // list filtered to it (metricGroupsFilterTheList.test.jsx).
    const tags = [...cell.querySelectorAll('.tag-list-shown > .chip')]
    expect(tags.map(t => t.textContent)).toEqual(['AGV', 'Energy', 'MotionDevice'])
    for (const tag of tags) {
      expect(tag.tagName).toBe('A')
      expect(tag).not.toHaveClass('badge')
    }
    expect(drawerOpen()).toBe(false)
    fireEvent.click(within(cell).getByRole('link', { name: 'and 3 more metric groups' }))
    await waitFor(() => expect(drawerOpen()).toBe(true))
  })

  it('shows a muted dash for a device whose schemas model no group', async () => {
    await show([device('Bare_01', { submodel_schema_ids: [] })])
    expect(cellOf('Bare_01', 'Metric groups').textContent).toBe('—')
  })
})

describe('a gateway\'s status as a chip\'s dot', () => {
  it('takes the colour its StatusBadge draws, and a ring while it waits on a machine', () => {
    expect(gatewayDotStyle('ONLINE')).toEqual({ background: 'var(--success)' })
    expect(gatewayDotStyle('STALE')).toEqual({ background: 'var(--warning)' })
    expect(gatewayDotStyle('OFFLINE')).toEqual({ background: 'var(--text-muted)' })
    expect(gatewayDotStyle('PENDING_ENROLLMENT')).toEqual({ background: 'var(--accent)' })
    expect(gatewayDotStyle('AWAITING_BIRTH')).toEqual({ background: 'transparent', boxShadow: 'inset 0 0 0 1.5px var(--accent)' })
  })
})

describe('the Metrics catalogue\'s group headings', () => {
  it('name a group in its own case: capitals are kept for a state', () => {
    expect(declaration(APP_CSS, '.metric-table .table-group-label', 'text-transform')).toBe('none')
    expect(declaration(APP_CSS, '.metric-table .table-group-label', 'letter-spacing')).toBe('0')
  })
})
