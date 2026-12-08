import React from 'react'
import { Badge } from '../common/Badge'
import { Callout } from '../common/Callout'
import { IconClipboardList } from '../common/Icons'
import { LoadingState } from '../common/LoadingState'
import { Modal } from '../common/Modal'
import { OverflowText } from '../common/OverflowText'
import { RouteLink } from '../common/RouteLink'
import { ColumnHeader, SortHeader } from '../common/SortHeader'
import { useLocalSortableRows } from '../../hooks/useTableSort'
import { ALERTS_PATH, severityOf } from '../../utils/alertHistory'
import { NO_VALUE, formatDateTime } from '../../utils/format'
import { severityRank } from '../../utils/tableSort'

/** Each column sorts; with none chosen, the rows are newest first, as they were read. */
const SORT = {
  started: { type: 'time', value: r => r.startsAt },
  subject: { type: 'text', value: r => r.subject },
  metric: { type: 'text', value: r => r.metric },
  severity: { type: 'rank', value: r => severityRank(r.notEvaluated ? 'warning' : severityOf(r.severity).tone) },
  state: { type: 'number', value: r => (r.firing ? 0 : 1) },
}
const NO_ROWS = []

/** A text cell, one line, cut to its column and sliding on hover or focus. */
const CutCell = ({ className = '', text }) => (
  <td className={className}><div className="cut-line"><OverflowText>{text || NO_VALUE}</OverflowText></div></td>
)

/**
 * Recent Firings: the newest times an automation or a built-in rule raised an alert, in the shared
 * Modal, a viewer the drawer's Recent Firings opens. Both drawers open it alike, and say what is
 * firing now themselves. Each row is one line high, its texts cut and sliding, and sorts by any
 * column but the labels and the values; narrower than 700px the labels and the values go, and below
 * 520px the metric, so nothing scrolls sideways.
 *
 * @param {string} subject The automation's or the rule's name, after the title.
 * @param {string} lead What the rows are.
 * @param {Array|null} rows `[{ id, startsAt, subject, subjectTo?, metric?, severity, notEvaluated?,
 *   firing, length, labels, values? }]`, newest first; null while they are read. `length` is how long
 *   it fired, in words, or null where nothing says.
 * @param {string} [error] Why they could not be read.
 * @param {string} subjectHeading What the subject column is: Device, or Subject for a rule's alerts.
 * @param {boolean} [withMetric] Draws the Metric column: an automation's alert is about one.
 * @param {boolean} [withValues] Draws the Values column: an automation's alert keeps them.
 * @param {string} emptyText What to say when there is none.
 * @param {Function} onClose
 */
export function RecentFiringsModal({
  subject, lead, rows, error = null, subjectHeading = 'Device', withMetric = false, withValues = false, emptyText, onClose,
}) {
  const [sorted, sort] = useLocalSortableRows(rows || NO_ROWS, SORT)
  return (
    <Modal
      title="Recent Firings"
      subject={subject}
      icon={<IconClipboardList size={18} />}
      size="window"
      lead={lead}
      onClose={onClose}
      dismiss="Close"
    >
      {error && rows === null ? (
        <Callout tone="danger">{`They could not be read: ${error}`}</Callout>
      ) : rows === null ? (
        <LoadingState label="firings" />
      ) : rows.length === 0 ? (
        <p className="apply-note">{emptyText}</p>
      ) : (
        <div className="table-wrap">
          <table className="table-fit recent-firings-table">
            <caption className="sr-only">The most recent times it raised an alert, newest first</caption>
            <thead>
              <tr>
                <SortHeader sort={sort} column="started" title="When the alert started">Started</SortHeader>
                <SortHeader sort={sort} column="subject" className="fit-name" title="What the alert is about">{subjectHeading}</SortHeader>
                {withMetric && <SortHeader sort={sort} column="metric" className="fit-520" title="The metric that crossed">Metric</SortHeader>}
                <SortHeader sort={sort} column="severity" title="How urgent it is">Severity</SortHeader>
                <SortHeader sort={sort} column="state" title="Whether it is firing still, and for how long it fired">State</SortHeader>
                <ColumnHeader className="fit-700" title="The labels the alert carried">Labels</ColumnHeader>
                {withValues && <ColumnHeader className="fit-700" title="The reading that fired it, and the threshold">Values</ColumnHeader>}
              </tr>
            </thead>
            <tbody>
              {sorted.map(r => {
                const severity = severityOf(r.severity)
                return (
                  <tr key={r.id}>
                    <td className="cell-meta">{formatDateTime(r.startsAt)}</td>
                    <td className="fit-name">
                      <div className="cut-line">
                        {r.subjectTo
                          ? <RouteLink to={r.subjectTo} className="count-link" title="Open this device"><OverflowText>{r.subject}</OverflowText></RouteLink>
                          : <OverflowText>{r.subject || NO_VALUE}</OverflowText>}
                      </div>
                    </td>
                    {withMetric && <CutCell className="fit-520 mono" text={r.metric} />}
                    <td>
                      <div className="badge-line">
                        {r.notEvaluated
                          ? <Badge size="sm" tone="warning">Could not be evaluated</Badge>
                          : <Badge size="sm" tone={severity.tone}>{severity.label}</Badge>}
                      </div>
                    </td>
                    <td className="cell-meta">
                      {r.firing ? 'Firing' : 'Ended'}{r.length ? ` · ${r.length}` : ''}
                    </td>
                    <CutCell className="fit-700 cell-meta" text={r.labels} />
                    {withValues && <CutCell className="fit-700 cell-meta" text={r.values} />}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="apply-note recent-firings-note">
        Every alert of the last 24 hours, from every rule and automation, is on{' '}
        <RouteLink to={ALERTS_PATH} className="count-link">Alert history</RouteLink>.
      </p>
    </Modal>
  )
}
