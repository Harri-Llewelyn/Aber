import React from 'react'
import { OverflowText } from './OverflowText'
import { TooltipBubble, useTooltip } from './Tooltip'
import { IconAlertTriangle, IconChevronRight, IconExternalLink, IconShieldAlert } from './Icons'

/**
 * The row of figures above a page's list, a band of the page's card in its own card body: segments
 * divided by thin rules, with no frame around the row or any figure. Four across on a wide window,
 * two by two below 1100px and one column on a phone (App.css). `label` names the group.
 */
export function SummaryCards({ label, testId, children }) {
  return (
    <div className="card-body summary-row">
      <div className="summary-cards" role="group" aria-label={label} data-testid={testId}>
        {children}
      </div>
    </div>
  )
}

const STATE_ICONS = { warning: IconAlertTriangle, danger: IconShieldAlert }

/** The hues a figure's marker may take, each a token in both themes (App.css, themeContrast.test.js). */
export const SUMMARY_HUES = ['blue', 'violet', 'teal', 'slate']

/**
 * One figure in a SummaryCards row: a segment with no border, its title after a marker, and a
 * chevron when it opens something. The marker is a dot in its `hue` (grey without one), and becomes
 * the state's icon while its `tone` ('warning' or 'danger') is set, when the segment also takes a
 * faint tint of the tone. Each line is one line high, cut short with an ellipsis and slid on the
 * segment's hover or focus (OverflowText), so the segment keeps its height whatever its state.
 *
 * With `onOpen` it is a button, `selected` while what it opens is showing; with `href`, a link
 * that opens another application's page in a new tab, marked by its icon; with neither, a focusable
 * group, so its tooltip still shows from the keyboard. `state` is the state in words, never the
 * colour alone, in a role="status" line so a change is announced. `tip` is the whole figure in
 * sentences, one paragraph per entry: the tooltip and, after the title, the accessible name.
 * `flagged` marks the detail line as a warning of its own. `wide` takes two segments' room.
 *
 * @param {string} title
 * @param {React.ReactNode} value The figure.
 * @param {string} [unit] What the figure is, after it: "free of 100.0 GiB".
 * @param {React.ReactNode} [detail] The second line.
 * @param {React.ReactNode} [state] The state line. Leave it out on a figure that has no state; null
 *   keeps the line, empty, on one whose state comes and goes, so the row keeps its height and the
 *   status line is there to announce the state when it arrives.
 * @param {'warning'|'danger'} [tone]
 * @param {'blue'|'violet'|'teal'|'slate'} [hue] The marker's colour, which tells the figures apart.
 * @param {string|string[]} tip
 * @param {React.ReactNode} [badge] Drawn after the title.
 */
export function SummaryCard({ title, value, unit, detail, flagged = false, state, tone, hue, tip, badge, onOpen, href, wide = false, selected = false, testId }) {
  const tooltip = useTooltip()
  // The accessible name carries the tooltip's sentences, so nothing points at the bubble as well.
  const { 'aria-describedby': _describedBy, ...trigger } = tooltip.trigger
  const StateIcon = STATE_ICONS[tone]
  const opens = onOpen || href
  const classes = [
    'summary-card',
    tone && `summary-card-${tone}`,
    SUMMARY_HUES.includes(hue) && `summary-card-hue-${hue}`,
    opens && 'summary-card-opens',
    wide && 'summary-card-wide',
    selected && 'is-selected',
  ].filter(Boolean).join(' ')
  const paragraphs = (Array.isArray(tip) ? tip : [tip]).filter(Boolean)
  const name = `${title}. ${paragraphs.join(' ')}`

  const lines = (
    <>
      <span className="summary-card-head">
        <span className="summary-card-marker" aria-hidden="true">
          {StateIcon ? <StateIcon size={12} /> : <span className="summary-card-dot" />}
        </span>
        <span className="summary-card-title"><OverflowText>{title}</OverflowText></span>
        {badge && <span className="summary-card-badge">{badge}</span>}
        {onOpen && <span className="summary-card-chevron" aria-hidden="true"><IconChevronRight size={14} /></span>}
        {!onOpen && href && <span className="summary-card-chevron" aria-hidden="true"><IconExternalLink size={13} /></span>}
      </span>
      <span className="summary-card-value">
        <OverflowText>
          {value}
          {unit && <span className="summary-card-unit"> {unit}</span>}
        </OverflowText>
      </span>
      {detail != null && (
        <span className={`summary-card-detail${flagged ? ' summary-card-flagged' : ''}`}>
          <OverflowText>
            {flagged && <IconAlertTriangle size={12} />}
            {detail}
          </OverflowText>
        </span>
      )}
      {state !== undefined && (
        <span className="summary-card-state" role="status" data-testid={testId && `${testId}-state`}>
          {state != null && <OverflowText>{state}</OverflowText>}
        </span>
      )}
    </>
  )

  return (
    <>
      {onOpen ? (
        <button
          type="button"
          className={classes}
          data-testid={testId}
          aria-label={name}
          aria-pressed={selected}
          {...trigger}
          onClick={() => { trigger.onClick(); onOpen() }}
        >
          {lines}
        </button>
      ) : href ? (
        <a
          className={classes}
          data-testid={testId}
          href={href}
          target="_blank"
          rel="noreferrer"
          aria-label={name}
          {...trigger}
        >
          {lines}
        </a>
      ) : (
        <div className={classes} data-testid={testId} role="group" aria-label={name} tabIndex={0} {...trigger}>
          {lines}
        </div>
      )}
      <TooltipBubble
        {...tooltip.bubble}
        text={paragraphs.length > 1
          ? paragraphs.map((p, i) => <span key={i} className="summary-card-tip">{p}</span>)
          : paragraphs[0]}
      />
    </>
  )
}
