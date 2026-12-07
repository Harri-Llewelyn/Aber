import { HELP_FILES } from './index'

/**
 * Opening the help panel at a file and a heading, from anywhere in the app. The panel
 * (components/common/HelpPanel.jsx) listens; nothing else needs a handle on it. Two ways in:
 *   openHelpAt('guides/glossary', 'quarantine')       from code, such as a search result
 *   <a data-help="guides/glossary#quarantine" href=…>  from markup: the panel takes a plain click
 *                                                     on it, and the href is the fallback
 * Pop out opens help in a window of its own instead (openHelpWindow). Both always open the panel,
 * never that window, which keeps what the person chose to keep there.
 * See frontend/README.md, Contextual help.
 */

const listeners = new Set()

/**
 * `{ file, anchor }` for a value such as `site/install`, `site/install#upgrading` or
 * `help/site/install.md`, or null when no such file is bundled.
 */
export function helpTarget(value, heading = null) {
  let spec = String(value ?? '').trim()
  const hash = spec.indexOf('#')
  let anchor = heading || null
  if (hash !== -1) {
    anchor = anchor || spec.slice(hash + 1) || null
    spec = spec.slice(0, hash)
  }
  if (spec.startsWith('help/')) spec = spec.slice('help/'.length)
  if (spec.endsWith('.md')) spec = spec.slice(0, -'.md'.length)
  return HELP_FILES[spec] ? { file: spec, anchor } : null
}

/**
 * Opens the help panel at `file` (a key of HELP_FILES, such as `guides/tutorial`), scrolled to the
 * heading `headingId` when one is given. While the panel is open this is a step Back returns from.
 * Returns false, and does nothing, for a file that is not bundled.
 */
export function openHelpAt(file, headingId = null) {
  const target = helpTarget(file, headingId)
  if (!target) return false
  for (const listener of listeners) listener(target)
  return true
}

/** For the panel: calls `listener({ file, anchor })` on each request. Returns the unsubscribe. */
export function onHelpRequest(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The help window's name: a second Pop out loads into the window the first opened. */
export const HELP_WINDOW_NAME = 'aber-help'
/** Its width as it opens, in CSS pixels: what half of a 1440px screen gave help before. */
export const HELP_WINDOW_WIDTH = 720

/**
 * Opens `address` (a `/help` address, routes.js) in the help window, as tall as the screen at its
 * right-hand edge, or in that window again while it is open, and brings it forward. Returns the
 * window, or null where the browser blocked it. Not noopener: the handle is how a block is seen, and
 * both pages are this origin's (frontend/nginx.conf).
 */
export function openHelpWindow(address) {
  const { availWidth = 0, availHeight = 0, availLeft = 0, availTop = 0 } = window.screen ?? {}
  const features = [
    'popup',
    `width=${HELP_WINDOW_WIDTH}`,
    availHeight ? `height=${availHeight}` : null,
    `left=${availLeft + Math.max(0, availWidth - HELP_WINDOW_WIDTH)}`,
    `top=${availTop}`,
  ].filter(Boolean).join(',')
  let opened = null
  try {
    opened = window.open(address, HELP_WINDOW_NAME, features)
  } catch {
    opened = null
  }
  if (!opened || opened.closed) return null
  opened.focus?.()
  return opened
}
