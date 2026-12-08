import { alertJob } from '../routes'
import { alertForGateway, alertIndex, alertsForGateway, worstAlert, worstFirst } from './alertSubjects'
import { isSuppressed } from './alertSuppression'

/*
 * The Playback gateway on the Gateways page, as replay lanes are in History (replayLanes.js): left off
 * the list until a check shows it, or until something is wrong with it. The Devices page lists the
 * lanes on a Replay tab of their own instead.
 */

/** The query key of the check, as the Gateways page keeps it: `?playback=1`. */
export const PLAYBACK_GATEWAY_PARAM = 'playback'

export const PLAYBACK_GATEWAY_LABEL = 'Show Playback gateway'

export const PLAYBACK_GATEWAY_TIP =
  'The Playback gateway is left off the list. It republishes captures, and no machine reports through it.'

/** An alert about a playback: a playback job's, or the playback worker's. */
const isPlaybackAlert = (alert) => alert?.rule_uid === 'aber-playback-worker-stale' || alertJob(alert)?.kind === 'playback'

/**
 * The alert that decides the Playback gateway's state, or null: one on it, or on a playback, which only
 * it publishes, the worse winning and its own winning a tie. A suppressed one colours nothing, so it
 * is left out: the drawer lists it among its banners (playbackAlerts()).
 */
export function playbackAlert(gateway, activeAlerts = []) {
  const own = alertForGateway(alertIndex(activeAlerts, 'gateway'), gateway)
  return worstAlert(own, ...activeAlerts.filter(a => !isSuppressed(a) && isPlaybackAlert(a)))
}

/** Every alert on the Playback gateway or on a playback, worst first, the suppressed last: its drawer's banners. */
export const playbackAlerts = (gateway, activeAlerts = []) =>
  worstFirst([...alertsForGateway(activeAlerts, gateway), ...activeAlerts.filter(isPlaybackAlert)])

/**
 * What is wrong with the Playback gateway, in words, or null: an alert on it, or on a playback
 * (playbackAlert()); or a device held in quarantine behind it. A suppressed alert is kept quiet.
 *
 * @param {object} gateway The Playback gateway's row.
 * @param {object} state `{ activeAlerts, quarantined }`: the firing alerts, and the ids of the gateways
 * with a device in quarantine.
 */
export function playbackProblem(gateway, { activeAlerts = [], quarantined = new Set() } = {}) {
  const alert = playbackAlert(gateway, activeAlerts)
  if (alert) return `an alert is firing: ${alert.alert_name}`
  return quarantined.has(gateway?.gateway_id) ? 'it has a device in quarantine' : null
}
