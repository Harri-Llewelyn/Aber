import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api'
import { Modal } from '../common/Modal'
import { OverflowText } from '../common/OverflowText'
import { RouteLink } from '../common/RouteLink'
import { SegmentedControl } from '../common/SegmentedControl'
import { SortHeader } from '../common/SortHeader'
import { IconChartLine } from '../common/Icons'
import { useLocalSortableRows } from '../../hooks/useTableSort'
import { deviceUrl } from '../../routes'
import { NO_VALUE, formatDateTime } from '../../utils/format'
import { locateReasons, parseAutomationsYaml } from '../../utils/automationYaml'
import { placeBlueprintReasons, usesABlueprint } from '../../utils/automationBlueprints'
import {
  BACKTEST_DEFAULT_WINDOW, BACKTEST_WINDOWS, NEAR_MISS_KINDS, backtestExceptions, backtestLength, backtestSummary,
  backtestValue, backtestWindow, listedWords, nearMissSummary,
} from '../../utils/automationBacktest'

const WINDOW_OPTIONS = BACKTEST_WINDOWS.map(r => ({ id: r.value, label: r.label }))

/** Each table opens in the order the database gives, the noisiest device or the oldest first, and sorts by any column. */
const DEVICE_SORT = {
  device: { type: 'text', value: d => d.name || d.device },
  occurrences: { type: 'number', value: d => d.occurrences },
  seconds: { type: 'number', value: d => (d.occurrences > 0 ? d.seconds : null) },
  short: { type: 'number', value: d => d.short },
  near: { type: 'number', value: d => d.near_misses },
}
const OCCURRENCE_SORT = {
  start: { type: 'time', value: o => o.start },
  device: { type: 'text', value: o => o.device_name || o.device },
  metric: { type: 'text', value: o => o.metric },
  seconds: { type: 'number', value: o => o.seconds },
  value: { type: 'number', value: o => o.value },
}
const NEAR_MISS_SORT = { ...OCCURRENCE_SORT, kind: { type: 'text', value: n => NEAR_MISS_KINDS[n.kind] ?? n.kind } }
const NO_ROWS = []

/** A device's name in a cell, cut to it, opening the device. */
function DeviceCell({ id, name }) {
  return (
    <td className="fit-name">
      <div className="cut-line">
        <RouteLink to={deviceUrl(id)} className="count-link" title="Open this device">
          <OverflowText>{name || id}</OverflowText>
        </RouteLink>
      </div>
    </td>
  )
}

/** A metric's name in a cell, cut to it. */
const MetricCell = ({ name }) => <td><div className="cut-line mono"><OverflowText>{name}</OverflowText></div></td>

/**
 * The backtest of a parsed document. One made from a blueprint is expanded first, as Save expands it
 * (expand_automation_blueprints(), 0376), and what is tried is the expanded document; a reason given for
 * it is placed back on the input or the blueprint it comes from. A use the expansion refuses (a blueprint
 * that is not there, an input left out or one its selector refuses) is refused as it is.
 */
async function backtestOf(document, from, to) {
  if (!usesABlueprint(document)) return api.backtestAutomation(document, from, to)
  const expanded = await api.expandAutomationBlueprints(document)
  const refused = expanded.uses.flatMap(u => u.reasons || [])
  if (refused.length) return { status: 'refused', reasons: refused }
  const result = await api.backtestAutomation(expanded.document, from, to)
  return result?.reasons ? { ...result, reasons: placeBlueprintReasons(result.reasons, expanded.uses) } : result
}

/**
 * Try Against History: the editor's text, saved or not, judged at every minute of a past window as
 * the evaluator would have judged it (backtest_automation(), 0364). Nothing is saved and nothing is
 * sent. It opens on the last 7 days and tries again when the window changes. An automation made from a
 * blueprint is tried as it expands (backtestOf()). The text is parsed here,
 * and a syntax error is shown with its line without asking the database. A refusal, what Save would
 * refuse too, is listed with its lines and handed to `onChecked`, so the editor marks them as Save's
 * do. What only a backtest cannot try (a condition, a window too long for its devices) is listed
 * with its lines and marks nothing: the automation is not at fault.
 *
 * The result says how often it would have fired and for how long, what only some results have (short
 * occurrences, one still firing, nothing read), the near misses counted apart, each device's counts
 * when it watches more than one, and each occurrence and near miss in a table.
 *
 * @param {string} text The editor's YAML.
 * @param {string} [subject] The automation's name, which the title shows after a dash.
 * @param {Function} [onChecked] Called with a refusal's `{ path, message }` list, and not for what a
 *   backtest cannot try.
 * @param {Function} onClose
 */
export function TryAgainstHistoryModal({ text, subject = null, onChecked, onClose }) {
  const parsed = useMemo(() => parseAutomationsYaml(text), [text])
  const [windowId, setWindowId] = useState(BACKTEST_DEFAULT_WINDOW)
  // `trying` until the answer is in; then `tried` or `refused` with the result, or `failed` with why.
  const [state, setState] = useState({ phase: 'trying', result: null, error: null })
  // Read as an answer comes in, so a new caller's function is the one told.
  const checked = useRef(onChecked)
  checked.current = onChecked

  useEffect(() => {
    if (!parsed.document) return undefined
    let live = true
    const { from, to } = backtestWindow(windowId)
    setState({ phase: 'trying', result: null, error: null })
    backtestOf(parsed.document, from, to).then(
      result => {
        if (!live) return
        const phase = result?.status === 'refused' || result?.status === 'cannot_try' ? result.status : 'tried'
        setState({ phase, result, error: null })
        if (phase === 'refused') checked.current?.(result.reasons || [])
      },
      e => { if (live) setState({ phase: 'failed', result: null, error: e.message || 'The draft could not be tried.' }) }
    )
    return () => { live = false }
  }, [parsed, windowId])

  const unread = !parsed.document
  const { phase, result, error } = state

  return (
    <Modal
      title="Try Against History"
      subject={subject}
      icon={<IconChartLine size={18} />}
      size="window"
      lead="Judges what the editor holds at every minute of the window, as the evaluator would have. Nothing is saved, and nothing is sent."
      error={phase === 'failed' ? error : null}
      onClose={onClose}
      dismiss="Close"
    >
      <div className="backtest-window">
        <SegmentedControl label="Window" options={WINDOW_OPTIONS} value={windowId} onChange={setWindowId} />
      </div>

      {unread && (
        <ul className="apply-reasons" aria-label="Problems in the YAML">
          {parsed.empty
            ? <li><span>The editor is empty. Write the automation to try.</span></li>
            : parsed.errors.map((e, i) => (
              <li key={i}>
                <span className="apply-line mono">Line {e.line}</span>
                <span>{e.message}</span>
              </li>
            ))}
        </ul>
      )}
      {!unread && phase === 'trying' && <p className="apply-note" role="status">Trying it against history…</p>}
      {(phase === 'refused' || phase === 'cannot_try') && (
        <>
          <p className="apply-summary" role="status">
            {phase === 'refused'
              ? 'It cannot be tried yet. Fix the lines named below first.'
              : `A backtest cannot try it, for the ${result.reasons?.length > 1 ? 'reasons' : 'reason'} below. Nothing is wrong with the automation, and Save is not affected.`}
          </p>
          <ul className="apply-reasons" aria-label="Why it cannot be tried">
            {locateReasons(parsed, result.reasons).map((r, i) => (
              <li key={i}>
                <span className="apply-line mono">Line {r.line}</span>
                <span>{r.message}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {phase === 'tried' && <BacktestResult result={result} />}
    </Modal>
  )
}

/** A tried draft's result: the sentences, then each device, each occurrence and each near miss. */
function BacktestResult({ result }) {
  const near = result.near_misses || { count: 0, listed: [] }
  const nearWords = nearMissSummary(result)
  const [devices, deviceSort] = useLocalSortableRows(result.devices || NO_ROWS, DEVICE_SORT)
  const [occurrences, occurrenceSort] = useLocalSortableRows(result.occurrences || NO_ROWS, OCCURRENCE_SORT)
  const [nearMisses, nearSort] = useLocalSortableRows(near.listed || NO_ROWS, NEAR_MISS_SORT)
  return (
    <div className="backtest-result">
      <p className="apply-summary" role="status">{backtestSummary(result)}</p>
      {backtestExceptions(result).map(sentence => <p key={sentence} className="apply-note">{sentence}</p>)}
      {nearWords && <p className="apply-note">{nearWords}</p>}
      <p className="apply-note">
        Judged at each minute, from the minute&apos;s last reading, as the evaluator judges. A crossing that starts and ends
        inside one minute is a near miss here, and no alert at all.
      </p>

      {result.series > 1 && devices.length > 0 && (
        <section className="automation-section" aria-labelledby="backtest-devices">
          <h4 className="automation-section-title" id="backtest-devices">Each device</h4>
          <div className="table-wrap">
            <table className="table-fit">
              <caption className="sr-only">Each device it would have fired on or come near, the most occurrences first</caption>
              <thead>
                <tr>
                  <SortHeader sort={deviceSort} column="device" className="fit-name">Device</SortHeader>
                  <SortHeader sort={deviceSort} column="occurrences">Occurrences</SortHeader>
                  <SortHeader sort={deviceSort} column="seconds">Time firing</SortHeader>
                  <SortHeader sort={deviceSort} column="short" className="fit-700">Short</SortHeader>
                  <SortHeader sort={deviceSort} column="near">Near misses</SortHeader>
                </tr>
              </thead>
              <tbody>
                {devices.map(d => (
                  <tr key={d.device}>
                    <DeviceCell id={d.device} name={d.name} />
                    <td>{d.occurrences}</td>
                    <td className="cell-meta">{d.occurrences > 0 ? backtestLength(d.seconds) : NO_VALUE}</td>
                    <td className="fit-700">{d.short}</td>
                    <td>{d.near_misses}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {result.count > 0 && (
        <section className="automation-section" aria-labelledby="backtest-occurrences">
          <h4 className="automation-section-title" id="backtest-occurrences">Occurrences</h4>
          {listedWords(result.occurrences, result.count) && <p className="apply-note">{listedWords(result.occurrences, result.count)}</p>}
          <div className="table-wrap">
            <table className="table-fit">
              <caption className="sr-only">Each alert it would have raised, oldest first</caption>
              <thead>
                <tr>
                  <SortHeader sort={occurrenceSort} column="start">Started</SortHeader>
                  <SortHeader sort={occurrenceSort} column="device" className="fit-name">Device</SortHeader>
                  <SortHeader sort={occurrenceSort} column="metric">Metric</SortHeader>
                  <SortHeader sort={occurrenceSort} column="seconds">Lasted</SortHeader>
                  <SortHeader sort={occurrenceSort} column="value" className="fit-700">Value</SortHeader>
                </tr>
              </thead>
              <tbody>
                {occurrences.map(o => (
                  <tr key={`${o.device}-${o.metric}-${o.trigger}-${o.start}`}>
                    <td className="cell-meta">{formatDateTime(o.start)}</td>
                    <DeviceCell id={o.device} name={o.device_name} />
                    <MetricCell name={o.metric} />
                    <td className="cell-meta">{o.end ? backtestLength(o.seconds) : `${backtestLength(o.seconds)} so far`}</td>
                    <td className="fit-700">{backtestValue(o.value) ?? NO_VALUE}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {near.count > 0 && (
        <section className="automation-section" aria-labelledby="backtest-near">
          <h4 className="automation-section-title" id="backtest-near">Near misses</h4>
          {listedWords(near.listed, near.count) && <p className="apply-note">{listedWords(near.listed, near.count)}</p>}
          <div className="table-wrap">
            <table className="table-fit">
              <caption className="sr-only">Each near miss, oldest first</caption>
              <thead>
                <tr>
                  <SortHeader sort={nearSort} column="start">Started</SortHeader>
                  <SortHeader sort={nearSort} column="device" className="fit-name">Device</SortHeader>
                  <SortHeader sort={nearSort} column="metric">Metric</SortHeader>
                  <SortHeader sort={nearSort} column="kind">Kind</SortHeader>
                  <SortHeader sort={nearSort} column="seconds" className="fit-700">Lasted</SortHeader>
                  <SortHeader sort={nearSort} column="value" className="fit-700">Value</SortHeader>
                </tr>
              </thead>
              <tbody>
                {nearMisses.map(n => (
                  <tr key={`${n.device}-${n.metric}-${n.trigger}-${n.kind}-${n.start}`}>
                    <td className="cell-meta">{formatDateTime(n.start)}</td>
                    <DeviceCell id={n.device} name={n.device_name} />
                    <MetricCell name={n.metric} />
                    <td><div className="cut-line"><OverflowText>{NEAR_MISS_KINDS[n.kind] ?? n.kind}</OverflowText></div></td>
                    <td className="cell-meta fit-700">{backtestLength(n.seconds)}</td>
                    <td className="fit-700">{backtestValue(n.value) ?? NO_VALUE}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
