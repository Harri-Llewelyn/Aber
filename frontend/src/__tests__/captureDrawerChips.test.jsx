/**
 * A capture's drawer names what it recorded as chips that open it: each device this site holds opens
 * on the Devices page, by its UUID whatever id it was recorded as, and one the site no longer holds is
 * its recorded id, a name only. Each captured metric opens the Metrics page's catalog searched for its
 * name. Past the names the capture lists, the rest is a count, with why in view.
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

const CAPTURE = {
  id: 'cap-1', subject_kind: 'gateway', gateway_id: 'gw-1', device_id: null,
  subject_sparkplug_id: GATEWAY.sparkplug_id,
  storage_path: `${GATEWAY.sparkplug_id}/6f0e.json`, size_bytes: 2386, message_count: 6,
  note: null, source: 'recorded', recorded_at: '2026-08-27T14:30:00.000Z',
  manifest: {
    birth_captured: true,
    // The spindle by its Sparkplug id, the press by its UUID in capitals, and a device from elsewhere.
    device_ids: [SPINDLE.sparkplug_id, PRESS.id.toUpperCase(), 'dev990000000000400080000'],
    // Plumbing first, which the drawer leaves out, then the machine's own.
    metric_names: ['bdSeq', 'Spindle/Speed', 'Spindle/Load'],
    metric_name_count: 3,
  }
}

async function openPanel(capture = CAPTURE) {
  api.listCaptures.mockResolvedValue([capture])
  render(<CaptureTab showToast={vi.fn()} userRole="Administrator" />)
  fireEvent.click((await screen.findByText('Line 1 Gateway')).closest('tr'))
  return screen.getByRole('complementary', { hidden: true })
}

/** The list under a section label of the drawer: the label's section. */
const section = (panel, label) => within(panel).getByText(label).closest('.context-panel-section-label').parentElement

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

describe('Captured Metrics', () => {
  it('opens each metric on the Metrics page, its catalog searched for the name', async () => {
    const metrics = section(await openPanel(), 'Captured Metrics')
    const links = within(metrics).getAllByRole('link')
    expect(links.map(a => a.getAttribute('href'))).toEqual(['/metrics?search=Spindle%2FSpeed', '/metrics?search=Spindle%2FLoad'])
    expect(links[0]).toHaveAccessibleDescription("Find Spindle/Speed in the Metrics page's catalog")
    expect(within(metrics).queryByText('bdSeq')).toBeNull()
  })

  it('counts the names past those listed, as text, and says why in view', async () => {
    const metrics = section(await openPanel({ ...CAPTURE, manifest: { ...CAPTURE.manifest, metric_name_count: 120 } }), 'Captured Metrics')
    const more = within(metrics).getByText('and 117 more')
    expect(more.closest('a')).toBeNull()
    expect(more).not.toHaveAttribute('title')
    expect(within(metrics).getByText('Only the first 2 names are listed. The capture holds all 119.')).toBeVisible()
    expect(within(within(metrics).getByText('Captured Metrics')).getByText('119')).toBeInTheDocument()
  })

  it('says nothing more when every name is listed', async () => {
    const metrics = section(await openPanel(), 'Captured Metrics')
    expect(within(metrics).queryByText(/more$/)).toBeNull()
    expect(within(metrics).queryByText(/names are listed/)).toBeNull()
  })
})
