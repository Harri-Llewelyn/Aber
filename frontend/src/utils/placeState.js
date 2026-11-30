/**
 * The state of a place (a cell, an area, a lane) from its devices, as a pin, a tile dot and a tree's
 * cell row draw it, and its words. The Site Map's legend names these states, and its help gives each a
 * bullet (drift check 214). Neither alert state names what raised the alert: the map relays one and
 * evaluates no threshold of its own, and more than one thing writes them.
 */
import { alertForDevice, alertState } from './alertSubjects'
import { rollupDeviceStatus } from './deviceStatus'

export const STATUS_LABEL = {
  attention: 'Needs attention — a device here is quarantined, waiting to be admitted',
  normal: 'Normal — at least one device here is online',
  idle: 'Nothing live — no device here is currently reporting',
  alert: 'Alert firing — an alert is firing against a device here',
  acknowledged: 'Alert acknowledged — an alert against a device here has been acknowledged'
}

export const STATUS_WORD = {
  attention: 'Needs attention', normal: 'Online', idle: 'Nothing live', alert: 'Alert firing',
  acknowledged: 'Alert acknowledged'
}

/**
 * The state of a set of devices: alert while any alert on them is nobody's, acknowledged while every
 * one is somebody's, and otherwise the connectivity rollup. `alerts` is an alertIndex().
 */
export function placeState(devices, alerts) {
  const states = devices.map(d => alertState(alertForDevice(alerts, d)))
  const alert = states.includes('alert')
  const acknowledged = !alert && states.includes('acknowledged')
  const status = rollupDeviceStatus(devices)
  return { status, alert, acknowledged, pin: alert ? 'alert' : acknowledged ? 'acknowledged' : status }
}

/** A place's state as a chip's dot: a ring for an acknowledged alert, as the tile dot draws it. */
export function placeDotStyle(state) {
  if (state.pin === 'acknowledged') return { background: 'transparent', boxShadow: 'inset 0 0 0 1.5px var(--danger)' }
  return {
    background: state.pin === 'alert' ? 'var(--danger)'
      : state.status === 'normal' ? 'var(--success)'
        : state.status === 'attention' ? 'var(--warning)' : 'var(--text-dim)'
  }
}
