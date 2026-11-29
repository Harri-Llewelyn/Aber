/**
 * Overview's Now badge has a row of its own under the axis's labels while the window reaches now,
 * as the Device tab's and the Audit Trail's do, so at a narrow width it covers no label; a window
 * that has ended has no row. In London's zone on Monday 2 November 2026 at 15:20.
 */
import React from 'react'
import { render, screen, waitFor, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { HistoryTab } from '../components/tabs/HistoryTab'
import { api } from '../api'

const MACHINE_TZ = process.env.TZ
process.env.TZ = 'Europe/London'
afterAll(() => {
  if (MACHINE_TZ === undefined) delete process.env.TZ
  else process.env.TZ = MACHINE_TZ
})

vi.mock('../hooks/usePolling', () => ({ usePolling: () => {} }))
// uPlot reads matchMedia as it loads, which jsdom lacks; Overview draws no chart.
vi.mock('uplot', () => ({ default: class {} }))
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), readCoverage: vi.fn() } }
})

const LATHE = '2b3e0c4a-0001-4000-8000-000000000001'
const devices = [
  { asset_id: LATHE, asset_name: 'Lathe 3', status: 'ONLINE', last_birth_metrics: ['Spindle/LOAD'], location_source: 'explicit', effective_cell_id: 'c1' },
]
const cells = [{ cell_id: 'c1', cell_name: 'Turning', name: 'Turning', area_id: 'a1' }]
const areas = [{ area_id: 'a1', area_name: 'Hall B', name: 'Hall B' }]
const coverage = ({ from, to, blockMinutes, assetIds }) => {
  const width = blockMinutes * 60000
  const first = Math.floor(Date.parse(from) / width) * width
  return Promise.resolve(assetIds.map(id => ({
    asset_id: id, first_block: new Date(first).toISOString(), block_width: `${String(Math.floor(blockMinutes / 60)).padStart(2, '0')}:${String(blockMinutes % 60).padStart(2, '0')}:00`,
    counts: Array.from({ length: Math.ceil((Date.parse(to) - first) / width) }, () => 6),
    computed_from: '-infinity', computed_to: 'infinity', complete: true,
  })))
}

let clientWidth
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 2, 15, 20))
  api.get.mockImplementation((p) => Promise.resolve(
    p.startsWith('/api/v1/devices') ? devices : p.startsWith('/api/v1/cells') ? cells : p.startsWith('/api/v1/areas') ? areas : []))
  api.readCoverage.mockImplementation(coverage)
  // A phone's track, the width at which the badge on the tick row used to cover a label.
  clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return this.classList?.contains('trail-axis-track') ? 192 : 0 },
  })
})
afterEach(() => {
  vi.useRealTimers()
  if (clientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidth)
  else delete HTMLElement.prototype.clientWidth
  window.history.replaceState(null, '', '/')
})

const visit = async (search) => {
  window.history.replaceState(null, '', `/history/overview${search}`)
  render(<HistoryTab showToast={vi.fn()} userRole="Administrator" />)
  await waitFor(() => expect(document.querySelectorAll('.trail-axis-track .trail-tick').length).toBeGreaterThan(0))
  // The axis measures its track as it mounts, and its ticks follow in the next render.
  await act(async () => {})
}

describe("Overview's Now badge", () => {
  it('stands in a row of its own under the labels while the window reaches now', async () => {
    await visit('?span=week&at=2026-11-02')
    const row = document.querySelector('.trail-axis-track > .axis-now-row')
    expect(row).toBeTruthy()
    expect(row).toHaveTextContent('Now 15:20')
    expect(row.querySelector('.trail-tick')).toBeNull()
    expect(screen.getAllByText(/^Now /)).toHaveLength(1)
    // The badge stands at now, and the hatch in its row starts there too.
    const at = row.querySelector('.trail-now').style.left
    expect(row.querySelector('.trail-shade-future').style.left).toBe(at)
    expect(parseFloat(at)).toBeCloseTo((15 + 20 / 60) / (7 * 24) * 100, 6)
    // The headings pin under the taller axis.
    expect(document.querySelector('.overview-swimlanes')).toHaveClass('trail-swimlanes-future')
  })

  it('has no row on a window that has ended, nor one that ends at now', async () => {
    for (const search of ['?span=day&at=2026-11-01', '?range=24h']) {
      await visit(search)
      expect(document.querySelector('.axis-now-row'), search).toBeNull()
      expect(screen.queryByText(/^Now /), search).toBeNull()
      expect(document.querySelector('.overview-swimlanes'), search).not.toHaveClass('trail-swimlanes-future')
      cleanup()
    }
  })
})
