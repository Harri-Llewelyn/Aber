import React from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BackupsTab } from '../components/tabs/BackupsTab'
import { CaptureTab } from '../components/tabs/CaptureTab'
import { HISTORY_PAGE } from '../components/tabs/CaptureHistory'
import { formatDateTime } from '../utils/format'

/**
 * A table loaded a page at a time sorts on the server: Backups, and the Capture page's Captures and
 * Playbacks. Each sortable header is the SortHeader every table has, the sort is in the address as
 * `?sort=`, and the three clicks are ascending, descending and the list's own order. The read asks
 * for the order and the rows are drawn as they arrive, never sorted again in the browser, since the
 * browser holds only the rows on screen. Show more asks for more from the top in the same order.
 */
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      listBackupRuns: vi.fn(),
      backupRun: vi.fn(),
      backupRunSummary: vi.fn(),
      activeBackupJob: vi.fn(),
      newestBackupIds: vi.fn(),
      backupOffsiteDestination: vi.fn(),
      historianBackupState: vi.fn(),
      platformBackupState: vi.fn(),
      get: vi.fn(),
      listCaptures: vi.fn(),
      activeCaptureJob: vi.fn(),
      recentCaptureJobs: vi.fn(),
      playbackTargets: vi.fn(),
      activePlaybackJob: vi.fn(),
      recentPlaybackJobs: vi.fn(),
      playbackWorkerStatus: vi.fn(),
      playbackStaleCredentials: vi.fn(),
      jobHistory: vi.fn(),
      displayNamesFor: vi.fn()
    }
  }
})

vi.mock('../hooks/usePolling', () => ({ usePolling: vi.fn() }))
vi.mock('../hooks/useRealtimeTable', () => ({ useRealtimeTable: vi.fn() }))

import { api, BACKUP_RUN_SORT, JOB_HISTORY_SORT } from '../api'

const at = (url) => window.history.replaceState(null, '', url)
const search = () => window.location.search
const FINISHED = ['COMPLETED', 'FAILED', 'CANCELLED']

/** The column header `name`'s sort button, or null when the header does not sort. */
const sortButton = (table, name) => within(within(table).getByRole('columnheader', { name }))
  .queryByRole('button')
const header = (table, name) => within(table).getByRole('columnheader', { name })

afterEach(() => at('/'))

// =============================================================================================
describe('the Backups list sorts on the server', () => {
  const run = (n, over = {}) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    status: 'COMPLETED', origin: 'scheduled', note: `run ${n}`, error: null,
    created_at: '2026-09-10T02:29:00.000Z', started_at: '2026-09-10T02:30:00.000Z',
    finished_at: new Date(Date.UTC(2026, 8, 20) - n * 86400000).toISOString(),
    backup: {
      id: `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`, job_id: `run-${n}`, stamp: '20260910T023000Z',
      size_bytes: (n * 7) % 11 * 1024 * 1024, components: [], pinned: false, released_at: null,
      taken_at: new Date(Date.UTC(2026, 8, 20) - n * 86400000).toISOString(), offsite_state: 'PENDING'
    },
    ...over
  })
  const RUNS = Array.from({ length: 45 }, (_, n) => run(n))

  /** The server's answer: the runs in the order it is asked for is no concern of the page. */
  const serve = (rows) => api.listBackupRuns.mockImplementation(async ({ limit }) => ({ runs: rows.slice(0, limit), total: rows.length }))
  const table = async () => (await screen.findAllByTestId(/^run-/))[0].closest('table')
  const shown = () => screen.getAllByTestId(/^run-/).map(row => row.dataset.testid.replace('run-', ''))

  beforeEach(() => {
    vi.clearAllMocks()
    serve(RUNS)
    api.backupRunSummary.mockResolvedValue({ firstRecordedAt: '2026-08-01T02:30:00.000Z' })
    api.activeBackupJob.mockResolvedValue(null)
    api.newestBackupIds.mockResolvedValue([])
    api.backupOffsiteDestination.mockResolvedValue(null)
    api.historianBackupState.mockResolvedValue(null)
    api.platformBackupState.mockResolvedValue(null)
    at('/backups')
  })

  it('sorts When, Status, Origin, Note, Size and Off site, and not Holds or Retention', async () => {
    render(<BackupsTab showToast={vi.fn()} />)
    const list = await table()
    for (const name of ['When', 'Status', 'Origin', 'Note', 'Size', 'Off site']) {
      expect(sortButton(list, name), name).not.toBeNull()
    }
    for (const name of ['Holds', 'Retention']) expect(sortButton(list, name), name).toBeNull()
    // The sortable headers are exactly the columns the server can order by.
    expect(Object.keys(BACKUP_RUN_SORT).sort()).toEqual(['note', 'offsite', 'origin', 'size', 'status', 'when'])
  })

  it('asks the server for the order of each of three clicks, and keeps it in the address', async () => {
    render(<BackupsTab showToast={vi.fn()} />)
    const list = await table()
    expect(api.listBackupRuns).toHaveBeenLastCalledWith({ statuses: FINISHED, limit: 30 })

    fireEvent.click(sortButton(list, 'Size'))
    await waitFor(() => expect(api.listBackupRuns).toHaveBeenLastCalledWith(
      { statuses: FINISHED, limit: 30, sort: { column: 'size', descending: false } }))
    expect(search()).toBe('?sort=size')
    expect(header(list, 'Size')).toHaveAttribute('aria-sort', 'ascending')

    fireEvent.click(sortButton(list, 'Size'))
    await waitFor(() => expect(api.listBackupRuns).toHaveBeenLastCalledWith(
      { statuses: FINISHED, limit: 30, sort: { column: 'size', descending: true } }))
    expect(search()).toBe('?sort=-size')
    expect(header(list, 'Size')).toHaveAttribute('aria-sort', 'descending')

    fireEvent.click(sortButton(list, 'Size'))
    await waitFor(() => expect(api.listBackupRuns).toHaveBeenLastCalledWith({ statuses: FINISHED, limit: 30 }))
    expect(search()).toBe('')
    expect(header(list, 'Size')).not.toHaveAttribute('aria-sort')
  })

  it('draws the runs in the order the server answered, without sorting them again', async () => {
    const answered = [run(4), run(1), run(9), run(2)]
    serve(answered)
    at('/backups?sort=-note')
    render(<BackupsTab showToast={vi.fn()} />)
    await table()
    expect(api.listBackupRuns).toHaveBeenLastCalledWith(
      { statuses: FINISHED, limit: 30, sort: { column: 'note', descending: true } })
    expect(shown()).toEqual(answered.map(r => r.id))
  })

  it('asks for 30 more in the same order on Show more, and keeps the rows it shows when the sort changes', async () => {
    render(<BackupsTab showToast={vi.fn()} />)
    const list = await table()
    fireEvent.click(sortButton(list, 'Status'))
    await waitFor(() => expect(api.listBackupRuns).toHaveBeenLastCalledWith(expect.objectContaining({ sort: { column: 'status', descending: false } })))

    fireEvent.click(screen.getByRole('button', { name: 'Show 15 More Runs' }))
    await waitFor(() => expect(shown()).toHaveLength(45))
    expect(api.listBackupRuns).toHaveBeenLastCalledWith(
      { statuses: FINISHED, limit: 60, sort: { column: 'status', descending: false } })

    fireEvent.click(sortButton(list, 'Status'))
    await waitFor(() => expect(api.listBackupRuns).toHaveBeenLastCalledWith(
      { statuses: FINISHED, limit: 60, sort: { column: 'status', descending: true } }))
    expect(shown()).toHaveLength(45)
  })

  it('reads a sort it does not offer as the list\'s own order, and tidies it away', async () => {
    at('/backups?sort=holds')
    render(<BackupsTab showToast={vi.fn()} />)
    await table()
    expect(api.listBackupRuns).toHaveBeenLastCalledWith({ statuses: FINISHED, limit: 30 })
    await waitFor(() => expect(search()).toBe(''))
  })
})

// =============================================================================================
describe('the Captures and Playbacks tabs sort on the server', () => {
  const GATEWAY = { id: 'gw-1', name: 'Line 1 Gateway', sparkplug_id: 'gwy120000000000400080000', is_archived: false, is_simulated: false }
  const DEVICE = { id: 'dev-1', name: 'CNC Spindle', sparkplug_id: 'dev270000000000400080000', gateway_id: 'gw-1', is_archived: false }
  const captureJob = (n, over = {}) => ({
    id: `00000000-0000-4000-8000-${String(1000 + n).padStart(12, '0')}`,
    status: 'COMPLETED', subject_kind: 'gateway', gateway_id: 'gw-1',
    gateways: { name: 'Line 1 Gateway', sparkplug_id: 'gwy120000000000400080000' }, devices: null,
    subject_sparkplug_id: 'gwy120000000000400080000', storage_path: 'gwy120000000000400080000/capture.json',
    note: null, created_at: `2026-10-29T10:${String(59 - (n % 60)).padStart(2, '0')}:07.123456+00:00`,
    elapsed_seconds: 10 * n, bytes: 0, requested_by: null, error: null,
    ...over
  })
  const JOBS = Array.from({ length: 25 }, (_, n) => captureJob(n))
  // Its subject is named from the subject tables, so the name says they have been read.
  const PLAYBACKS = [{
    id: '00000000-0000-4000-8000-00000000b000', status: 'COMPLETED', capture_storage_path: 'gwy120000000000400080000/capture.json',
    captures: { note: null, subject_sparkplug_id: 'gwy120000000000400080000' }, gateways: { name: 'Playback', sparkplug_id: 'gwy130000000000400080000' },
    created_at: '2026-10-29T10:59:07.123456+00:00', elapsed_seconds: 40, messages_sent: 5, messages_total: 5, requested_by: null, error: null
  }]
  const page = (jobs, limit) => ({ rows: jobs.slice(0, limit), total: jobs.length, more: jobs.length > limit })

  const table = () => document.querySelector('.card.card-fill > .table-wrap > table')
  const findTable = () => waitFor(() => {
    if (!table()) throw new Error('no table yet')
    return table()
  })
  const started = () => within(table()).getAllByRole('row').slice(1).map(row => row.cells[0].textContent)

  beforeEach(() => {
    vi.clearAllMocks()
    api.get.mockImplementation(path => Promise.resolve(path.includes('gateways') ? [GATEWAY] : [DEVICE]))
    api.listCaptures.mockResolvedValue([])
    api.activeCaptureJob.mockResolvedValue(null)
    api.recentCaptureJobs.mockResolvedValue([])
    api.activePlaybackJob.mockResolvedValue(null)
    api.recentPlaybackJobs.mockResolvedValue([])
    api.playbackTargets.mockResolvedValue([])
    api.playbackWorkerStatus.mockResolvedValue({ held_edge_nodes: [], reported_at: new Date().toISOString() })
    api.playbackStaleCredentials.mockResolvedValue([])
    api.displayNamesFor.mockResolvedValue(new Map())
    api.jobHistory.mockImplementation((kind, { limit }) => Promise.resolve(page(kind === 'capture' ? JOBS : PLAYBACKS, limit)))
  })

  const renderTab = () => render(<main><CaptureTab showToast={vi.fn()} userRole="Administrator" /></main>)

  it('sorts Started, Subject, Status and Length, and not Started by or Failure', async () => {
    at('/capture/captures')
    renderTab()
    const list = await findTable()
    for (const name of ['Started', 'Subject', 'Status', 'Length']) expect(sortButton(list, name), name).not.toBeNull()
    for (const name of ['Started by', 'Failure']) expect(sortButton(list, name), name).toBeNull()
    expect(Object.keys(JOB_HISTORY_SORT).sort()).toEqual(['length', 'started', 'status', 'subject'])
  })

  it.each([
    ['/capture/captures', 'capture'],
    ['/capture/playbacks', 'playback'],
  ])('%s reads the sort the address names, and the subject tables leave it there', async (url, kind) => {
    at(`${url}?sort=-length`)
    renderTab()
    await waitFor(() => expect(api.jobHistory).toHaveBeenCalledWith(kind, { limit: HISTORY_PAGE, sort: { column: 'length', descending: true } }))
    expect(api.jobHistory).not.toHaveBeenCalledWith(kind, { limit: HISTORY_PAGE })
    await screen.findAllByText('Line 1 Gateway')
    expect(search()).toBe('?sort=-length')
  })

  it('asks the server for each of three clicks, draws the jobs as they arrive, and Show more keeps the order', async () => {
    const reversed = [...JOBS].reverse()
    api.jobHistory.mockImplementation((kind, { limit, sort }) => Promise.resolve(page(sort ? reversed : JOBS, limit)))
    at('/capture/captures')
    renderTab()
    const list = await findTable()
    expect(started()[0]).toBe(formatDateTime(JOBS[0].created_at))

    fireEvent.click(sortButton(list, 'Subject'))
    await waitFor(() => expect(api.jobHistory).toHaveBeenLastCalledWith('capture', { limit: HISTORY_PAGE, sort: { column: 'subject', descending: false } }))
    await waitFor(() => expect(started()[0]).toBe(formatDateTime(reversed[0].created_at)))
    expect(search()).toBe('?sort=subject')

    fireEvent.click(screen.getByRole('button', { name: 'Show 5 More Recordings' }))
    await waitFor(() => expect(started()).toHaveLength(25))
    expect(api.jobHistory).toHaveBeenLastCalledWith('capture', { limit: 2 * HISTORY_PAGE, sort: { column: 'subject', descending: false } })
    expect(started()).toEqual(reversed.map(job => formatDateTime(job.created_at)))

    fireEvent.click(sortButton(list, 'Subject'))
    await waitFor(() => expect(api.jobHistory).toHaveBeenLastCalledWith('capture', { limit: 2 * HISTORY_PAGE, sort: { column: 'subject', descending: true } }))
    fireEvent.click(sortButton(list, 'Subject'))
    await waitFor(() => expect(api.jobHistory).toHaveBeenLastCalledWith('capture', { limit: 2 * HISTORY_PAGE }))
    expect(search()).toBe('')
  })

  it('says a search stopped short of the end searched the first jobs in the order chosen', async () => {
    const many = Array.from({ length: 1000 }, (_, n) => captureJob(n % 25, { id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, note: n === 3 ? 'zebra' : null }))
    api.jobHistory.mockResolvedValue({ rows: many, total: 1432, more: true })
    at('/capture/captures?sort=-length&search=zebra')
    renderTab()
    expect(await screen.findByText('Searched the first 1,000 of 1,432 finished recordings, in this order. The rest are not searched.')).toBeInTheDocument()
  })

  it('says it is searching more jobs, not older ones, while a sorted search reads on', async () => {
    api.jobHistory.mockImplementation((kind, { limit }) => (limit > HISTORY_PAGE
      ? new Promise(() => {})
      : Promise.resolve(page(JOBS, limit))))
    at('/capture/captures?sort=-length&search=zebra')
    renderTab()
    expect(await screen.findByText(/Loading more finished recordings/)).toBeInTheDocument()
    expect(screen.queryByText(/older/)).toBeNull()
  })
})
