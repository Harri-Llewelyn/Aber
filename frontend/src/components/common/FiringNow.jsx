import React from 'react'
import { AlertActs, useLiveAlert } from './AlertActs'
import { Badge } from './Badge'
import { AlertStateLines } from './ContextPanel'
import { severityOf } from '../../utils/alertHistory'
import { formatDateTime, formatRelative } from '../../utils/format'

/**
 * What an automation or a built-in rule is raising now, in its drawer above the actions: one row per
 * alert, its severity in words (or that it could not be evaluated), what it is about, and since when,
 * then its state and Acknowledge or Withdraw, since each subject's alert is acknowledged on its own.
 * The two drawers draw it alike, and their Recent Firings dialog lists what came before.
 *
 * @param {Array|null|undefined} rows `[{ id, severity, notEvaluated?, subject, detail?, startsAt }]`:
 *   `id` is the alert's, whose live row (AlertActs' context) gives its state and acts; `subject` is
 *   what the alert is about, a node (a device's link, a gateway's id), and `detail` a word after it,
 *   such as the metric. Undefined while the alerts are read, and null when they could not be, so the
 *   list never calls a rule quiet on a read that failed.
 */
export function FiringNow({ rows }) {
  return (
    <section className="firing-now" aria-label="Firing now">
      <div className="context-panel-section-label">Firing now</div>
      {rows === undefined ? <div className="context-field-empty">Reading…</div>
        : rows === null ? <div className="context-field-empty">Not known: the alerts firing now could not be read</div>
          : rows.length === 0 ? <div className="context-field-empty">Not firing</div>
            : (
              <ul className="firing-now-list">
                {rows.map(row => <FiringRow key={row.id} row={row} />)}
              </ul>
            )}
    </section>
  )
}

/** One alert firing now: what FiringNow's caller read, and the live row's state and acts. */
function FiringRow({ row }) {
  const live = useLiveAlert(row.id)
  return (
    <li className="firing-now-item">
      <div className="firing-now-head">
        {row.notEvaluated
          ? <Badge size="sm" tone="warning">Could not be evaluated</Badge>
          : <Badge size="sm" tone={severityOf(row.severity).tone}>{severityOf(row.severity).label}</Badge>}
        {row.subject && <span className="firing-now-subject">{row.subject}</span>}
      </div>
      <div className="firing-now-meta">
        {row.detail && <><span className="mono">{row.detail}</span>{' · '}</>}
        {/* The time in full beside the words, so no tooltip has to hold it. */}
        Started {formatRelative(row.startsAt)} ({formatDateTime(row.startsAt)})
      </div>
      {live && <AlertStateLines alert={live} open />}
      <AlertActs alert={live} />
    </li>
  )
}
