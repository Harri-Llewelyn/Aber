import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../../api'
import { usePolling } from '../../hooks/usePolling'
import { useUrlState } from '../../hooks/useUrlState'
import { useTimeWindow } from '../../hooks/useTimeWindow'
import { Callout } from '../common/Callout'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { OverflowText } from '../common/OverflowText'
import { SearchInput } from '../common/SearchInput'
import { ClearFilters } from '../common/ClearFilters'
import { EmptyState } from '../common/EmptyState'
import { LoadingState } from '../common/LoadingState'
import { Tooltip } from '../common/Tooltip'
import { copyText } from '../../utils/copyText'
import { IconCheck, IconCopy, IconFileText } from '../common/Icons'
import { RefreshButton } from '../common/RefreshButton'
import { TimeWindowControl } from '../common/TimeWindowControl'
import {
  DEFAULT_LOG_WINDOW, LOG_FILTER_MAX, LOG_LEVELS, LOG_LIMIT, LOG_LINES_MAX, LOG_RANGES, LOG_REFRESH_EVERY, LOG_SPANS,
  defaultLogService, formatLogTime, logListKey, logWindowParams
} from '../../utils/serviceLogs'
import { plural } from '../../utils/format'
import { sameWindow } from '../../utils/timeWindow'

/** How long the filter waits after the last keystroke, so a word typed is one read, not one a letter. */
export const FILTER_SETTLE_MS = 600

const LEVEL_VALUES = LOG_LEVELS.map(l => l.value)

/** A level's badge colour, by the spellings the function's level filter matches; any other is neutral. */
const LEVEL_TONES = {
  error: 'badge-danger', err: 'badge-danger', critical: 'badge-danger', crit: 'badge-danger',
  fatal: 'badge-danger', panic: 'badge-danger', warning: 'badge-warning', warn: 'badge-warning',
}

/** A JSON line's level as a badge; a line with none says so in dim words, never a blank. */
function LevelCell({ level }) {
  if (!level) {
    return (
      <Tooltip text="This line names no level: only a line written as JSON can. It shows only under Any level.">
        <span className="system-unobserved">none</span>
      </Tooltip>
    )
  }
  return <span className={`badge badge-sm ${LEVEL_TONES[String(level).toLowerCase()] || 'badge-neutral'}`}>{level}</span>
}

/** Copies the line as it was written, and says it did with a tick, as a help page's code block does. */
function CopyLine({ line, time, showToast }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    if (await copyText(line)) {
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1600)
    } else {
      showToast?.('Could not copy the line. Select it and copy it by hand.', 'error')
    }
  }
  return (
    <Tooltip text={copied ? 'Copied' : 'Copy this line as the service wrote it'}>
      <button type="button" className="btn btn-ghost btn-sm" onClick={copy} aria-label={`Copy the line from ${time}`}>
        {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
      </button>
    </Tooltip>
  )
}

/** A JSON line's named fields (reason, device, edge_node), each its key and its value. */
function LogFields({ fields }) {
  return fields.map(([key, value]) => (
    <span key={key} className="log-field"><span className="log-field-key">{key}</span> {value}</span>
  ))
}

/** Whether two entries are one line: its time to the nanosecond and its text. */
const sameLine = (a, b) => a.ns === b.ns && a.line === b.line

/**
 * One log line, one line high: its message's first line, how many lines follow it, then the fields
 * the function names, cut and sliding; the row opens its drawer, which has the whole of it. Everything
 * is rendered as text: a line can carry a device's name, a request path or an attacker's string, and
 * React escapes each of them. A line that is not JSON is shown as written.
 */
function LogRow({ entry, showToast, selected, onSelect }) {
  const time = formatLogTime(entry.time)
  const fields = Object.entries(entry.fields || {})
  const [first, ...rest] = String(entry.message ?? entry.line).split('\n')
  return (
    <tr
      className={`row-selectable${selected ? ' row-selected' : ''}`}
      tabIndex={0}
      onClick={rowSelectHandler(onSelect)}
      onKeyDown={e => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault()
        onSelect()
      }}
    >
      <td className="cell-log-time mono">{time}</td>
      <td className="fit-520"><div className="badge-line"><LevelCell level={entry.level} /></div></td>
      <td>
        <div className="cut-line">
          <OverflowText className="log-line">
            <span className="log-message">{first}</span>
            {rest.length > 0 && <span className="log-more"> {plural(rest.length, 'more line')}</span>}
            <LogFields fields={fields} />
          </OverflowText>
        </div>
      </td>
      <td className="row-actions fit-520"><CopyLine line={entry.line} time={time} showToast={showToast} /></td>
    </tr>
  )
}

/**
 * One line's drawer: its whole message as written, line breaks kept, its fields, and Copy Line.
 * `entry` is null while it is closed.
 */
function LogLineDrawer({ entry, service, onClose, showToast }) {
  const copy = async () => {
    if (await copyText(entry.line)) showToast?.('Copied the line to clipboard', 'success')
    else showToast?.('Could not copy the line. Select it and copy it by hand.', 'error')
  }
  const fields = Object.entries(entry?.fields || {})
  return (
    <ContextPanel
      open={!!entry}
      onClose={onClose}
      subject="log line"
      onCopy={showToast}
      title={entry ? formatLogTime(entry.time) : ''}
      icon={<IconFileText size={16} />}
      subtitle={entry && <LevelCell level={entry.level} />}
      fields={entry ? [
        { label: 'Service', value: service },
        { label: 'Message', value: <pre className="log-message log-message-whole">{entry.message ?? entry.line}</pre>, full: true },
        fields.length > 0 && { label: 'Fields', value: <div className="log-fields"><LogFields fields={fields} /></div>, full: true },
      ].filter(Boolean) : []}
      actions={entry ? [{ label: 'Copy Line', icon: <IconCopy size={13} />, onClick: copy, primary: true, title: 'Copy this line as the service wrote it' }] : []}
    />
  )
}

/** What a read left out, in words: older lines past the limit, or a ceiling the function applied. */
function shownNote(answer) {
  if (answer.more) {
    return `Showing the newest ${answer.lines.length} lines. Older lines in this window are not shown: choose a shorter window or a filter to reach them.`
  }
  return (answer.clamped || []).map(c => c.why).join(' ') || null
}

/**
 * System › Logs: a service's recent log lines, newest first, read through the service-logs
 * function. Administrator only; the page offers the tab to nobody else, and the function refuses
 * them. The function writes an Audit Trail row for a read whose service, level, filter or window
 * differs from the reader's last, so the filter settles before it reads, and a refresh writes none:
 * a rolling window is sent as its range and any other as its bounds, so a repeat is the same read.
 *
 * Each line is a row one line high, which opens the line's drawer. `drawerHost` is the element the
 * drawer is drawn into, beside the page's card; without one it is drawn here.
 */
export function SystemLogs({ showToast, drawerHost = null }) {
  const [services, setServices] = useState(null)
  // The list and the window it was read for, so a read knows whether the window has moved.
  const listed = useRef({ key: null, services: null })
  // Free text: a service the window's list leaves out is kept and said so, never switched.
  const [service, setService] = useUrlState('service', '')
  // The service shown while none is chosen: the default, picked from the first list that has one and
  // then held, for the same reason.
  const held = useRef('')
  const [level, setLevel] = useUrlState('level', 'any', { allowed: LEVEL_VALUES })
  const [win, setWin] = useTimeWindow({ ranges: LOG_RANGES, fallback: DEFAULT_LOG_WINDOW, spans: LOG_SPANS })
  const [search, setSearch] = useUrlState('search', '')
  const [filter, setFilter] = useState(search)
  const [every, setEvery] = useState(0)
  const [answer, setAnswer] = useState(null)
  const [error, setError] = useState(null)
  const [reading, setReading] = useState(false)
  // The line whose drawer is open, while the lines on screen still hold it.
  const [opened, setOpened] = useState(null)

  useEffect(() => {
    const timer = setTimeout(() => setFilter(search), FILTER_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [search])

  // Lines are read only for a service the window's list holds, since the function refuses any other.
  // The list follows the window, so a new window, or a chosen service it lacks, first reads the list
  // alone, which records nothing.
  const shown = services ? service || held.current || defaultLogService(services) : ''
  const read = useCallback(async (signal) => {
    setReading(true)
    try {
      const windowParams = logWindowParams(win)
      const key = logListKey(windowParams)
      let list = listed.current.key === key ? listed.current.services : null
      const wanted = service || held.current
      if (!list || (wanted && !list.includes(wanted))) {
        const body = await api.readServiceLogs(windowParams, { signal })
        list = body.services || []
        listed.current = { key, services: list }
        setServices(list)
        setError(null)
        if (body.observability === false) { setAnswer(body); return }
      }
      if (!service && !held.current) held.current = defaultLogService(list)
      const name = service || held.current
      if (!name || !list.includes(name)) return
      const body = await api.readServiceLogs(
        { service: name, level, filter, ...windowParams, limit: LOG_LINES_MAX },
        { signal }
      )
      listed.current = { key, services: body.services || [] }
      setServices(body.services || [])
      setAnswer(body)
      setError(null)
    } catch (e) {
      if (e.name !== 'AbortError') setError(e.message || 'The logs could not be read.')
      // Rethrown so usePolling backs off on a failing read rather than hammering it.
      throw e
    } finally {
      setReading(false)
    }
  }, [service, level, filter, win])

  useEffect(() => {
    const controller = new AbortController()
    read(controller.signal).catch(() => {})
    return () => controller.abort()
  }, [read])

  // The optional interval. A poll repeats the read on screen, which the function does not record.
  usePolling(read, every * 1000, every > 0)

  const filterCount = [service, search, level !== 'any', !sameWindow(win, DEFAULT_LOG_WINDOW)].filter(Boolean).length
  const clear = () => { held.current = ''; setService(''); setSearch(''); setLevel('any'); setWin(DEFAULT_LOG_WINDOW) }

  // The chosen service, when the window's list leaves it out: no read is made for it.
  const unlisted = Boolean(services && shown && !services.includes(shown))
  const current = !unlisted && answer && answer.observability !== false && answer.service === shown ? answer : null
  const note = current ? shownNote(current) : null
  const filtered = Boolean(filter) || level !== 'any'
  const during = win.kind === 'rolling' ? `the ${win.label.toLowerCase()}` : 'this time window'
  // What the list covers: a rolling window's is the last 7 days, whatever its length.
  const listDuring = win.kind === 'rolling' ? 'the last 7 days' : 'this time window'
  const openLine = opened && current?.lines.some(entry => sameLine(entry, opened)) ? opened : null
  const drawer = <LogLineDrawer entry={openLine} service={current?.service} onClose={() => setOpened(null)} showToast={showToast} />

  return (
    <>
      <div className="filter-bar">
        <SearchInput
          value={search}
          onChange={value => setSearch([...value].slice(0, LOG_FILTER_MAX).join(''))}
          placeholder="Find text in a line…"
          ariaLabel="Find text in the log lines, matched exactly"
        />
        <TimeWindowControl value={win} onChange={setWin} ranges={LOG_RANGES} spans={LOG_SPANS} limit={LOG_LIMIT} />
        <select
          className="form-control control-md"
          value={shown}
          onChange={e => setService(e.target.value)}
          aria-label="Service"
          disabled={!services?.length && !unlisted}
        >
          {unlisted && <option value={shown}>{`${shown} (no lines in ${listDuring})`}</option>}
          {(services || []).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select
          className="form-control control-sm"
          value={level}
          onChange={e => setLevel(e.target.value)}
          aria-label="Level"
        >
          {LOG_LEVELS.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
        </select>
        <div className="filter-bar-actions">
          <ClearFilters count={filterCount} onClear={clear} />
          <RefreshButton
            onRefresh={() => read().catch(() => {})}
            busy={reading}
            every={every}
            onEveryChange={setEvery}
            choices={LOG_REFRESH_EVERY}
          />
        </div>
      </div>

      {level !== 'any' && (
        <p className="log-note">Only lines written as JSON name a level, so lines in any other format show only under Any level.</p>
      )}
      {note && <p className="log-note" role="status">{note}</p>}

      {error && (
        <Callout tone="danger">{`The logs could not be read: ${error}`}</Callout>
      )}

      {answer?.observability === false ? (
        <EmptyState
          icon={<IconFileText size={36} />}
          message="Observability is off on this deployment, so there are no logs to read here."
        />
      ) : services && !shown ? (
        <EmptyState
          icon={<IconFileText size={36} />}
          message={win.kind === 'rolling' ? 'No service has written a line in the last 7 days.' : 'No service wrote a line in this time window.'}
        />
      ) : unlisted ? (
        <EmptyState icon={<IconFileText size={36} />} message={`No lines from ${shown} in ${listDuring}.`} />
      ) : !current ? (
        !error && <LoadingState label="log lines" />
      ) : current.lines.length === 0 ? (
        <EmptyState
          icon={<IconFileText size={36} />}
          filtered={filtered}
          message={`${shown} wrote nothing in ${during}.`}
          filteredMessage={`No line from ${shown} in ${during} matches the filter.`}
        />
      ) : (
        <div className="table-wrap">
          {/* Fits its card: Level and the copy button go below 520px, and the line's drawer has both (App.css). */}
          <table className="table-fit table-logs">
            <thead>
              <tr>
                <th>Time</th>
                <th className="fit-520">Level</th>
                <th>Message</th>
                <th className="row-actions fit-520"><span className="sr-only">Copy</span></th>
              </tr>
            </thead>
            <tbody>
              {current.lines.map((entry, i) => (
                <LogRow
                  key={`${entry.ns}-${i}`}
                  entry={entry}
                  showToast={showToast}
                  selected={!!openLine && sameLine(entry, openLine)}
                  onSelect={() => setOpened(o => (o && sameLine(o, entry) ? null : entry))}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {drawerHost ? createPortal(drawer, drawerHost) : drawer}
    </>
  )
}
