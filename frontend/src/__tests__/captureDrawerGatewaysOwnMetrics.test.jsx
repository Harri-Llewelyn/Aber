/**
 * A capture's drawer lists the gateway's own metrics apart, whatever the edge node, from the
 * manifest's `node_metric_names`: a third-party edge node's own names too, each opening the gateway.
 * A capture stored before the manifest had the list falls back to the names Aber's appliance
 * publishes, so there a third-party node's own metrics are listed with its devices'.
 */
import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CaptureTab } from '../components/tabs/CaptureTab'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(),
      listCaptures: vi.fn(),
      activeCaptureJob: vi.fn(),
      recentCaptureJobs: vi.fn(),
      activePlaybackJob: vi.fn(),
      recentPlaybackJobs: vi.fn(),
      playbackTargets: vi.fn(),
      playbackWorkerStatus: vi.fn(),
      playbackStaleCredentials: vi.fn(),
    }
  }
})

vi.mock('../hooks/useRealtimeTable', () => ({ useRealtimeTable: vi.fn() }))

import { api } from '../api'

/** A third-party edge node, whose own metrics have names Aber's appliance does not use. */
const GATEWAY = {
  id: 'gw-3p', name: 'Vendor Edge', sparkplug_id: 'gwy140000000000400080000',
  is_archived: false, is_simulated: false
}
const STORED_BEFORE = {
  id: 'cap-3p', subject_kind: 'gateway', gateway_id: GATEWAY.id, device_id: null,
  subject_sparkplug_id: GATEWAY.sparkplug_id,
  storage_path: `${GATEWAY.sparkplug_id}/0a1b.json`, size_bytes: 2048, message_count: 6,
  note: null, source: 'recorded', recorded_at: '2026-12-01T10:00:00.000Z',
  manifest: {
    birth_captured: true,
    edge_node_ids: [GATEWAY.sparkplug_id],
    device_ids: [],
    metric_names: ['bdSeq', 'Cpu_Temp', 'Queue_Depth', 'Uptime_s', 'Spindle/Speed'],
    metric_name_count: 5,
  }
}
const withManifest = (manifest) => ({ ...STORED_BEFORE, manifest: { ...STORED_BEFORE.manifest, ...manifest } })
const RECORDED_NOW = withManifest({ node_metric_names: ['Cpu_Temp', 'Queue_Depth'], node_metric_name_count: 2 })

async function openPanel(capture) {
  api.listCaptures.mockResolvedValue([capture])
  render(<CaptureTab showToast={vi.fn()} userRole="Administrator" />)
  fireEvent.click((await screen.findByText('Vendor Edge')).closest('tr'))
  return screen.getByRole('complementary', { hidden: true })
}

const section = (panel, label) => within(panel).getByText(label).closest('.context-panel-section-label').parentElement
const counted = (panel, label) => within(panel).getByText(label).querySelector('.section-count').textContent
const chips = (list) => [...list.querySelectorAll('.context-device-list > *')].map(chip => chip.textContent)

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/capture')
  api.get.mockImplementation(path => Promise.resolve(path.includes('gateways') ? [GATEWAY] : []))
  api.activeCaptureJob.mockResolvedValue(null)
  api.recentCaptureJobs.mockResolvedValue([])
  api.activePlaybackJob.mockResolvedValue(null)
  api.recentPlaybackJobs.mockResolvedValue([])
  api.playbackTargets.mockResolvedValue([])
  api.playbackWorkerStatus.mockResolvedValue(null)
  api.playbackStaleCredentials.mockResolvedValue([])
})

describe('a capture whose manifest names the gateway’s own metrics', () => {
  it("lists a third-party edge node's own metrics apart, each opening the gateway", async () => {
    const panel = await openPanel(RECORDED_NOW)
    const own = section(panel, 'Gateway Metrics')
    const links = within(own).getAllByRole('link')
    expect(links.map(a => a.textContent)).toEqual(['Cpu_Temp', 'Queue_Depth'])
    for (const link of links) expect(link).toHaveAttribute('href', `/gateways?search=${GATEWAY.id}`)
    expect(counted(panel, 'Gateway Metrics')).toBe('2')
  })

  it('lists every other name as a device metric, the appliance’s names included when the node did not publish them', async () => {
    const panel = await openPanel(RECORDED_NOW)
    expect(chips(section(panel, 'Captured Metrics'))).toEqual(['Uptime_s', 'Spindle/Speed'])
    expect(counted(panel, 'Captured Metrics')).toBe('2')
    expect(within(panel).queryByText(/more\.$/)).toBeNull()
  })

  it('has no Gateway Metrics section when the node published none of its own', async () => {
    const panel = await openPanel(withManifest({ node_metric_names: [], node_metric_name_count: 0 }))
    expect(within(panel).queryByText('Gateway Metrics')).toBeNull()
    expect(chips(section(panel, 'Captured Metrics'))).toEqual(['Cpu_Temp', 'Queue_Depth', 'Uptime_s', 'Spindle/Speed'])
  })

  it('counts what is past both caps once, as names in neither list', async () => {
    const panel = await openPanel(withManifest({ node_metric_names: ['Cpu_Temp', 'Queue_Depth', 'Node_Load'], metric_name_count: 70 }))
    // 69 machine names; shown: Cpu_Temp, Queue_Depth, Uptime_s, Spindle/Speed, and Node_Load from the node's list.
    expect(within(panel).getByText('and 64 more.').closest('.capture-list-note'))
      .toHaveTextContent("The capture holds 69 metric names, the gateway's and its devices' together, and these lists show the first 5.")
  })
})

describe('a capture stored before the manifest named them', () => {
  it("falls back to the appliance's names, so a third-party node's own read as its devices'", async () => {
    const panel = await openPanel(STORED_BEFORE)
    expect(chips(section(panel, 'Gateway Metrics'))).toEqual(['Uptime_s'])
    expect(chips(section(panel, 'Captured Metrics'))).toEqual(['Cpu_Temp', 'Queue_Depth', 'Spindle/Speed'])
  })

  it('reads a list that is not an array as no list', async () => {
    const panel = await openPanel(withManifest({ node_metric_names: 'Cpu_Temp' }))
    expect(chips(section(panel, 'Gateway Metrics'))).toEqual(['Uptime_s'])
  })
})
