/**
 * The Cells page's toggles count what pressing them shows: Needs attention and Empty are facets of
 * the list's own filtering, so each number is over what the search and the other filters let through,
 * as Devices' Needs attention is (replayLaneAttention.test.jsx).
 */
import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CellsTab } from '../components/tabs/CellsTab'
import { api } from '../api'
import { pick } from '../test/listFilters'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const gateway = (id, cellId, status) => ({
  gateway_id: id, gateway_name: `GW_${id}`, cell_id: cellId, location_scope: 'cell', status,
  is_archived: false, last_heartbeat: new Date().toISOString(),
})

const cell = (id, name, gateways = [], extra = {}) => ({
  cell_id: id, cell_name: name, icon: 'Factory', is_archived: false, gateways, ...extra,
})

/** Two Bays and a Weld cell need attention; a third Weld cell is quiet; one cell in service and one archived are empty. */
const CELLS = [
  cell('cell-1', 'Bay 1', [gateway('gw-1', 'cell-1', 'OFFLINE')]),
  cell('cell-2', 'Bay 2', [gateway('gw-2', 'cell-2', 'ONLINE')]),
  cell('cell-3', 'Weld 3', [gateway('gw-3', 'cell-3', 'ONLINE')]),
  cell('cell-4', 'Weld 4', [gateway('gw-4', 'cell-4', 'OFFLINE')]),
  cell('cell-5', 'Spare 5'),
  cell('cell-6', 'Old Bay 6', [], { is_archived: true }),
]
const ALL = CELLS.map(c => c.cell_name)

/** Bay 2's gateway is online, but a device in it waits in quarantine. */
const DEVICES = [{
  asset_id: 'dev-q', asset_name: 'Held_Press', status: 'OFFLINE', is_quarantined: true, is_archived: false,
  active_gateway_id: 'gw-2', cell_id: null, location_scope: 'cell', effective_cell_id: 'cell-2', location_source: 'inherited',
}]

const table = () => document.querySelector('.page-main .card table')
const button = (name) => screen.getByRole('button', { name })
const ATTENTION = /^Needs attention/
const EMPTY = /^Empty/
const counted = (name) => Number(button(name).textContent.match(/\((\d+)\)/)[1])
const listed = () => ALL.filter(name => table() && within(table()).queryByText(name) !== null)

async function renderCells() {
  window.history.replaceState({}, '', '/cells')
  api.get.mockImplementation(async (path) => {
    if (path.startsWith('/api/v1/cells')) return CELLS
    if (path.startsWith('/api/v1/devices')) return DEVICES
    return []
  })
  render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
  await waitFor(() => expect(listed()).toContain('Bay 1'))
}

/** Types `text` into the search and waits until the list holds exactly `expected`. */
async function search(text, expected) {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } })
  await waitFor(() => expect(listed()).toEqual(expected))
}

/** Presses a toggle and waits until it is on and the list holds exactly `expected`. */
async function press(name, expected) {
  fireEvent.click(button(name))
  await waitFor(() => expect(button(name)).toHaveAttribute('aria-pressed', 'true'))
  await waitFor(() => expect(listed()).toEqual(expected))
}

beforeEach(() => { vi.clearAllMocks() })

describe('Needs attention on the Cells page counts what pressing it shows', () => {
  it('with nothing typed, counts the cells in service it shows', async () => {
    await renderCells()
    expect(counted(ATTENTION)).toBe(3)
    await press(ATTENTION, ['Bay 1', 'Bay 2', 'Weld 4'])
    expect(counted(ATTENTION)).toBe(3)
  })

  it('with a search typed, counts only the cells the search lets through, and pressing it shows them', async () => {
    await renderCells()
    await search('Bay', ['Bay 1', 'Bay 2'])
    expect(counted(ATTENTION)).toBe(2)
    await search('Weld', ['Weld 3', 'Weld 4'])
    expect(counted(ATTENTION)).toBe(1)
    await press(ATTENTION, ['Weld 4'])
    expect(counted(ATTENTION)).toBe(1)
  })

  it('with another filter on, counts among what that filter lets through', async () => {
    await renderCells()
    await press(EMPTY, ['Spare 5'])
    // An empty cell holds nothing that could need attention, so pressing it would show none.
    expect(counted(ATTENTION)).toBe(0)
  })
})

describe('Empty on the Cells page counts what pressing it shows', () => {
  it('counts an archived cell once the Lifecycle filter shows it, and pressing it lists that cell', async () => {
    await renderCells()
    expect(counted(EMPTY)).toBe(1)
    pick('Lifecycle', 'active', 'archived')
    await waitFor(() => expect(listed()).toContain('Old Bay 6'))
    expect(counted(EMPTY)).toBe(2)
    await press(EMPTY, ['Spare 5', 'Old Bay 6'])
    expect(counted(EMPTY)).toBe(2)
  })

  it('with a search typed, counts only the empty cells the search lets through', async () => {
    await renderCells()
    pick('Lifecycle', 'active', 'archived')
    await search('Bay', ['Bay 1', 'Bay 2', 'Old Bay 6'])
    expect(counted(EMPTY)).toBe(1)
    expect(counted(ATTENTION)).toBe(2)
    await press(EMPTY, ['Old Bay 6'])
    expect(counted(EMPTY)).toBe(1)
  })
})
