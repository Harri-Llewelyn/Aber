import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { PERMISSION_UUIDS } from '../constants'
import { api } from '../api'

/**
 * A gateway keeps the site's Sparkplug group, so Edit Details has no field for it, for someone who may
 * edit a gateway or only propose: no Use <group> offer and no hint, even when the gateway publishes
 * under another group. A save sends no group, whatever the dialog opened with.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const UUID = 'bbbbbbbb-0000-4000-8000-000000000810'

const gateway = (overrides = {}) => ({
  gateway_id: UUID,
  gateway_name: 'Line_A_Gateway',
  cell_id: 'cell-1',
  location_scope: 'cell',
  status: 'ONLINE',
  deployment: 'remote',
  is_archived: false,
  sparkplug_group: 'Aber',
  last_heartbeat: new Date().toISOString(),
  devices: [],
  ...overrides
})

const open = async (row, hasPermission = () => true) => {
  api.get.mockImplementation((path) => {
    if (path.startsWith('/api/v1/cells')) return Promise.resolve([{ cell_id: 'cell-1', cell_name: 'Assembly Line 1' }])
    if (path.startsWith('/api/v1/gateways')) return Promise.resolve([row])
    return Promise.resolve([])
  })
  api.put.mockResolvedValue({})
  render(<GatewaysTab showToast={vi.fn()} hasPermission={hasPermission} onClearFilter={vi.fn()} />)
  await waitFor(() => expect(screen.getAllByText(row.gateway_name).length).toBeGreaterThan(0))
  fireEvent.click(within(document.querySelector('.page-main')).getByText(row.gateway_name))
  fireEvent.click(within(document.querySelector('.context-panel')).getByRole('button', { name: /Edit Details|Propose a Change/ }))
  return screen.getByRole('dialog')
}

const saysNoGroup = (dialog) => {
  expect(within(dialog).queryByText('Sparkplug Group')).toBeNull()
  expect(within(dialog).queryByRole('button', { name: /^Use / })).toBeNull()
  expect(dialog).not.toHaveTextContent(/Factory\+ Directory address/)
}

beforeEach(() => vi.clearAllMocks())

describe('a gateway keeps the site’s Sparkplug group', () => {
  it('has no group in Edit Details, even when it publishes under another', async () => {
    saysNoGroup(await open(gateway({ observed_sparkplug_group: 'Plant-B' })))
  })

  it('has no group for someone who may only propose', async () => {
    saysNoGroup(await open(gateway({ observed_sparkplug_group: 'Plant-B' }),
      (uuid) => uuid === PERMISSION_UUIDS.PROPOSAL_CREATE))
  })

  it('saves the rest of the form and sends no group', async () => {
    const dialog = await open(gateway({ observed_sparkplug_group: 'Plant-B' }))
    fireEvent.change(within(dialog).getByPlaceholderText('e.g. Sim_Gateway_Cell1_Machining'), { target: { value: 'Renamed' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Gateway' }))
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1))
    const [path, body] = api.put.mock.calls[0]
    expect(path).toBe(`/api/v1/gateways/${UUID}`)
    expect(body).toMatchObject({ gateway_name: 'Renamed' })
    expect(body).not.toHaveProperty('sparkplug_group')
  })
})
