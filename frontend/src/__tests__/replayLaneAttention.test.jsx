/**
 * A replay lane publishes only while a playback plays it, so a lane that has sent no birth is in its
 * normal state: never "awaiting first birth (24h+)", in Needs attention, the Status filter, the
 * drawer or the badge. And Needs attention's number is what pressing it shows: the Registered tab
 * lists no lane, so it counts none, not even one with a finding. The lanes are the Replay tab's.
 */
import React from 'react'
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isProvisioningOverdue } from '../utils/deviceProvisioning'
import { deviceStatusBadge } from '../utils/deviceStatus'
import { offered, filterList, pick } from '../test/listFilters'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})
vi.mock('../lib/supabaseClient', () => ({ supabase: { functions: { invoke: vi.fn() } } }))
vi.mock('../hooks/usePolling', async () => {
  const { useEffect } = await import('react')
  return { usePolling: (load) => useEffect(() => { Promise.resolve(load(new AbortController().signal)).catch(() => {}) }, [load]) }
})
vi.mock('../hooks/useRealtimeTable', () => ({ useRealtimeTable: vi.fn() }))

const { api } = await import('../api')
const { DevicesTab } = await import('../components/tabs/DevicesTab')

const ago = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString()

const device = (id, name, extra = {}) => ({
  asset_id: id, asset_name: name, status: 'OFFLINE', sparkplug_id: `dev-${id}`, active_gateway_id: 'gw-1',
  is_archived: false, is_quarantined: false, first_dbirth_at: ago(48), created_at: ago(120),
  location_scope: 'cell', location_source: 'inherited', effective_cell_id: 'cell-1', gateway_cell_id: 'cell-1',
  last_birth_metrics: [], submodel_schema_ids: [], ...extra,
})

/** A device late with its first birth, a lane that has never played, and a lane with a location finding. */
const LATE = device('dev-late', 'Robot_Late', { first_dbirth_at: null })
const UNPLAYED = device('dev-unplayed', 'Robot_Late_Replay', { first_dbirth_at: null, shadow_of: 'dev-late' })
const FILED_ELSEWHERE = device('dev-filed', 'Press_Replay', {
  shadow_of: 'dev-press', location_source: 'explicit', effective_cell_id: 'cell-2', cell_mismatch: true,
})
const QUIET = device('dev-quiet', 'Press_01')

function reads(devices) {
  api.get.mockImplementation(async (path) => {
    if (path.startsWith('/api/v1/devices')) return devices
    if (path.startsWith('/api/v1/gateways')) return [{ gateway_id: 'gw-1', gateway_name: 'Press Line', cell_id: 'cell-1', location_scope: 'cell' }]
    if (path.startsWith('/api/v1/cells')) return [{ cell_id: 'cell-1', cell_name: 'Bay 1' }, { cell_id: 'cell-2', cell_name: 'Bay 2' }]
    return []
  })
}

const attentionButton = () => screen.getByRole('button', { name: /Needs attention/ })
const counted = () => Number(attentionButton().textContent.match(/\((\d+)\)/)[1])
const shown = (...names) => names.filter((name) => screen.queryByText(name) !== null)
const ALL = ['Robot_Late', 'Robot_Late_Replay', 'Press_Replay', 'Press_01']
/** The names the table lists, by its rows' name cells: a lane's Machine chip names its machine too. */
const rowNames = () => [...document.querySelectorAll('tbody td.fit-name')].map(td => td.textContent)

async function renderDevices(query = '', { path = '/devices', first = 'Robot_Late' } = {}) {
  window.history.replaceState({}, '', `${path}${query}`)
  render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} userRole="Administrator" activeAlerts={[]} />)
  await waitFor(() => expect(screen.getByText(first)).toBeInTheDocument())
}

/** The Replay tab, which lists the two lanes. */
const renderReplay = (query = '') => renderDevices(query, { path: '/devices/replay', first: 'Robot_Late_Replay' })

/** Press Needs attention, wait for the list to follow, and say what it shows and what the button counts. */
async function pressAttention() {
  const before = counted()
  fireEvent.click(attentionButton())
  await waitFor(() => expect(attentionButton()).toHaveAttribute('aria-pressed', 'true'))
  await waitFor(() => expect(screen.queryByText('Press_01')).toBeNull())
  return { before, after: counted(), listed: shown(...ALL) }
}

beforeEach(() => {
  vi.clearAllMocks()
  reads([LATE, UNPLAYED, FILED_ELSEWHERE, QUIET])
})

describe('a replay lane that has sent no birth', () => {
  it('is never late with it, whenever it was made', () => {
    expect(isProvisioningOverdue(LATE)).toBe(true)
    expect(isProvisioningOverdue(UNPLAYED)).toBe(false)
    expect(isProvisioningOverdue({ ...UNPLAYED, created_at: ago(24 * 365) })).toBe(false)
  })

  it('wears the plain Awaiting first birth badge, which says why', () => {
    const badge = deviceStatusBadge(UNPLAYED)
    expect([badge.label, badge.tone, badge.overdue]).toEqual(['AWAITING FIRST BIRTH', 'neutral', false])
    expect(badge.title).toMatch(/replay lane publishes only while a playback plays it/)
    expect(deviceStatusBadge(LATE).tone).toBe('warning')
  })

  it('is not in the Status filter\'s Awaiting first birth (24h+), which the Replay tab does not offer, but is Never seen', async () => {
    await renderDevices()
    pick('Status', 'overdue')
    await waitFor(() => expect(screen.queryByText('Press_01')).toBeNull())
    expect(shown(...ALL)).toEqual(['Robot_Late'])
    cleanup()
    await renderReplay()
    expect(offered(filterList('Status'))).not.toContain('Awaiting first birth (24h+)')
    pick('Status', 'unborn')
    await waitFor(() => expect(screen.queryByText('Press_Replay')).toBeNull())
    expect(rowNames()).toEqual(['Robot_Late_Replay'])
  })

  it('has no late-birth warning in its drawer', async () => {
    await renderReplay('?device=dev-unplayed')
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeTruthy())
    expect(document.querySelector('.context-panel-open .context-warnings')).toBeNull()
  })
})

describe('Needs attention counts what pressing it shows', () => {
  it('counts no lane, not even one with a finding: the Registered tab lists none', async () => {
    await renderDevices()
    expect(counted()).toBe(1)
    const { before, after, listed } = await pressAttention()
    expect(listed).toEqual(['Robot_Late'])
    expect([before, after]).toEqual([1, 1])
  })

  it('is not on the Replay tab, whose toolbar is the search and Filters', async () => {
    await renderReplay()
    expect(screen.queryByRole('button', { name: /Needs attention/ })).toBeNull()
    expect(rowNames()).toEqual(['Robot_Late_Replay', 'Press_Replay'])
  })

  it('narrows its count with the other filters, as it narrows the list', async () => {
    await renderDevices()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Press' } })
    await waitFor(() => expect(screen.queryByText('Robot_Late')).toBeNull())
    expect(counted()).toBe(0)
    expect(shown(...ALL)).toEqual(['Press_01'])
  })
})
