import { describe, expect, it } from 'vitest'
import {
  BACKTEST_DEFAULT_WINDOW, BACKTEST_WINDOWS, NEAR_MISS_KINDS, backtestExceptions, backtestLength, backtestSummary,
  backtestValue, backtestWindow, listedWords, nearMissSummary,
} from '../utils/automationBacktest'

/**
 * What Try Against History says of a backtest_automation() result: the windows offered, the summary,
 * what only some results have, the near misses counted apart, and the values and lengths in a table.
 */

const NOW = Date.parse('2026-12-03T12:00:00Z')
const result = (over = {}) => ({
  status: 'tried', series: 2, read: 2, count: 0, seconds: 0, short: 0, still_firing: 0, short_seconds: 120,
  occurrences: [], near_misses: { count: 0, held_short: 0, within_a_minute: 0, listed: [] }, devices: [], ...over,
})

describe('the windows', () => {
  it("offers the time control's last 24 hours, 7 days and 30 days, and opens on 7 days", () => {
    expect(BACKTEST_WINDOWS.map(w => w.label)).toEqual(['Last 24 hours', 'Last 7 days', 'Last 30 days'])
    expect(BACKTEST_DEFAULT_WINDOW).toBe('7d')
  })

  it('ends now and reaches back as far as its label says', () => {
    expect(backtestWindow('7d', NOW)).toEqual({ from: '2026-11-26T12:00:00.000Z', to: '2026-12-03T12:00:00.000Z' })
    expect(backtestWindow('24h', NOW).from).toBe('2026-12-02T12:00:00.000Z')
    expect(backtestWindow('nonsense', NOW)).toEqual(backtestWindow('7d', NOW))
  })
})

describe('the summary', () => {
  it('says it would not have fired', () => {
    expect(backtestSummary(result())).toBe('Would not have fired.')
  })

  it('says how often, on how many devices, and for how long in all', () => {
    expect(backtestSummary(result({ count: 1, seconds: 300, devices: [{ occurrences: 1 }] })))
      .toBe('Would have fired once, for 5 min in all.')
    expect(backtestSummary(result({ count: 1204, seconds: 15600, devices: [{ occurrences: 1200 }, { occurrences: 4 }, { occurrences: 0 }] })))
      .toBe('Would have fired 1,204 times on 2 devices, for 4 h 20 min in all.')
  })
})

describe('what only some results have', () => {
  it('says nothing for a result with none of them', () => {
    expect(backtestExceptions(result({ count: 3, seconds: 900 }))).toEqual([])
  })

  it('names the short occurrences, those still firing, and what had no reading', () => {
    expect(backtestExceptions(result({ count: 4, short: 3, still_firing: 1, read: 1 }))).toEqual([
      '3 occurrences lasted under 2 min: the sign of an alarm that fires and clears again.',
      '1 occurrence was still firing when the window ended.',
      'Of the 2 device and metric pairs it watches, 1 had a reading in the window.',
    ])
    expect(backtestExceptions(result({ read: 0 }))).toEqual(['Nothing it watches had a reading in the window.'])
  })
})

describe('the near misses', () => {
  it('are counted apart, by kind, and said only when there are some', () => {
    expect(nearMissSummary(result())).toBeNull()
    expect(nearMissSummary(result({ near_misses: { count: 7, held_short: 4, within_a_minute: 3, listed: [] } })))
      .toBe('7 near misses: 4 breaches ended before their hold, 3 crossings inside one minute.')
    expect(nearMissSummary(result({ near_misses: { count: 1, held_short: 1, within_a_minute: 0, listed: [] } })))
      .toBe('1 near miss: 1 breach ended before its hold.')
  })

  it('name each kind', () => {
    expect(NEAR_MISS_KINDS).toEqual({ held_short: 'Ended before its hold', within_a_minute: 'Inside one minute' })
  })
})

describe('a table', () => {
  it('shows a value to three decimals at most, with no unit, and a length in the alerts’ words', () => {
    expect(backtestValue(82.123456)).toBe('82.123')
    expect(backtestValue(1234)).toBe('1,234')
    expect(backtestValue(null)).toBeNull()
    expect(backtestLength(60)).toBe('1 min')
    expect(backtestLength(93600)).toBe('1 d 2 h')
  })

  it('says when a list was cut short', () => {
    expect(listedWords([{}, {}], 2)).toBeNull()
    expect(listedWords(new Array(500).fill({}), 1203)).toBe('The first 500 of 1,203 are listed.')
  })
})
