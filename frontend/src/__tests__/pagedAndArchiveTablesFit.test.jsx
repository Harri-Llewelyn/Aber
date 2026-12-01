import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CaptureTab } from '../components/tabs/CaptureTab'
import { ColdStorageTab } from '../components/tabs/ColdStorageTab'
import { HistoryTab } from '../components/tabs/HistoryTab'
import { DateThenTime } from '../components/tabs/AuditTrailTab'

/**
 * What the Captures, Playbacks, Cold Storage and History tables need besides their fit steps
 * (tablesFitTheirCards.test.jsx): a Capture history row opens no drawer, so its Failure stays, cut to
 * its share and readable by hover or focus; a Cold Storage row opens its object's drawer, which has
 * every column the table may hide; and History's Metric picker cuts a metric's name to one line rather
 * than widen its card.
 */
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(), listCaptures: vi.fn(), activeCaptureJob: vi.fn(), recentCaptureJobs: vi.fn(), activePlaybackJob: vi.fn(),
      recentPlaybackJobs: vi.fn(), jobHistory: vi.fn(), displayNamesFor: vi.fn(), listColdStorage: vi.fn(),
      coldArchiveBacklog: vi.fn(), rawTelemetryWindow: vi.fn(), archiveCredentialIsSet: vi.fn(),
    },
  }
})
vi.mock('../hooks/useRealtimeTable', () => ({ useRealtimeTable: vi.fn() }))
// The History page's charts draw nothing here: the picker is a table.
vi.mock('uplot', () => {
  class FakePlot { setSize() {} destroy() {} }
  FakePlot.paths = { stepped: () => () => null }
  return { default: FakePlot }
})

import { api } from '../api'

const at = (url) => window.history.replaceState(null, '', url)
const address = () => window.location.pathname + window.location.search
const ERROR = 'the ingestion service restarted before the recording was stored, and its shutdown had no time left to upload it.'
const chunk = (name, over = {}) => ({
  chunk_name: name, range_start: '2026-04-02T00:00:00Z', range_end: '2026-04-09T00:00:00Z', row_count: 1234567, object_bytes: 4938000,
  object_key: `site=broughton-7f3a9c21/dataset=telemetry/v=1/year=2026/month=04/${name}.parquet`, state: 'archived',
  on_cold_storage: true, claimed_at: null, dropped_at: null, last_error: null, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockResolvedValue([])
  api.listCaptures.mockResolvedValue([])
  for (const read of [api.activeCaptureJob, api.activePlaybackJob, api.coldArchiveBacklog, api.rawTelemetryWindow]) read.mockResolvedValue(null)
  api.recentCaptureJobs.mockResolvedValue([])
  api.recentPlaybackJobs.mockResolvedValue([])
  api.displayNamesFor.mockResolvedValue(new Map())
  api.archiveCredentialIsSet.mockResolvedValue(false)
})
afterEach(() => at('/'))

describe('a Capture history row', () => {
  it('keeps Failure at every width, cut to its share, and its whole text slides on hover or focus', async () => {
    at('/capture/captures')
    api.jobHistory.mockResolvedValue({
      rows: [{ id: '00000000-0000-4000-8000-000000001000', status: 'FAILED', subject_kind: 'gateway', gateways: { name: 'Line 1' }, devices: null, subject_sparkplug_id: 'gwy1', created_at: '2026-10-29T10:59:07Z', elapsed_seconds: 5, bytes: 0, requested_by: null, error: ERROR }],
      total: 1, more: false,
    })
    render(<CaptureTab showToast={vi.fn()} userRole="Administrator" />)
    const text = await screen.findByText(ERROR)
    const cell = text.closest('td')
    expect(cell).toHaveClass('capture-history-failure')
    expect([...cell.classList].some(c => /^fit-\d+$/.test(c))).toBe(false)
    expect(text.closest('.overflow-text')).toBeTruthy()
    // Its host takes the focus, so a keyboard reaches the whole of it as a pointer does.
    expect(text.closest('[tabindex="0"]')).toHaveClass('capture-history-failure-text')
    const head = [...cell.closest('table').querySelectorAll('thead th')].find(th => th.textContent === 'Failure')
    expect(head).toHaveClass('capture-history-failure')
  })
})

describe('a Cold Storage row', () => {
  const show = async (rows) => {
    api.listColdStorage.mockResolvedValue(rows)
    render(<ColdStorageTab showToast={vi.fn()} userRole="Shopfloor_Manager" />)
    return screen.findByRole('table')
  }
  const panel = () => document.querySelector('.context-panel-open')
  const fields = () => [...panel().querySelectorAll('.context-field')]
    .map(f => [f.querySelector('dt').textContent.trim(), f.querySelector('dd').textContent.trim()])

  it('opens its object\'s drawer, with every column of the row, and keeps it in the address', async () => {
    at('/cold-storage')
    const table = await show([chunk('_hyper_1_38_chunk'), chunk('_hyper_1_39_chunk')])
    const row = within(table).getByText(/_hyper_1_39_/).closest('tr')
    expect(row).toHaveClass('row-selectable')
    fireEvent.click(row)
    await waitFor(() => expect(panel()).toBeTruthy())
    expect(address()).toBe('/cold-storage?chunk=_hyper_1_39_chunk')
    expect(panel().querySelector('.context-panel-title').textContent).toBe('_hyper_1_39_chunk')
    expect(fields().map(([label]) => label)).toEqual(['Range', 'Rows', 'Size', 'Object Key'])
    expect(fields()[1][1]).toBe('1,234,567')
    expect(fields()[3][1]).toContain('_hyper_1_39_chunk.parquet')
    expect(panel().querySelector('.context-panel-subtitle')).toHaveTextContent('On cold storage')
  })

  it('opens from Enter on the row, and from the address', async () => {
    at('/cold-storage?chunk=_hyper_1_38_chunk')
    const table = await show([chunk('_hyper_1_38_chunk'), chunk('_hyper_1_39_chunk')])
    await waitFor(() => expect(panel()).toBeTruthy())
    expect(panel().querySelector('.context-panel-title').textContent).toBe('_hyper_1_38_chunk')
    fireEvent.keyDown(within(table).getByText(/_hyper_1_39_/).closest('tr'), { key: 'Enter' })
    await waitFor(() => expect(panel().querySelector('.context-panel-title').textContent).toBe('_hyper_1_39_chunk'))
  })

  it('says a failed export first, above the fields', async () => {
    at('/cold-storage?chunk=_hyper_1_40_chunk')
    await show([chunk('_hyper_1_40_chunk', { state: 'failed', on_cold_storage: false, last_error: 'upload timed out' })])
    await waitFor(() => expect(panel()).toBeTruthy())
    expect(panel().querySelector('.context-panel-warnings')).toHaveTextContent('This export failed. upload timed out')
  })

  it('leaves the address when it names a chunk the catalogue does not list', async () => {
    at('/cold-storage?chunk=_hyper_9_9_chunk')
    await show([chunk('_hyper_1_38_chunk')])
    await waitFor(() => expect(address()).toBe('/cold-storage'))
    expect(panel()).toBeNull()
  })
})

describe('History\'s Metric picker', () => {
  it('cuts a metric\'s name to one line, reading and copying as written', async () => {
    const device = { asset_id: 'd1', asset_name: 'Lathe', sparkplug_id: 'dev1', status: 'ONLINE', submodel_schema_ids: ['s1'], cell_id: null, area_id: null }
    const schema = { schema_uuid: 's1', schema_name: 'Lathe_Schema', status: 'active', schema_definition: { properties: { 'Controller/PARTS_PER_HOUR': { type: 'number' } } } }
    api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/devices') ? [device] : path.startsWith('/api/v1/schemas') ? [schema] : []))
    at('/history/metric')
    render(<HistoryTab showToast={vi.fn()} userRole="Shopfloor_Manager" />)
    const link = await screen.findByRole('link', { name: 'Controller/PARTS_PER_HOUR' })
    expect(link.querySelector('.overflow-text')).toHaveTextContent('Controller/PARTS_PER_HOUR')
    expect(link.textContent).toBe('Controller/PARTS_PER_HOUR')
    // A metric with no unit shows the muted dash every empty list cell is.
    expect(link.closest('tr').children[1]).toHaveTextContent(/^—$/)
    expect(link.closest('tr').children[1]).toHaveClass('cell-meta')
  })
})

describe('the Audit Trail list in a narrow card', () => {
  it('keeps a time\'s date and its time each whole, reading as toLocaleString() writes it', () => {
    const ts = '2026-11-30T08:46:02Z'
    const { container } = render(<DateThenTime ts={ts} />)
    expect(container.textContent).toBe(new Date(ts).toLocaleString())
    const parts = [...container.querySelectorAll('.trail-list-when')].map(part => part.textContent)
    expect(parts).toHaveLength(2)
    expect(parts[0].startsWith(new Date(ts).toLocaleDateString())).toBe(true)
  })

  it('breaks no word inside itself: the time\'s parts do not wrap, and the cells wrap only between words', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
    expect(css).toContain('.trail-list .trail-list-when { white-space: nowrap; }')
    expect(css).toContain('.table-fit.trail-list td { overflow-wrap: normal; }')
  })
})
