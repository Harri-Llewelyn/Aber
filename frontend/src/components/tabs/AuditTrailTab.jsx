import React, { useState, useEffect, useCallback, useMemo, useRef, useId } from 'react'
import { useUrlList, useUrlState } from '../../hooks/useUrlState'
import { useArrivalSelection } from '../../hooks/useArrivalSelection'
import { api } from '../../api'
import { downloadCSV } from '../../utils/downloadCSV'
import { isUuid } from '../../utils/isUuid'
import { KNOWN_PRINCIPALS } from '../../utils/serviceIdentities'
import { sessionLabel } from '../../utils/sessions'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { Tooltip, TooltipBubble, useTooltip } from '../common/Tooltip'
import { shortcutAllowed } from '../../shortcuts'
import {
  IconHistory, IconDownload, IconLayoutDashboard, IconFactory, IconRadio, IconCpu, IconTrash,
  IconShieldCheck, IconLock, IconClipboardList, IconSettings, IconTag, IconChevronRight,
  IconRecord, IconFileText, IconRefreshCw, IconGlobe, IconX, IconServer, IconFileCode, IconMaximize2
} from '../common/Icons'
import { CardHeading } from '../common/CardHeading'
import { SearchInput } from '../common/SearchInput'
import { HelpTip } from '../common/HelpTip'
import { ClearFilters } from '../common/ClearFilters'
import { FiltersPopover } from '../common/FiltersPopover'
import { FilterCheck, FilterList } from '../common/FilterChecklist'
import { TimeWindowControl } from '../common/TimeWindowControl'
import { ListFoot, countWords } from '../common/ListFoot'
import { ExpandAllToggle } from '../common/ExpandAllToggle'
import { GroupHeading } from '../common/GroupHeading'
import { OverflowText } from '../common/OverflowText'
import { PersonPicture } from '../common/PersonName'
import { SegmentedControl } from '../common/SegmentedControl'
import { ColumnHeader, SortHeader } from '../common/SortHeader'
import { LoadingState } from '../common/LoadingState'
import { EmptyState } from '../common/EmptyState'
import { ExpandButton } from '../common/ExpandButton'
import { Modal } from '../common/Modal'
import {
  AUDIT_TRAIL_ACTIONS, AUDIT_TRAIL_ACTION_GROUPS, AUDIT_TRAIL_ACTION_KINDS, AUDIT_TRAIL_CLASSES,
  AUDIT_TRAIL_ENTITY_GROUPS, AUDIT_TRAIL_ENTITY_TYPES, ENTITY_KIND_BY_TABLE, ENTITY_TABLE_BY_KIND,
  auditTrailEntityTypesFor
} from '../../constants'
import { useSetting } from '../../hooks/useSettings'
import { useTableSort } from '../../hooks/useTableSort'
import { useTimeWindow } from '../../hooks/useTimeWindow'
import { useClockTick } from '../../hooks/useClockTick'
import { useBandDrag } from '../../hooks/useBandDrag'
import { useTrackWidth } from '../../hooks/useTrackWidth'
import {
  ALL_TIME, TIME_PRESETS, bandWindow, bandWords, timeWindow, windowBounds, windowEndsWords
} from '../../utils/timeWindow'
import { TICK_SHIFT, timelineTicks } from '../../utils/timelineAxis'
import { NO_VALUE, titleCase } from '../../utils/format'
import { AxisNowRow } from '../common/AxisNowRow'
import CopyableId from '../common/CopyableId'
import { RecordChip } from '../common/RecordChip'
import { RouteLink } from '../common/RouteLink'
import { machineIdentityUrl, personUrl } from '../../routes'
import { trailRecordLink } from '../../utils/entityPages'
import { mayOpenPage, useAccessControl } from '../../hooks/useMayOpenPage'

/**
 * `actor_source` names the kind of actor; `changed_by` only says which principal it was, and is set
 * for a machine write as well as a person's.
 */
const ACTOR_LABELS = {
  user:      { label: 'User',              title: 'Made by a signed-in operator' },
  ingestion: { label: 'Ingestion daemon',  title: 'Written by the Sparkplug B ingestion daemon' },
  migration: { label: 'Database migration', title: 'Written by a migration or an owner connection' },
  service:   { label: 'Service',           title: 'Written by a machine identity or the service-role key' }
}

/** Whether an id is a machine identity: one the dashboard names, or one with a `machine_principals` row. */
const isMachineId = (id, machinePrincipals) =>
  !!id && (id in KNOWN_PRINCIPALS || !!machinePrincipals?.has(id))

/** A machine wrote the row: by its `actor_source`, or, where that is absent, by its principal. */
function isMachineRow(event, machinePrincipals) {
  const src = event.actor_source
  if (src) return src !== 'user'
  return isMachineId(event.changed_by, machinePrincipals)
}

/** The actor badge's text and hover title, decided on `actor_source` before `changed_by`. */
function actorLabel(event, machinePrincipals) {
  const src = event.actor_source
  if (src && ACTOR_LABELS[src]) return ACTOR_LABELS[src].label
  if (!src && event.changed_by && !isMachineId(event.changed_by, machinePrincipals)) return ACTOR_LABELS.user.label
  return '⚠ Unattributed'
}
function actorTitle(event, machinePrincipals) {
  const src = event.actor_source
  if (src && ACTOR_LABELS[src]) return ACTOR_LABELS[src].title
  if (!src && event.changed_by && !isMachineId(event.changed_by, machinePrincipals)) return `Changed by user ${event.changed_by}`
  return 'No actor recorded for this change'
}

/**
 * The trigger writes TG_TABLE_NAME ('devices'); the UI and page handovers use 'DEVICE'. The map in
 * constants.js normalises both and is shared with the filter and api.js so the three cannot drift.
 */
const ENTITY_KIND = ENTITY_KIND_BY_TABLE
/**
 * The kinds a deletion can be told about: this page fetches a lookup covering them, and
 * `audit_trail_page()` can probe a table for their rows. Absence from `entityIdentities` means the
 * row is gone, for these and for nothing else. `NAMEPLATE` and `DEVICE SCHEMA` qualify because
 * their rows are keyed by the device's id, so the devices lookup names them and the devices probe
 * answers for them.
 *
 * One set serves both the "deleted" flag and the hide filter, so a kind cannot be flagged and
 * never hidden. ACCESS is out, though `list_user_accounts()` names that lane: its subject is an
 * `auth.users` row the RPC cannot probe, so the page must not claim a deletion the server cannot
 * act on. An unnameable person falls back to a shortened id, unflagged.
 */
const DELETABLE_KINDS = new Set(
  ['AREA', 'CELL', 'GATEWAY', 'DEVICE', 'SCHEMA', 'NAMEPLATE', 'DEVICE SCHEMA']
)

/** Before any lookup lands, nothing is answerable. Hoisted so it is not a new Set every render. */
const EMPTY_KINDS = new Set()

/** No list filter chosen. Hoisted: useUrlList's default is compared, not copied. */
const NONE = Object.freeze([])

/** The Action filter's values, under the groups AUDIT_TRAIL_ACTION_GROUPS names. */
const ACTION_OPTIONS = AUDIT_TRAIL_ACTION_GROUPS.flatMap(g => g.actions.map(a => ({
  value: a, label: AUDIT_TRAIL_ACTIONS[a] || a, group: g.label,
})))
const ACTION_VALUES = Object.keys(AUDIT_TRAIL_ACTIONS)

/**
 * The database's map of which kinds each action is written for (0229), a row per action and kind
 * with the classes such a row can be in. Each list offers what can occur with the other two's
 * choices, read from these rows.
 */
const ACTION_ROWS = AUDIT_TRAIL_ACTION_KINDS
  .flatMap(([action, tables, classes]) => tables.map(table => ({ action, table, classes })))

/** Whether a row can occur with these choices: a table of `tables`, any of `actions` and `classes`, none being any. */
const rowFits = (row, { tables, actions, classes }) => tables.has(row.table)
  && (actions.length === 0 || actions.includes(row.action))
  && (classes.length === 0 || row.classes.some(c => classes.includes(c)))

/** "Cells", or "these kinds" for several: what a chosen value's note says it cannot occur with. */
const oneOrThese = (values, name, plural) => (values.length === 1 ? name(values[0]) : `these ${plural}`)

const entityKind = (t) =>
  ENTITY_KIND[String(t || '').toLowerCase()] || String(t || '').toUpperCase()


/**
 * Columns excluded from every diff: timestamp churn that would otherwise open each diff with a line
 * nobody came to read. `updated_at` and `last_seen` are not columns today; listed so the denylist
 * keeps working if they are added.
 */
const NOISE_FIELDS = new Set(['updated_at', 'last_heartbeat', 'last_seen'])

/**
 * The classes `audit_event_class()` sorts events into (0228), in the legend's order. The server
 * names each event's class and the page draws the marker it is given. The key is a CSS suffix as
 * well (`.trail-node-*`); each class has a shape as well as a colour, so the classes stay apart
 * without colour vision. Mirror check 44 holds the keys to AUDIT_TRAIL_CLASSES.
 */
export const MARKERS = {
  created:       { label: 'Created',       shape: 'square',   hint: 'Row created: provisioning, a first DBIRTH admitting the device, or a capture or playback begun' },
  operational:   { label: 'Operational',   shape: 'circle',   hint: 'State change: status, cell, another running-time property, or a capture or playback stopped' },
  configuration: { label: 'Configuration', shape: 'diamond',  hint: 'What an entity is declared to be: a schema bound or a configuration field, and every change to people, access or settings' },
  lifecycle:     { label: 'Lifecycle',     shape: 'triangle', hint: 'Lifecycle event: deleted, archived, deprecated, or quarantined' },
  read:          { label: 'Read',          shape: 'eye',      hint: 'Something read and nothing changed: a service\'s logs read, a credential shown again, a download link issued, or a device exported' }
}

/** A class the page has no marker for draws as Operational, the commonest, rather than nothing. */
const markerOf = (e) => (MARKERS[e?.class] ? e.class : 'operational')

/**
 * Each shape's outline in the 13px box `CLUSTER_GAP_PX` is measured against, sized to carry about
 * the weight of the 9px circle: the square smaller, the diamond and the triangle larger, the
 * triangle raised a little so it does not sit low on the track. The eye is an almond with a ring cut
 * out round its pupil, filled even-odd.
 */
const MARKER_PATHS = {
  circle:   'M2 6.5a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0Z',
  square:   'M2.75 2.75h7.5v7.5h-7.5Z',
  diamond:  'M6.5 1L12 6.5L6.5 12L1 6.5Z',
  triangle: 'M6.5 0.5L12.5 11.5H0.5Z',
  eye:      'M0.5 6.5C3 2 10 2 12.5 6.5C10 11 3 11 0.5 6.5Z M4.3 6.5a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0Z M5.4 6.5a1.1 1.1 0 1 0 2.2 0a1.1 1.1 0 1 0 -2.2 0Z'
}

/**
 * One event-class marker, on the track and in the legend alike. The selected ring is the same
 * outline stroked wider underneath, inside the SVG, so it follows a triangle as it does a circle;
 * a box-shadow would ring the button's box instead.
 */
export function TrailMarker({ kind, selected = false }) {
  const shape = (MARKERS[kind] || MARKERS.operational).shape
  const d = MARKER_PATHS[shape]
  return (
    <svg
      className={`trail-node-mark trail-node-${kind}`}
      data-shape={shape}
      viewBox="0 0 13 13"
      width="13"
      height="13"
      aria-hidden="true"
      focusable="false"
    >
      {selected && <path className="trail-node-ring" d={d} fillRule="evenodd" />}
      <path className="trail-node-shape" d={d} fillRule="evenodd" />
    </svg>
  )
}

/** Deep-enough equality for a JSONB snapshot: scalars by value, objects by serialisation. */
const sameValue = (a, b) => {
  if (a === b) return true
  if (a === null || a === undefined) return b === null || b === undefined
  if (typeof a === 'object' || typeof b === 'object') {
    try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
  }
  return false
}

/**
 * The changed columns between two row snapshots. `old_data` and `new_data` are whole rows
 * (`to_jsonb`), not deltas. An INSERT has no `old_data` and a DELETE no `new_data`; those render
 * one-sided with their empty columns dropped.
 */
export function diffFields(oldData, newData) {
  const before = oldData && typeof oldData === 'object' ? oldData : null
  const after  = newData && typeof newData === 'object' ? newData : null

  const snapshot = (obj, side) => Object.keys(obj)
    .filter(k => !NOISE_FIELDS.has(k))
    .filter(k => obj[k] !== null && obj[k] !== undefined && obj[k] !== '')
    .sort()
    .map(k => side === 'after'
      ? { field: k, before: undefined, after: obj[k] }
      : { field: k, before: obj[k], after: undefined })

  if (!before && !after) return []
  if (!before) return snapshot(after, 'after')
  if (!after)  return snapshot(before, 'before')

  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(k => !NOISE_FIELDS.has(k))
    .sort()
    .filter(k => !sameValue(before[k], after[k]))
    .map(k => ({ field: k, before: before[k], after: after[k] }))
}

/**
 * The fallback for the `ui.audit_trail_poll_seconds` setting, whose `fallback_source` names this
 * constant.
 */
const DEFAULT_POLL_SECONDS = 60

/**
 * Rows per request. `audit_trail_page()` scans the whole match to count deleted entities whatever
 * the page size, so a larger page only costs; paging is the answer, not a bigger page.
 */
const PAGE_SIZE = 200

/**
 * The most events a bounded window loads by itself, page after page. Each page is a request that
 * scans the whole match, and every event is a marker the timeline lays out and clusters, so a busy
 * month stops here rather than at its start; Show more goes on from there.
 */
export const WINDOW_EVENT_CAP = 2000

/**
 * The page's two views of one read, in the address as `view=list`: the timeline's lanes, or the
 * List view's table, an event a row. Each segment's sentence is its tooltip.
 */
export const VIEWS = [
  { id: 'timeline', label: 'Timeline', description: 'Each entity is a lane, with its events as markers along one time axis.' },
  { id: 'list', label: 'List', description: 'Each event is a row of a table, newest first, with the columns of the CSV.' },
]
const VIEW_IDS = VIEWS.map(v => v.id)

/**
 * The List view's one sortable column, Time, which the read orders by on the server: newest first
 * unsorted or descending, oldest first ascending. useTableSort reads only the key.
 */
const LIST_SORT = Object.freeze({ time: 'recorded_at' })

/** The narrowest hatched part that says what it is in words; a narrower one is hatched alone. */
const SHADE_WORDS_PX = 150
/** The narrowest that also says the cap stopped the loading. */
const SHADE_CAP_WORDS_PX = 330

/** Which sections this browser's viewer closed, by kind. Not in the address: a link opens them all. */
export const CLOSED_SECTIONS_KEY = 'aber_audit_trail_closed_sections'

/** The closed sections, or none where storage is refused or holds something else. */
function readClosedSections() {
  try {
    const kinds = JSON.parse(window.localStorage.getItem(CLOSED_SECTIONS_KEY) || '[]')
    return new Set(Array.isArray(kinds) ? kinds.filter(k => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

function writeClosedSections(kinds) {
  try {
    if (kinds.size) window.localStorage.setItem(CLOSED_SECTIONS_KEY, JSON.stringify([...kinds]))
    else window.localStorage.removeItem(CLOSED_SECTIONS_KEY)
  } catch {
    // Refused storage: the sections open again on the next visit, which is the default anyway.
  }
}

/**
 * Fold a freshly polled first page into the pages already loaded. The trail is append-only and
 * read newest-first, so a poll can only prepend. If the fresh page and the held list no longer
 * overlap, more than PAGE_SIZE events arrived since the last poll, and the list restarts from the
 * newest page rather than splicing a hole.
 */
export function mergeFirstPage (prev, fresh) {
  if (!prev || prev.length === 0) return { events: fresh, reset: true }
  const held = new Set(prev.map(e => e.event_id))
  const added = fresh.filter(e => !held.has(e.event_id))
  // Every row is new AND there are rows: the two ranges do not touch. Anything else overlaps, so
  // the fresh rows sit directly on top of what is held.
  if (fresh.length > 0 && added.length === fresh.length) return { events: fresh, reset: true }
  return { events: [...added, ...prev], reset: false }
}

/**
 * Oldest first, what a poll finds comes after the newest event held, so it is appended, each event
 * once, in the order read. The events held never move.
 */
export function appendAfter(prev, fresh) {
  const held = new Set(prev.map(e => e.event_id))
  const added = fresh.filter(e => !held.has(e.event_id))
  return added.length ? [...prev, ...added] : prev
}

/**
 * The List view's rows as runs, in their order: the rows of one transaction (a shared
 * `causation_id`) that sit together are one run, which the list heads as the drawer's Same
 * transaction does, and every other row is a run of one. One transaction's rows share a time, so the
 * read's order puts them together.
 */
export function transactionRuns(rows) {
  const runs = []
  for (const e of rows) {
    const last = runs.at(-1)
    if (last && e.causation_id != null && last[0].causation_id === e.causation_id) last.push(e)
    else runs.push([e])
  }
  return runs
}

/* Markers too close to draw separately become one badge carrying the count. Grouping is by pixel
   distance, so the time window acts as a zoom, and positions are never nudged along the time
   axis: identical timestamps are the visual signature of one transaction. See the Audit Trail
   notes in frontend/README.md. */

/**
 * How close, in pixels, is too close: a 13px marker with a 2px ring touches at 14px. Pixels rather
 * than time, because whether two markers overlap depends on the range on screen.
 */
export const CLUSTER_GAP_PX = 14

/**
 * One lane's events, as the things its track actually draws.
 *
 * @param {Array}    events      one lane's events
 * @param {Function} xOf         event -> 0..1 along the track
 * @param {number}   trackWidth  measured px; 0 draws everything singly
 * @returns {Array} `{ isCluster, events, event, xOffset }`, left to right. `xOffset` is a fraction
 *                  of the track, 0..1; `event` is the earliest member, and is what a click selects.
 */
export function clusterEvents(events, xOf, trackWidth) {
  // Chronological; events sharing a timestamp order by `event_id`, the order the rows were written
  // inside one transaction, which is the row a click opens first.
  const ordered = [...events].sort(
    (a, b) => xOf(a) - xOf(b) || Number(a.event_id) - Number(b.event_id)
  )

  const item = (members) => ({
    isCluster: members.length > 1,
    events: members,
    event: members[0],
    // THE GROUP'S CENTRE, not its earliest member's. A badge is wider than a dot and stands for all
    // of them, so pinning it to the first would sit it left of the events it represents.
    xOffset: members.reduce((sum, e) => sum + xOf(e), 0) / members.length
  })

  // No measurement (jsdom, or before layout): draw everything singly rather than guess a width.
  if (!trackWidth) return ordered.map(e => item([e]))

  const groups = []
  let current = []
  let lastX = null

  // Chained from the previous member rather than the group's first: a run of events each 10px apart
  // is one pile.
  for (const e of ordered) {
    const x = xOf(e) * trackWidth
    if (lastX !== null && x - lastX <= CLUSTER_GAP_PX) current.push(e)
    else { if (current.length) groups.push(current); current = [e] }
    lastX = x
  }
  if (current.length) groups.push(current)

  return groups.map(item)
}

/**
 * The timeline's band drag (hooks/useBandDrag.js): a press on the axis or an empty part of a track,
 * never on a marker or a badge, so the marker still opens. Measured inside each track's 14px ends.
 */
const TRAIL_BAND = { track: '.trail-track', skip: '.trail-node, .trail-cluster', inset: 14 }

/**
 * The hover text on a cluster badge: a breakdown by classification in legend order, then whether
 * the members share a `causation_id` (one act) or merely a timestamp.
 */
export function clusterSummary(events, kindOf) {
  const counts = new Map()
  for (const e of events) {
    const kind = kindOf(e)
    counts.set(kind, (counts.get(kind) || 0) + 1)
  }
  const breakdown = Object.keys(MARKERS)
    .filter(k => counts.has(k))
    .map(k => `${counts.get(k)} ${MARKERS[k].label}`)
    .join(', ')

  const stamps = events
    .map(e => new Date(e.timestamp).getTime())
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  const first = stamps.length ? new Date(stamps[0]).toLocaleString() : ''
  const last  = stamps.length ? new Date(stamps[stamps.length - 1]).toLocaleString() : ''

  const causation = events[0]?.causation_id
  const oneAct = !!causation && events.every(e => e.causation_id === causation)

  const when = !stamps.length ? ''
    : oneAct ? `One transaction, at ${first}`
      : first === last ? `All at ${first}`
        : `${first} → ${last}`

  return `${events.length} events: ${breakdown}\n${when}\n`
       + 'Click to open the first — narrow the time window to separate them'
}

/**
 * The table whose lane a row is drawn in: its own, but a further semantic id's is its metric's, whose
 * id is its `entity_id` (0299). A device's nameplate and schemas keep lanes of their own.
 */
const LANE_TABLES = { metric_semantic_ids: 'metric_catalog' }
const laneTableOf = (e) => {
  const table = String(e.entity_type).toLowerCase()
  return LANE_TABLES[table] || table
}

/** A lane's key: the lane's table and the entity, so a device, its nameplate and its schemas are three lanes. */
export const laneKeyOf = (e) => `${laneTableOf(e)}:${e.entity_id}`

/**
 * What an event did, as the marker, the drawer and the status line say it: its action, but a further
 * semantic id's row, drawn in its metric's lane, says what it was.
 */
const FURTHER_ID_WORDS = {
  INSERT: 'Further semantic id added', UPDATE: 'Further semantic id changed', DELETE: 'Further semantic id removed',
}
export const eventWords = (e) => (String(e.entity_type).toLowerCase() === 'metric_semantic_ids'
  && FURTHER_ID_WORDS[e.event_type]) || e.event_type

/**
 * Oldest first, and the rows of one transaction, which share a time, in the order they were
 * written: clusterEvents' order, so the drawer steps the way the timeline reads.
 */
export const byTimeThenId = (a, b) =>
  (new Date(a.timestamp) - new Date(b.timestamp)) || (Number(a.event_id) - Number(b.event_id))

/** The event in `laneEvents` (oldest first) nearest in time to `at`: the earlier of two as near. */
export function nearestInTime(laneEvents, at) {
  const t = new Date(at).getTime()
  let best = laneEvents[0] ?? null
  let bestGap = Infinity
  for (const e of laneEvents) {
    const gap = Math.abs(new Date(e.timestamp).getTime() - t)
    if (gap < bestGap) { best = e; bestGap = gap }
  }
  return best
}

/**
 * A time as toLocaleString() writes it, its date and its time each one unbroken part, so a narrow
 * column takes two lines, never three. The text is the same; where the date does not lead it, it is one
 * part.
 */
export function DateThenTime({ ts }) {
  const d = new Date(ts)
  const whole = d.toLocaleString()
  const date = d.toLocaleDateString()
  const rest = whole.startsWith(date) ? whole.slice(date.length) : ''
  const gap = rest.search(/\s/)
  if (gap < 0) return <span className="trail-list-when">{whole}</span>
  return (
    <>
      <span className="trail-list-when">{date + rest.slice(0, gap)}</span>{rest[gap]}<span className="trail-list-when">{rest.slice(gap + 1)}</span>
    </>
  )
}

/** The keys that step the open drawer: along its lane, or to the lane above or below. */
const STEP_KEYS = {
  ArrowLeft: { along: -1 }, ArrowRight: { along: 1 }, ArrowUp: { across: -1 }, ArrowDown: { across: 1 },
}

/** The trigger's three actions as the status line says them; every other act by its filter label. */
const SPOKEN_ACTIONS = { INSERT: 'Created', UPDATE: 'Updated', DELETE: 'Deleted' }

/** What the status line says of an event: "Event 4 of 7: Updated, 14:02". */
export function eventNews(index, count, event) {
  const words = eventWords(event)
  const action = (words !== event.event_type && words)
    || SPOKEN_ACTIONS[event.event_type] || AUDIT_TRAIL_ACTIONS[event.event_type] || event.event_type
  const time = new Date(event.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `Event ${index + 1} of ${count}: ${action}, ${time}`
}

/**
 * One of the drawer's four step buttons, with the shared tooltip. At an end it is `aria-disabled`,
 * not `disabled`: it stays in the Tab order with the disabled look, a press does nothing, and its
 * tooltip, which shows on keyboard focus, says why. The glyph is hidden, so the name is the word.
 */
function StepButton({ label, glyph, glyphAfter = false, keyName, tip, atEnd, onStep }) {
  const { trigger, bubble } = useTooltip()
  const mark = <span aria-hidden="true">{glyph}</span>
  return (
    <>
      <button
        type="button"
        className={`btn btn-ghost btn-sm trail-nav-btn${atEnd ? ' btn-disabled' : ''}`}
        aria-disabled={atEnd ? 'true' : undefined}
        aria-keyshortcuts={keyName}
        {...trigger}
        onClick={() => { trigger.onClick(); if (!atEnd) onStep() }}
      >
        {glyphAfter ? <>{label}{mark}</> : <>{mark}{label}</>}
      </button>
      <TooltipBubble {...bubble} text={tip} keepMounted />
    </>
  )
}

/** Every permission granted: the default where the page is given no hasPermission. */
const ALLOW_ALL = () => true

/** The icon for a kind with no section of its own — the raw kind, which `ENTITY_KIND` made legible. */
const FALLBACK_SECTION_ICON = IconHistory

const SECTION_ICONS = {
  AREA:               IconFactory,
  CELL:               IconLayoutDashboard,
  GATEWAY:            IconRadio,
  DEVICE:             IconCpu,
  // The security lane, in the order a reader meets it: who holds what, what the machines are,
  // then the contracts and settings that shape both.
  ACCESS:             IconShieldCheck,
  'SERVICE IDENTITY': IconLock,
  'BROKER ACCOUNT':   IconRadio,
  APP:                IconGlobe,
  SCHEMA:             IconClipboardList,
  METRIC:             IconTag,
  'METRIC SEMANTIC ID': IconTag,
  'IMPORTED VOCABULARY': IconFileCode,
  'SITE TEMPLATE':    IconFileCode,
  SETTING:            IconSettings,
  RECORDING:          IconRecord,
  CAPTURE:            IconFileText,
  PLAYBACK:           IconRefreshCw,
  'SERVICE LOGS':     IconServer
}

/**
 * The sections, in the order a plant is organised, then the security lane. Order and labels come
 * from `AUDIT_TRAIL_ENTITY_TYPES`; only the icons live here, so a kind added to the shared table
 * reaches the timeline and the filter together. A kind without an icon here still gets a section,
 * with the fallback icon.
 */
const SECTIONS = AUDIT_TRAIL_ENTITY_TYPES.map(({ kind, label }) => ({
  kind,
  label,
  Icon: SECTION_ICONS[kind] || FALLBACK_SECTION_ICON
}))

/**
 * Is only some of what exists being drawn? `total` is null wherever the count is not known — a
 * response that carries no total — and not knowing is not a fraction.
 */
export const isPartial = (shown, total) => typeof total === 'number' && total > shown

/**
 * What is drawn over what there is, as a ratio: "200/467", or "200" when that is all of them. The
 * events against the whole match, in the foot and on the Export button.
 */
export const countRatio = (shown, total) =>
  isPartial(shown, total) ? `${shown}/${total}` : String(shown)

/** A UUID shortened to something a person can compare at a glance, when there is no name. */
export const shortId = (id) => {
  const s = String(id || '')
  return s.length > 13 ? `${s.slice(0, 8)}…${s.slice(-4)}` : s
}

/**
 * A lane's name as its label draws it: the name and its qualifier, or the shortened id. A person
 * with a display name carries their email too, which is said after the name.
 */
const laneLabel = (lane) => (lane.name
  ? [lane.name, lane.qualifier, lane.email && `(${lane.email})`].filter(Boolean).join(' ')
  : shortId(lane.entityId))

/** What the search box takes, as audit_trail_matching() compares it (0331, mirror check 170). */
const SEARCH_HELP =
  'Takes a name or any ID: an entity, Sparkplug, published, semantic, automation, mutation or transaction '
  + "ID, a capture's file or a backup's stamp."

/**
 * What the entity, mutation and transaction ids in the event drawer are for. Each one ends by
 * saying where it can be pasted, because an identifier a reader cannot spend is the thing they
 * were asking about.
 */
const ENTITY_ID_HELP =
  'The row this change was made to -- a device, a schema, a setting -- in the table its lane '
  + 'names. It is the id the rest of the platform knows that entity by. Paste it into the search '
  + 'box above for everything that has ever happened to it, or into the global search (Ctrl+K), '
  + 'which opens the entity itself where it has a page, and offers Entities and this page beside it.'

const MUTATION_ID_HELP =
  'This audit row, not the thing it changed. It is the value to quote in a ticket or an incident '
  + 'note: it never changes, and two edits a second apart are told apart by it and by nothing '
  + 'else. The search box above accepts it; it is `audit_trail.id` in SQL and the '
  + '`mutation_id` column of the CSV export.'

const TRANSACTION_ID_HELP =
  'The database transaction that wrote this row. Every audit row carrying the same one was written '
  + 'by a SINGLE act -- an approval and the change it applied, a delete that cascaded. Where the '
  + 'act wrote more than is loaded, "Show whole transaction" below loads all of them. It is unique '
  + 'within this database only, and is '
  + 'not preserved by a restore from a dump: group by it, never store it as a reference. It is '
  + '`audit_trail.causation_id` in SQL and `transaction_id` in the CSV export.'

/**
 * The fields an audit snapshot can name its subject with, in the order they are preferred.
 *
 * Shared with `audit_trail_page()`'s `p_search`. A field the search matches and this does not is
 * a row you can find and cannot identify; a field here that the search does not match is a lane
 * you can see and cannot search for. `sparkplug_id` is immutable and is what telemetry and
 * alerts are keyed by, so it outranks the rest where a row carries both. The search matches an entity's
 * further ids too (0331), which name no lane: a semantic id, a published id, a capture's file.
 *
 * `role` is deliberately absent even though `user_roles` rows carry one and `p_search` matches it:
 * the lane is a person, keyed by `user_roles.user_id`, and the role is what happened to them.
 * Labelling the lane with it would give two Administrators one name and would change under a
 * reader as pages arrive, because `resolveLaneName()` takes whichever event it meets first.
 * `list_user_accounts()` is how that lane gets named.
 */
const SNAPSHOT_IDENTITY_FIELDS = [
  'name',          // areas, cells, gateways, devices
  'sparkplug_id',  // gateways, devices -- immutable, and the key telemetry uses
  'schema_name',   // schemas; `version` is appended below
  'label',         // system_settings, the wording the Settings page shows
  'key',           // system_settings, when it has no label
  'stamp',         // backups, which is what the Backups page calls one
  // Last, because it is a category rather than an identity: a backup job has no name column, and
  // `origin` is the only thing its payload carries that says what the act was. `backups` rows also
  // carry one and reach `stamp` first, so the order of this list matters.
  'origin',        // backup_jobs; the short id is appended, see CATEGORY_IDENTITY_FIELDS
]

/**
 * Fields whose value names a KIND of thing rather than one thing. Every backup job requested by
 * hand shares `origin`, and two of them requested in the same minute are otherwise one label drawn
 * twice -- so a lane named from one of these carries its short id as the qualifier chip.
 */
const CATEGORY_IDENTITY_FIELDS = new Set(['origin'])

/** How the Backups page words an origin, so one act is not described two ways in one dashboard. */
const ORIGIN_LABELS = { requested: 'On request', scheduled: 'Scheduled' }

/**
 * The kinds whose entity is one act, named by its subject: a machine is recorded and played back
 * many times, so each lane's qualifier says when that one began.
 */
const ACT_TABLES = new Set(['capture_jobs', 'captures', 'playback_jobs'])

/**
 * When an act began: a stored capture's `recorded_at`, else its lane's first event. A recording or
 * a playback starts with its own event (Recording started, Playback started), so that is its start
 * unless the window began after it.
 */
export function actStartedAt(laneEvents) {
  for (const e of laneEvents) {
    const recorded = Date.parse(e?.new_data?.recorded_at ?? e?.old_data?.recorded_at ?? '')
    if (Number.isFinite(recorded)) return recorded
  }
  const stamps = laneEvents.map(e => Date.parse(e.timestamp)).filter(Number.isFinite)
  return stamps.length ? Math.min(...stamps) : null
}

/**
 * An act's start as its lane shows it: the clock alone within a window of a day or less, else the
 * date and the clock, with the year when it is not this one's. `seconds` for two acts of one
 * subject that began in the same minute.
 */
export function startedWords(ms, { withinDay = false, seconds = false } = {}) {
  const d = new Date(ms)
  const clock = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) })
  if (withinDay) return clock
  const thisYear = d.getFullYear() === new Date().getFullYear()
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }) })} ${clock}`
}

/**
 * The identity an audit row carries in its payload, for an entity the lookups cannot name -- one
 * deleted, or of a kind nothing looks up. Both snapshots are checked because an INSERT has only
 * `new_data` and a DELETE only `old_data`.
 */
export function snapshotIdentity(event) {
  const read = (field) => event?.new_data?.[field] ?? event?.old_data?.[field]

  for (const field of SNAPSHOT_IDENTITY_FIELDS) {
    const value = read(field)
    if (value === null || value === undefined || value === '') continue

    // A schema's version is part of its identity. Each version has a name of its own (`X`, `X_v2`),
    // so the lanes of one lineage differ only in the end of the name and in `version`, and the
    // version is returned separately rather than appended. Appended, it is the end of the string,
    // which is what a 260px label ellipsises away: sixteen versions of one schema drew sixteen
    // lanes reading `VALIDATE_Schema_Robot_St…`.
    if (field === 'schema_name') {
      const version = read('version')
      return {
        label: String(value),
        qualifier: version ? `v${version}` : undefined,
        field: 'schema_name',
      }
    }

    // Worded as the Backups page words it. An unrecognised origin is passed through rather than
    // dropped: a new one is still more use than a uuid, and the search matches the stored value
    // either way -- ILIKE is case-blind, so what is drawn is close enough to what is typed.
    if (field === 'origin') {
      return { label: ORIGIN_LABELS[value] || String(value), field: 'origin' }
    }

    // A recording, capture or playback is named by its subject, as a machine has many. Their
    // lanes then share a name, and the label's tooltip holds the id that tells them apart.
    return { label: String(value), field }
  }

  return null
}

/**
 * The lane label in three falls: the live join, then the audit snapshot, then a shortened id.
 *
 * `gone` is separate from `fromSnapshot` and answers a different question. `fromSnapshot` is where
 * the NAME came from; `gone` is whether the page is entitled to say the entity is deleted, which it
 * is only when a lookup covering that kind has landed and does not hold the id. A kind nothing
 * looks up is unnamed, not deleted.
 */
export function resolveLaneName(entityId, laneEvents, identities, { canTellDeleted = false } = {}) {
  const joined = identities.get(entityId)
  if (joined?.name) {
    return { name: joined.name, qualifier: joined.qualifier, email: joined.email, fromSnapshot: false, gone: false }
  }

  // Absent from a lookup that covers this kind, once that lookup has landed. Decided here rather
  // than from `fromSnapshot`, so an entity deleted without a name in its payload is still flagged.
  const gone = Boolean(canTellDeleted)

  for (const e of laneEvents) {
    const snapshot = snapshotIdentity(e)
    if (snapshot) {
      return {
        name: snapshot.label,
        // A category names what the act WAS, not which one it was, so the id is what keeps two of
        // them apart. Decided here rather than in snapshotIdentity(), which reads one event and
        // does not know the entity it belongs to.
        qualifier: CATEGORY_IDENTITY_FIELDS.has(snapshot.field)
          ? shortId(entityId)
          : snapshot.qualifier,
        fromSnapshot: true,
        identityField: snapshot.field,
        gone,
      }
    }
  }
  return { name: null, fromSnapshot: false, gone }
}

/** A diff value as text. Objects are serialised; an absent value is stated, not left blank. */
const formatValue = (v) => {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'object') { try { return JSON.stringify(v) } catch { return String(v) } }
  return String(v)
}

/**
 * A diff's new value as the drawer shows it. The session a person ended themselves (0211) holds
 * what their Sessions list returned, and is named as that list names it; the raw facts stay in the
 * payload below.
 */
const shownAfter = (action, d) =>
  action === 'SESSIONS_ENDED' && d.field === 'session' && d.after && typeof d.after === 'object'
    ? sessionLabel(d.after)
    : APP_ACT_LABELS[action] && d.field === 'app' && d.after?.name
      ? d.after.name
      : action === 'TELEMETRY_EXPORTED' && d.field === 'devices' && Array.isArray(d.after)
        ? d.after.map(x => x?.name ?? x?.id).join(', ')
        : action === 'TELEMETRY_EXPORTED' && d.field === 'metrics' && Array.isArray(d.after)
          ? d.after.join(', ')
          : action === 'TELEMETRY_EXPORTED' && d.field === 'derived' && Array.isArray(d.after)
            ? d.after.map(x => `${x?.name} = ${x?.definition}`).join('; ')
            : formatValue(d.after)

/**
 * The rows the drawer's table draws. A Logs read over a fixed window, and an export of readings,
 * store the window's two ends in UTC; they are one `window` row here, in local time, as the person
 * chose them. The payload below and the CSV export keep the stored values.
 */
const shownRows = (action, diff) => {
  if (action !== 'SERVICE_LOGS_READ' && action !== 'TELEMETRY_EXPORTED') return diff
  const ends = Object.fromEntries(diff.filter(d => d.field === 'from' || d.field === 'to').map(d => [d.field, d.after]))
  const words = windowEndsWords(ends.from, ends.to)
  if (!words) return diff
  return [...diff.filter(d => d.field !== 'from' && d.field !== 'to'), { field: 'window', before: undefined, after: words }]
    .sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0))
}

const EmptyValue = ({ label }) => <span className="trail-diff-empty">{label}</span>

/**
 * The other audit rows written by the same transaction. Ordered by `event_id` ascending, the order
 * the rows were written; `recorded_at` is the transaction start time and identical across them.
 * Drawn from the fetched, filtered set, so a sibling outside the current filter is not listed;
 * `transaction_rows` on the event says how many there are in all.
 */
export function causationSiblings(event, events) {
  // NULL is not a group: rows written before causation existed carry none, and matching NULLs would
  // collect all of them into one act.
  if (!event?.causation_id) return []

  return events
    .filter(e => e.causation_id === event.causation_id
              && String(e.event_id) !== String(event.event_id))
    .slice()
    .sort((a, b) => Number(a.event_id) - Number(b.event_id))
}

/**
 * Rendered when the act wrote something besides this row, or may have. Two numbers decide what it
 * says: `event.transaction_rows`, how many rows the transaction wrote, counted by
 * audit_trail_page() over the whole table; and `siblings`, drawn from the loaded,
 * filtered set. A count of one is an act that wrote this row alone, and draws nothing; every row
 * loaded, and the list is complete; rows missing, how many, and the control that loads them.
 * Without the count (a row from a response that lacks it) the section hedges instead, because a
 * group whose other members are outside the filter then looks identical to a single-row act.
 *
 * `isolated` means the search already IS this transaction, so the control would do what has been
 * done; rows still missing then are on pages not yet fetched, and with none loaded and no count
 * the act wrote this row alone.
 */
function CausationGroup({ event, siblings, entityNames, onSelect, onShowTransaction, isolated }) {
  if (!event?.causation_id) return null

  const known = Number.isFinite(event.transaction_rows)
  const loaded = siblings.length
  if (known ? event.transaction_rows <= 1 : (isolated && loaded === 0)) return null
  // The other rows the act wrote, and how many of them are not on this page.
  const others = known ? event.transaction_rows - 1 : null
  const missing = known ? Math.max(0, others - loaded) : null

  const some = (n) => (n === 1 ? 'One other change' : `${n} other changes`)
  const hint = !known
    ? (isolated
        ? `${some(loaded)} written by this act, and this is all of them.`
        : (loaded === 0
            ? 'Nothing else written by this act is loaded — which is not the same as there '
              + 'being nothing else.'
            : `${some(loaded)} ${loaded === 1 ? 'was' : 'were'} written by the same act. `
              + 'Limited to the events currently loaded and filtered.'))
    : (missing === 0
        ? `${some(others)} written by this act, and this is all of them.`
        : `${some(others)} ${others === 1 ? 'was' : 'were'} written by this act. `
          + `${missing === 1 ? 'One' : missing} of them ${missing === 1 ? 'is' : 'are'} not loaded: `
          + (isolated
              ? 'on a page not yet fetched.'
              : 'outside the current filters, or on a page not yet fetched.'))

  // Offered when there is something to load. Not once the search is this transaction: a control
  // that would do what has been done reads as though it might do something more.
  const offerControl = !isolated && (!known || missing > 0)
  // The true count where it is known. Without it, zero loaded siblings is an unknown rather than a
  // total, and a "0" chip beside a hint that says so asserts the very thing the hint is refusing to.
  const chip = known ? others : ((isolated || loaded > 0) ? loaded : null)

  return (
    <div className="trail-causation">
      <div className="context-panel-section-label">
        Same transaction
        {chip !== null && <span className="section-count">{chip}</span>}
      </div>

      <p className="trail-causation-hint">{hint}</p>

      {/* Alone in its grid, so it spans the drawer, as a section's only button does. */}
      {offerControl && (
        <div className="context-buttons trail-causation-all">
          <Tooltip text="Loads every row the transaction wrote, whatever it touched. It clears the entity, action and Changed by filters and shows deleted entities.">
            <button
              type="button"
              className="btn btn-ghost btn-sm context-action"
              onClick={() => onShowTransaction(event.causation_id)}
            >
              Show whole transaction
            </button>
          </Tooltip>
        </div>
      )}

      <ul className="trail-causation-list">
        {siblings.map(s => {
          // Same three falls as the lane label; a sibling may itself have been purged.
          const name = entityNames.get(s.entity_id) || snapshotIdentity(s)?.label
          return (
            <li key={s.event_id}>
              <button
                type="button"
                className="trail-causation-item"
                onClick={() => onSelect(s.event_id)}
                /* Explicit, because the computed name would read the spans in order without saying
                   that activating it opens the row. */
                aria-label={`Open this change to ${name || s.entity_id}`}
              >
                <span className="trail-causation-kind">{entityKind(s.entity_type)}</span>
                <span className="trail-causation-name">
                  {name || <span className="mono">{shortId(s.entity_id)}</span>}
                </span>
                <span className="trail-causation-action">{s.event_type}</span>
                <span className="trail-causation-chevron" aria-hidden="true"><IconChevronRight size={14} /></span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * The capture lane's acts (0193): the drawer's section heading and value column for each. Every
 * one carries `new_data` alone, the act as it was recorded.
 */
const CAPTURE_ACT_LABELS = {
  CAPTURE_STARTED:         ['Recording asked for', 'Asked'],
  CAPTURE_STOPPED:         ['Recording stopped', 'Stopped'],
  CAPTURE_RECORDED:        ['Capture stored', 'Stored'],
  CAPTURE_UPLOADED:        ['Capture stored', 'Stored'],
  CAPTURE_DOWNLOAD_ISSUED: ['Download link issued', 'Issued'],
  CAPTURE_DELETED:         ['Final properties', 'Deleted'],
  PLAYBACK_STARTED:        ['Playback asked for', 'Asked'],
  PLAYBACK_STOPPED:        ['Playback stopped', 'Stopped'],
}

/**
 * The acts on an app that signs people in (0217): the section heading and value column for each.
 * Every one carries `new_data` alone; an approval's `app` is shown by its name.
 */
const APP_ACT_LABELS = {
  APP_REGISTERED:       ['App registered', 'Registered'],
  APP_REMOVED:          ['App removed', 'Removed'],
  APP_RESTORED:         ['App restored', 'Restored'],
  APP_APPROVED:         ['App allowed', 'Allowed'],
  APP_APPROVAL_REVOKED: ['App approval revoked', 'Revoked'],
}

/**
 * An export of readings (0279): one-sided like the acts above, `new_data` alone. Its devices are
 * shown by name and its two window ends as one `window` row (shownRows()).
 */
const EXPORT_ACT_LABELS = {
  TELEMETRY_EXPORTED: ['Readings exported', 'Exported'],
  // A vocabulary imported from an AAS file (0306): new_data alone, the file and what was taken from it.
  SITE_VOCABULARY_IMPORTED: ['Vocabulary imported', 'Imported'],
  // A submodel template the site added (0353): new_data alone, the template and how many elements.
  SITE_TEMPLATE_ADDED: ['Template added', 'Added'],
}

/**
 * The property diff, passed to ContextPanel through `beforeActions`. ContextPanel is presentational
 * and knows nothing about audit payloads. Expand table opens the same table in a `window` dialog,
 * titled by the section's heading with the record (`subject`) after it.
 */
function EventDiff({ event, diff, subject = null }) {
  const action = String(event.event_type || event.action || '').toUpperCase()
  const captureAct = CAPTURE_ACT_LABELS[action] || APP_ACT_LABELS[action] || EXPORT_ACT_LABELS[action]
  // These acts are one-sided (INSERT, DELETE, SCHEMA_REJECTION, TOKEN_MINTED, BACKUP_REQUESTED,
  // BACKUP_TAKEN, PERSON_ADDED, PASSWORD_SET, SESSIONS_ENDED, MFA_RESET, PICTURE_REMOVED, SERVICE_LOGS_READ, the capture, app and export acts): `old_data`
  // is NULL by construction, and a Previous column would invite a search for a prior state that does not exist.
  const oneSided = action === 'INSERT' || action === 'DELETE' || action === 'SCHEMA_REJECTION'
    || action === 'TOKEN_MINTED' || action === 'BACKUP_REQUESTED' || action === 'BACKUP_TAKEN'
    || action === 'PERSON_ADDED' || action === 'PASSWORD_SET' || action === 'SESSIONS_ENDED'
    || action === 'MFA_RESET' || action === 'PICTURE_REMOVED' || action === 'SERVICE_LOGS_READ' || Boolean(captureAct)
  const rows = shownRows(action, diff)
  const [expanded, setExpanded] = useState(false)

  // The section's heading, which titles the expanded table's dialog too.
  const heading = (
        captureAct ? captureAct[0]
          : action === 'INSERT' ? 'Initial properties'
          : action === 'DELETE' ? 'Final properties'
            : action === 'SCHEMA_REJECTION' ? 'Rejected payload'
              : action === 'FLOW_DEPLOYED' ? 'Deployed flow'
              : action === 'BACKUP_REQUESTED' ? 'Backup asked for'
              : action === 'BACKUP_TAKEN' ? 'Backup written'
              : action === 'BACKUP_PRUNED' ? 'Backup removed'
              : action === 'TOKEN_MINTED' ? 'Token issued'
              : action === 'PERSON_ADDED' ? 'Person added'
              : action === 'PASSWORD_SET' ? 'Password set'
              : action === 'SESSIONS_ENDED' ? 'Sessions ended'
              : action === 'MFA_RESET' ? 'MFA reset'
              : action === 'PICTURE_REMOVED' ? 'Picture removed'
              : action === 'SERVICE_LOGS_READ' ? 'Logs read'
                // Two-sided, unlike TOKEN_MINTED: a revocation carries the original mint in
                // `old_data` so the row stays readable after the denylist entry is pruned.
                : action === 'TOKEN_REVOKED' ? 'Token withdrawn'
                  : 'Changed properties')

  // The table, drawn in the drawer and again, the same element, in the expanded dialog.
  const table = rows.length === 0 ? (
        /* Either an UPDATE whose only changed column was on the noise denylist, or a row without
           snapshots. Neither is an error. */
        <div className="trail-diff-none">
          No property changes recorded outside the ignored timestamp columns.
        </div>
      ) : (
        <table className={`trail-diff-table${oneSided ? ' trail-diff-onesided' : ''}`}>
          <thead>
            <tr>
              <th>Property</th>
              {!oneSided && <th>Previous</th>}
              <th>{captureAct ? captureAct[1]
                : action === 'DELETE' ? 'Deleted'
                : action === 'INSERT' ? 'Created'
                  : action === 'SCHEMA_REJECTION' ? 'Observed'
                    : action === 'FLOW_DEPLOYED' ? 'Reported'
                    : action === 'BACKUP_REQUESTED' ? 'Asked'
                    : action === 'BACKUP_TAKEN' ? 'Written'
                    : action === 'BACKUP_PRUNED' ? 'Removed'
                    : action === 'TOKEN_MINTED' ? 'Issued'
                    : action === 'PERSON_ADDED' ? 'Added'
                    : action === 'PASSWORD_SET' ? 'Set'
                    : action === 'SESSIONS_ENDED' ? 'Ended'
                    : action === 'MFA_RESET' ? 'Reset'
                    : action === 'PICTURE_REMOVED' ? 'Removed'
                      : action === 'TOKEN_REVOKED' ? 'Revoked'
                        : 'New'}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(d => {
              const before = formatValue(d.before)
              const after  = shownAfter(action, d)
              return (
                <tr key={d.field}>
                  <th scope="row">{d.field}</th>
                  {!oneSided && (
                    <td className="trail-diff-before">
                      {before === null ? <EmptyValue label="Not set" /> : before}
                    </td>
                  )}
                  <td className="trail-diff-after">
                    {action === 'DELETE'
                      ? (before === null ? <EmptyValue label="Not set" /> : before)
                      : (after === null ? <EmptyValue label="Cleared" /> : after)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )

  return (
    <div className="trail-diff">
      <div className="expand-heading-row">
        <div className="context-panel-section-label">{heading}</div>
        {rows.length > 0 && <ExpandButton tip="Expand table" name={heading} corner={false} onClick={() => setExpanded(true)} />}
      </div>
      {table}
      {expanded && (
        <Modal
          title={titleCase(heading)}
          subject={subject}
          icon={<IconMaximize2 size={18} />}
          size="window"
          onClose={() => setExpanded(false)}
          dismiss="Close"
          closeOnOverlay
        >
          {table}
        </Modal>
      )}
    </div>
  )
}

/**
 * The unabridged snapshots, shut by default. The diff answers what changed; this answers prove it.
 */
function RawSnapshots({ event }) {
  const dump = (value) => {
    try { return JSON.stringify(value, null, 2) } catch { return String(value) }
  }
  return (
    <details className="trail-raw">
      <summary className="trail-raw-summary">Raw audit payload</summary>
      <div className="trail-raw-body">
        <div className="trail-raw-label">old_data</div>
        <pre className="trail-raw-json">{event.old_data ? dump(event.old_data) : 'null'}</pre>
        <div className="trail-raw-label">new_data</div>
        <pre className="trail-raw-json">{event.new_data ? dump(event.new_data) : 'null'}</pre>
      </div>
    </details>
  )
}

/**
 * Every filter and the open event are query parameters. A hand-over from another page is an
 * address with the entity's id in the search, which matches ids as well as names, and its kind
 * (routes.js `trailUrl`), so every control still works and Clear filters clears it. `hasPermission` is
 * the rail's, for a page a record opens on that a permission gates (Approvals); without it, every
 * permission counts as held.
 */
export function AuditTrailTab({ userRole, showToast, hasPermission = ALLOW_ALL }) {
  // The kinds this role may ask for. The database policy decides what comes back; this decides
  // what is offered, so the two agree on which lanes exist for a Shopfloor_Manager.
  const entityTypes = useMemo(() => auditTrailEntityTypesFor(userRole), [userRole])
  const allowedKinds = useMemo(() => new Set(entityTypes.map(e => e.kind)), [entityTypes])
  // Raw, from the API. `events` below is the displayed set, and every consumer reads that one so
  // the purged filter applies everywhere.
  const [allEvents, setAllEvents]     = useState([])
  // Whether to include events whose entity is no longer in the database. Hidden by default, and
  // phrased as Show so the resting control is unlit, like the Gateways and Cells toggles.
  const [showPurged, setShowPurged]   = useUrlState('deleted', false)
  // Set once the entity lookups have landed; until then every id looks absent. Stays false if they
  // fail: unable to tell purged from live means hide nothing.
  const [lookupsLoaded, setLookupsLoaded] = useState(false)
  // The subset of DELETABLE_KINDS whose lookup actually landed, which is the set that may be called
  // deleted and hidden. Narrower than the constant whenever a tolerated lookup failed.
  const [loadedKinds, setLoadedKinds] = useState(EMPTY_KINDS)
  const [loading, setLoading]         = useState(true)
  // The three list filters, each any of its values (`?type=GATEWAY,DEVICE`); one value from an
  // older link is a list of one. The kinds offered are the role's.
  const [entityTypeFilter, setEntityTypeFilter] = useUrlList('type', NONE, { allowed: entityTypes.map(e => e.kind) })
  const [nameFilter, setNameFilter]   = useUrlState('search')
  const [actionFilter, setActionFilter] = useUrlList('action', NONE, { allowed: ACTION_VALUES })
  // Whose changes: the user ids the trail stamps in `changed_by`, people's or machine identities'.
  // Any id is kept, listed or not: the database's policies decide which of their rows come back.
  const [changedBy, setChangedBy] = useUrlList('changed_by', NONE, { allowed: isUuid })
  // The classes the legend's toggles choose (`?class=lifecycle,read`), any of them; none is all.
  const [classFilter, setClassFilter] = useUrlList('class', NONE, { allowed: AUDIT_TRAIL_CLASSES })
  // All time is the default: most arrivals are a handover for one entity whose last edit may be
  // years old, and any window would answer that with an empty timeline.
  const [timeWin, setTimeWin] = useTimeWindow({ ranges: TIME_PRESETS, allTime: true, fallback: ALL_TIME })
  const [devices, setDevices]         = useState([])
  const [gateways, setGateways]       = useState([])
  const [cells, setCells]             = useState([])
  const [areas, setAreas]             = useState([])
  const [schemas, setSchemas] = useState([])
  // The metrics, which name the lane a further semantic id is filed in: its entity is the metric.
  const [metrics, setMetrics] = useState([])
  // Empty for a role that may not ask, which is also a role that cannot see the lane.
  const [userAccounts, setUserAccounts] = useState([])
  // Principal id -> `machine_principals` row, for the same roles as the accounts above.
  const [machinePrincipals, setMachinePrincipals] = useState(() => new Map())
  // entity_directory's rows a record is opened by (api.trailDirectory()), by `${kind}:${id}`.
  const [directory, setDirectory] = useState(() => new Map())
  // The event whose drawer is open, in the address as `?event=`.
  const [selectedEventId, setSelectedEventId] = useUrlState('event')
  // Timeline or List, in the address as `?view=list`; the timeline is the default. Both draw one read.
  const [view, setView] = useUrlState('view', 'timeline', { allowed: VIEW_IDS })
  const listView = view === 'list'
  // The List view's sort, on Time alone, which the read asks the server for. The timeline is always
  // newest first, and so is the list unsorted, so a switch between the two reads nothing again.
  const sort = useTableSort(LIST_SORT, { active: listView })
  const oldestFirst = listView && sort.column === 'time' && !sort.descending

  /* A runtime override, falling back to the constant above, which is what a stack whose Settings
     were never touched runs on. */
  const pollSeconds = useSetting('ui.audit_trail_poll_seconds', DEFAULT_POLL_SECONDS)

  useEffect(() => {
    // Cells, gateways, devices and schemas are joined here so the log can be searched by name; the
    // audit row stores only `entity_id`. Absence from this map is also what marks an entity as
    // deleted, so every audited table must be fetched.
    //
    // A TOLERATED LOOKUP RESOLVES TO null WHEN IT FAILED, which `[]` cannot say: an empty list and
    // a refused request are the same value and opposite facts, and reading the second as the first
    // would call every live entity of that kind deleted and then hide it. `loadedKinds` below
    // admits only the kinds whose own lookup landed.
    // A thunk rather than a promise, so a lookup that throws before it returns one (an api method
    // the build does not have) is tolerated the same way as one that rejects.
    const tolerated = (f) => Promise.resolve().then(f).then(r => r || []).catch(() => null)
    Promise.all([
      api.get('/api/v1/devices'),
      api.get('/api/v1/gateways'),
      api.get('/api/v1/cells'),
      // Tolerated rather than required: this page must not fail to load because one lookup did,
      // and the uuid fallback below is exactly the behaviour that was there before.
      tolerated(() => api.get('/api/v1/schemas')),
      tolerated(() => api.get('/api/v1/areas')),
      // A role-assignment row is about a person: `log_role_assignment()` keys it by `user_id`, and
      // this is the only way to turn that into anybody. It refuses a Shopfloor_Manager or an
      // Operator, who cannot see the lane either, so the empty list they fall back to names
      // nothing they were going to be shown.
      tolerated(() => api.listUserAccounts()),
      // The names Administrators gave the machine identities they created on the Access Control
      // page. Same readers as the accounts above, same fallback.
      tolerated(() => api.listMachinePrincipalNames()),
      tolerated(() => api.get('/api/v1/metric-catalog')),
      // What a record is opened by where its page finds it by another id, and the retired, which only
      // the Entities page lists. Without it those records stay text.
      tolerated(() => api.trailDirectory()),
    ])
      .then(([d, g, c, sc, ar, us, mp, mc, dir]) => {
        setDirectory(new Map((dir || []).map(row => [`${row.kind}:${row.id}`, row])))
        setDevices(d); setGateways(g); setCells(c); setSchemas(sc || []); setAreas(ar || [])
        setMetrics(Array.isArray(mc) ? mc : [])
        setUserAccounts(us || [])
        setMachinePrincipals(mp instanceof Map ? mp : new Map())
        // Subtracted from the constant, never listed again. The required three landed or this
        // branch did not run, so only the tolerated lookups can take a kind away.
        const unanswerable = new Set([!sc && 'SCHEMA', !ar && 'AREA'].filter(Boolean))
        setLoadedKinds(new Set([...DELETABLE_KINDS].filter(k => !unanswerable.has(k))))
        setLookupsLoaded(true)
      })
      .catch(() => {})
  }, [])

  /**
   * entity_id -> `{ name, qualifier }`, across every audited table this page can look one up in.
   *
   * Structured rather than composed: a schema's `version` is what separates one member of a lineage
   * from another, and at the end of a composed string a fixed-width label ellipsises it away. The
   * lane draws it as its own element; `entityNames` below composes it for every other reader.
   *
   * What is in here also decides deletion: `DELETABLE_KINDS` reads it to tell an absence that means
   * "gone" from one that means "nothing ever looked this kind up".
   */
  const entityIdentities = useMemo(() => {
    const m = new Map()
    for (const ar of areas)   m.set(ar.area_id, { name: ar.area_name })
    for (const c of cells)    m.set(c.cell_id, { name: c.cell_name })
    for (const g of gateways) m.set(g.gateway_id, { name: g.gateway_name })
    for (const d of devices)  m.set(d.asset_id, { name: d.asset_name })
    for (const mc of metrics) if (mc?.metric_uuid) m.set(mc.metric_uuid, { name: mc.name })
    for (const sc of schemas) {
      const id = sc.id || sc.schema_uuid
      if (id) m.set(id, {
        name: sc.schema_name,
        qualifier: sc.version ? `v${sc.version}` : undefined,
      })
    }
    // A person: their display name with the email beside it, since two people can share a name, or
    // the email alone. An account with neither falls through to the id.
    for (const u of userAccounts) {
      if (!u?.user_id) continue
      if (u.display_name) m.set(u.user_id, { name: u.display_name, email: u.email || undefined })
      else if (u.email) m.set(u.user_id, { name: u.email })
    }
    // Machine identities come from two places: the pinned ones are named by the dashboard's own
    // registry, and one created on the Access Control page has a `machine_principals` row. An id
    // in neither keeps its uuid, so unknown ones are not all drawn as one lane.
    for (const [id, meta] of Object.entries(KNOWN_PRINCIPALS)) {
      if (meta?.name) m.set(id, { name: meta.name })
    }
    for (const [id, row] of machinePrincipals) {
      if (row?.name && !m.has(id)) m.set(id, { name: row.name })
    }
    return m
  }, [areas, cells, gateways, devices, metrics, schemas, userAccounts, machinePrincipals])

  /**
   * The same thing as one string per id, which is what the search, the export, the drawer title and
   * the causation list all want. Derived rather than built a second time, so the two cannot drift.
   */
  const entityNames = useMemo(() => {
    const m = new Map()
    for (const [id, v] of entityIdentities) {
      if (!v.name) continue
      const named = v.qualifier ? `${v.name} ${v.qualifier}` : v.name
      m.set(id, v.email ? `${named} (${v.email})` : named)
    }
    return m
  }, [entityIdentities])

  /**
   * Who Changed by offers: the people `list_user_accounts()` returned, by name and current address,
   * and the machine identities by name, from the registry and `machine_principals`. Empty lists for
   * a role that may read neither.
   */
  const actorOptions = useMemo(() => {
    const byLabel = (a, b) => a.label.localeCompare(b.label)
    const people = userAccounts
      .filter(u => u?.user_id)
      .map(u => ({
        id: u.user_id,
        label: u.display_name ? `${u.display_name}${u.email ? ` (${u.email})` : ''}` : (u.email || u.user_id),
      }))
      .sort(byLabel)
    const machines = new Map()
    for (const [id, meta] of Object.entries(KNOWN_PRINCIPALS)) if (meta?.name) machines.set(id, meta.name)
    for (const [id, row] of machinePrincipals) if (row?.name && !machines.has(id)) machines.set(id, row.name)
    return { people, machines: [...machines].map(([id, label]) => ({ id, label })).sort(byLabel) }
  }, [userAccounts, machinePrincipals])

  /** A chosen actor as the chip and the list say them, or the id where nothing here names them. */
  const actorName = (id) =>
    [...actorOptions.people, ...actorOptions.machines].find(o => o.id === id)?.label || id
  /** What the chip says: the one actor, or the first and how many more. */
  const changedByWords = changedBy.length === 0 ? ''
    : changedBy.length === 1 ? actorName(changedBy[0])
      : `${actorName(changedBy[0])} and ${changedBy.length - 1} more`

  /**
   * Changed by's values: People, then Machine identities, then any id from a link that neither list
   * holds, so the list still shows it.
   */
  const changedByOptions = useMemo(() => {
    const listed = new Set([...actorOptions.people, ...actorOptions.machines].map(o => o.id))
    return [
      ...actorOptions.people.map(o => ({ value: o.id, label: o.label, group: 'People' })),
      ...actorOptions.machines.map(o => ({ value: o.id, label: o.label, group: 'Machine identities' })),
      ...changedBy.filter(id => !listed.has(id)).map(id => ({ value: id, label: id, group: 'Not listed' })),
    ]
  }, [actorOptions, changedBy])

  // Deleted entities: in the log, absent from every live table. The list endpoints do not filter
  // `is_archived`, so absent means gone rather than retired. The server counts them over everything
  // the filters select, not over the page; null means it did not say, which must not render as zero.
  const [serverPurgedCount, setServerPurgedCount] = useState(null)
  // How many events match the current filters in total, so the page can say what fraction of them
  // it is holding. Null when the response carries none: the counts then name the loaded events.
  const [totalMatching, setTotalMatching] = useState(null)
  // How many entities those events are about, each once, from the server; null when it did not say.
  const [matchingEntities, setMatchingEntities] = useState(null)
  // Whether the row limit bit, which the page cannot tell otherwise.
  const [truncated, setTruncated] = useState(false)
  // Each class's, kind's and action's events under every filter but its own, from the first page and
  // the poll: `{ class, entity_type, action }`, or null where the response carried none.
  const [counts, setCounts] = useState(null)

  /** Entity's counts by kind (the server keys them by table) and Action's, or undefined before any. */
  const kindCounts = useMemo(() => (counts?.entity_type
    ? Object.fromEntries(Object.entries(counts.entity_type).map(([t, n]) => [ENTITY_KIND_BY_TABLE[t] || t, n]))
    : undefined), [counts])
  const actionCounts = counts?.action || undefined

  /**
   * What each list offers: a value that can occur with the other lists' choices, by the map; one
   * that did occur, which the counts show; and one that is chosen. A chosen value that can do
   * neither stays, with a note saying what it cannot occur with, so the empty timeline explains
   * itself. With nothing chosen in Entity, an action is one this role's kinds can have.
   */
  const allowedTables = useMemo(() => new Set(entityTypes.map(e => e.table)), [entityTypes])
  const chosenTables = useMemo(
    () => new Set(entityTypeFilter.map(k => ENTITY_TABLE_BY_KIND[k]).filter(Boolean)), [entityTypeFilter])

  /** Entity's values: the kinds this role may ask for, under the groups the timeline's sections fall in. */
  const kindOptions = useMemo(() => {
    const fits = new Set(ACTION_ROWS
      .filter(r => rowFits(r, { tables: allowedTables, actions: actionFilter, classes: classFilter }))
      .map(r => r.table))
    const note = (table) => (
      actionFilter.length && !ACTION_ROWS.some(r => r.table === table && actionFilter.includes(r.action))
        ? `not with ${oneOrThese(actionFilter, a => AUDIT_TRAIL_ACTIONS[a] || a, 'actions')}`
        : `never ${oneOrThese(classFilter, c => MARKERS[c].label, 'classes')}`)
    return AUDIT_TRAIL_ENTITY_GROUPS.flatMap(g => entityTypes
      .filter(e => e.group === g.id)
      .filter(e => fits.has(e.table) || (kindCounts?.[e.kind] ?? 0) > 0 || entityTypeFilter.includes(e.kind))
      .map(e => ({
        value: e.kind, label: e.label, group: g.label,
        ...(fits.has(e.table) || (kindCounts?.[e.kind] ?? 0) > 0 ? {} : { note: note(e.table) }),
      })))
  }, [entityTypes, allowedTables, actionFilter, classFilter, kindCounts, entityTypeFilter])

  /** Action's values, under their groups, narrowed by the kinds and the classes chosen. */
  const actionOptions = useMemo(() => {
    const tables = chosenTables.size ? chosenTables : allowedTables
    const fits = new Set(ACTION_ROWS
      .filter(r => rowFits(r, { tables, actions: NONE, classes: classFilter }))
      .map(r => r.action))
    const kindLabel = (table) => AUDIT_TRAIL_ENTITY_TYPES.find(e => e.table === table)?.label || table
    const note = (action) => (
      chosenTables.size && !ACTION_ROWS.some(r => r.action === action && chosenTables.has(r.table))
        ? `not with ${oneOrThese([...chosenTables], kindLabel, 'kinds')}`
        : !ACTION_ROWS.some(r => r.action === action && allowedTables.has(r.table))
          ? 'not in a lane you can read'
          : `never ${oneOrThese(classFilter, c => MARKERS[c].label, 'classes')}`)
    return ACTION_OPTIONS
      .filter(o => fits.has(o.value) || (actionCounts?.[o.value] ?? 0) > 0 || actionFilter.includes(o.value))
      .map(o => (fits.has(o.value) || (actionCounts?.[o.value] ?? 0) > 0 ? o : { ...o, note: note(o.value) }))
  }, [chosenTables, allowedTables, classFilter, actionCounts, actionFilter])

  /**
   * How many deleted entities the current filters cover. The server's count wins; a response without
   * one (an older API, or a bare-array fixture) falls back to counting the page, never to zero,
   * which would hide the control that reveals them.
   */
  const purgedEntityCount = useMemo(() => {
    if (serverPurgedCount !== null) return serverPurgedCount
    if (!lookupsLoaded) return 0
    // Distinct entities, not events, and scoped to `loadedKinds` like the filter: a kind nothing can
    // answer for is unnamed, not deleted, and counting it would draw a control that reveals
    // nothing.
    const seen = new Set()
    for (const e of allEvents) {
      if (loadedKinds.has(entityKind(e.entity_type)) && !entityNames.has(e.entity_id)) {
        seen.add(e.entity_id)
      }
    }
    return seen.size
  }, [serverPurgedCount, allEvents, entityNames, lookupsLoaded, loadedKinds])

  /**
   * What the page renders. Deleted entities are hidden by default. `audit_trail_page()` applies
   * the same rule as a predicate before the row limit; this client-side filter covers a response
   * that was not filtered.
   */
  const events = useMemo(() => {
    if (showPurged || !lookupsLoaded) return allEvents
    // The same set that decides the "deleted" flag, so the two cannot disagree about a kind.
    return allEvents.filter(e => loadedKinds.has(entityKind(e.entity_type))
      ? entityNames.has(e.entity_id)
      : true)
  }, [allEvents, entityNames, showPurged, lookupsLoaded, loadedKinds])

  /**
   * The counts the page renders, derived here so the foot and the Export button cannot end up
   * describing different sets.
   */
  const eventRatio = countRatio(events.length, totalMatching)
  const hasMoreToLoad = isPartial(events.length, totalMatching)

  /**
   * The search, sent as the typed text. `p_search` reads the same fields the lane label falls back
   * to, and the further ids an entity goes by, so a deleted entity is found by its name or any of
   * them. It is a database predicate rather than a filter over the page, so the row limit applies to
   * rows that will be shown, as with the action filter and the time range.
   */
  const search = nameFilter.trim()

  /** Where the next page starts; null at the end, which is the only end-of-data signal. */
  const [nextCursor, setNextCursor] = useState(null)
  // Mirrored for the poll, which reads on from the end oldest first once no cursor is left.
  const nextCursorRef = useRef(null)
  useEffect(() => { nextCursorRef.current = nextCursor }, [nextCursor])
  const [loadingMore, setLoadingMore] = useState(false)

  /** What the foot counts against: the whole match, or, without one, another page while a cursor exists. */
  const footTotal = typeof totalMatching === 'number'
    ? totalMatching
    : events.length + (nextCursor ? PAGE_SIZE : 0)
  /** What the foot's total is about ("for 57 entities"), once the server has counted them. */
  const footAbout = matchingEntities === null ? undefined : `for ${countWords(matchingEntities, 'entity', 'entities')}`

  /**
   * The loaded events, mirrored into a ref so the poll can merge without putting `allEvents` in
   * `load`'s dependencies, which would restart the interval on every fetch.
   */
  const allEventsRef = useRef([])
  useEffect(() => { allEventsRef.current = allEvents }, [allEvents])

  /** A page's address; `order` is the read's, oldest first where the List view's Time asks for it. */
  const buildUrl = useCallback((cursor, { order = oldestFirst } = {}) => {
    let url = `/api/v1/audit-trail?limit=${PAGE_SIZE}`
    if (order) url += '&order=oldest'
    // Each list as one comma-separated parameter, which api.js sends as an array.
    if (entityTypeFilter.length) url += `&entity_type=${encodeURIComponent(entityTypeFilter.join(','))}`
    if (actionFilter.length)     url += `&action=${encodeURIComponent(actionFilter.join(','))}`
    if (changedBy.length)        url += `&changed_by=${encodeURIComponent(changedBy.join(','))}`
    if (classFilter.length)      url += `&class=${encodeURIComponent(classFilter.join(','))}`
    // The counts come with the first page; a later one cannot change them.
    if (!cursor)                 url += '&counts=true'
    if (search)           url += `&search=${encodeURIComponent(search)}`
    // Measured at fetch time, so a rolling window or today does not go stale under the poll.
    const { since, until } = timeWindow(timeWin)
    if (since) url += `&since=${encodeURIComponent(since)}`
    if (until) url += `&until=${encodeURIComponent(until)}`
    if (showPurged) url += '&include_purged=true'
    // Both halves or neither: `recorded_at` is not unique (one transaction's rows share a
    // `now()`), so the id is what makes the position exact. The page goes on past it in its order.
    if (cursor && cursor.recorded_at && cursor.id != null) {
      const side = order ? 'after' : 'before'
      url += `&${side}_recorded_at=${encodeURIComponent(cursor.recorded_at)}`
      url += `&${side}_id=${encodeURIComponent(cursor.id)}`
    }
    return url
  }, [entityTypeFilter, actionFilter, changedBy, classFilter, search, timeWin, showPurged, oldestFirst])

  /** When the loaded events were asked for: where a rolling window, or today, is measured from. */
  const [askedAt, setAskedAt] = useState(() => Date.now())

  /**
   * Bumped whenever the loaded list is replaced, by a new filter or by a poll that starts it again.
   * A page asked for before that belongs to the old list, and is dropped when it lands.
   */
  const listGen = useRef(0)
  /** Set when a page the trail asked for by itself failed or added nothing, so it stops asking. */
  const [pagingHalted, setPagingHalted] = useState(false)

  const load = useCallback((isInitial = false) => {
    if (isInitial) {
      listGen.current += 1
      setLoading(true)
      setLoadingMore(false)
      setPagingHalted(false)
    }
    const gen = listGen.current
    const asked = Date.now()
    // Oldest first, new events come after the newest one held. Once the end is loaded the poll reads
    // on from it, with the counts, and appends what it finds; short of the end it reads the first
    // page for the figures alone, as Show more reaches the new events in turn.
    const tail = !isInitial && oldestFirst && !nextCursorRef.current ? allEventsRef.current.at(-1) : null
    api.get(tail ? `${buildUrl({ recorded_at: tail.timestamp, id: tail.event_id })}&counts=true` : buildUrl(null))
      // `d` is the event array carrying the page-level counts as properties. A fixture that
      // resolves a bare array reports no deleted entities and no truncation.
      .then(d => {
        if (gen !== listGen.current) return
        setAskedAt(asked)
        const fresh = Array.isArray(d) ? d : []
        const held = allEventsRef.current
        // The poll merges into the loaded pages rather than replacing them: a reader six pages back
        // must not lose five of them every minute.
        const { events, reset } = isInitial || held.length === 0
          ? { events: fresh, reset: true }
          : !oldestFirst
            ? mergeFirstPage(held, fresh)
            : { events: tail ? appendAfter(held, fresh) : held, reset: false }
        setAllEvents(events)
        setServerPurgedCount(typeof d?.purgedAssets === 'number' ? d.purgedAssets : null)
        // Outside the `reset` guard below, like the purged count and for the same reason: both are
        // facts about everything the filters select, so a poll's answer is the current one whether
        // or not it replaced the list.
        setTotalMatching(typeof d?.totalMatching === 'number' ? d.totalMatching : null)
        setMatchingEntities(typeof d?.matchingEntities === 'number' ? d.matchingEntities : null)
        setCounts(d?.counts && typeof d.counts === 'object' ? d.counts : null)
        // Only when the list was replaced. After a merge the cursor still points past the oldest
        // row held.
        if (reset) {
          if (!isInitial) {
            listGen.current += 1
            setLoadingMore(false)
            setPagingHalted(false)
          }
          setNextCursor(d?.nextCursor || null)
          setTruncated(Boolean(d?.truncated))
        } else if (tail) {
          // Read on from the end, so its cursor is where the next page starts, if one does.
          setNextCursor(d?.nextCursor || null)
          setTruncated(Boolean(d?.truncated))
        }
        setLoading(false)
      })
      .catch(() => { if (gen === listGen.current) setLoading(false) })
  }, [buildUrl, oldestFirst])

  /**
   * One more page, appended. Deduped because a poll can land between the click and the response,
   * and the keyset cursor is a table position, so a row can arrive by both routes.
   */
  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return
    const gen = listGen.current
    setLoadingMore(true)
    api.get(buildUrl(nextCursor))
      .then(d => {
        if (gen !== listGen.current) return
        const page = Array.isArray(d) ? d : []
        const held = new Set(allEventsRef.current.map(e => e.event_id))
        const added = page.filter(e => !held.has(e.event_id))
        setAllEvents(prev => {
          const seen = new Set(prev.map(e => e.event_id))
          return [...prev, ...page.filter(e => !seen.has(e.event_id))]
        })
        setNextCursor(d?.nextCursor || null)
        setTruncated(Boolean(d?.truncated))
        // A page that adds nothing yet names another would have the window's loop ask forever.
        if (added.length === 0 && d?.nextCursor) setPagingHalted(true)
        // `purgedAssets` and `totalMatching` are counted over the whole match, so page one's
        // answer already stands and the poll keeps it current.
        setLoadingMore(false)
      })
      .catch(() => {
        if (gen !== listGen.current) return
        setLoadingMore(false)
        setPagingHalted(true)
      })
  }, [nextCursor, loadingMore, buildUrl])

  const rangeIsFiltering = timeWin.kind !== 'all'

  /**
   * The controls in the Filters popover that are off their default; its own Clear resets them.
   * Showing deleted entities is the deviation, so Clear returns them to hidden.
   */
  const popoverFilterCount = (entityTypeFilter.length ? 1 : 0) + (actionFilter.length ? 1 : 0) +
    (changedBy.length ? 1 : 0) + (showPurged ? 1 : 0)

  const activeFilterCount = popoverFilterCount + (nameFilter ? 1 : 0) + (rangeIsFiltering ? 1 : 0)
    + (classFilter.length ? 1 : 0)

  const clearPopoverFilters = () => {
    setEntityTypeFilter([]); setActionFilter([]); setChangedBy([]); setShowPurged(false)
  }

  /**
   * Load every row one transaction wrote, by searching its id.
   *
   * The entity, action and class filters are cleared because one act crosses all three: an approval
   * writes an UPDATE on the entity it changed and a PROPOSAL_APPLIED row, and any of them would hide
   * half of it. Changed by is cleared too, so a row another actor wrote in the transaction is not
   * hidden. Deleted entities are shown for the same reason: a delete's own row is about an entity
   * no live table holds, and `transaction_rows` counts it. The time window is kept: the rows share
   * one `recorded_at`, so a window holding this event holds its siblings.
   */
  const showWholeTransaction = (causationId) => {
    setNameFilter(String(causationId))
    setEntityTypeFilter([])
    setActionFilter([])
    setClassFilter([])
    setChangedBy([])
    setShowPurged(true)
  }

  const resetFilters = () => {
    setEntityTypeFilter([]); setNameFilter(''); setActionFilter([]); setChangedBy([]); setClassFilter([])
    setTimeWin(ALL_TIME); setShowPurged(false)
  }

  /** A legend toggle: its class added to the chosen ones, or taken away. None chosen is every class. */
  const toggleClass = (kind) => setClassFilter(
    AUDIT_TRAIL_CLASSES.filter(c => (c === kind ? !classFilter.includes(c) : classFilter.includes(c))))

  useEffect(() => {
    load(true)
  }, [load])

  /**
   * A fixed poll. `load(false)`: the initial flag swaps the timeline for a spinner, which would
   * flicker every minute. Safe with the drawer open, because `selected` is resolved from `events`
   * on every render. Rebuilt whenever `load` changes, so the timer measures from the most recent
   * fetch.
   */
  useEffect(() => {
    // Guarded: a setting of 0 or less would fire as fast as the event loop allows.
    const seconds = Number(pollSeconds) > 0 ? Number(pollSeconds) : DEFAULT_POLL_SECONDS
    const timer = setInterval(() => load(false), seconds * 1000)
    return () => clearInterval(timer)
  }, [load, pollSeconds])

  /**
   * A bounded window loads every event in it, a page at a time, until no page is left or the cap
   * is reached; All time loads a page and offers Show more. Each page runs this again, as it moves
   * the cursor and `loadingMore`.
   */
  const boundedWindow = timeWin.kind !== 'all'
  const capReached = allEvents.length >= WINDOW_EVENT_CAP
  const windowPaging = boundedWindow && !!nextCursor && !pagingHalted && !capReached
  useEffect(() => {
    if (windowPaging && !loading && !loadingMore) loadMore()
  }, [windowPaging, loading, loadingMore, loadMore])

  /** event_id -> { diff, kind }: the diff the drawer and the CSV read, and the class the server named. */
  const analysis = useMemo(() => {
    const m = new Map()
    for (const e of events) {
      const diff = diffFields(e.old_data, e.new_data)
      m.set(e.event_id, { diff, kind: markerOf(e) })
    }
    return m
  }, [events])

  /**
   * One lane per audited entity, busiest first; ties break on the label so the order is stable
   * between refreshes.
   */
  const lanes = useMemo(() => {
    const byEntity = new Map()
    for (const e of events) {
      const key = laneKeyOf(e)
      if (!byEntity.has(key)) {
        byEntity.set(key, { key, kind: entityKind(laneTableOf(e)), entityId: e.entity_id, events: [] })
      }
      byEntity.get(key).events.push(e)
    }
    const named = [...byEntity.values()]
      .map(lane => ({
        ...lane,
        ...resolveLaneName(lane.entityId, lane.events, entityIdentities, {
          // Until a kind's lookup lands every id of it looks absent, so nothing may be called
          // deleted yet. Empty until then, and permanently short of a kind whose lookup failed.
          canTellDeleted: loadedKinds.has(lane.kind),
        }),
      }))

    // An act's lane shares its subject's name with every other act on that subject, so it says
    // when it began. To the second only where two acts of one subject began in the same minute.
    // A window's length does not move with the clock, so now is as good as when it was asked for.
    // 25 hours, so a day that ends summer time still counts as one.
    const { start, end } = windowBounds(timeWin, Date.now())
    const withinDay = Boolean(start && end && end - start <= 25 * 60 * 60 * 1000)
    const acts = named.filter(lane => lane.name && !lane.qualifier &&
      ACT_TABLES.has(String(lane.events[0]?.entity_type || '').toLowerCase()))
    const minuteOf = new Map(acts.map(lane => [lane, actStartedAt(lane.events)]).filter(([, ms]) => ms !== null))
    const sameMinute = new Map()
    for (const [lane, ms] of minuteOf) {
      const key = `${lane.events[0].entity_type}|${lane.name}|${startedWords(ms, { withinDay })}`
      sameMinute.set(key, (sameMinute.get(key) || 0) + 1)
    }
    for (const [lane, ms] of minuteOf) {
      const key = `${lane.events[0].entity_type}|${lane.name}|${startedWords(ms, { withinDay })}`
      lane.qualifier = startedWords(ms, { withinDay, seconds: sameMinute.get(key) > 1 })
      lane.startedAt = ms
    }

    return named.sort((a, b) =>
      b.events.length - a.events.length ||
      String(a.name || a.entityId).localeCompare(String(b.name || b.entityId)) ||
      (a.startedAt ?? 0) - (b.startedAt ?? 0))
  }, [events, entityIdentities, loadedKinds, timeWin])

  /** The kinds whose sections this viewer closed, remembered in this browser. */
  const [closedSections, setClosedSections] = useState(readClosedSections)

  /**
   * Every lane, grouped into sections. A known kind keeps its order and icon when this role may ask
   * for it; a lane of a known kind outside `allowedKinds` is dropped, because the role could not
   * have read its rows. Every other kind gets a section of its own with the fallback icon. Empty
   * sections are omitted. `open` is false for a section the viewer closed.
   */
  const sections = useMemo(() => {
    const known = SECTIONS
      .filter(s => allowedKinds.has(s.kind))
      .map(s => ({ ...s, lanes: lanes.filter(l => l.kind === s.kind) }))
      .filter(s => s.lanes.length > 0)

    const claimed = new Set(SECTIONS.map(s => s.kind))
    const leftovers = [...new Set(lanes.map(l => l.kind).filter(k => !claimed.has(k)))]
      .sort()
      .map(kind => ({
        kind,
        // The raw kind, uppercased: it reads as a gap to close rather than a considered label.
        label: kind,
        Icon: FALLBACK_SECTION_ICON,
        lanes: lanes.filter(l => l.kind === kind)
      }))

    return [...known, ...leftovers].map(s => ({ ...s, open: !closedSections.has(s.kind) }))
  }, [lanes, allowedKinds, closedSections])

  /** Every lane in section order, and the ones an open section draws: what ↑ and ↓ move through. */
  const allLanes = useMemo(() => sections.flatMap(s => s.lanes), [sections])
  const drawnLanes = useMemo(() => sections.flatMap(s => (s.open ? s.lanes : [])), [sections])
  const laneByKey = useMemo(() => new Map(allLanes.map(l => [l.key, l])), [allLanes])
  /** Every lane by key, a section's or not, which the List view names an event's entity from. */
  const laneOf = useMemo(() => new Map(lanes.map(l => [l.key, l])), [lanes])

  /** Opens or closes sections by kind; a press on a heading, Expand all and Collapse all. */
  const setSectionsOpen = useCallback((kinds, open) => setClosedSections(prev => {
    const next = new Set(prev)
    for (const kind of kinds) { if (open) next.delete(kind); else next.add(kind) }
    return next
  }), [])
  useEffect(() => { writeClosedSections(closedSections) }, [closedSections])

  /** The id of the box holding a section's lanes, which its heading controls. */
  const sectionIdBase = useId()
  const sectionLanesId = (kind) => `${sectionIdBase}-lanes-${kind.replace(/[^A-Za-z0-9]+/g, '-')}`

  /**
   * The x-axis extent: the time window's, so the axis reads as the control does and today runs on
   * past now. All time has no bounds, so its extent is the events'.
   */
  const domain = useMemo(() => {
    const { start, end } = windowBounds(timeWin, askedAt)
    if (start && end && end > start) {
      return { min: start.getTime(), max: end.getTime(), span: end.getTime() - start.getTime() }
    }
    const stamps = events
      .map(e => new Date(e.timestamp).getTime())
      .filter(Number.isFinite)
    if (stamps.length === 0) return null
    let min = Math.min(...stamps)
    let max = Math.max(...stamps)
    // A single instant has no extent; pad it by an hour so the marker lands mid-track.
    if (max === min) { min -= 30 * 60 * 1000; max += 30 * 60 * 1000 }
    return { min, max, span: max - min }
  }, [events, timeWin, askedAt])

  /** Fraction of the track, 0..1, for a timestamp. */
  const fractionFor = useCallback((timestamp) => {
    if (!domain) return 0.5
    const t = new Date(timestamp).getTime()
    if (!Number.isFinite(t)) return 0.5
    return Math.min(1, Math.max(0, (t - domain.min) / domain.span))
  }, [domain])

  // The track carries 14px of padding at each end so extreme markers are not clipped; positions are
  // a calc against the padded width. Takes a fraction, because a cluster badge sits at the mean of
  // its members' positions. THE ONE FORMULA for everything placed along the time axis: markers,
  // badges, ticks and gridlines all go through it, so a tick and the line under it cannot drift
  // apart.
  const offsetForFraction = (f) => `calc(14px + (100% - 28px) * ${f})`

  /* The track's rendered width, which the ticks are chosen for and which says which markers
     collide: the threshold is in pixels and the track is `flex: 1`. Measured on the axis track, as
     History's axes are; every track shares its width. jsdom reports 0, which disables clustering. */
  const [axisTrackRef, trackWidth] = useTrackWidth()

  /**
   * lane.key to the items its track draws, for the lanes of open sections. Computed here because
   * the legend also needs the badge count. Per lane, because a collision is only within one row.
   */
  const laneClusters = useMemo(() => {
    const m = new Map()
    for (const lane of drawnLanes) {
      m.set(lane.key, clusterEvents(lane.events, (e) => fractionFor(e.timestamp), trackWidth))
    }
    return m
  }, [drawnLanes, fractionFor, trackWidth])

  /**
   * A closed section's kind to the items its heading's track draws: every event of its lanes on one
   * track, clustered as a lane's are, so a burst across twelve devices is one badge.
   */
  const summaryClusters = useMemo(() => {
    const m = new Map()
    for (const section of sections) {
      if (section.open) continue
      const all = section.lanes.flatMap(l => l.events)
      m.set(section.kind, clusterEvents(all, (e) => fractionFor(e.timestamp), trackWidth))
    }
    return m
  }, [sections, fractionFor, trackWidth])

  /**
   * How many badges are drawn, on lanes and summary tracks, which the legend's Grouped entry counts.
   * Badges rather than the events inside them; that number is on each badge.
   */
  const clusterCount = useMemo(
    () => [...laneClusters.values(), ...summaryClusters.values()]
      .reduce((n, items) => n + items.filter(i => i.isCluster).length, 0),
    [laneClusters, summaryClusters]
  )

  // Round local times, as many as keep apart across the track less its two 14px end paddings, as
  // History's axes take them. The full timestamp is always one hover away.
  const ticks = useMemo(() => {
    if (!domain) return []
    return timelineTicks(domain.min, domain.max, Math.max(0, trackWidth - 28))
      .map(({ at, f, label, align }) => ({ at, f, label, align, title: new Date(at).toLocaleString() }))
  }, [domain, trackWidth])

  // Each minute while the axis runs on past now, so the now marker keeps up with the clock.
  const nowMs = Date.now()
  useClockTick(domain && domain.max > nowMs ? 60 * 1000 : 0)
  /** Where now falls inside the axis, or null; a window running on past it is hatched after it. */
  const nowF = domain && nowMs > domain.min && nowMs < domain.max ? (nowMs - domain.min) / domain.span : null
  /**
   * Where the oldest loaded event falls, once loading has stopped short of the window's start, or
   * null. The axis is the window's, so the part before it would otherwise look empty. Not while a
   * bounded window is still loading its pages.
   */
  const oldestLoaded = allEvents.reduce((t, e) => Math.min(t, new Date(e.timestamp).getTime() || Infinity), Infinity)
  const unloadedF = domain && (nextCursor || truncated) && !windowPaging
    && Number.isFinite(oldestLoaded) && oldestLoaded > domain.min
    ? Math.min(1, (oldestLoaded - domain.min) / domain.span)
    : null
  /** Whether a hatched part is wide enough for its words; jsdom measures nothing, so says yes. */
  const fitsWords = (fraction, px = SHADE_WORDS_PX) => !trackWidth || fraction * trackWidth >= px
  /** The hatch's words, which say when the cap stopped the loading, shorter where room is short. */
  const capWords = WINDOW_EVENT_CAP.toLocaleString('en-GB')
  const unloadedWords = unloadedF === null || !fitsWords(unloadedF) ? null
    : !(boundedWindow && capReached && nextCursor) ? 'Older events not loaded'
      : fitsWords(unloadedF, SHADE_CAP_WORDS_PX)
        ? `Older events not loaded: more than ${capWords} in this window`
        : `Not loaded: over ${capWords}`

  /**
   * A drag across the tracks zooms to the stretch it covers: a custom window, and a new history
   * entry, so Back undoes it as it does the control's Zoom in and Zoom out.
   */
  const atFraction = (f) => domain.min + domain.span * f
  const { band, onPointerDown: startBand } = useBandDrag((a, b) => {
    if (domain) setTimeWin(bandWindow(atFraction(a), atFraction(b), domain.span), { replace: false })
  }, TRAIL_BAND)
  /** The band as drawn: its ends as fractions, and the window a release sets, in words. */
  const shownBand = band && domain ? (() => {
    const lo = Math.min(band.a, band.b)
    const hi = Math.max(band.a, band.b)
    const { start, end } = windowBounds(bandWindow(atFraction(lo), atFraction(hi), domain.span))
    return { lo, hi, mid: (lo + hi) / 2, words: bandWords(start, end, nowMs) }
  })() : null
  const bandStyle = shownBand
    ? { left: offsetForFraction(shownBand.lo), width: `calc((100% - 28px) * ${shownBand.hi - shownBand.lo})` }
    : null

  // Resolved fresh every render: a refresh replaces every event object. One the loaded list does not
  // hold, as a link to an old event names or a filter changed with the drawer open leaves out, is read
  // on its own below.
  const loadedSelected = events.find(e => String(e.event_id) === String(selectedEventId)) || null

  /* An event the address names that the loaded list does not hold is read on its own, with its
     entity's events around it, once the list has answered without it: a link can name one older than
     every loaded page, or one the filters leave out. Stepping along its lane stays in what was read. */
  const [alone, setAlone] = useState(null)
  const aloneEvents = alone?.events || NONE
  const aloneSelected = loadedSelected ? null
    : aloneEvents.find(e => String(e.event_id) === String(selectedEventId)) || null
  const readAlone = !!selectedEventId && !loadedSelected && !aloneSelected && alone?.id !== selectedEventId
    && !loading && !loadingMore && !windowPaging
  useEffect(() => {
    if (!readAlone) return undefined
    let live = true
    const id = selectedEventId
    Promise.resolve().then(() => api.auditTrailEvent(id)).then(
      found => { if (live) setAlone({ id, events: found?.events || NONE, olderUnread: !!found?.olderUnread, newerUnread: !!found?.newerUnread, error: null }) },
      err => { if (live) setAlone({ id, events: NONE, error: err?.message || 'The read failed.' }) })
    return () => { live = false }
  }, [readAlone, selectedEventId])
  const selected = loadedSelected || aloneSelected
  // A link to no event, or to one this reader may not read: the drawer opens to say so.
  const absent = !selected && !!selectedEventId && alone?.id === selectedEventId ? alone : null

  /**
   * The filters in the address that leave out the event a link opened, cleared for it, as the Backups
   * page clears its status filter. Once for each arrival: a filter chosen with the drawer open stays.
   * Each list, the window and the deleted toggle are judged from the event. The search reads more
   * than an event holds, so it is asked of the page's own read, and only when nothing else hides it.
   */
  const arrivedEvents = useMemo(() => (selected ? [selected] : NONE), [selected])
  useArrivalSelection(selectedEventId, arrivedEvents, (e, id) => String(e.event_id) === id, (e) => {
    if (loadedSelected) return
    let hidden = false
    if (entityTypeFilter.length && !entityTypeFilter.some(k => (ENTITY_TABLE_BY_KIND[k] || k) === e.entity_type)) {
      setEntityTypeFilter([]); hidden = true
    }
    if (actionFilter.length && !actionFilter.includes(e.event_type)) { setActionFilter([]); hidden = true }
    if (changedBy.length && !changedBy.includes(e.changed_by)) { setChangedBy([]); hidden = true }
    if (classFilter.length && !classFilter.includes(markerOf(e))) { setClassFilter([]); hidden = true }
    const { start, end } = windowBounds(timeWin, Date.now())
    const at = Date.parse(e.timestamp)
    if ((start && at < start.getTime()) || (end && at >= end.getTime())) { setTimeWin(ALL_TIME); hidden = true }
    if (!showPurged && loadedKinds.has(entityKind(e.entity_type)) && !entityNames.has(e.entity_id)) {
      setShowPurged(true); hidden = true
    }
    if (hidden || !search) return
    // Newest first from just after it, whatever the list's order, so the page starts with it.
    api.get(`${buildUrl({ recorded_at: e.timestamp, id: Number(e.event_id) + 1 }, { order: false })}&entity_ids=${encodeURIComponent(e.entity_id)}`)
      .then(rows => { if (!rows.some(r => String(r.event_id) === String(e.event_id))) setNameFilter('') })
      .catch(() => {})
  })

  const selectedAnalysis = selected
    ? analysis.get(selected.event_id) || { diff: diffFields(selected.old_data, selected.new_data), kind: markerOf(selected) }
    : null
  const drawerName = selected
    ? (entityNames.get(selected.entity_id) || snapshotIdentity(selected)?.label || selected.entity_id)
    : ''
  // The drawer's title icon: the selected entity's section glyph.
  const SelectedIcon = selected
    ? (SECTION_ICONS[entityKind(selected.entity_type)] || FALLBACK_SECTION_ICON)
    : null

  /** Whether this viewer may open Access Control, as the rail decides: where a principal links to. */
  const canOpenAccessControl = useAccessControl(userRole).open

  /**
   * The records the lookups hold, by `${table}:${id}`, with what their page opens them by: an archived
   * area, cell, gateway or device on its lifecycle's view, a metric on its tab, a withdrawn identity.
   */
  const liveRecords = useMemo(() => {
    const m = new Map()
    const put = (table, id, held = {}) => { if (id) m.set(`${table}:${id}`, held) }
    const lifecycle = (row) => ({ state: row.is_archived ? 'archived' : null })
    for (const ar of areas) put('areas', ar.area_id, lifecycle(ar))
    for (const c of cells) put('cells', c.cell_id, lifecycle(c))
    for (const g of gateways) put('gateways', g.gateway_id, lifecycle(g))
    for (const d of devices) put('devices', d.asset_id, lifecycle(d))
    for (const sc of schemas) put('schemas', sc.id || sc.schema_uuid)
    for (const mc of metrics) put('metric_catalog', mc?.metric_uuid, { variant: mc?.deprecated ? 'deprecated' : mc?.derivation ? 'derived' : null })
    for (const u of userAccounts) put('user_roles', u?.user_id)
    for (const id of [...Object.keys(KNOWN_PRINCIPALS), ...machinePrincipals.keys()]) {
      put('service_principals', id, { variant: directory.get(`service_principals:${id}`)?.variant ?? null })
    }
    return m
  }, [areas, cells, gateways, devices, schemas, metrics, userAccounts, machinePrincipals, directory])

  /** The records an event the page holds deleted, by `${table}:${id}`: for the kinds nothing looks up. */
  const deletedRecords = useMemo(
    () => new Set(events.filter(e => e.event_type === 'DELETE').map(e => `${String(e.entity_type).toLowerCase()}:${e.entity_id}`)),
    [events]
  )

  /**
   * Where an event's record opens, `{ to, page }`, or null: its own page, else its row on the Entities
   * page (trailRecordLink()). The List view's Entity chip and the drawer's action share it.
   */
  const recordLink = (e) => trailRecordLink(e, {
    live: (table, id) => liveRecords.get(`${table}:${id}`) || null,
    directory,
    gone: (table, id) => deletedRecords.has(`${table}:${id}`),
    mayOpen: (label) => mayOpenPage(label, userRole, hasPermission),
  })

  /**
   * The drawer's User ID or Machine identity field: who it is, by name, and the id, which copies.
   * For a viewer who may open Access Control the name links to their row there, a removed person's
   * included; for anyone else it is text. A link and a copy cannot share one click, so the id is a
   * chip of its own beside the name. A person's picture comes first; a machine identity has none.
   */
  const actorField = (event) => {
    const id = String(event.changed_by)
    const machine = isMachineRow(event, machinePrincipals)
    const label = machine ? 'Machine identity' : 'User ID'
    const name = entityNames.get(id)
    const to = canOpenAccessControl && name ? (machine ? machineIdentityUrl(id) : personUrl(id)) : null
    return {
      label,
      value: (
        <div className="trail-actor-field">
          {!machine && <PersonPicture id={id} name={name} />}
          {name && (to
            ? (
              <RouteLink
                className="count-link"
                to={to}
                title={`Open ${name} on Access Control › ${machine ? 'Machine identities' : 'People'}`}
              >
                {name}
              </RouteLink>
            )
            : <span>{name}</span>)}
          <CopyableId value={id} label={label.toLowerCase()} onNotify={showToast} className="copyable-id-wrap" />
        </div>
      ),
    }
  }

  /**
   * The drawer's one action: the record on its own page, named for the page ("View in Devices"), else
   * View in Entities, as the List view's chip opens it (recordLink()). None for a record gone from both.
   */
  const selectedLink = selected ? recordLink(selected) : null
  const drawerActions = selectedLink ? [{
    label: `View in ${selectedLink.page}`,
    icon: SelectedIcon && <SelectedIcon size={13} />,
    to: selectedLink.to,
    title: `Open ${drawerName} on the ${selectedLink.page} page`,
  }] : []

  /**
   * The open lane's events, oldest first and in write order inside a transaction (byTimeThenId):
   * Previous goes back in time and Next forward. The lane rather than the entity, because a device,
   * its nameplate and its schemas share an id. From the filtered set, so the drawer and the lane
   * describe the same events.
   */
  const selectedLaneKey = selected ? laneKeyOf(selected) : null
  // An event read on its own steps along the events read with it.
  const laneSource = aloneSelected ? aloneEvents : events
  const selectedLaneEvents = useMemo(
    () => (selectedLaneKey ? laneSource.filter(e => laneKeyOf(e) === selectedLaneKey).sort(byTimeThenId) : []),
    [laneSource, selectedLaneKey]
  )
  const selectedIndex = selectedLaneEvents
    .findIndex(e => String(e.event_id) === String(selectedEventId))
  // The lanes a step moves through: those an open section draws, or every lane in the List view,
  // which draws every event. The open lane's place among them, or -1 for one in a closed section.
  const steppedLanes = listView ? allLanes : drawnLanes
  const selectedLaneIndex = steppedLanes.findIndex(l => l.key === selectedLaneKey)
  const selectedLane = laneByKey.get(selectedLaneKey) || null
  /* The drawn lanes either side of the open one, skipping closed sections. Found from its place
     among every lane, so an event open in a closed section still steps to the lanes around it. */
  const lanePlace = allLanes.findIndex(l => l.key === selectedLaneKey)
  const isDrawn = (lane) => listView || !closedSections.has(lane.kind)
  const laneAbove = lanePlace > 0 ? (allLanes.slice(0, lanePlace).reverse().find(isDrawn) ?? null) : null
  const laneBelow = lanePlace >= 0 ? (allLanes.slice(lanePlace + 1).find(isDrawn) ?? null) : null

  /* What the drawer's status line says after a step, by key or button, and the event it was said
     for. Any other change of selection (a click, a transaction row, the address) leaves it silent,
     so opening the drawer reads as it does on every other page. */
  const [stepNews, setStepNews] = useState({ eventId: null, text: '' })
  // Set by a step, so the marker or the row it lands on is scrolled into view once it is drawn.
  const scrollToSelected = useRef(false)
  const trailBodyRef = useRef(null)
  const listBodyRef = useRef(null)

  const goTo = (event, news) => {
    scrollToSelected.current = true
    setStepNews({ eventId: event.event_id, text: news })
    setSelectedEventId(event.event_id)
  }

  /** Along the open lane, to its `i`th event. No wrap: an index past either end does nothing. */
  const stepTo = (i) => {
    const next = selectedLaneEvents[i]
    if (!next) return
    goTo(next, `${eventNews(i, selectedLaneEvents.length, next)}, ${selectedLane ? laneLabel(selectedLane) : drawerName}`)
  }

  /**
   * To the lane above (-1) or below (+1), at its event nearest in time to the one open, so the
   * drawer stays at the same moment. No wrap.
   */
  const stepLane = (by) => {
    const lane = by < 0 ? laneAbove : laneBelow
    if (!lane || !selected) return
    const laneEvents = [...lane.events].sort(byTimeThenId)
    const next = nearestInTime(laneEvents, selected.timestamp)
    if (!next) return
    goTo(next, `Entity ${steppedLanes.indexOf(lane) + 1} of ${steppedLanes.length}, ${laneLabel(lane)}. `
      + eventNews(laneEvents.indexOf(next), laneEvents.length, next))
  }

  /** A lane's name opens its newest loaded event: what changed last. ← then steps back from it. */
  const openNewest = (lane) => {
    const newest = lane.events.reduce((a, b) => (byTimeThenId(a, b) >= 0 ? a : b))
    setSelectedEventId(newest.event_id)
  }

  /** An event picked on a closed section's track: opened, with its section, so its lane shows. */
  const openFromSummary = (kind, event) => {
    scrollToSelected.current = true
    setSectionsOpen([kind], true)
    setSelectedEventId(event.event_id)
  }

  useEffect(() => {
    if (!scrollToSelected.current) return
    scrollToSelected.current = false
    const shown = listView
      ? listBodyRef.current?.querySelector('tr.row-selected')
      : trailBodyRef.current?.querySelector('[aria-pressed="true"]')
    shown?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [selectedEventId, closedSections, listView])

  /**
   * ← and → step along the open lane and ↑ and ↓ to the lane above or below, while the drawer is
   * open. Bound here rather than in App.jsx: the keys mean nothing without a selection. One listener
   * per selection, reading the position and the lane order on screen through a ref.
   *
   * Stands down where shortcutAllowed says (a field or select, which use the keys themselves, Ctrl,
   * Cmd or Alt, an open dialog) and for a key a control has already taken. Arrow keys are not
   * character keys, so the Single-key shortcuts setting leaves them alone. A key it takes is kept
   * from the page, so ↑ and ↓ do not scroll the timeline while the drawer is open.
   */
  const navRef = useRef(null)
  navRef.current = { selectedIndex, stepTo, stepLane }
  const hasSelection = !!selected
  useEffect(() => {
    if (!hasSelection) return
    const onKey = (e) => {
      const step = STEP_KEYS[e.key]
      if (!step || e.defaultPrevented || !shortcutAllowed(e)) return
      e.preventDefault()
      const nav = navRef.current
      if (step.along) nav.stepTo(nav.selectedIndex + step.along)
      else nav.stepLane(step.across)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [hasSelection])

  /** Whether the loaded set already IS one transaction, which is what lets the drawer stop hedging. */
  const isTransactionIsolated = !!selected?.causation_id
    && nameFilter.trim() === String(selected.causation_id)

  /** The other rows this event's transaction wrote. See causationSiblings(). */
  const selectedSiblings = useMemo(
    () => (selected ? causationSiblings(selected, events) : []),
    [events, selected?.event_id, selected?.causation_id]
  )

  /**
   * The export rows, built explicitly: the raw `old_data` / `new_data` JSONB is unreadable in a
   * spreadsheet, so the computed diff is flattened into one column.
   */
  const exportRows = () => events.map(e => {
    const a = analysis.get(e.event_id) || { diff: [], kind: 'operational' }
    return {
      recorded_at:    e.timestamp,
      entity_type:    entityKind(e.entity_type),
      // Falls back the same way the lane label does, so purged entities export with a name;
      // `entity_name_source` says which fall produced it.
      entity_name:    entityNames.get(e.entity_id) || snapshotIdentity(e)?.label || '',
      entity_name_source: entityNames.get(e.entity_id)
        ? 'current'
        : (snapshotIdentity(e) ? `audit snapshot (${snapshotIdentity(e).field})` : 'unresolved'),
      entity_id:      e.entity_id,
      // The UI's words, not the database's: these are `audit_trail.id` and `causation_id`, and
      // the drawer calls them Mutation ID and Transaction ID. One name per thing, across all three.
      mutation_id:    e.event_id,
      transaction_id: e.causation_id ?? '',
      // How many rows the transaction wrote in all, so a reader of the export can tell a
      // single-row act from a group the filters cut. Empty where the row has no transaction.
      transaction_rows: e.transaction_rows ?? '',
      action:         e.event_type,
      classification: MARKERS[a.kind].label,
      actor:          actorLabel(e, machinePrincipals),
      actor_user_id:  e.changed_by || '',
      actor_source:   e.actor_source || '',
      changed_fields: a.diff.map(d => d.field).join(' '),
      changes:        a.diff
        .map(d => `${d.field}: ${formatValue(d.before) ?? '∅'} → ${formatValue(d.after) ?? '∅'}`)
        .join('; '),
      description:    e.description || ''
    }
  })

  /** A lane's entity as a marker's name says it: its name, or its whole id. */
  const laneName = (lane) => (lane ? lane.name || lane.entityId : '')

  /** The lane label's tooltip: the whole name and id, and where a deleted entity's name came from. */
  const laneTip = (lane) => [
    lane.name ? `${lane.name}${lane.qualifier ? ` ${lane.qualifier}` : ''}` : null,
    lane.email || null,
    lane.entityId,
  ].filter(Boolean).join(' — ') + (!lane.gone ? ''
    : lane.fromSnapshot
      ? '\nDeleted: the name is the one recorded in its final audit snapshot.'
      : '\nDeleted: its audit rows carry no name to recover.')

  const kindOf = (e) => analysis.get(e.event_id)?.kind || 'operational'

  /**
   * One thing a track draws: an event's marker, or a badge for events too close to draw apart. The
   * same on a lane and on a closed section's track; `where` places a badge ("on Press 4", "in
   * Devices"), `nameOf` names an event's entity and `onOpen` opens an event in the drawer.
   */
  const trackItem = (item, { where, nameOf, onOpen }) => {
    /* The ring follows the drawer: a badge is lit while the drawer shows any of its events, so the
       highlight stays put while Previous / Next steps through the burst. */
    const isSelected = item.events.some(e => String(e.event_id) === String(selectedEventId))

    if (item.isCluster) {
      return (
        <Tooltip key={`cluster-${item.event.event_id}`} text={clusterSummary(item.events, kindOf)}>
          <button
            type="button"
            className={`trail-cluster${isSelected ? ' trail-node-selected' : ''}`}
            style={{ left: offsetForFraction(item.xOffset) }}
            /* The oldest member (see clusterEvents on the tiebreak), so Next means and then what. */
            onClick={() => onOpen(item.event)}
            aria-label={`${item.events.length} events ${where} from `
              + `${new Date(item.event.timestamp).toLocaleString()} — open the first`}
            aria-pressed={isSelected}
          >
            {item.events.length}
          </button>
        </Tooltip>
      )
    }

    const e = item.event
    const kind = kindOf(e)
    return (
      /* What, who, when, a line each; the rest is in the drawer. */
      <Tooltip
        key={e.event_id}
        text={`${eventWords(e)} · ${MARKERS[kind].label}\n${actorLabel(e, machinePrincipals)}\n${new Date(e.timestamp).toLocaleString()}`}
      >
        <button
          type="button"
          className={`trail-node trail-node-${kind}${isSelected ? ' trail-node-selected' : ''}`}
          style={{ left: offsetForFraction(item.xOffset) }}
          onClick={() => onOpen(e)}
          aria-label={`${eventWords(e)} on ${nameOf(e)} at ${new Date(e.timestamp).toLocaleString()}`}
          aria-pressed={isSelected}
        >
          <TrailMarker kind={kind} selected={isSelected} />
        </button>
      </Tooltip>
    )
  }

  /**
   * The key, at the right-hand end of the row above either view, is the class filter: each class's
   * entry is a toggle drawing the marker the track and the Category column draw, with its events
   * under every other filter. Several may be on; none on is every class. Nothing else on the page
   * says what a triangle means.
   */
  const legend = (
    <div className="trail-legend" role="group" aria-label="Classes">
      {Object.entries(MARKERS).map(([kind, m]) => {
        const on = classFilter.includes(kind)
        const n = counts?.class ? (counts.class[kind] ?? 0) : null
        return (
          <Tooltip
            key={kind}
            text={`${m.hint}. ${on ? 'Shown. Select to leave it out.' : `Select to show it${classFilter.length ? ' as well' : ' alone'}.`}`}
          >
            <button
              type="button"
              className={`btn btn-sm trail-legend-toggle ${on ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={on}
              onClick={() => toggleClass(kind)}
            >
              {/* On a disc in the card's colour, as the track has it behind the marker,
                  so a pressed toggle's fill never meets the marker. */}
              <span className="trail-legend-disc"><TrailMarker kind={kind} /></span>
              {n === null ? m.label : `${m.label} (${n})`}
            </button>
          </Tooltip>
        )
      })}

      {/* A key entry, not a filter: shown only while a badge is on the timeline. The sample is a
          real `.trail-cluster`, reading `n` as a placeholder for each badge's count. */}
      {clusterCount > 0 && !listView && (
        <Tooltip text="Events too close to draw apart are one badge with their count. Point at one for its breakdown, or narrow the time window.">
          <span className="trail-legend-item" tabIndex={0}>
            <span className="trail-cluster trail-legend-cluster" aria-hidden="true">n</span>
            Grouped ({clusterCount})
          </span>
        </Tooltip>
      )}
    </div>
  )

  /**
   * A List view cell naming the entity, as its lane is named: a chip that opens it where the drawer
   * offers View in its page or in Entities (recordLink()), else its name as text, with the lane's
   * qualifier, email and deleted flag. Its kind follows, as the drawer's Same transaction list says it.
   */
  const listEntity = (e) => {
    const lane = laneOf.get(laneKeyOf(e))
    const kind = entityKind(laneTableOf(e))
    const link = recordLink(e)
    const name = lane?.name || snapshotIdentity(e)?.label || null
    return (
      <div className="trail-list-entity">
        {link ? (
          <RecordChip
            kind={laneTableOf(e)}
            to={link.to}
            name={name || shortId(e.entity_id)}
            page={link.page}
            flag={lane?.qualifier && { text: lane.qualifier, tone: 'muted' }}
          />
        ) : (
          <span className="trail-list-name">
            {name
              ? <OverflowText className="trail-lane-name">{name}</OverflowText>
              : <OverflowText className="trail-lane-name trail-lane-unnamed mono">{shortId(e.entity_id)}</OverflowText>}
            {lane?.qualifier && <span className="trail-lane-qualifier">{lane.qualifier}</span>}
            {lane?.email && <OverflowText className="trail-lane-email">{lane.email}</OverflowText>}
            {lane?.gone && <span className="trail-lane-gone">deleted</span>}
          </span>
        )}
        <span className="trail-list-kind">{kind}</span>
      </div>
    )
  }

  /**
   * A List view cell naming who made the change: for a viewer who may open Access Control, a chip
   * to the person or machine identity, as the drawer links one; else their name where this page
   * knows it, or the kind of actor.
   */
  const listWho = (e) => {
    const id = e.changed_by ? String(e.changed_by) : null
    const name = id ? entityNames.get(id) : null
    const machine = isMachineRow(e, machinePrincipals)
    if (name && canOpenAccessControl) {
      return (
        <RecordChip
          kind={machine ? 'service_principals' : 'user_roles'}
          to={machine ? machineIdentityUrl(id) : personUrl(id)}
          name={name}
          title={`Open ${name} on Access Control › ${machine ? 'Machine identities' : 'People'}`}
        />
      )
    }
    return <OverflowText>{name || actorLabel(e, machinePrincipals)}</OverflowText>
  }

  /** One event as a List view row, which opens its drawer as a marker does, and closes it again. */
  const listRow = (e) => {
    const isSelected = String(e.event_id) === String(selectedEventId)
    const toggle = () => setSelectedEventId(id => (String(id) === String(e.event_id) ? null : e.event_id))
    const a = analysis.get(e.event_id) || { diff: [], kind: markerOf(e) }
    const words = eventWords(e)
    const fields = a.diff.map(d => d.field).join(', ')
    return (
      <tr
        key={e.event_id}
        className={`row-selectable${isSelected ? ' row-selected' : ''}`}
        onClick={rowSelectHandler(toggle)}
        // Focusable, and Enter or Space on the row itself does what a click does.
        tabIndex={0}
        onKeyDown={ev => {
          if (ev.target !== ev.currentTarget || (ev.key !== 'Enter' && ev.key !== ' ')) return
          ev.preventDefault()
          toggle()
        }}
      >
        <td className="trail-list-time"><time dateTime={e.timestamp}><DateThenTime ts={e.timestamp} /></time></td>
        <td className="trail-list-entity-cell">{listEntity(e)}</td>
        <td className="fit-700">
          <span className="trail-list-category"><TrailMarker kind={a.kind} />{MARKERS[a.kind].label}</span>
        </td>
        {/* One line, cut to its column and sliding, so every row is one height; the drawer says it whole. */}
        <td><div className="cut-line"><OverflowText>{words !== e.event_type ? words : (AUDIT_TRAIL_ACTIONS[e.event_type] || e.event_type)}</OverflowText></div></td>
        <td className="fit-880 trail-list-who">{listWho(e)}</td>
        <td className="fit-1100 trail-list-fields">
          {fields ? <OverflowText>{fields}</OverflowText> : <span className="cell-meta">{NO_VALUE}</span>}
        </td>
      </tr>
    )
  }

  /**
   * The List view: the events the timeline draws, one row each, in the read's order. A transaction's
   * rows that sit together are a row group under a Same transaction heading; the rows between them
   * share one body. Fits its card (table-fit): Changed fields goes below 1100px, Who below 880px and
   * Category below 700px, and the drawer has each.
   */
  const listTable = listView && !loading && events.length > 0 ? (
    <div className="table-wrap table-scroll trail-list-scroll" ref={listBodyRef}>
      <table className="table-fit trail-list">
        <caption className="sr-only">
          The Audit Trail&apos;s events, {oldestFirst ? 'oldest' : 'newest'} first. Select a row for its changes.
        </caption>
        <thead>
          <tr>
            <SortHeader sort={sort} column="time" className="trail-list-time" title="When the change was recorded. Newest first until sorted; the sort covers every event, not only the events loaded.">Time</SortHeader>
            <ColumnHeader title="What was changed, named as its lane is on the timeline, and its kind. Filters › Entity chooses the kinds.">Entity</ColumnHeader>
            <ColumnHeader className="fit-700" title="The event's class, with its marker. The key above the list chooses the classes.">Category</ColumnHeader>
            <ColumnHeader title="What was done, as Filters › Action names it.">Action</ColumnHeader>
            <ColumnHeader className="fit-880" title="Who made the change, by name where this page knows them. Filters › Changed by chooses people and machine identities.">Who</ColumnHeader>
            <ColumnHeader className="fit-1100" title="The properties the change wrote. The drawer shows each one's old and new value.">Changed fields</ColumnHeader>
          </tr>
        </thead>
        {transactionRuns(events).reduce((bodies, run) => {
          const single = run.length === 1
          const last = bodies.at(-1)
          if (single && last?.single) last.rows.push(run[0])
          else bodies.push({ single, rows: run })
          return bodies
        }, []).map(body => (body.single ? (
          <tbody key={body.rows[0].event_id}>{body.rows.map(listRow)}</tbody>
        ) : (
          <tbody key={body.rows[0].event_id} className="trail-list-transaction">
            <tr className="table-group-row trail-list-transaction-head">
              <th colSpan={6} scope="rowgroup">
                Same transaction <span className="section-count">{body.rows.length}</span>
              </th>
            </tr>
            {body.rows.map(listRow)}
          </tbody>
        )))}
      </table>
    </div>
  ) : null

  return (
    /* `page-fill` and `card-fill`: the page fills the viewport and the timeline scrolls inside the
       card, so the axis row has a scroller to pin to. See .page-fill in App.css. */
    <div className="page-layout page-fill">
      <div className="page-main">
        {/* Export sits at the end of the toolbar and states the filtered count it will write. */}
        <div className="card card-fill">
          <CardHeading
            icon={<IconHistory size={15} />}
            title="Audit Trail"
            description="Every attributed change to the stack's entities, in order and with its cause. Rows cannot be edited; an owner retires whole months."
          />

        <div className="filter-bar">
          <SearchInput
            value={nameFilter}
            onChange={setNameFilter}
            placeholder="Search a name or any ID…"
            ariaLabel="Search by name, entity ID, further ID, mutation ID or transaction ID"
          />
          <HelpTip label="What the search takes" text={SEARCH_HELP} />

          {/* The window is a query parameter, so a narrower one does not spend the row budget
              outside it. Zoom in halves the axis drawn, which under All time is the events'. */}
          <TimeWindowControl
            value={timeWin}
            onChange={setTimeWin}
            ranges={TIME_PRESETS}
            allTime
            zoom
            extent={domain ? { start: domain.min, end: domain.max } : null}
          />

          {/* The secondary filters: the kinds of entity, the actions, who made the change, and
              whether deleted entities are shown. Search and the time window stay in the bar. */}
          <FiltersPopover activeCount={popoverFilterCount} onClear={clearPopoverFilters}>
            {/* Every kind this role may ask for, from the same table the sections are built from,
                so a kind cannot be drawable and unfilterable. */}
            <FilterList
              label="Entity"
              plural="kinds"
              options={kindOptions}
              value={entityTypeFilter}
              onChange={setEntityTypeFilter}
              counts={kindCounts}
              tip="The kinds of entity the trail can hold with the other choices, each with its events in the current match."
            />
            <FilterList
              label="Action"
              plural="actions"
              options={actionOptions}
              value={actionFilter}
              onChange={setActionFilter}
              counts={actionCounts}
              tip="The database action on the audit row, as the drawer's badge shows it, offered where the chosen kinds and classes can have it."
            />
            <FilterList
              label="Changed by"
              plural="names"
              options={changedByOptions}
              value={changedBy}
              onChange={setChangedBy}
              tip="Only the changes these people or machine identities made, under any email address they had."
            />
            {/* Offered while something is deleted, or while they are shown. The tip says no longer
                in the database, because absence from the lookups is all the test sees. */}
            {(purgedEntityCount > 0 || showPurged) && (
              <FilterCheck
                label="Show deleted entities"
                checked={showPurged}
                onChange={setShowPurged}
                count={purgedEntityCount}
                tip="Include events for entities no longer in the database. The records are kept either way; this changes only the list."
              />
            )}
          </FiltersPopover>

          {/* The chosen actors stay in view while the popover is shut; selecting the chip clears them. */}
          {changedBy.length > 0 && (
            <RecordChip
              icon={null}
              className="trail-actor-chip"
              title="Only their changes are shown. Select to show everyone's."
              onClick={() => setChangedBy([])}
              aria-label={`Changed by ${changedByWords}. Show everyone's changes`}
              name={`Changed by ${changedByWords}`}
            >
              <IconX size={11} aria-hidden="true" />
            </RecordChip>
          )}

          {/* A view, not a filter: the same events, as lanes along a time axis or as a table. */}
          <SegmentedControl label="View" options={VIEWS} value={view} onChange={setView} />

          <div className="filter-bar-actions">
            <ClearFilters count={activeFilterCount} onClear={resetFilters} />
            {/* Export writes the events the page is holding, not everything that matches, and the
                tooltip says so. */}
            <Tooltip text={hasMoreToLoad
              ? `Download the ${events.length} events loaded here as CSV. ${totalMatching} match the current filters: load the rest first to export them all.`
              : 'Download the events matching the current filters as CSV'}>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => downloadCSV(exportRows(), 'audit-trail-export.csv')}
              >
                <IconDownload size={13} /> Export CSV ({eventRatio})
              </button>
            </Tooltip>
          </div>
        </div>

        {/* The toolbar's own rule divides it from the trace. `trail-timeline` is the one part of the
            card that gives way when the viewport is short; its own scroller is `trail-scroll`, or the
            list's `trail-list-scroll`. No padding: either view runs to the card's edges. */}
        <div className="card-fill-scroll trail-timeline">
          {/* One row above the view, always drawn so the card keeps its shape: on the timeline the
              control that opens or closes every section, over the section headings it acts on, and
              the key at the row's right-hand end, over the tracks it explains; on the list the key
              alone, over the Category column. How much of the trail is loaded is stated at the foot,
              beside Show more. */}
          {listView ? (
            <div className="groups-header">
              {legend}
            </div>
          ) : (
          <div className="groups-header">
            <ExpandAllToggle
              anyOpen={sections.some(s => s.open)}
              onExpandAll={() => setSectionsOpen(sections.map(s => s.kind), true)}
              onCollapseAll={() => setSectionsOpen(sections.map(s => s.kind), false)}
              disabled={sections.length === 0}
            />
            {legend}
          </div>
          )}

          {loading ? (
            <LoadingState label="the Audit Trail" />
          ) : events.length === 0 ? (
            <EmptyState
              icon={<IconHistory size={36} />}
              message={
                /* A search naming something deleted comes back with no events and a non-zero
                   deleted count, so that case says what is behind the toggle. */
                !showPurged && purgedEntityCount > 0
                  ? `Nothing here matches, but ${purgedEntityCount === 1
                      ? 'one deleted entity does'
                      : `${purgedEntityCount} deleted entities do`}. Their records are kept; this view just hides them.`
                  : rangeIsFiltering
                    ? 'No audit trail events in this time window. Step back, widen it, or switch back to All time.'
                    : 'No audit trail events match the filter criteria.'
              }
            >
              {!showPurged && purgedEntityCount > 0 && (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => setShowPurged(true)}
                >
                  <IconTrash size={13} /> Show deleted entities ({purgedEntityCount})
                </button>
              )}
            </EmptyState>
          ) : (
            <>
              {listView ? listTable : (
              <div className="trail-scroll">
                {/* A press on the axis or an empty part of a track and a drag zooms (useBandDrag). */}
                <div className={`trail-swimlanes${nowF !== null ? ' trail-swimlanes-future' : ''}`} onPointerDown={startBand}>
                  <div className="trail-lane trail-axis">
                    {/* The corner is a spacer now: it holds the lane labels' width so the ticks
                        line up with the tracks beside them, and nothing else. */}
                    <div className="trail-lane-label trail-axis-corner" aria-hidden="true" />
                    <div className="trail-track trail-axis-track" ref={axisTrackRef}>
                      {/* Divs, as the now marker is, so the ticks stay the spans of their type. */}
                      {shownBand && <div className="trail-band" aria-hidden="true" style={bandStyle} />}
                      {shownBand && (
                        <div
                          className={`trail-band-words${shownBand.mid > 0.85 ? ' trail-band-words-end' : shownBand.mid < 0.15 ? ' trail-band-words-start' : ''}`}
                          aria-hidden="true"
                          style={{ left: offsetForFraction(shownBand.mid > 0.85 ? shownBand.hi : shownBand.mid < 0.15 ? shownBand.lo : shownBand.mid) }}
                        >
                          {shownBand.words}
                        </div>
                      )}
                      {ticks.map(t => (
                        <Tooltip key={t.at} text={t.title}>
                          <span className="trail-tick" style={{ left: offsetForFraction(t.f), transform: TICK_SHIFT[t.align] }}>
                            {t.label}
                          </span>
                        </Tooltip>
                      ))}
                      {/* Under the labels, as on History: the badge never covers one. */}
                      {nowF !== null && <AxisNowRow fraction={nowF} now={nowMs} left={offsetForFraction(nowF)} />}
                    </div>
                  </div>

                  {/* Everything under the axis. Its own box, so the gridlines can span exactly the
                      rows and nothing above them. */}
                  <div className="trail-body" ref={trailBodyRef}>
                    {sections.map(section => {
                      const lanesId = sectionLanesId(section.kind)
                      const laneCount = section.lanes.length
                      return (
                        <React.Fragment key={section.kind}>
                          {/* A row of the grid: the heading in the label column and a track beside
                              it, so it takes the row's rule and the row's rhythm. Closed, the track
                              carries every event of the section's lanes. */}
                          <div className={`trail-section${section.open ? '' : ' trail-section-closed'}`}>
                            <div className="trail-lane-label">
                              <GroupHeading
                                open={section.open}
                                onToggle={() => setSectionsOpen([section.kind], !section.open)}
                                label={section.label}
                                count={laneCount}
                                countLabel={`${laneCount} ${laneCount === 1 ? 'lane' : 'lanes'}`}
                                icon={<section.Icon size={12} className="trail-section-icon" />}
                                controls={lanesId}
                              />
                            </div>
                            {/* The hatched parts carry their words here, as the headings are pinned
                                in view and opaque over the layer behind the rows. */}
                            <div className="trail-track">
                              {shownBand && <div className="trail-band" aria-hidden="true" style={bandStyle} />}
                              {unloadedF !== null && (
                                <span className="trail-shade trail-shade-unloaded" aria-hidden="true" style={{ width: offsetForFraction(unloadedF) }}>
                                  {unloadedWords}
                                </span>
                              )}
                              {nowF !== null && (
                                <span className="trail-shade trail-shade-future" aria-hidden="true" style={{ left: offsetForFraction(nowF) }}>
                                  {fitsWords(1 - nowF) && 'Nothing recorded yet'}
                                </span>
                              )}
                              {!section.open && (summaryClusters.get(section.kind) || []).map(item => trackItem(item, {
                                where: `in ${section.label}`,
                                nameOf: (e) => laneName(laneByKey.get(laneKeyOf(e))) || e.entity_id,
                                onOpen: (e) => openFromSummary(section.kind, e),
                              }))}
                            </div>
                          </div>

                          {/* The lanes, drawn only while the section is open. */}
                          <div id={lanesId} role="group" aria-label={`${section.label} lanes`} hidden={!section.open}>
                            {section.open && section.lanes.map(lane => (
                              <div className="trail-lane" key={lane.key}>
                                {/* The name is the button that opens the lane's newest event. No
                                    type badge and no icon: the section heading carries the kind and
                                    is pinned in view, so the width goes to the name. The full name
                                    and id, which the label may cut, are in one tooltip, with where a
                                    deleted entity's name came from. */}
                                <Tooltip text={laneTip(lane)}>
                                  <button
                                    type="button"
                                    className="trail-lane-label trail-lane-open"
                                    onClick={() => openNewest(lane)}
                                    aria-label={`Open the latest change to ${laneLabel(lane)}${lane.gone ? ', deleted' : ''}`}
                                  >
                                    {lane.name
                                      ? <OverflowText className="trail-lane-name">{lane.name}</OverflowText>
                                      /* Neither the join nor a snapshot could name it: the shortened
                                         id, monospaced. */
                                      : <OverflowText className="trail-lane-name trail-lane-unnamed mono">{shortId(lane.entityId)}</OverflowText>}
                                    {/* Must survive truncation: each version of a schema has a name of
                                        its own, and they differ only at the end, which is what a long
                                        name loses. */}
                                    {lane.qualifier && (
                                      <span className="trail-lane-qualifier">{lane.qualifier}</span>
                                    )}
                                    {/* A person's email beside their display name: the name alone is
                                        not enough to tell who it was. */}
                                    {lane.email && <OverflowText className="trail-lane-email">{lane.email}</OverflowText>}
                                    {/* `gone`, not `fromSnapshot`: a name from a snapshot says where
                                        the label came from, and a settings or backup lane is named
                                        that way while existing perfectly well. */}
                                    {lane.gone && <span className="trail-lane-gone">deleted</span>}
                                  </button>
                                </Tooltip>

                                <div className="trail-track">
                                  {(laneClusters.get(lane.key) || []).map(item => trackItem(item, {
                                    where: `on ${laneName(lane)}`,
                                    nameOf: () => laneName(lane),
                                    onOpen: (e) => setSelectedEventId(e.event_id),
                                  }))}
                                </div>
                              </div>
                            ))}
                          </div>
                        </React.Fragment>
                      )
                    })}

                    {/* Faint dotted verticals from each tick down the whole grid, so an event on
                        one lane can be read against the same instant on another. Drawn once,
                        behind the rows, rather than once per lane; placed last so the first
                        section stays the body's first child. Positioned by the same helper as
                        the ticks and the markers. Nothing here is content. The hatched parts of
                        the window, and a band being dragged, are in the same layer. */}
                    <div className="trail-gridlines" aria-hidden="true">
                      {ticks.map(t => (
                        <span key={t.at} className="trail-gridline" style={{ left: offsetForFraction(t.f) }} />
                      ))}
                      {unloadedF !== null && (
                        <span className="trail-shade trail-shade-unloaded" style={{ width: offsetForFraction(unloadedF) }} />
                      )}
                      {nowF !== null && (
                        <span className="trail-shade trail-shade-future" style={{ left: offsetForFraction(nowF) }} />
                      )}
                      {shownBand && <div className="trail-band" style={bandStyle} />}
                    </div>
                  </div>
                </div>
              </div>
              )}

              {/* `totalMatching` is the whole match; without it the foot claims only what is known:
                  another page while a cursor exists, otherwise the rows held. */}
              {truncated && !nextCursor ? (
                /* Cut off with no way forward: the response was limited and named no next page, so
                   the view is incomplete and the reader is told so. */
                <div className="list-foot">
                  <span className="list-foot-end">
                    Showing the {oldestFirst ? 'oldest' : 'newest'} {countWords(allEvents.length, 'event')}
                    {typeof totalMatching === 'number' && ` of ${countWords(totalMatching, 'event')}`}
                    {footAbout && ` ${footAbout}`} — there are {oldestFirst ? 'newer' : 'older'} ones this view cannot reach.
                  </span>
                </div>
              ) : (
                <ListFoot
                  shown={events.length}
                  total={footTotal}
                  step={PAGE_SIZE}
                  noun="event"
                  about={footAbout}
                  onMore={loadMore}
                  pending={loadingMore || windowPaging}
                  /* "200 events of 242 events" beside Show more, only against the server's own
                     total: without one, `footTotal` is an estimate. */
                  counted={typeof totalMatching === 'number'}
                />
              )}
            </>
          )}
        </div>{/* .trail-timeline */}
      </div>{/* .card */}
      </div>

      <ContextPanel
        open={!!selected || !!absent}
        onClose={() => setSelectedEventId(null)}
        type={selected ? entityKind(selected.entity_type) : 'Audit event'}
        icon={SelectedIcon ? <SelectedIcon size={15} /> : absent && <IconHistory size={15} />}
        onCopy={showToast}
        title={selected ? drawerName : absent && !absent.error ? 'No such event' : 'Audit event'}
        warnings={absent ? [absent.error
          ? { id: 'unread', tone: 'danger', text: `Could not read this event: ${absent.error}` }
          : { id: 'absent', tone: 'warning', text: 'No audit event has this id, or you may not read it.' }] : undefined}
        subtitle={selected && (
          <div className="trail-drawer-nav-badges">
            <Tooltip text={eventWords(selected) === selected.event_type ? 'The audit event type'
              : `The audit event type: ${selected.event_type} on one of this metric's further semantic ids`}>
              <span className="badge badge-warning">{eventWords(selected)}</span>
            </Tooltip>
            <Tooltip text={MARKERS[selectedAnalysis?.kind]?.hint}>
              <span className={`badge trail-badge-${selectedAnalysis?.kind}`}>
                {MARKERS[selectedAnalysis?.kind]?.label}
              </span>
            </Tooltip>
          </div>
        )}
        nav={selected && (
          /* At the drawer's full width under its header, above the fields it changes: the place,
             the step buttons in their two rows, and the line that says what a step opened. */
          <div className="trail-drawer-nav">
            <Tooltip text="Its place in this entity's history, oldest first, and among the entities on the trail">
              <div className="trail-drawer-nav-pos">
                Event {selectedIndex + 1} of {selectedLaneEvents.length}
                {selectedLaneIndex >= 0 && ` · Entity ${selectedLaneIndex + 1} of ${steppedLanes.length}`}
              </div>
            </Tooltip>

            {/* Along the lane on the first row, Previous being older; between lanes on the second.
                Marked disabled rather than hidden at the ends, so the rows do not reflow under the
                cursor. */}
            <div className="trail-drawer-nav-btns">
              <StepButton
                label="Previous"
                glyph="◀"
                keyName="ArrowLeft"
                atEnd={selectedIndex <= 0}
                tip={selectedIndex > 0 ? 'Step back to the previous change to this entity (←)'
                  : aloneSelected ? (alone.olderUnread ? 'This is the oldest change read for this link. Older ones are not loaded.'
                    : 'This is the oldest recorded change to this entity')
                  // Oldest first, the older changes are the ones loaded first.
                  : nextCursor && !oldestFirst ? 'This is the oldest change loaded. Show more, at the foot of the trail, loads older ones.'
                    : truncated && !oldestFirst ? 'This is the oldest change loaded. There are older ones this view cannot reach.'
                      : 'This is the oldest recorded change to this entity'}
                onStep={() => stepTo(selectedIndex - 1)}
              />
              <StepButton
                label="Next"
                glyph="▶"
                glyphAfter
                keyName="ArrowRight"
                atEnd={selectedIndex >= selectedLaneEvents.length - 1}
                tip={selectedIndex < selectedLaneEvents.length - 1
                  ? 'Step forward to the next change to this entity (→)'
                  : aloneSelected && alone.newerUnread ? 'This is the newest change read for this link. Newer ones are not loaded.'
                    : oldestFirst && nextCursor ? 'This is the newest change loaded. Show more, at the foot of the list, loads newer ones.'
                      : 'This is the most recent change to this entity'}
                onStep={() => stepTo(selectedIndex + 1)}
              />
              <StepButton
                label="Previous Entity"
                glyph="▲"
                keyName="ArrowUp"
                atEnd={!laneAbove}
                tip={laneAbove ? `Move to ${laneLabel(laneAbove)}, the entity above, at the same point in time (↑)`
                  : lanePlace < 0 ? 'This entity has no lane on the trail'
                    : lanePlace > 0 ? 'Every entity above this one is in a closed section'
                      : 'This is the first entity on the trail'}
                onStep={() => stepLane(-1)}
              />
              <StepButton
                label="Next Entity"
                glyph="▼"
                glyphAfter
                keyName="ArrowDown"
                atEnd={!laneBelow}
                tip={laneBelow ? `Move to ${laneLabel(laneBelow)}, the entity below, at the same point in time (↓)`
                  : lanePlace < 0 ? 'This entity has no lane on the trail'
                    : lanePlace < allLanes.length - 1 ? 'Every entity below this one is in a closed section'
                      : 'This is the last entity on the trail'}
                onStep={() => stepLane(1)}
              />
            </div>

            {/* The drawer does not take focus, so a step would change it silently: this says what
                a step opened. Drawn with the drawer and only its text changes, because a screen
                reader announces a change to a live region it already knows. */}
            <div className="sr-only" role="status" aria-live="polite">
              {stepNews.eventId != null && String(stepNews.eventId) === String(selectedEventId) ? stepNews.text : ''}
            </div>
          </div>
        )}
        // The audit row's own id. It identifies THIS mutation rather than the entity it touched, which
        // is what you need to quote when two edits a second apart are being told apart.
        recordId={selected && { label: 'Mutation ID', value: String(selected.event_id), help: MUTATION_ID_HELP }}
        description={selected && { value: selected.description }}
        fields={selected ? [
          { label: 'Recorded', value: new Date(selected.timestamp).toLocaleString() },
          {
            label: 'Actor',
            value: actorLabel(selected, machinePrincipals),
            help: actorTitle(selected, machinePrincipals)
          },
          // Only when the row names a principal: a person, or a machine identity.
          ...(selected.changed_by ? [actorField(selected)] : []),
          {
            label: 'Entity ID',
            value: selected.entity_id,
            copyable: true,
            mono: true,
            help: ENTITY_ID_HELP
          },
          // Only when there is one: rows written before causation existed carry none.
          ...(selected.causation_id
            ? [{
                label: 'Transaction ID',
                value: String(selected.causation_id),
                copyable: true,
                mono: true,
                help: TRANSACTION_ID_HELP
              }]
            : [])
        ] : []}
        actions={drawerActions}
        beforeActions={selected && selectedAnalysis && (
          <>
            {/* Above the diff, for the reason the step buttons are above the fields: a control
                that changes what the drawer shows belongs above it. */}
            <CausationGroup
              event={selected}
              siblings={selectedSiblings}
              entityNames={entityNames}
              onSelect={setSelectedEventId}
              onShowTransaction={showWholeTransaction}
              isolated={isTransactionIsolated}
            />
            <EventDiff event={selected} diff={selectedAnalysis.diff} subject={drawerName} />
          </>
        )}
      >
        {selected && <RawSnapshots event={selected} />}
      </ContextPanel>
    </div>
  )
}
