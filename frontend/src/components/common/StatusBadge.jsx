import React from 'react'
import { GATEWAY_STATUS_LABELS, GATEWAY_STATUS_PLAYING_BACK, GATEWAY_STATUS_IDLE } from '../../utils/gatewayStatus'
import { Badge } from './Badge'

/** The Playback gateway's two states (gatewayDisplayStatus): publishing a capture, or resting. */
const PLAYBACK_STATES = {
  [GATEWAY_STATUS_PLAYING_BACK]: {
    tone: 'info',
    title: 'A capture is playing: the playback worker is publishing as this gateway.'
  },
  [GATEWAY_STATUS_IDLE]: {
    tone: 'neutral',
    title: 'No capture is playing. This gateway publishes only during a playback, so idle is its resting state, not a fault.'
  }
}

/**
 * The Badge tone of a gateway status. `warning` is the default for anything unrecognised:
 * `gateways.status` is free text (an NBIRTH payload can override it), so the set is open.
 */
export function gatewayStatusTone(status) {
  const playback = PLAYBACK_STATES[status]
  if (playback) return playback.tone
  if (status === 'ONLINE' || status === 'ACTIVE') return 'success'
  // The enrolment states get their own informational tones: amber means look at this and grey
  // means offline, and a gateway waiting for its bundle is neither. Two tones, not one: solid
  // (pending) for "waiting on a person", dashed (provisioned) for "waiting on a machine". The label
  // says what is being waited for.
  if (status === 'PENDING_ENROLLMENT') return 'pending'
  if (status === 'AWAITING_BIRTH') return 'provisioned'
  if (status === 'OFFLINE') return 'neutral'
  return 'warning'
}

/** Each tone's colour as a filled dot, the colour a device chip's dot takes for the same state. */
const DOT_COLOURS = {
  success: 'var(--success)',
  warning: 'var(--warning)',
  info: 'var(--accent)',
  pending: 'var(--accent)',
  provisioned: 'var(--accent)',
  neutral: 'var(--text-muted)'
}

/**
 * A gateway's live status as a record chip's dot (RecordChip's `dot`), the dot its StatusBadge draws.
 * Waiting on a machine is a ring, as that badge is dashed where waiting on a person is solid.
 */
export function gatewayDotStyle(status) {
  const tone = gatewayStatusTone(status)
  const colour = DOT_COLOURS[tone] || DOT_COLOURS.warning
  return tone === 'provisioned' ? { background: 'transparent', boxShadow: `inset 0 0 0 1.5px ${colour}` } : { background: colour }
}

/**
 * The gateway status chip, drawn through Badge. A status that is not its own explanation says why in its tooltip.
 * `size` is Badge's: "sm" in a table cell.
 */
export function StatusBadge({ status, size }) {
  const playback = PLAYBACK_STATES[status]
  if (playback) return <Badge tone={playback.tone} size={size} dot title={playback.title}>{GATEWAY_STATUS_LABELS[status]}</Badge>

  const isPending = status === 'PENDING_ENROLLMENT' || status === 'AWAITING_BIRTH'
  const tone = gatewayStatusTone(status)

  const label = GATEWAY_STATUS_LABELS[status] || status

  const title = !isPending ? undefined
    : status === 'PENDING_ENROLLMENT'
      ? 'A bundle has been generated for this gateway. It is waiting for the appliance to run it and enrol.'
      : 'The appliance enrolled and holds a broker credential. It has not published its first Sparkplug birth yet.'

  return <Badge tone={tone} size={size} dot title={title}>{label}</Badge>
}
