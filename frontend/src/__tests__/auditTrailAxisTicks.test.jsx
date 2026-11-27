/**
 * The Audit Trail's time axis reads as History's: its ticks are timelineTicks()'s at the width of
 * its track, so a narrow page takes fewer and no two labels touch, and while the window reaches now
 * the Now badge has a row of its own under the labels, so it covers none of them. In London's zone
 * on Monday 2 November 2026 at 15:20. jsdom lays nothing out, so the track's width is stubbed.
 */
import React from 'react'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { AuditTrailTab } from '../components/tabs/AuditTrailTab'
import { TICK_CHAR_PX, TICK_GAP_PX } from '../utils/timelineAxis'
import { tooltipOf } from '../test/tooltips'
import { api } from '../api'

const MACHINE_TZ = process.env.TZ
process.env.TZ = 'Europe/London'
afterAll(() => {
  if (MACHINE_TZ === undefined) delete process.env.TZ
  else process.env.TZ = MACHINE_TZ
})

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { listUserAccounts: vi.fn(() => Promise.resolve([])), get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\r\n/g, '\n')
const ruleFor = (selector) => {
  const at = APP_CSS.indexOf(`\n${selector} {`)
  return at < 0 ? null : APP_CSS.slice(at, APP_CSS.indexOf('}', at))
}

const DEVICES = [{ asset_id: 'dev-1', asset_name: 'Press_01', last_birth_metrics: [] }]
const event = (event_id, d, h) => ({
  event_id, entity_type: 'devices', entity_id: 'dev-1', event_type: 'UPDATE',
  timestamp: new Date(2026, 10, d, h).toISOString(), changed_by: 'user-1', actor_source: 'user',
  old_data: { status: 'OFFLINE' }, new_data: { status: 'ONLINE' },
})

let trackPx = 0
let clientWidth
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 2, 15, 20))
  trackPx = 0
  api.get.mockImplementation((p) => {
    if (p.startsWith('/api/v1/audit-trail')) return Promise.resolve([event(2, 2, 12), event(1, 1, 9)])
    if (p.startsWith('/api/v1/devices')) return Promise.resolve(DEVICES)
    return Promise.resolve([])
  })
  clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return this.classList?.contains('trail-track') ? trackPx : 0 },
  })
})
afterEach(() => {
  vi.useRealTimers()
  if (clientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidth)
  else delete HTMLElement.prototype.clientWidth
  window.history.replaceState(null, '', '/')
})

const show = async (search, px) => {
  trackPx = px
  window.history.replaceState(null, '', `/audit-trail${search}`)
  render(<AuditTrailTab />)
  await waitFor(() => expect(screen.getByText('Press_01')).toBeInTheDocument())
}

const ticks = () => [...document.querySelectorAll('.trail-axis-track .trail-tick')]
/** The fraction out of `calc(14px + (100% - 28px) * f)`, however jsdom reorders it. */
const fractionOf = (left) => Number(/([\d.e-]+)\s*\*|\*\s*([\d.e-]+)/.exec(left)?.slice(1).find(Boolean) ?? NaN)
/** Each label and its edges along a track `px` wide: 14px in from either end, as the markers are, and stood on its tick by its transform. */
const drawn = (px) => ticks().map((t) => {
  const x = 14 + fractionOf(t.style.left) * (px - 28)
  const w = t.textContent.length * TICK_CHAR_PX
  const box = t.style.transform === 'none' ? [x, x + w] : t.style.transform === 'translateX(-100%)' ? [x - w, x] : [x - w / 2, x + w / 2]
  return { label: t.textContent, box }
})

describe('the axis takes as many ticks as its track has room for', () => {
  // A 600px window with the rail open leaves a track of about 192px; a 1920px one about 1572px.
  it.each([['a day', '?span=day&at=2026-11-02'], ['a week', '?span=week&at=2026-11-02'], ['Last 7 days', '?range=7d'], ['a month', '?span=month&at=2026-11-02']])(
    'keeps the labels of %s apart and inside the track, narrow and wide',
    async (name, search) => {
      const counts = []
      for (const px of [192, 1572]) {
        await show(search, px)
        const labels = await waitFor(() => {
          const now = drawn(px)
          expect(now.length, `${name} at ${px}px`).toBeGreaterThan(0)
          return now
        })
        labels.forEach(({ label, box: [left, right] }, i) => {
          expect(left, `${label} of ${name} at ${px}px`).toBeGreaterThanOrEqual(-0.5)
          expect(right, `${label} of ${name} at ${px}px`).toBeLessThanOrEqual(px + 0.5)
          if (i > 0) expect(left - labels[i - 1].box[1], `${labels[i - 1].label} then ${label} of ${name} at ${px}px`).toBeGreaterThanOrEqual(TICK_GAP_PX - 0.5)
        })
        counts.push(labels.length)
        cleanup()
      }
      expect(counts[0], `${name}: the narrow track takes fewer ticks`).toBeLessThan(counts[1])
    },
  )

  it('ticks a week at its midnights on a wide track, and every other day on a narrow one', async () => {
    await show('?span=week&at=2026-11-02', 1172)
    await waitFor(() => expect(ticks().map(t => t.textContent)).toEqual(['Mon 2', 'Tue 3', 'Wed 4', 'Thu 5', 'Fri 6', 'Sat 7', 'Sun 8', 'Mon 9']))
    cleanup()
    await show('?span=week&at=2026-11-02', 328)
    await waitFor(() => expect(ticks().map(t => t.textContent)).toEqual(['Tue 3', 'Thu 5', 'Sat 7', 'Mon 9']))
  })

  it('holds the end labels inside the track, and says each tick\'s full time on hover', async () => {
    await show('?span=day&at=2026-11-02', 1172)
    await waitFor(() => expect(ticks().length).toBeGreaterThan(2))
    expect(ticks()[0].style.transform).toBe('none')
    expect(ticks().at(-1).style.transform).toBe('translateX(-100%)')
    expect(ticks()[1].style.transform).toBe('translateX(-50%)')
    expect(tooltipOf(ticks()[0])).toBe(new Date(2026, 10, 2).toLocaleString())
  })

  it('draws a gridline under each tick it takes', async () => {
    await show('?span=week&at=2026-11-02', 328)
    await waitFor(() => expect(ticks()).toHaveLength(4))
    expect([...document.querySelectorAll('.trail-gridlines .trail-gridline')].map(l => l.style.left)).toEqual(ticks().map(t => t.style.left))
  })
})

describe('the Now badge has a row of its own', () => {
  it('stands under the labels while the window reaches now, and the axis is taller by the row', async () => {
    await show('?span=day&at=2026-11-02', 192)
    const row = document.querySelector('.trail-axis-track > .axis-now-row')
    expect(row).toBeTruthy()
    expect(row).toHaveTextContent('Now 15:20')
    // The labels are not in it, so the badge covers none of them.
    expect(row.querySelector('.trail-tick')).toBeNull()
    expect(document.querySelectorAll('.trail-axis-track .trail-now')).toHaveLength(1)
    expect(row.querySelector('.trail-now').style.left).toMatch(/^calc\(14px/)
    expect(document.querySelector('.trail-swimlanes')).toHaveClass('trail-swimlanes-future')
  })

  it('has no row once the window ends before now', async () => {
    await show('?span=day&at=2026-11-01', 192)
    await waitFor(() => expect(ticks().length).toBeGreaterThan(1))
    expect(document.querySelector('.axis-now-row')).toBeNull()
    expect(screen.queryByText(/^Now /)).toBeNull()
    expect(document.querySelector('.trail-swimlanes')).not.toHaveClass('trail-swimlanes-future')
  })

  it('makes the axis 44px tall while the row is there, and keeps the row at the track\'s foot', () => {
    expect(ruleFor('.trail-swimlanes.trail-swimlanes-future')).toMatch(/--trail-axis-height: 44px;/)
    expect(ruleFor('.trail-swimlanes')).toMatch(/--trail-axis-height: 24px;/)
    const foot = ruleFor('.trail-axis-track > .axis-now-row')
    expect(foot).toMatch(/position: absolute;/)
    expect(foot).toMatch(/bottom: 0;/)
    expect(ruleFor('.axis-now-row')).toMatch(/height: 20px;/)
  })
})
