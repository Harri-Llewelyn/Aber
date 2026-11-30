import React from 'react'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CaptureTab } from '../components/tabs/CaptureTab'
import { captureSubjectUrl, deviceUrl, gatewayUrl, personUrl } from '../routes'
import { formatDateTime } from '../utils/format'

/**
 * The Capture page names its records as chips that open them. The subject tables spend no column on
 * the Sparkplug ID, which the search still finds and the drawer shows after the UUID; the drawer opens
 * the subject on its own page. On the Captures and Playbacks tabs, Subject opens the subject on its tab
 * of this page with its drawer open, and Started by opens the person for an Administrator.
 */
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(), listCaptures: vi.fn(), activeCaptureJob: vi.fn(), recentCaptureJobs: vi.fn(),
      playbackTargets: vi.fn(), activePlaybackJob: vi.fn(), recentPlaybackJobs: vi.fn(),
      playbackWorkerStatus: vi.fn(), playbackStaleCredentials: vi.fn(), jobHistory: vi.fn(), displayNamesFor: vi.fn()
    }
  }
})

vi.mock('../hooks/useRealtimeTable', () => ({ useRealtimeTable: vi.fn() }))

import { api } from '../api'

const GATEWAY = { id: 'gw-1', name: 'Line 1 Gateway', sparkplug_id: 'gwy120000000000400080000', is_archived: false, is_simulated: false }
const ARCHIVED = { id: 'gw-9', name: 'Old Line Gateway', sparkplug_id: 'gwy990000000000400080000', is_archived: true, is_simulated: false }
const DEVICE = { id: 'dev-1', name: 'CNC Spindle', sparkplug_id: 'dev270000000000400080000', gateway_id: 'gw-1', is_archived: false }
const HARRI = '7d1b6a52-3c4e-4f10-9a2b-0c5d6e7f8a91'

const recording = (over = {}) => ({
  id: '00000000-0000-4000-8000-000000001000', status: 'COMPLETED', subject_kind: 'gateway', gateway_id: 'gw-1', device_id: null,
  gateways: { name: GATEWAY.name, sparkplug_id: GATEWAY.sparkplug_id }, devices: null,
  subject_sparkplug_id: GATEWAY.sparkplug_id, device_sparkplug_id: null, storage_path: `${GATEWAY.sparkplug_id}/a.json`,
  created_at: '2026-10-29T10:59:07+00:00', elapsed_seconds: 125, bytes: 1024, requested_by: HARRI, error: null, ...over
})
const playback = (over = {}) => ({
  id: '00000000-0000-4000-8000-00000000b000', status: 'COMPLETED', capture_storage_path: `${DEVICE.sparkplug_id}/b.json`,
  captures: { note: null, subject_sparkplug_id: DEVICE.sparkplug_id }, gateways: { name: 'Playback', sparkplug_id: 'gwy130000000000400080000' },
  created_at: '2026-10-29T10:58:07+00:00', elapsed_seconds: 40, messages_sent: 5, messages_total: 5, requested_by: HARRI, error: null, ...over
})
const page = (rows) => ({ rows, total: rows.length, more: false })

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation(path => Promise.resolve(path.includes('gateways') ? [GATEWAY, ARCHIVED] : path.includes('devices') ? [DEVICE] : []))
  api.listCaptures.mockResolvedValue([])
  api.activeCaptureJob.mockResolvedValue(null)
  api.recentCaptureJobs.mockResolvedValue([])
  api.activePlaybackJob.mockResolvedValue(null)
  api.recentPlaybackJobs.mockResolvedValue([])
  api.playbackTargets.mockResolvedValue([])
  api.playbackWorkerStatus.mockResolvedValue({ held_edge_nodes: [], reported_at: new Date().toISOString() })
  api.playbackStaleCredentials.mockResolvedValue([])
  api.jobHistory.mockResolvedValue(page([]))
  api.displayNamesFor.mockResolvedValue(new Map([[HARRI, 'Harri Williams']]))
})
afterEach(() => window.history.replaceState(null, '', '/'))

const at = (url) => window.history.replaceState(null, '', url)
const renderTab = (userRole = 'Administrator') => render(<main><CaptureTab showToast={vi.fn()} userRole={userRole} /></main>)
const table = () => document.querySelector('.card.card-fill > .table-wrap > table')
const bodyRows = () => (table() ? within(table()).getAllByRole('row').slice(1) : [])
const headers = () => within(table()).getAllByRole('columnheader').map(th => th.textContent.trim())
const panel = () => document.querySelector('.context-panel-open')
const panelFields = () => [...panel().querySelectorAll('.context-field-label')].map(dt => dt.textContent.trim())

describe('the subject tables', () => {
  it.each([
    ['/capture', 'Line 1 Gateway', ['Gateway', 'Type', 'Stored capture']],
    ['/capture/device', 'CNC Spindle', ['Device', 'Gateway', 'Type', 'Stored capture']],
  ])('%s spends no column on the Sparkplug ID, and the search still finds it', async (url, name, columns) => {
    at(url)
    renderTab()
    await screen.findByText(name)
    expect(headers()).toEqual(columns)
    expect(table().textContent).not.toMatch(/gwy12|dev27/)

    fireEvent.change(screen.getByLabelText('Search subjects'), { target: { value: url === '/capture' ? 'gwy12' : 'dev27' } })
    expect(bodyRows()).toHaveLength(1)
    expect(bodyRows()[0]).toHaveTextContent(name)
  })

  it('shows a subject with no capture as the muted dash every empty list cell is', async () => {
    at('/capture')
    renderTab()
    const row = (await screen.findByText('Line 1 Gateway')).closest('tr')
    const dash = within(row).getByText('—')
    expect(dash).toHaveClass('cell-meta')
    expect(dash).not.toHaveAttribute('style')
  })

  it.each([
    ['/capture', 'Line 1 Gateway', 'Gateway UUID', 'gw-1', 'View in Gateways', gatewayUrl('gw-1')],
    ['/capture/device', 'CNC Spindle', 'Device UUID', 'dev-1', 'View in Devices', deviceUrl('dev-1')],
  ])('%s: the drawer shows the UUID, then the Sparkplug ID, and opens the subject on its own page', async (url, name, uuid, id, action, href) => {
    at(url)
    renderTab()
    fireEvent.click((await screen.findByText(name)).closest('tr'))
    await waitFor(() => expect(panel()).toBeTruthy())
    expect(panelFields().slice(0, 2)).toEqual([uuid, 'Sparkplug ID'])
    expect(panel().querySelector('.context-field-value')).toHaveTextContent(id)
    expect(within(panel()).getByRole('link', { name: action })).toHaveAttribute('href', href)
  })
})

describe('the Captures and Playbacks tabs', () => {
  it('draws a recording\'s subject as a chip that opens it on its tab, drawer open, and one the page does not list as text', async () => {
    at('/capture/captures')
    api.jobHistory.mockResolvedValue(page([
      recording(),
      recording({ id: '00000000-0000-4000-8000-000000001001', subject_kind: 'device', gateway_id: 'gw-1', device_id: 'dev-1', gateways: null, devices: { name: DEVICE.name, sparkplug_id: DEVICE.sparkplug_id }, subject_sparkplug_id: DEVICE.sparkplug_id, device_sparkplug_id: DEVICE.sparkplug_id }),
      recording({ id: '00000000-0000-4000-8000-000000001002', gateway_id: 'gw-9', gateways: { name: ARCHIVED.name, sparkplug_id: ARCHIVED.sparkplug_id }, subject_sparkplug_id: ARCHIVED.sparkplug_id }),
    ]))
    renderTab()
    await waitFor(() => expect(within(bodyRows()[0]).queryByRole('link', { name: /Line 1 Gateway/ })).not.toBeNull())
    const [gateway, device, archived] = bodyRows()
    expect(within(gateway).getByRole('link', { name: /Line 1 Gateway/ })).toHaveAttribute('href', captureSubjectUrl('gateway', 'gw-1'))
    expect(within(device).getByRole('link', { name: /CNC Spindle/ })).toHaveAttribute('href', captureSubjectUrl('device', 'dev-1'))
    expect(within(archived).getByText('Old Line Gateway').closest('a')).toBeNull()

    // A plain click opens the subject's tab with its drawer, in place.
    fireEvent.click(within(device).getByRole('link', { name: /CNC Spindle/ }))
    await waitFor(() => expect(panel()).toBeTruthy())
    expect(window.location.pathname + window.location.search).toBe(captureSubjectUrl('device', 'dev-1'))
    expect(panelFields()[0]).toBe('Device UUID')
  })

  it('draws a playback\'s subject by the Sparkplug ID its capture recorded, and a deleted capture\'s unknown subject as that ID', async () => {
    at('/capture/playbacks')
    api.jobHistory.mockResolvedValue(page([
      playback(),
      playback({ id: '00000000-0000-4000-8000-00000000b001', captures: null, capture_storage_path: 'dev880000000000400080000/gone.json' }),
    ]))
    renderTab()
    await waitFor(() => expect(within(bodyRows()[0]).queryByRole('link', { name: /CNC Spindle/ })).not.toBeNull())
    const [known, gone] = bodyRows()
    expect(within(known).getByRole('link', { name: /CNC Spindle/ })).toHaveAttribute('href', captureSubjectUrl('device', 'dev-1'))
    // One line, cut to its cell and sliding on hover or focus, as a chip is.
    const id = within(gone).getByText('dev880000000000400080000')
    expect(id.closest('.overflow-text')).toBeTruthy()
    expect(id.closest('[tabindex="0"]')).toHaveClass('capture-history-subject-text', 'mono')
    expect(id.closest('.tag-list-shown')).toBeTruthy()
  })

  it.each([
    ['Administrator', true],
    ['Shopfloor_Manager', false],
    ['Auditor', false],
  ])('for %s, Started by opens the person: %s', async (role, linked) => {
    at('/capture/captures')
    api.jobHistory.mockResolvedValue(page([recording()]))
    await act(async () => { renderTab(role) })
    const who = await within(table()).findByText('Harri Williams')
    if (linked) expect(who.closest('a')).toHaveAttribute('href', personUrl(HARRI))
    else expect(who.closest('a')).toBeNull()
  })

  it("keeps Started's date and its time each whole, reading as one date and time", async () => {
    at('/capture/captures')
    api.jobHistory.mockResolvedValue(page([recording()]))
    renderTab()
    await waitFor(() => expect(bodyRows()).toHaveLength(1))
    const cell = bodyRows()[0].children[0]
    expect(cell.textContent).toBe(formatDateTime(recording().created_at))
    expect([...cell.querySelectorAll('.capture-history-when')].map(part => part.textContent))
      .toEqual([formatDateTime(recording().created_at).split(', ')[0] + ',', formatDateTime(recording().created_at).split(', ')[1]])
  })

  it('shows a job nobody is recorded as starting as the muted dash', async () => {
    at('/capture/captures')
    api.jobHistory.mockResolvedValue(page([recording({ requested_by: null })]))
    renderTab()
    await waitFor(() => expect(bodyRows()).toHaveLength(1))
    const dash = within(bodyRows()[0]).getByText('—')
    expect(dash).toHaveClass('cell-meta')
    expect(dash).not.toHaveClass('context-field-empty')
  })
})
