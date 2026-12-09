import React from 'react'
import { useLocalSortableRows } from '../../hooks/useTableSort'
import { Callout } from '../common/Callout'
import { IconBell } from '../common/Icons'
import { Modal } from '../common/Modal'
import { OverflowText } from '../common/OverflowText'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { formatDateTime } from '../../utils/format'
import { subscriptionEvents } from '../../utils/notifications'

const SORT_COLUMNS = {
  name: { type: 'text', value: sub => sub.name },
  events: { type: 'text', value: sub => subscriptionEvents(sub.event_types) },
  changed: { type: 'time', value: sub => sub.updated_at },
}

/**
 * Where the platform's events go, for every role: each subscription by name, the events it is sent
 * and when it changed, a dialog the toolbar's Subscriptions opens, as the delivery log is. An
 * Administrator opens one by its name (`onOpen`), to edit it over this dialog. The address is a
 * vault secret, so it is never shown. `unsigned` says no event is sent until a signing key is issued.
 */
export function SubscriptionsModal({ subscriptions, unsigned = false, onOpen = null, onClose }) {
  const [sorted, sort] = useLocalSortableRows(subscriptions, SORT_COLUMNS)
  return (
    <Modal
      title="Subscriptions"
      icon={<IconBell size={18} />}
      size="wide"
      onClose={onClose}
      lead="The platform’s events are posted to each of these systems as they happen."
      dismiss="Close"
    >
      {unsigned && subscriptions.length > 0 && (
        <Callout tone="warning">No event is sent until a signing key is issued.</Callout>
      )}
      {subscriptions.length === 0 ? (
        <p className="notification-log-empty">No system is sent the platform’s events now.</p>
      ) : (
        // Fits the dialog (table-fit): below 700px Changed gives way.
        <div className="table-wrap">
          <table className="table-fit notification-subscription-table">
            <thead>
              <tr>
                <SortHeader sort={sort} column="name" className="notification-col-subscription">Subscription</SortHeader>
                <SortHeader sort={sort} column="events">Events sent</SortHeader>
                <SortHeader sort={sort} column="changed" className="notification-col-time fit-700">Changed</SortHeader>
              </tr>
            </thead>
            <tbody>
              {sorted.map(sub => {
                const events = subscriptionEvents(sub.event_types)
                return (
                  <tr key={sub.id} data-subscription={sub.id}>
                    <td>
                      {onOpen ? (
                        <Tooltip text={`Edit ${sub.name}`} describe={false}>
                          <button type="button" className="count-link notification-log-cut" onClick={() => onOpen(sub)}>
                            <OverflowText>{sub.name}</OverflowText>
                          </button>
                        </Tooltip>
                      ) : (
                        <Tooltip text={sub.name} describe={false}>
                          <span className="notification-log-cut"><OverflowText>{sub.name}</OverflowText></span>
                        </Tooltip>
                      )}
                    </td>
                    <td>
                      <Tooltip text={events} describe={false}>
                        <span className="notification-log-cut"><OverflowText>{events}</OverflowText></span>
                      </Tooltip>
                    </td>
                    <td className="fit-700">{formatDateTime(sub.updated_at)}</td>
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
