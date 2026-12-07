import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { api, JOB_HISTORY_SORT } from '../../api'
import { useDisplayNames } from '../../hooks/useDisplayNames'
import { useTableSort } from '../../hooks/useTableSort'
import { TABS, tabIsVisible } from '../../navigation'
import { captureSubjectUrl, personUrl } from '../../routes'
import { Badge } from '../common/Badge'
import { Callout } from '../common/Callout'
import { ColumnHeader, SortHeader } from '../common/SortHeader'
import { EmptyState } from '../common/EmptyState'
import { ListFoot } from '../common/ListFoot'
import { LoadingState } from '../common/LoadingState'
import { OverflowText } from '../common/OverflowText'
import { PersonName } from '../common/PersonName'
import { RecordChip } from '../common/RecordChip'
import { TagList } from '../common/TagList'
import { Tooltip } from '../common/Tooltip'
import { IconPlay, IconRecord } from '../common/Icons'
import { formatBytes, formatClockTime, formatDate, formatDuration, NO_VALUE, plural } from '../../utils/format'

/** Rows the Captures and Playbacks tabs first show, and how many Show more adds. */
export const HISTORY_PAGE = 20

/** What a search reads in one step, and the most rows it reads: older jobs than that are not searched. */
export const SEARCH_STEP = 200
export const SEARCH_ROWS = 1000

/** A finished job's status, as each kind names it: a stopped playback is not a fault. */
const OUTCOMES = {
  capture: {
    COMPLETED: { label: 'Stored', tone: 'success' },
    FAILED: { label: 'Failed', tone: 'danger' },
    CANCELLED: { label: 'Cancelled', tone: 'neutral' }
  },
  playback: {
    COMPLETED: { label: 'Completed', tone: 'success' },
    FAILED: { label: 'Failed', tone: 'danger' },
    CANCELLED: { label: 'Stopped', tone: 'neutral' }
  }
}

/** A stored capture's file name: the last segment of its path. */
const fileNameOf = (path) => String(path || '').split('/').pop()

/** The Sparkplug ID of what a playback played back: its capture's subject, or the first segment of a deleted capture's path. */
const playedIdOf = (job) => job.captures?.subject_sparkplug_id || job.capture_storage_path?.split('/')[0]

/**
 * A job's subject as the Capture page lists it, `{ kind, id, name }`, or undefined where the page
 * does not list it: a recording's by its id, a playback's by the Sparkplug ID its capture recorded.
 * `findSubject` is the page's lookup.
 */
const listedSubjectOf = (kind, job, findSubject) => (kind === 'capture'
  ? findSubject?.({ kind: job.subject_kind, id: job.subject_kind === 'device' ? job.device_id : job.gateway_id })
  : findSubject?.({ sparkplugId: playedIdOf(job) }))

/**
 * What a search matches in a finished job, lower-cased and one field to a line, so a query never
 * matches across two: the note, the file name, the subject's name and Sparkplug ID, who started it
 * (their name, and their id), the status as the database and the tab say it, the failure a row
 * shows, and the job's id. `startedBy` is the starter's name; `findSubject` names a played-back
 * capture's subject.
 */
export function jobSearchText(kind, job, { startedBy, findSubject } = {}) {
  const outcome = OUTCOMES[kind][job.status]
  const subject = kind === 'capture'
    ? [job.devices?.name || job.gateways?.name, job.subject_sparkplug_id, job.device_sparkplug_id]
    : [listedSubjectOf(kind, job, findSubject)?.name, playedIdOf(job)]
  return [
    kind === 'capture' ? job.note : job.captures?.note,
    fileNameOf(kind === 'capture' ? job.storage_path : job.capture_storage_path),
    ...subject,
    startedBy,
    job.requested_by,
    job.status,
    outcome?.label,
    job.status === 'FAILED' ? job.error : null,
    job.id
  ].filter(Boolean).join('\n').toLowerCase()
}

/** Whether a row's Started by is a chip that opens the person, for a viewer who may open Access Control. */
const PeopleLinked = createContext(false)

/**
 * The Capture page's Captures or Playbacks tab: every finished recording (`kind` 'capture') or
 * playback ('playback'), newest first, a page at a time. The strips above it show a failure for
 * fifteen minutes; this is where it stays. A fragment, so the table is the card's scroller and
 * Show more stays under it on screen.
 *
 * Its columns sort on the server (JOB_HISTORY_SORT), by the `?sort=` every table's sort is held
 * in: a sort in the browser would sort only the jobs loaded.
 *
 * `refreshKey` changes when a job of this kind finishes, which reads the list again.
 * `findSubject({ kind, id } or { sparkplugId })` is a subject the page lists, which a row's Subject
 * opens. `userRole` decides whether Started by opens the person. `search` narrows the list to the
 * jobs it matches (`jobSearchText()`). `jobId` lists that one job alone, with a line saying so,
 * and `onShowAll` leaves it.
 */
export function JobHistory({ kind, refreshKey, findSubject, userRole, search = '', jobId = '', onShowAll }) {
  const sort = useTableSort(JOB_HISTORY_SORT)
  // Whether Started by opens the person on Access Control, as the rail decides who may open it.
  const linkPeople = useMemo(() => {
    const page = TABS.find(t => t.id === 'access-control')
    return Boolean(page) && tabIsVisible(page, () => true, userRole)
  }, [userRole])
  return (
    <PeopleLinked.Provider value={linkPeople}>
      {jobId
        ? <OneJob kind={kind} jobId={jobId} refreshKey={refreshKey} findSubject={findSubject} sort={sort} onShowAll={onShowAll} />
        : <JobList kind={kind} refreshKey={refreshKey} findSubject={findSubject} search={search} sort={sort} />}
    </PeopleLinked.Provider>
  )
}

const nounOf = (kind) => (kind === 'playback' ? 'playback' : 'recording')

function JobList({ kind, refreshKey, findSubject, search, sort }) {
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [more, setMore] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(null)
  const [paging, setPaging] = useState(false)
  // How many jobs each read asks for, from the top, in the chosen order. Show more and the search
  // raise it, so a job finishing or a new sort reads as many again and takes nothing away.
  const [limit, setLimit] = useState(HISTORY_PAGE)

  useEffect(() => {
    let alive = true
    const order = sort.column ? { sort: { column: sort.column, descending: sort.descending } } : {}
    // A thunk, so a stub without the method reads as a failed read rather than throwing here.
    Promise.resolve().then(() => api.jobHistory(kind, { limit, ...order }))
      .then(page => {
        if (!alive) return
        setRows(page.rows)
        setTotal(page.total)
        setMore(page.more)
        setError(null)
        setLoaded(true)
      })
      .catch(err => {
        if (!alive) return
        setError(err.message)
        setLoaded(true)
      })
      .finally(() => { if (alive) setPaging(false) })
    return () => { alive = false }
  }, [kind, refreshKey, limit, sort])

  const names = useDisplayNames(useMemo(() => rows.map(r => r.requested_by), [rows]))

  const readMore = useCallback((step = HISTORY_PAGE) => {
    if (paging) return
    setPaging(true)
    setLimit(l => l + step)
  }, [paging])

  // A search reads on through the jobs not loaded until it has them all, or SEARCH_ROWS of them, so
  // a job that is not on the first page is found, not reported missing.
  const query = search.trim().toLowerCase()
  const capped = rows.length >= SEARCH_ROWS
  useEffect(() => {
    if (query && more && !paging && !error && !capped) readMore(SEARCH_STEP)
  }, [query, more, paging, error, capped, readMore])
  const reading = Boolean(query) && more && !capped && !error

  const found = useMemo(
    () => (query
      ? rows.filter(job => jobSearchText(kind, job, { startedBy: names.get(job.requested_by), findSubject }).includes(query))
      : rows),
    [rows, query, kind, names, findSubject]
  )

  const what = kind === 'playback' ? 'finished playbacks' : 'finished recordings'
  return (
    <>
      {error && (
        <div className="card-body">
          <Callout tone="danger" role="status">Could not read the {what}: {error}</Callout>
        </div>
      )}
      {!loaded ? (
        <LoadingState label={what} />
      ) : rows.length === 0 ? (
        !error && <EmptyState
          icon={kind === 'playback' ? <IconPlay size={36} /> : <IconRecord size={36} />}
          message={`No ${what} yet.`}
        />
      ) : found.length === 0 ? (
        reading
          ? <LoadingState label={`${sort.column ? 'more' : 'older'} ${what}`} />
          : <EmptyState
            icon={kind === 'playback' ? <IconPlay size={36} /> : <IconRecord size={36} />}
            filtered
            message={`No ${what} yet.`}
            filteredMessage={<>No {what} match <strong>{search.trim()}</strong>.</>}
          />
      ) : (
        <>
          <JobTable kind={kind} jobs={found} names={names} findSubject={findSubject} sort={sort} />
          {query ? (
            <div className="list-foot">
              <span className="list-foot-end" role="status">
                {reading
                  ? `Searching ${sort.column ? 'more' : 'older'} ${what}…`
                  : more
                    ? searchedPart(rows.length, total, what, sort)
                    : `${found.length} of ${rows.length} ${what} match.`}
              </span>
            </div>
          ) : (
            <ListFoot
              shown={rows.length}
              total={more ? Math.max(total, rows.length + 1) : rows.length}
              step={HISTORY_PAGE}
              noun={nounOf(kind)}
              pending={paging}
              counted={more && total > rows.length}
              onMore={() => readMore()}
            />
          )}
        </>
      )}
    </>
  )
}

/**
 * One job, by its id: the line that says so and how to leave it, then the job's row. A job that is
 * not finished, or whose id is no job's, is not listed, and the empty state says so.
 */
function OneJob({ kind, jobId, refreshKey, findSubject, sort, onShowAll }) {
  const [rows, setRows] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let alive = true
    Promise.resolve().then(() => api.jobHistory(kind, { job: jobId, limit: 1 }))
      .then(page => {
        if (!alive) return
        setRows(page.rows)
        setError(null)
        setLoaded(true)
      })
      .catch(err => {
        if (!alive) return
        setError(err.message)
        setLoaded(true)
      })
    return () => { alive = false }
  }, [kind, jobId, refreshKey])

  const names = useDisplayNames(useMemo(() => rows.map(r => r.requested_by), [rows]))
  const noun = nounOf(kind)
  return (
    <>
      <Callout
        tone="info"
        role="status"
        action={(
          <button type="button" className="btn btn-ghost btn-sm" onClick={onShowAll}>
            Show all {noun}s
          </button>
        )}
      >
        <strong>Showing one {noun}.</strong> The rest of the finished {noun}s are not listed.
      </Callout>
      {error && (
        <div className="card-body">
          <Callout tone="danger" role="status">Could not read the {noun}: {error}</Callout>
        </div>
      )}
      {!loaded ? (
        <LoadingState label={`the ${noun}`} />
      ) : rows.length === 0 ? (
        !error && <EmptyState
          icon={kind === 'playback' ? <IconPlay size={36} /> : <IconRecord size={36} />}
          message={`No finished ${noun} has this id. One still in progress is in the strip above, and is listed here when it ends.`}
        />
      ) : (
        <JobTable kind={kind} jobs={rows} names={names} findSubject={findSubject} sort={sort} />
      )}
    </>
  )
}

/**
 * The search's foot once it stops short of the end: the jobs it read, the newest or the first in the
 * order chosen, out of how many.
 */
function searchedPart(read, total, what, sort) {
  const counts = `${read.toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')} ${what}`
  return sort.column
    ? `Searched the first ${counts}, in this order. The rest are not searched.`
    : `Searched the newest ${counts}. Older ones are not searched.`
}

/**
 * The table of jobs: the card's scroller, a direct child of it. Who started a job and why it failed
 * do not sort: the name is resolved in the browser, and a failure is free text.
 */
function JobTable({ kind, jobs, names, findSubject, sort }) {
  return (
    <div className="table-wrap">
      {/* Fits its card: Started by goes first, then Length (App.css). A row opens no drawer, so
          Failure never goes: it is cut to its share instead. */}
      <table className="table-fit">
        <thead>
          <tr>
            <SortHeader sort={sort} column="started" title="When it was started, in your time zone.">Started</SortHeader>
            <SortHeader sort={sort} column="subject" title={kind === 'playback'
              ? 'The subject of the capture that was played back.'
              : 'The gateway or device that was recorded.'}>Subject</SortHeader>
            <SortHeader sort={sort} column="status" title="How it ended.">Status</SortHeader>
            <SortHeader sort={sort} column="length" className="fit-520" title={kind === 'playback'
              ? 'How long it ran, and how many messages it published.'
              : 'How long it recorded, and how much.'}>Length</SortHeader>
            <ColumnHeader className="fit-700" title="The person who started it.">Started by</ColumnHeader>
            <ColumnHeader className="capture-history-failure" title="What a failed one said went wrong.">Failure</ColumnHeader>
          </tr>
        </thead>
        <tbody>
          {jobs.map(job => (
            <HistoryRow
              key={job.id}
              kind={kind}
              job={job}
              name={names.get(job.requested_by)}
              findSubject={findSubject}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function HistoryRow({ kind, job, name, findSubject }) {
  const outcome = OUTCOMES[kind][job.status] || { label: job.status, tone: 'neutral' }
  return (
    <tr>
      <td className="cell-meta"><StartedAt ts={job.created_at} /></td>
      <td>{subjectOf(kind, job, findSubject)}</td>
      <td><div className="badge-line"><Badge tone={outcome.tone} size="sm">{outcome.label}</Badge></div></td>
      <td className="cell-meta fit-520">{lengthOf(kind, job)}</td>
      <td className="fit-700"><Starter id={job.requested_by} name={name} /></td>
      <td className="capture-history-failure">{job.status === 'FAILED' && job.error ? <Failure text={job.error} /> : null}</td>
    </tr>
  )
}

/**
 * When it was started: the date, then the time, each kept whole, so a narrow column takes two lines,
 * never three. The text reads as formatDateTime() writes it.
 */
const StartedAt = ({ ts }) => (
  <><span className="capture-history-when">{formatDate(ts)},</span> <span className="capture-history-when">{formatClockTime(ts)}</span></>
)

/**
 * One chip as a one-line column draws it, so a long name is cut to its cell rather than widening the
 * table.
 */
const OneChip = ({ id, chip }) => <TagList line tags={[{ key: id, chip }]} />

/**
 * A subject the page does not list, as text cut to its cell as a chip is: one line, sliding on hover
 * or focus, its tooltip whole. An id is monospace.
 */
const SubjectText = ({ id, text, mono = false }) => (
  <OneChip
    id={id}
    chip={(
      <Tooltip text={text} describe={false}>
        <span tabIndex={0} className={`capture-history-subject-text${mono ? ' mono' : ''}`}><OverflowText>{text}</OverflowText></span>
      </Tooltip>
    )}
  />
)

/**
 * What a job was about: a recording's subject, or the subject of the capture a playback played. A
 * subject the page lists is a chip that opens it on its tab of this page, drawer open; any other is
 * its name, or the Sparkplug ID it was recorded under.
 */
function subjectOf(kind, job, findSubject) {
  const listed = listedSubjectOf(kind, job, findSubject)
  if (listed) {
    return (
      <OneChip
        id={listed.id}
        chip={<RecordChip kind={listed.kind === 'device' ? 'devices' : 'gateways'} to={captureSubjectUrl(listed.kind, listed.id)} page="Capture" name={listed.name} />}
      />
    )
  }
  const name = kind === 'capture' ? job.devices?.name || job.gateways?.name : null
  if (name) return <SubjectText id={job.id} text={name} />
  // A deleted capture leaves its file's path, whose first segment is the subject.
  return <SubjectText id={job.id} text={kind === 'capture' ? job.subject_sparkplug_id : playedIdOf(job)} mono />
}

/** Why it failed, cut to the column's share: it slides on hover or focus, and the tooltip has all of it. */
const Failure = ({ text }) => (
  <Tooltip text={text} describe={false}>
    <span tabIndex={0} className="capture-history-failure-text"><OverflowText>{text}</OverflowText></span>
  </Tooltip>
)

/** How long it ran, and how much: a recording's size, a playback's messages. */
function lengthOf(kind, job) {
  const ran = formatDuration(job.elapsed_seconds)
  if (kind === 'capture') return job.bytes > 0 ? `${ran} · ${formatBytes(job.bytes)}` : ran
  const sent = job.messages_total
    ? `${job.messages_sent || 0} of ${plural(job.messages_total, 'message')}`
    : plural(job.messages_sent || 0, 'message')
  return `${ran} · ${sent}`
}

/**
 * The person who started it, by the name display_names_for() answers, keyed by their id: for a
 * viewer who may open Access Control, a chip that opens them on its People tab, as the Audit Trail
 * links a person.
 */
function Starter({ id, name }) {
  const linked = useContext(PeopleLinked)
  if (!id) return <span className="cell-meta">{NO_VALUE}</span>
  if (name && linked) return <OneChip id={id} chip={<RecordChip kind="user_roles" to={personUrl(id)} name={name} />} />
  if (name) return <Tooltip text={id}><span><PersonName name={name} /></span></Tooltip>
  return <Tooltip text={id}><span className="mono">{String(id).slice(0, 8)}</span></Tooltip>
}
