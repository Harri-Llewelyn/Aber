import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { api } from '../../api'
import { useSortableRows } from '../../hooks/useTableSort'
import { useUrlState } from '../../hooks/useUrlState'
import { deliveryLogUrl, notificationsUrl } from '../../routes'
import { ActionButton } from '../common/ActionButton'
import { Callout } from '../common/Callout'
import { IconActivity, IconAlertTriangle, IconClipboardList, IconGlobe, IconLock, IconMail, IconZap } from '../common/Icons'
import { OverflowText } from '../common/OverflowText'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { DeliveryLogModal } from '../modals/DeliveryLogModal'
import { EmailModal } from '../modals/EmailModal'
import { SigningKeyModal } from '../modals/SigningKeyModal'
import { SubscriptionModal } from '../modals/SubscriptionModal'
import { WebhookModal } from '../modals/WebhookModal'
import { formatDateTime } from '../../utils/format'
import { ALLOWED_HOSTS_KEY, DELIVERY_LOG_LIMIT, EMAIL_ROLES_KEY, roleLabel, subscriptionEvents } from '../../utils/notifications'

/** While a test is out, how often its row is read, and for how long, before the log takes over. */
const TEST_POLL_MS = 1000
const TEST_WAIT_MS = 30_000

/**
 * The webhook's toolbar button. Unset or incomplete is a warning, as the Backups destination's is:
 * nothing is sent until it has an address and a signing key. Set, it is filled and its tooltip says
 * where the hosts stand.
 */
function WebhookButton({ webhook, onEdit }) {
  const descriptionId = useId()
  const ready = webhook.urlSet && webhook.signingKeyIssuedAt
  if (ready) {
    return (
      <Tooltip text={`Posts to an address on ${webhook.allowedHosts.length ? webhook.allowedHosts.join(', ') : 'no allowed host yet'}`}>
        <button className="btn btn-primary btn-sm" onClick={onEdit}><IconGlobe size={14} /> Change Webhook</button>
      </Tooltip>
    )
  }
  const message = webhook.urlSet
    ? 'Nothing is sent until a signing key is issued.'
    : 'Nothing is sent: the webhook has no address.'
  return (
    <>
      <Tooltip text={message} describe={false}>
        <button className="btn btn-warning btn-sm" onClick={onEdit} aria-describedby={descriptionId}>
          <IconAlertTriangle size={14} /> {webhook.urlSet ? 'Change Webhook' : 'Set Up the Webhook'}
        </button>
      </Tooltip>
      <span id={descriptionId} className="sr-only">{message}</span>
    </>
  )
}

/**
 * The email's toolbar button, as the webhook's: nothing told, or no relay to send through, is a
 * warning that nothing is sent; set, it is filled and its tooltip says who is told.
 */
function EmailButton({ email, onEdit }) {
  const descriptionId = useId()
  const told = email.roles.length > 0
  const unavailable = email.relay !== null && !email.relay.available
  if (told && !unavailable) {
    return (
      <Tooltip text={`Emails the ${email.roles.map(roleLabel).join(', ')} role${email.roles.length === 1 ? '' : 's'}`}>
        <button className="btn btn-primary btn-sm" onClick={onEdit}><IconMail size={14} /> Change Email</button>
      </Tooltip>
    )
  }
  const message = unavailable ? 'Nothing is sent: this site has no mail relay yet.' : 'Nothing is emailed: no role is told.'
  return (
    <>
      <Tooltip text={message} describe={false}>
        <button className="btn btn-warning btn-sm" onClick={onEdit} aria-describedby={descriptionId}>
          <IconAlertTriangle size={14} /> {told ? 'Change Email' : 'Set Up Email'}
        </button>
      </Tooltip>
      <span id={descriptionId} className="sr-only">{message}</span>
    </>
  )
}

/**
 * Who is emailed, and whether this site can send at all, in words, for every role: the roles are not
 * a secret, and a person told by email should be able to see why. The lowest severity is the row
 * of the table below.
 */
function EmailStatus({ email }) {
  const told = email.roles.length > 0
  const unavailable = email.relay !== null && !email.relay.available
  return (
    <section className="notification-email" aria-label="Email" data-testid="email-status">
      {unavailable && (
        <Callout tone="warning">Email cannot be sent yet. {email.relay.reason}</Callout>
      )}
      <p className="notification-log-lead">
        {told
          ? `Alerts are emailed to people with the ${email.roles.map(roleLabel).join(', ')} role${email.roles.length === 1 ? '' : 's'} who have an email address on their account.`
          : 'Nobody is emailed about alerts yet. An Administrator chooses the roles.'}
      </p>
    </section>
  )
}

const SUBSCRIPTION_SORT = {
  name: { type: 'text', value: sub => sub.name },
  events: { type: 'text', value: sub => subscriptionEvents(sub.event_types) },
  changed: { type: 'time', value: sub => sub.updated_at },
}

/**
 * Where the platform's events go, for every role, as who is emailed is: each subscription by name
 * and the events it is sent. An Administrator opens one by its name (`onOpen`). The address is a
 * vault secret, so it is never shown. A subscription waiting on the signing key says so.
 */
function SubscriptionList({ subscriptions, unsigned, onOpen }) {
  const [sorted, sort] = useSortableRows(subscriptions, SUBSCRIPTION_SORT)
  return (
    <section className="notification-subscriptions" aria-label="Event subscriptions" data-testid="event-subscriptions">
      {unsigned && subscriptions.length > 0 && (
        <Callout tone="warning">No event is sent until a signing key is issued.</Callout>
      )}
      {subscriptions.length === 0 ? (
        <p className="notification-log-lead">
          No other system is sent the platform’s events yet. An Administrator adds a subscription for each one.
        </p>
      ) : (
        <>
          <p className="notification-log-lead">The platform’s events are posted to each of these systems as they happen.</p>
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
                          <Tooltip text={`Change ${sub.name}`} describe={false}>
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
        </>
      )}
    </section>
  )
}

/**
 * The delivery log's toolbar button, for every role. While any of the newest messages failed it is a
 * warning, as the webhook's and email's are while nothing can be sent, and says how many.
 */
function DeliveryLogButton({ failed, onOpen }) {
  const descriptionId = useId()
  if (failed === 0) {
    return (
      <Tooltip text={`The newest ${DELIVERY_LOG_LIMIT} messages, and what became of each`}>
        <button className="btn btn-primary btn-sm" onClick={onOpen}><IconClipboardList size={14} /> Delivery Log</button>
      </Tooltip>
    )
  }
  const message = `${failed} of the newest ${DELIVERY_LOG_LIMIT} messages failed. The log says why.`
  return (
    <>
      <Tooltip text={message} describe={false}>
        <button className="btn btn-warning btn-sm" onClick={onOpen} aria-describedby={descriptionId}>
          <IconAlertTriangle size={14} /> Delivery Log ({failed})
        </button>
      </Tooltip>
      <span id={descriptionId} className="sr-only">{message}</span>
    </>
  )
}

/**
 * The Notifications category: the toolbar for the webhook, its signing key and a test, for email,
 * who it tells and a test, and for the platform's events, a subscription to add; who is emailed and
 * whether the site can send, in words, and where the events go, for every role; and the category's
 * settings table (`children`), as every category has one. The toolbar is an Administrator's, as
 * every change on Settings is, but for Delivery Log, which every role reads. The log is a dialog
 * with an address (`?log=1`, with `&delivery=<id>` at a message's row).
 */
export function NotificationsPanel({ children, showToast, readOnly = false }) {
  const [webhook, setWebhook] = useState(null)
  const [webhookError, setWebhookError] = useState(null)
  const [email, setEmail] = useState(null)
  const [emailError, setEmailError] = useState(null)
  const [editingEmail, setEditingEmail] = useState(false)
  const [emailTesting, setEmailTesting] = useState(false)
  const [rows, setRows] = useState([])
  const [logError, setLogError] = useState(null)
  const [editing, setEditing] = useState(false)
  const [issuing, setIssuing] = useState(false)
  const [testing, setTesting] = useState(false)
  const [subscriptions, setSubscriptions] = useState(null)
  const [subscriptionsError, setSubscriptionsError] = useState(null)
  // null, 'new', or the subscription being changed.
  const [subscribing, setSubscribing] = useState(null)
  const [logOpen, setLogOpen] = useUrlState('log', false)
  const [foundDelivery, setFoundDelivery] = useUrlState('delivery', '')
  // Set again on every mount, so a remount (React's strict mode makes one) reads as alive.
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const loadWebhook = useCallback(async () => {
    try {
      const w = await api.notificationWebhook()
      if (alive.current) { setWebhook(w); setWebhookError(null) }
    } catch (err) {
      if (alive.current) setWebhookError(err.message)
    }
  }, [])

  const loadEmail = useCallback(async () => {
    try {
      const e = await api.notificationEmail()
      if (alive.current) { setEmail(e); setEmailError(null) }
    } catch (err) {
      if (alive.current) setEmailError(err.message)
    }
  }, [])

  const loadLog = useCallback(async () => {
    try {
      const data = await api.notificationDeliveries()
      if (alive.current) { setRows(data); setLogError(null) }
    } catch (err) {
      if (alive.current) setLogError(err.message)
    }
  }, [])

  const loadSubscriptions = useCallback(async () => {
    try {
      const data = await api.eventSubscriptions()
      if (alive.current) { setSubscriptions(data); setSubscriptionsError(null) }
    } catch (err) {
      if (alive.current) setSubscriptionsError(err.message)
    }
  }, [])

  // The log is read on opening, for the button's count, and after each test; the dialog reads it
  // every 30 seconds while open.
  useEffect(() => { loadWebhook(); loadEmail(); loadSubscriptions(); loadLog() }, [loadWebhook, loadEmail, loadSubscriptions, loadLog])
  // Failed, as deliveryOutcome() words it.
  const failed = rows.filter(row => row.state === 'dead').length
  const closeLog = () => { setLogOpen(false); setFoundDelivery('') }

  const onWebhookSaved = async () => {
    setEditing(false)
    showToast('Webhook saved. Each alert is posted to it from now on.', 'success', { to: notificationsUrl() })
    await loadWebhook()
  }

  const onRemove = async () => {
    const dropped = await api.clearNotificationWebhookUrl()
    setEditing(false)
    showToast(dropped ? `Webhook removed. ${dropped} waiting message${dropped === 1 ? ' was' : 's were'} dropped.` : 'Webhook removed.',
      'success', { to: notificationsUrl() })
    await Promise.all([loadWebhook(), loadLog()])
  }

  // Through the queue, as every message: the row's outcome is the answer, read until it settles.
  // `channel` words the toast: the webhook's receiver answers, a mail relay accepts.
  const runTest = async (channel, queue, setBusy) => {
    const byEmail = channel === 'email'
    setBusy(true)
    try {
      const id = await queue()
      await loadLog()
      const until = Date.now() + TEST_WAIT_MS
      let row = null
      while (alive.current && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, TEST_POLL_MS))
        row = (await api.notificationDeliveries({ id, limit: 1 }))[0] || null
        if (row && row.state !== 'pending') break
      }
      await loadLog()
      if (!row || row.state === 'pending') {
        showToast(`${byEmail ? 'Test email' : 'Test'} queued. The delivery log shows how it went once the dispatcher has sent it.`, 'info', { to: deliveryLogUrl(id) })
      } else if (row.state === 'sent') {
        showToast(byEmail ? 'Test email sent: the mail relay accepted it for your address.' : `Test sent: the receiver answered ${row.response_status ?? 'with success'}.`,
          'success', { to: deliveryLogUrl(id) })
      } else {
        showToast(`${byEmail ? 'Test email' : 'Test'} failed: ${row.last_error || (byEmail ? 'the mail relay did not accept it.' : 'the receiver did not accept it.')}`, 'error', { to: deliveryLogUrl(id) })
      }
    } catch (err) {
      showToast(err.message, 'error')
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const sendTest = () => runTest('webhook', api.sendTestNotification, setTesting)
  const sendTestEmail = () => runTest('email', api.sendTestEmailNotification, setEmailTesting)

  // The dialog's save and remove, here so the toast follows the write. A host allowed in the dialog
  // is saved first, as the webhook's dialog saves its hosts before its address.
  const saveSubscription = async ({ id, name, eventTypes, url, allowHost }) => {
    if (allowHost) await api.patchSetting(ALLOWED_HOSTS_KEY, [...(webhook?.allowedHosts || []), allowHost])
    await api.saveEventSubscription({ id, name, eventTypes, url })
    setSubscribing(null)
    showToast(id ? `Subscription ${name} saved.` : `Subscription ${name} added. Its events are posted to it from now on.`,
      'success', { to: notificationsUrl() })
    await Promise.all([loadSubscriptions(), allowHost && loadWebhook()])
  }

  const removeSubscription = async () => {
    const { id, name } = subscribing
    const dropped = await api.removeEventSubscription(id)
    setSubscribing(null)
    showToast(dropped ? `Subscription ${name} removed. ${dropped} waiting event${dropped === 1 ? ' was' : 's were'} dropped.` : `Subscription ${name} removed.`,
      'success', { to: notificationsUrl() })
    await Promise.all([loadSubscriptions(), loadLog()])
  }

  const onEmailSaved = async (roles) => {
    setEditingEmail(false)
    showToast(roles.length
      ? `Email saved. Alerts are emailed to the ${roles.map(roleLabel).join(', ')} role${roles.length === 1 ? '' : 's'}.`
      : 'Email saved. Nobody is emailed about alerts now.', 'success', { to: notificationsUrl() })
    await loadEmail()
  }

  const emailUnavailable = email?.relay != null && !email.relay.available
  const ready = webhook?.urlSet && webhook?.signingKeyIssuedAt
  const testBlocked = !webhook?.urlSet ? 'Set the webhook’s address first'
    : !webhook?.signingKeyIssuedAt ? 'Issue a signing key first: every message is signed' : null

  return (
    <>
      {/* The page's actions, under the tab bar, as a toolbar's are: an Administrator's, but for
          Delivery Log, which every role reads, so it sits outside that check. */}
      <div className="filter-bar">
        {(readOnly || (webhook && !webhook.visible)) && (
          <span className="setting-fixed notification-admin-note">
            Only an Administrator sees and changes the webhook, who is emailed and where events go. Every role reads the delivery log.
          </span>
        )}
        <div className="filter-bar-actions">
          {!readOnly && webhook?.visible && (<>
            <Tooltip text={webhook.signingKeyIssuedAt
              ? `Issued ${formatDateTime(webhook.signingKeyIssuedAt)}. Rotating stops the old key at once.`
              : 'Generate the key each message is signed with. It is shown once.'}>
              <button className="btn btn-primary btn-sm" onClick={() => setIssuing(true)}>
                <IconLock size={14} /> {webhook.signingKeyIssuedAt ? 'Rotate Signing Key' : 'Issue Signing Key'}
              </button>
            </Tooltip>
            <ActionButton
              className="btn btn-primary btn-sm"
              onClick={sendTest}
              disabled={!ready}
              title={testBlocked || 'Post an aber.test message and show how it went'}
              pending={testing}
              pendingLabel="Sending…"
            >
              <IconZap size={14} /> Send a Test
            </ActionButton>
            <WebhookButton webhook={webhook} onEdit={() => setEditing(true)} />
            {email && <EmailButton email={email} onEdit={() => setEditingEmail(true)} />}
            {email && (
              <ActionButton
                className="btn btn-primary btn-sm"
                onClick={sendTestEmail}
                disabled={emailUnavailable}
                title={emailUnavailable ? email.relay.reason : 'Email a test to your own address and show how it went'}
                pending={emailTesting}
                pendingLabel="Sending…"
              >
                <IconMail size={14} /> Email a Test
              </ActionButton>
            )}
            <Tooltip text="Send the platform’s events to another system, such as an ERP">
              <button className="btn btn-primary btn-sm" onClick={() => setSubscribing('new')}>
                <IconActivity size={14} /> Add Subscription
              </button>
            </Tooltip>
          </>)}
          <DeliveryLogButton failed={failed} onOpen={() => setLogOpen(true)} />
        </div>
      </div>

      {(webhookError || emailError || subscriptionsError) && (
        <div className="card-body">
          <Callout tone="danger">{webhookError || emailError || subscriptionsError}</Callout>
        </div>
      )}

      {email && <EmailStatus email={email} />}
      {subscriptions && (
        <SubscriptionList
          subscriptions={subscriptions}
          unsigned={!!webhook?.visible && !webhook.signingKeyIssuedAt}
          onOpen={!readOnly && webhook?.visible ? setSubscribing : null}
        />
      )}

      <div className="table-wrap settings-wrap">{children}</div>

      {editing && webhook && (
        <WebhookModal
          webhook={webhook}
          saveHosts={hosts => api.patchSetting(ALLOWED_HOSTS_KEY, hosts)}
          writeUrl={api.setNotificationWebhookUrl}
          onSaved={onWebhookSaved}
          onRemove={onRemove}
          onClose={() => setEditing(false)}
        />
      )}
      {editingEmail && email && (
        <EmailModal
          roles={email.roles}
          relay={email.relay}
          saveRoles={roles => api.patchSetting(EMAIL_ROLES_KEY, roles)}
          onSaved={onEmailSaved}
          onClose={() => setEditingEmail(false)}
        />
      )}
      {subscribing && webhook && (
        <SubscriptionModal
          subscription={subscribing === 'new' ? null : subscribing}
          allowedHosts={webhook.allowedHosts}
          signingKeyIssued={!!webhook.signingKeyIssuedAt}
          save={saveSubscription}
          remove={removeSubscription}
          onClose={() => setSubscribing(null)}
        />
      )}
      {logOpen && (
        <DeliveryLogModal rows={rows} error={logError} foundId={foundDelivery} onRead={loadLog} onClose={closeLog} />
      )}
      {issuing && webhook && (
        <SigningKeyModal
          issuedAt={webhook.signingKeyIssuedAt}
          onIssued={loadWebhook}
          onClose={() => setIssuing(false)}
          showToast={showToast}
        />
      )}
    </>
  )
}
