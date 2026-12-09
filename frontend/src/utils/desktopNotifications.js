import { severityOf } from './alertHistory'
import { alertPage, builtInAlertUrl } from '../routes'

/**
 * Desktop notifications for a firing alert: what one says, how long it waits to name its subject,
 * and where a click on it leads. The browser's side is utils/notificationPermission.js.
 */

/** The most a place lookup may delay a notification: a slow read shows the Sparkplug id instead. */
export const SUBJECT_WAIT_MS = 2000

/**
 * What a click on a notification opens, in the alert counter's order and its toasts': the page
 * alertPage() names through `navigate`, if the viewer may open it (`canOpen`, called with the page's
 * id); else a device or gateway through `showDevice` and `showGateway`, at its own address; else
 * the alert's rule on Automations › Built-in, through `navigate` too. Returns the function to call
 * with the alert.
 */
export function alertOpener({ showDevice, showGateway, navigate, canOpen }) {
  return (alert) => {
    const own = alertPage(alert, canOpen)?.to
    if (own) return navigate?.(own)
    const kind = alert?.entity_type || 'device'
    if (kind === 'device' && alert?.sparkplug_id) return showDevice?.(alert.sparkplug_id)
    if (kind === 'gateway' && alert?.sparkplug_id) return showGateway?.(alert.sparkplug_id)
    const to = builtInAlertUrl(alert)
    return to ? navigate?.(to) : undefined
  }
}

/**
 * What a notification for `alert` says: the alert's name, then its severity in words and the
 * subject. `subject` is `{ name, place }` from api.readAlertSubject(), or null, when the subject is
 * named by its Sparkplug id. It carries no reading: the alert counter holds the summary, which has
 * the values in it.
 */
export function alertNotificationText(alert, subject = null) {
  const kind = alert?.entity_type || 'device'
  const severity = severityOf(alert?.severity).label
  let about
  if (kind === 'device' || kind === 'gateway') {
    const name = subject?.name || alert?.sparkplug_id
    about = name ? `${kind} ${name}` : `a ${kind}`
    if (subject?.place) about += `, in ${subject.place}`
  } else {
    about = kind === 'service_identity' ? 'a machine identity' : 'the platform'
  }
  return { title: alert?.alert_name || 'Alert', body: `${severity} on ${about}.` }
}
