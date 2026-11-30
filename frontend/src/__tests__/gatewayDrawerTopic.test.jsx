import React from 'react'
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { api } from '../api'
import { helpTipText } from '../test/tooltips'

/**
 * The gateway drawer's Sparkplug Topic Path names the group the gateway last published under, else
 * its own, as device_sparkplug_topics names a device's: ingestion accepts a node under any group, so
 * that is where its NDATA arrives. Where the two differ, the tip says so.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const gateway = (overrides = {}) => ({
  gateway_id: 'gw-1',
  gateway_name: 'Line_A_Gateway',
  sparkplug_id: 'gwy100000000000400080000',
  sparkplug_group: 'Aber',
  observed_sparkplug_group: null,
  cell_id: 'cell-1',
  location_scope: 'cell',
  status: 'ONLINE',
  deployment: 'remote',
  is_archived: false,
  last_heartbeat: new Date().toISOString(),
  device_count: 0,
  devices: [],
  ...overrides
})

const openDrawer = async (gw, url = '/gateways') => {
  window.history.replaceState(null, '', url)
  api.get.mockImplementation((path) => {
    if (path.startsWith('/api/v1/cells')) return Promise.resolve([{ cell_id: 'cell-1', cell_name: 'Assembly Line 1' }])
    if (path.startsWith('/api/v1/gateways')) return Promise.resolve([gw])
    return Promise.resolve([])
  })
  render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} />)
  await waitFor(() => expect(screen.getByText('Line_A_Gateway', { selector: 'td strong .overflow-text-inner' })).toBeInTheDocument())
  fireEvent.click(screen.getByText('Line_A_Gateway', { selector: 'td strong .overflow-text-inner' }))
  return waitFor(() => {
    const panel = document.querySelector('.context-panel[aria-hidden="false"]')
    expect(panel).toBeTruthy()
    return panel
  })
}
const topicCopy = (panel) => within(panel).getByRole('button', { name: /^Copy sparkplug topic path / })

beforeEach(() => vi.clearAllMocks())

describe('the gateway drawer\'s Sparkplug Topic Path', () => {
  it('names the group the gateway publishes under, and says the one it is registered under', async () => {
    const panel = await openDrawer(gateway({ observed_sparkplug_group: 'Wales' }))
    expect(topicCopy(panel)).toHaveAccessibleName('Copy sparkplug topic path spBv1.0/Wales/NDATA/gwy100000000000400080000')
    expect(helpTipText('What Sparkplug Topic Path means', panel))
      .toBe('The NDATA topic this edge node publishes on. It publishes under group Wales; it is registered under Aber.')
  })

  it.each([['publishes under it', 'Aber'], ['has not published', null]])('names its own group, and nothing more, when it %s', async (_when, observed) => {
    const panel = await openDrawer(gateway({ observed_sparkplug_group: observed }))
    expect(topicCopy(panel)).toHaveAccessibleName('Copy sparkplug topic path spBv1.0/Aber/NDATA/gwy100000000000400080000')
    expect(helpTipText('What Sparkplug Topic Path means', panel)).toBe('The NDATA topic this edge node publishes on.')
  })

  it('keeps the group an archived gateway last published under, as the devices\' topics do', async () => {
    const panel = await openDrawer(gateway({ is_archived: true, observed_sparkplug_group: 'Wales' }), '/gateways?lifecycle=active,archived')
    expect(topicCopy(panel)).toHaveAccessibleName('Copy sparkplug topic path spBv1.0/Wales/NDATA/gwy100000000000400080000')
  })
})
