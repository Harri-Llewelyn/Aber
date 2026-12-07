import { TIME_PRESETS } from './timeWindow'
import { durationWords } from './history'
import { plural } from './format'

/*
 * What Try Against History says of a backtest_automation() result (0364): the windows it offers and
 * the result in words. Pure, so each sentence is unit-tested. docs/automations.md, "Trying a draft
 * against history", is the result's reference.
 */

/** The windows a draft is tried over, as the time control's rolling ranges name them. */
export const BACKTEST_WINDOWS = TIME_PRESETS.filter(r => ['24h', '7d', '30d'].includes(r.value))

/** The window the dialog opens on: the last 7 days. */
export const BACKTEST_DEFAULT_WINDOW = '7d'

/** A window's ends as the function takes them, `{ from, to }` in ISO, ending now. */
export function backtestWindow(value, now = Date.now()) {
  const range = BACKTEST_WINDOWS.find(r => r.value === value) ?? BACKTEST_WINDOWS.find(r => r.value === BACKTEST_DEFAULT_WINDOW)
  return { from: new Date(now - range.ms).toISOString(), to: new Date(now).toISOString() }
}

/** A length in seconds, in the words the alerts' lengths use: "4 min", "2 h 10 min". */
export const backtestLength = (seconds) => durationWords((Number(seconds) || 0) * 1000)

const count = (n) => Number(n) || 0

/**
 * The result's first sentence: how often it would have fired, on how many devices, for how long.
 * "Would have fired 12 times on 3 devices, for 4 h 20 min in all." or "Would not have fired."
 */
export function backtestSummary(result) {
  const n = count(result?.count)
  if (n === 0) return 'Would not have fired.'
  const times = n === 1 ? 'once' : `${n.toLocaleString('en-GB')} times`
  const devices = (result?.devices || []).filter(d => d.occurrences > 0).length
  const where = devices > 1 ? ` on ${plural(devices, 'device')}` : ''
  return `Would have fired ${times}${where}, for ${backtestLength(result.seconds)} in all.`
}

/**
 * What only some results have, a sentence each: the short occurrences, those still firing at the
 * end, and what had no reading. Empty for a result that has none of them.
 */
export function backtestExceptions(result) {
  const out = []
  const short = count(result?.short)
  if (short > 0) {
    out.push(`${plural(short, 'occurrence')} lasted under ${backtestLength(result.short_seconds)}: the sign of an alarm that fires and clears again.`)
  }
  const firing = count(result?.still_firing)
  if (firing > 0) out.push(`${plural(firing, 'occurrence')} ${firing === 1 ? 'was' : 'were'} still firing when the window ended.`)
  const series = count(result?.series)
  const read = count(result?.read)
  if (read < series) {
    out.push(read === 0
      ? 'Nothing it watches had a reading in the window.'
      : `Of the ${series} device and metric pairs it watches, ${read} had a reading in the window.`)
  }
  return out
}

/**
 * The near misses in one sentence, counted apart from the occurrences, or null for none: "7 near
 * misses: 4 breaches ended before their hold, 3 crossings inside one minute."
 */
export function nearMissSummary(result) {
  const near = result?.near_misses
  if (count(near?.count) === 0) return null
  const parts = []
  if (count(near.held_short) > 0) {
    parts.push(`${plural(near.held_short, 'breach', 'breaches')} ended before ${near.held_short === 1 ? 'its' : 'their'} hold`)
  }
  if (count(near.within_a_minute) > 0) parts.push(`${plural(near.within_a_minute, 'crossing')} inside one minute`)
  return `${plural(near.count, 'near miss', 'near misses')}: ${parts.join(', ')}.`
}

/** A near miss's kind, in a table cell. */
export const NEAR_MISS_KINDS = {
  held_short: 'Ended before its hold',
  within_a_minute: 'Inside one minute',
}

/** A value as the result lists it: up to three decimals, no unit, as an alert's values carry none. */
export function backtestValue(value) {
  return Number.isFinite(value) ? value.toLocaleString('en-GB', { maximumFractionDigits: 3 }) : null
}

/** "The first 500 of 1,203 are listed." for a list the result cut short, or null. */
export function listedWords(listed, total) {
  const shown = listed?.length ?? 0
  return count(total) > shown ? `The first ${shown.toLocaleString('en-GB')} of ${count(total).toLocaleString('en-GB')} are listed.` : null
}
