import React from 'react'
import { render, within, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { api } from '../api'
import { sparkplugTopicField, sparkplugTopicIndex } from '../utils/sparkplugId'
import { helpTipText } from '../test/tooltips'

/**
 * The Devices drawer's Sparkplug Topic Path is the topic device_sparkplug_topics (0346) names: the
 * group its gateway last published under, else the one it is registered under. The drawer reads it
 * rather than building it, so it agrees with the shell's Asset Interfaces Description.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() }, auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) } }
}))

const gateway = {
  gateway_id: 'gw-1',
  gateway_name: 'Line_A_Gateway',
  sparkplug_id: 'gwy_aaaabbbbccccdddd',
  // Registered under Aber, and publishing under Wales.
  sparkplug_group: 'Aber',
  observed_sparkplug_group: 'Wales',
  cell_id: 'cell-1',
  location_scope: 'cell',
  status: 'ONLINE',
  deployment: 'host',
  is_archived: false,
  devices: []
}

const device = {
  asset_id: 'dev-1',
  asset_name: 'Press_04',
  status: 'ONLINE',
  sparkplug_id: 'dev_1111222233334444',
  active_gateway_id: 'gw-1',
  cell_id: null,
  location_scope: 'gateway',
  effective_cell_id: 'cell-1',
  gateway_cell_id: 'cell-1',
  location_source: 'followed_cell'
}

const WALES = {
  device_id: 'dev-1',
  group_id: 'Wales',
  edge_node_id: 'gwy_aaaabbbbccccdddd',
  topic_device_id: 'dev_1111222233334444',
  ddata_topic: 'spBv1.0/Wales/DDATA/gwy_aaaabbbbccccdddd/dev_1111222233334444'
}

const routeGet = ({ topics = [WALES], devices = [device] } = {}) => (path) => {
  if (path.startsWith('/api/v1/sparkplug-topics')) return topics instanceof Error ? Promise.reject(topics) : Promise.resolve(topics)
  if (path.startsWith('/api/v1/cells')) return Promise.resolve([{ cell_id: 'cell-1', cell_name: 'Assembly', is_archived: false }])
  if (path.startsWith('/api/v1/gateways')) return Promise.resolve([gateway])
  if (path.startsWith('/api/v1/devices')) return Promise.resolve(devices)
  return Promise.resolve([])
}

const panel = () => document.querySelector('.context-panel')

const openDrawer = async (options) => {
  api.get.mockImplementation(routeGet(options))
  render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />)
  await waitFor(() => expect(within(document.querySelector('.page-main')).getByText('Press_04')).toBeInTheDocument())
  fireEvent.click(within(document.querySelector('.page-main')).getByText('Press_04'))
  await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
}

beforeEach(() => vi.clearAllMocks())

describe('the device drawer\'s Sparkplug Topic Path', () => {
  it('is the view\'s topic, under the group the gateway publishes under, and says which it is registered under', async () => {
    await openDrawer()
    expect(api.get.mock.calls.some(([path]) => path.startsWith('/api/v1/sparkplug-topics'))).toBe(true)
    // Not spBv1.0/Aber/...: nothing publishes there.
    expect(within(panel()).getByRole('button', { name: `Copy sparkplug topic path ${WALES.ddata_topic}` })).toBeInTheDocument()
    expect(within(panel()).queryByText(/spBv1\.0\/Aber\//)).toBeNull()
    expect(helpTipText('What Sparkplug Topic Path means', panel()))
      .toBe('The DDATA topic this device publishes on. Its gateway publishes under group Wales; it is registered under Aber.')
  })

  it('says it could not be read when the read fails, and offers nothing to copy', async () => {
    await openDrawer({ topics: new Error('network down') })
    expect(within(panel()).getByText('Could not be read just now.')).toBeInTheDocument()
    expect(within(panel()).queryByRole('button', { name: /Copy sparkplug topic path/i })).toBeNull()
  })
})

describe('sparkplugTopicField', () => {
  const index = sparkplugTopicIndex([WALES])

  it('names no second group where the gateway publishes under its own', () => {
    const own = { ...WALES, group_id: 'Aber', ddata_topic: 'spBv1.0/Aber/DDATA/gwy_aaaabbbbccccdddd/dev_1111222233334444' }
    expect(sparkplugTopicField({ index: sparkplugTopicIndex([own]), device, gateway })).toEqual({
      label: 'Sparkplug Topic Path', value: own.ddata_topic, mono: true, copyable: true,
      help: 'The DDATA topic this device publishes on.'
    })
  })

  it('puts wildcards for the group and edge node of a device with no gateway, around the id it publishes under', () => {
    const field = sparkplugTopicField({
      index: sparkplugTopicIndex([{ ...WALES, group_id: null, edge_node_id: null, topic_device_id: 'Vendor_Mill_07', ddata_topic: null }]),
      device: { ...device, active_gateway_id: null },
      gateway: null
    })
    expect(field.value).toBe('spBv1.0/+/DDATA/+/Vendor_Mill_07')
    expect(field.help).toMatch(/no serving gateway, so the group and edge node segments are wildcards/)
  })

  it('is unread, with nothing to copy, when the rows failed or do not list the device', () => {
    const unread = { label: 'Sparkplug Topic Path', value: 'Could not be read just now.' }
    expect(sparkplugTopicIndex(null)).toBeNull()
    expect(sparkplugTopicField({ index: null, device, gateway })).toEqual(unread)
    expect(sparkplugTopicField({ index, device: { ...device, asset_id: 'dev-2' }, gateway })).toEqual(unread)
  })
})
