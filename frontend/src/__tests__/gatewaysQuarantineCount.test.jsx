/**
 * The Gateways page's Has quarantined devices counts what pressing it shows: it is a facet of the
 * list's own filtering, so its number is over what the search and the other filters let through, as
 * Cells' Needs attention is (cellsAttentionCount.test.jsx).
 */
import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { api } from '../api'
import { pick } from '../test/listFilters'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const gateway = (n, name, overrides = {}) => ({
  gateway_id: `gw-${n}`, gateway_name: name, sparkplug_id: `gwy${n}`, sparkplug_group: 'Plant-A',
  cell_id: null, location_scope: 'cell', status: 'ONLINE', deployment: 'host', is_simulated: false, is_shadow: false,
  is_archived: false, access_url: null, last_heartbeat: new Date().toISOString(), devices: [], ...overrides,
})

/** Three Lines and a Weld gateway; one Line is offline, and an archived Line is off the default list. */
const GATEWAYS = [
  gateway(1, 'Line 1'),
  gateway(2, 'Line 2', { status: 'OFFLINE', last_heartbeat: null }),
  gateway(3, 'Line 3'),
  gateway(4, 'Weld 4'),
  gateway(5, 'Old Line 5', { is_archived: true }),
]
const ALL = GATEWAYS.map(g => g.gateway_name)

const held = (n, gatewayId) => ({
  asset_id: `dev-${n}`, asset_name: `Held_${n}`, status: 'OFFLINE', is_quarantined: true, is_archived: false,
  active_gateway_id: gatewayId,
})
/** Lines 1, 2 and 5 and Weld 4 report a device in quarantine; one more names a gateway the list does not hold. */
const DEVICES = [held(1, 'gw-1'), held(2, 'gw-2'), held(4, 'gw-4'), held(5, 'gw-5'), held(9, 'gw-gone')]

const table = () => document.querySelector('.page-main .card table')
const toggle = () => within(document.querySelector('.filter-bar')).getByRole('button', { name: /^Has quarantined devices/ })
const counted = () => Number(toggle().textContent.match(/\((\d+)\)/)[1])
const listed = () => ALL.filter(name => table() && within(table()).queryByText(name) !== null)

async function renderGateways() {
  window.history.replaceState({}, '', '/gateways')
  api.get.mockImplementation(async (path) => {
    if (path.startsWith('/api/v1/gateways')) return GATEWAYS
    if (path.startsWith('/api/v1/devices')) return DEVICES
    return []
  })
  render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} userRole="Operator" />)
  await waitFor(() => expect(listed()).toContain('Line 1'))
}

/** Types `text` into the search and waits until the list holds exactly `expected`. */
async function search(text, expected) {
  fireEvent.change(screen.getByLabelText(/Search gateways/), { target: { value: text } })
  await waitFor(() => expect(listed()).toEqual(expected))
}

/** Presses the toggle and waits until it is on and the list holds exactly `expected`. */
async function press(expected) {
  fireEvent.click(toggle())
  await waitFor(() => expect(toggle()).toHaveAttribute('aria-pressed', 'true'))
  await waitFor(() => expect(listed()).toEqual(expected))
}

beforeEach(() => { vi.clearAllMocks() })

describe('Has quarantined devices on the Gateways page counts what pressing it shows', () => {
  it('with nothing typed, counts the gateways it shows, and no gateway the list does not hold', async () => {
    await renderGateways()
    expect(counted()).toBe(3)
    await press(['Line 1', 'Line 2', 'Weld 4'])
    expect(counted()).toBe(3)
  })

  it('with a search typed and the Status filter set, counts only the gateways both let through', async () => {
    await renderGateways()
    await search('Line', ['Line 1', 'Line 2', 'Line 3'])
    expect(counted()).toBe(2)
    pick('Status', 'ONLINE')
    await waitFor(() => expect(listed()).toEqual(['Line 1', 'Line 3']))
    expect(counted()).toBe(1)
    await press(['Line 1'])
    expect(counted()).toBe(1)
  })

  it('counts an archived gateway once the Lifecycle filter shows it, and pressing it lists that gateway', async () => {
    await renderGateways()
    await search('Line', ['Line 1', 'Line 2', 'Line 3'])
    pick('Lifecycle', 'active', 'archived')
    await waitFor(() => expect(listed()).toContain('Old Line 5'))
    expect(counted()).toBe(3)
    await press(['Line 1', 'Line 2', 'Old Line 5'])
    expect(counted()).toBe(3)
  })
})
