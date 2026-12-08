import React, { useEffect, useRef } from 'react'
import { usePolling } from '../../hooks/usePolling'
import { useLocalSortableRows } from '../../hooks/useTableSort'
import { Badge } from '../common/Badge'
import { Callout } from '../common/Callout'
import { IconClipboardList } from '../common/Icons'
import { Modal } from '../common/Modal'
import { OverflowText } from '../common/OverflowText'
import { RouteLink } from '../common/RouteLink'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { deviceUrl, gatewayUrl, heldDeviceUrl, schemaUrl } from '../../routes'
import { formatDateTime } from '../../utils/format'
import { severityRank } from '../../utils/tableSort'
import {
  DELIVERY_LOG_LIMIT, EVENT_LABELS, deliveryChannel, deliveryOutcome, deliverySubject
} from '../../utils/notifications'

/** The log is read again this often while the dialog is open: a poll, as the Backups page polls. */
const LOG_POLL_MS = 30_000

const eventLabel = (row) => EVENT_LABELS[row.event] || row.event
const channelLabel = deliveryChannel

/**
 * Where the record an event is about is shown, as the event left it: a device held, on the
 * Quarantine tab; one archived, under the Archived filter. None for a deletion, or another row.
 */
function eventRecordUrl(row) {
  const event = row.event === 'event' ? row.event_outbox : null
  if (!event || event.type.endsWith('.deleted')) return null
  if (event.type === 'device.quarantined') return heldDeviceUrl(event.entity_id)
  const archived = event.type.endsWith('.archived')
  if (event.entity_type === 'devices') return deviceUrl(event.entity_id, archived)
  if (event.entity_type === 'gateways') return gatewayUrl(event.entity_id, archived)
  if (event.entity_type === 'schemas') return schemaUrl(event.entity_id)
  return null
}

/** Outcome sorts by severity, as a status column does: Failed first, then Retrying. */
const SORT_COLUMNS = {
  time: { type: 'time', value: row => row.created_at },
  event: { type: 'text', value: eventLabel },
  channel: { type: 'text', value: channelLabel },
  outcome: { type: 'rank', value: row => severityRank(deliveryOutcome(row).tone) },
}

/**
 * The delivery log: the newest messages, newest first, with what became of each: an alert's, a
 * test's, and each of the platform's events sent to a subscription, whose channel is the
 * subscription's name. Every role reads it, an event's row where they read the event. `rows` and `error` are the Notifications tab's, which `onRead` reads again on opening and
 * every 30 seconds while open, so the tab's count of failed messages follows. `foundId` is the row
 * a test's toast named: highlighted, and scrolled to.
 */
export function DeliveryLogModal({ rows, error, foundId = '', onRead, onClose }) {
  usePolling(onRead, LOG_POLL_MS, true)
  const [sorted, sort] = useLocalSortableRows(rows, SORT_COLUMNS)

  const foundRef = useRef(null)
  const found = rows.some(row => row.id === foundId)
  useEffect(() => {
    if (found) foundRef.current?.scrollIntoView?.({ block: 'center' })
  }, [found, foundId])

  return (
    <Modal
      title="Delivery Log"
      icon={<IconClipboardList size={18} />}
      size="window"
      onClose={onClose}
      lead={`The newest ${DELIVERY_LOG_LIMIT} messages, newest first. A message that fails is tried again, for about three hours, before it is marked failed.`}
      dismiss="Close"
    >
      {error && <Callout tone="danger">{error}</Callout>}
      {rows.length === 0 && !error ? (
        <p className="notification-log-empty">Nothing has been sent yet.</p>
      ) : rows.length > 0 && (
        // Fits the dialog (table-fit): below 700px Event, Channel and Attempts give way, and the
        // About cell says the event and the channel on a second line, in every row.
        <div className="table-wrap">
          <table className="table-fit notification-log-table">
            <thead>
              <tr>
                <SortHeader sort={sort} column="time" className="notification-col-time">Time</SortHeader>
                <SortHeader sort={sort} column="event" className="notification-col-event fit-700">Event</SortHeader>
                <SortHeader sort={sort} column="channel" className="notification-col-channel fit-700">Channel</SortHeader>
                <th scope="col">About</th>
                <SortHeader sort={sort} column="outcome" className="notification-col-outcome">Outcome</SortHeader>
                <th scope="col" className="notification-col-attempts fit-700">Attempts</th>
                <th scope="col">Last error</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(row => {
                const outcome = deliveryOutcome(row)
                const subject = deliverySubject(row)
                const recordUrl = eventRecordUrl(row)
                const isFound = row.id === foundId
                return (
                  <tr
                    key={row.id}
                    ref={isFound ? foundRef : undefined}
                    className={isFound ? 'setting-row-found' : undefined}
                    data-delivery={row.id}
                  >
                    <td>{formatDateTime(row.created_at)}</td>
                    <td className="fit-700">{eventLabel(row)}</td>
                    <td className="fit-700">
                      <Tooltip text={channelLabel(row)} describe={false}>
                        <span className="notification-log-cut"><OverflowText>{channelLabel(row)}</OverflowText></span>
                      </Tooltip>
                    </td>
                    <td>
                      {recordUrl ? (
                        <RouteLink to={recordUrl} className="count-link notification-log-cut" title={subject}>
                          <OverflowText>{subject}</OverflowText>
                        </RouteLink>
                      ) : (
                        <Tooltip text={subject} describe={false}>
                          <span className="notification-log-cut"><OverflowText>{subject}</OverflowText></span>
                        </Tooltip>
                      )}
                      <OverflowText className="notification-log-kind">{eventLabel(row)} · {channelLabel(row)}</OverflowText>
                    </td>
                    <td><Badge tone={outcome.tone} size="sm" title={outcome.detail}>{outcome.label}</Badge></td>
                    <td className="fit-700">{row.attempts}</td>
                    <td>
                      {row.last_error ? (
                        <Tooltip text={row.last_error} describe={false}>
                          <span className="notification-log-cut"><OverflowText>{row.last_error}</OverflowText></span>
                        </Tooltip>
                      ) : <span className="notification-log-none">None</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}
