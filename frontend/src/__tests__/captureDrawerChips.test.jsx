/**
 * A capture's drawer names what it recorded as chips that open it. Each device this site holds opens
 * on the Devices page, by its UUID whatever id it was recorded as; one the site no longer holds is its
 * recorded id, a name only. The gateway's own metrics, which the catalog never holds, are listed apart
 * and open the gateway the capture was recorded under; every other metric opens the Metrics page's
 * catalog searched for its name. Past the names the manifest lists, both kinds together, the rest is
 * a count, with why in view.
 */
import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CaptureTab } from '../components/tabs/CaptureTab'
import { GATEWAY_METRIC_NAMES, isGatewayMetric } from '../utils/gatewayMetrics'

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

const GATEWAY = {
  id: 'gw-1', name: 'Line 1 Gateway', sparkplug_id: 'gwy120000000000400080000',
  is_archived: false, is_simulated: false
}
const SPINDLE = {
  id: '3f1c2a90-0000-4000-8000-000000000001', name: 'CNC Spindle', sparkplug_id: 'dev270000000000400080000',
  gateway_id: 'gw-1', is_archived: false
}
/** Archived, so not a subject of the page, but still a device the site holds. */
const PRESS = {
  id: '3f1c2a90-0000-4000-8000-000000000002', name: 'Old Press', sparkplug_id: 'dev280000000000400080000',
  gateway_id: 'gw-1', is_archived: true
}

/** An appliance's capture: recorded under the gateway's edge node, with its own metrics among the devices'. */
const CAPTURE = {
  id: 'cap-1', subject_kind: 'gateway', gateway_id: 'gw-1', device_id: null,
  subject_sparkplug_id: GATEWAY.sparkplug_id,
  storage_path: `${GATEWAY.sparkplug_id}/6f0e.json`, size_bytes: 2386, message_count: 6,
  note: null, source: 'recorded', recorded_at: '2026-08-27T14:30:00.000Z',
  manifest: {
    birth_captured: true,
    edge_node_ids: [GATEWAY.sparkplug_id],
    // The spindle by its Sparkplug id, the press by its UUID in capitals, and a device from elsewhere.
    device_ids: [SPINDLE.sparkplug_id, PRESS.id.toUpperCase(), 'dev990000000000400080000'],
    // Plumbing first, which the drawer leaves out, then the gateway's own and the machine's.
    metric_names: ['bdSeq', 'Gateway_Status', 'Uptime_s', 'Spindle/Speed', 'Spindle/Load'],
    metric_name_count: 5,
  }
}
const withManifest = (manifest) => ({ ...CAPTURE, manifest: { ...CAPTURE.manifest, ...manifest } })

async function openPanel(capture = CAPTURE) {
  api.listCaptures.mockResolvedValue([capture])
  render(<CaptureTab showToast={vi.fn()} userRole="Administrator" />)
  fireEvent.click((await screen.findByText('Line 1 Gateway')).closest('tr'))
  return screen.getByRole('complementary', { hidden: true })
}

/** The list under a section label of the drawer: the label's section. */
const section = (panel, label) => within(panel).getByText(label).closest('.context-panel-section-label').parentElement
/** The number a section's label counts. */
const counted = (panel, label) => within(panel).getByText(label).querySelector('.section-count').textContent

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/capture')
  api.get.mockImplementation(path => Promise.resolve(path.includes('gateways') ? [GATEWAY] : path.includes('devices') ? [SPINDLE, PRESS] : []))
  api.activeCaptureJob.mockResolvedValue(null)
  api.recentCaptureJobs.mockResolvedValue([])
  api.activePlaybackJob.mockResolvedValue(null)
  api.recentPlaybackJobs.mockResolvedValue([])
  api.playbackTargets.mockResolvedValue([])
  api.playbackWorkerStatus.mockResolvedValue(null)
  api.playbackStaleCredentials.mockResolvedValue([])
})

describe('Devices In This Capture', () => {
  it('opens each device this site holds by its UUID, named, with the id it was recorded as', async () => {
    const devices = section(await openPanel(), 'Devices In This Capture')
    const spindle = within(devices).getByRole('link', { name: /CNC Spindle/ })
    expect(spindle).toHaveAttribute('href', `/devices?search=${SPINDLE.id}`)
    expect(spindle).toHaveAccessibleDescription(`Open CNC Spindle on the Devices page. Recorded as ${SPINDLE.sparkplug_id}.`)
  })

  it('opens an archived device with the Devices page showing the archived', async () => {
    const devices = section(await openPanel(), 'Devices In This Capture')
    expect(within(devices).getByRole('link', { name: /Old Press/ }))
      .toHaveAttribute('href', `/devices?search=${PRESS.id}&lifecycle=archived`)
  })

  it('shows a device the site does not hold as its recorded id, which opens nothing', async () => {
    const devices = section(await openPanel(), 'Devices In This Capture')
    const stranger = within(devices).getByText('dev990000000000400080000')
    expect(stranger.closest('a')).toBeNull()
    expect(within(devices).getAllByRole('link')).toHaveLength(2)
  })
})

describe('Gateway Metrics', () => {
  it("lists the appliance's own metrics apart, each opening the gateway the capture was recorded under", async () => {
    const panel = await openPanel()
    const own = section(panel, 'Gateway Metrics')
    const links = within(own).getAllByRole('link')
    expect(links.map(a => a.textContent)).toEqual(['Gateway_Status', 'Uptime_s'])
    for (const link of links) expect(link).toHaveAttribute('href', `/gateways?search=${GATEWAY.id}`)
    expect(links[1]).toHaveAccessibleDescription('Open Line 1 Gateway on the Gateways page, which reports Uptime_s about itself')
    expect(counted(panel, 'Gateway Metrics')).toBe('2')
  })

  it('keeps them out of the catalog search, which lists only the rest and counts those', async () => {
    const panel = await openPanel()
    const catalog = section(panel, 'Captured Metrics')
    expect(within(catalog).getAllByRole('link').map(a => a.getAttribute('href')))
      .toEqual(['/metrics?search=Spindle%2FSpeed', '/metrics?search=Spindle%2FLoad'])
    expect(within(catalog).queryByText('Uptime_s')).toBeNull()
    expect(counted(panel, 'Captured Metrics')).toBe('2')
  })

  it('shows them as names only when the site holds no gateway the capture was recorded under', async () => {
    const own = section(await openPanel(withManifest({ edge_node_ids: ['gwy990000000000400080000'] })), 'Gateway Metrics')
    expect(within(own).getByText('Gateway_Status').closest('a')).toBeNull()
    expect(within(own).queryAllByRole('link')).toEqual([])
  })

  it('opens an archived gateway with the Gateways page showing the archived', async () => {
    const archived = { ...GATEWAY, id: 'gw-old', name: 'Old Gateway', sparkplug_id: 'gwy130000000000400080000', is_archived: true }
    api.get.mockImplementation(path => Promise.resolve(path.includes('gateways') ? [GATEWAY, archived] : path.includes('devices') ? [SPINDLE, PRESS] : []))
    const own = section(await openPanel(withManifest({ edge_node_ids: [archived.sparkplug_id] })), 'Gateway Metrics')
    expect(within(own).getAllByRole('link')[0]).toHaveAttribute('href', '/gateways?search=gw-old&lifecycle=archived')
  })

  it('has no section of its own for a capture with none of them', async () => {
    const panel = await openPanel(withManifest({ metric_names: ['Spindle/Speed'], metric_name_count: 1 }))
    expect(within(panel).queryByText('Gateway Metrics')).toBeNull()
    expect(counted(panel, 'Captured Metrics')).toBe('1')
  })

  it("names the appliance's health figures and its two status names", () => {
    expect([...GATEWAY_METRIC_NAMES].sort()).toEqual(['Agent_Version', 'Cert_Expires_At', 'Disk_Free_Bytes', 'Flow_Hash',
      'Gateway_Status', 'Load_1m', 'Mem_Available_Bytes', 'Node_Status', 'Uptime_s'])
    expect(isGatewayMetric('Spindle/Speed')).toBe(false)
  })
})

describe('Captured Metrics', () => {
  it('opens each metric on the Metrics page, its catalog searched for the name', async () => {
    const metrics = section(await openPanel(), 'Captured Metrics')
    const links = within(metrics).getAllByRole('link')
    expect(links[0]).toHaveAccessibleDescription("Find Spindle/Speed in the Metrics page's catalog")
    expect(within(metrics).queryByText('bdSeq')).toBeNull()
  })

  it('counts the names past those listed, both kinds together, as text, and says why in view', async () => {
    const panel = await openPanel(withManifest({ metric_name_count: 120 }))
    const more = within(panel).getByText('and 115 more.')
    const note = more.closest('.capture-list-note')
    expect(more.closest('a')).toBeNull()
    expect(note).toHaveTextContent("and 115 more. The capture holds 119 metric names, the gateway's and its devices' together, and these lists show the first 4.")
    expect(note).not.toHaveAttribute('title')
    expect(note).toBeVisible()
  })

  it('says "this list" when only one list shows', async () => {
    const panel = await openPanel(withManifest({ metric_names: ['Spindle/Speed', 'Spindle/Load'], metric_name_count: 60 }))
    expect(within(panel).getByText(/and 58 more\./).closest('.capture-list-note')).toHaveTextContent('and this list shows the first 2.')
  })

  it('says nothing more when every name is listed', async () => {
    const panel = await openPanel()
    expect(within(panel).queryByText(/more\.$/)).toBeNull()
    expect(within(panel).queryByText(/metric names, the gateway/)).toBeNull()
  })
})
