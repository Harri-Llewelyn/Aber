import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RouteLink } from './RouteLink'
import { Tooltip } from './Tooltip'
import { NO_VALUE } from '../../utils/format'
import { useTrackWidth } from '../../hooks/useTrackWidth'

/** The gap between entries, as `.tag-list` and `.tag-list-shown` set it in App.css. */
const GAP = 4

/** How many chips a one-line column asks room for, and shows before it is measured (jsdom). */
const LINE_ASK = 3

/** The most chips a one-line column shows, when the table gives it room for more than it asked. */
const LINE_MOST = 6

/** The entries as drawn: a chip as it is, any other entry as a badge with its tooltip. */
const drawn = (tags) => tags.map(tag => (tag.chip ? <React.Fragment key={tag.key}>{tag.chip}</React.Fragment> : (
  <Tooltip key={tag.key} text={tag.title}>
    <span className={tag.className} style={tag.style}>{tag.content}</span>
  </Tooltip>
)))

/** "and N more", a link to the list that holds the rest; its name says how many of what. */
const MoreLink = ({ more, hidden }) => (
  <RouteLink
    className="count-link tag-list-more"
    to={more.to}
    title={more.title}
    onNavigate={more.onNavigate}
    aria-label={more.noun ? `and ${hidden} more ${more.noun}` : undefined}
  >
    and {hidden} more
  </RouteLink>
)

/**
 * How many of the chips measured at `widths` fit on a line `px` wide, whole, with room for "and N more"
 * (`link` wide) while any of the `total` is left out. At least one: a lone chip too wide is cut.
 */
export function chipsThatFit(widths, link, total, px) {
  let used = 0
  for (let k = 0; k < widths.length; k += 1) {
    const next = used + (k ? GAP : 0) + widths[k]
    const room = total > k + 1 ? GAP + link : 0
    if (next + room > px + 0.5) return Math.max(1, k)
    used = next
  }
  return widths.length
}

/**
 * A table's chip column: one line of the whole chips that fit, then "and N more". The cell's width is
 * the table's: the shown row adds nothing to its column (`contain: inline-size`), and a sizer asks the
 * column for room for LINE_ASK chips at their natural width, measured once off-screen, so what is shown
 * never changes the width it is measured against. Unmeasured, as in jsdom, it shows LINE_ASK.
 */
function OneLine({ ordered, more }) {
  const candidates = ordered.slice(0, LINE_MOST)
  const total = ordered.length
  const key = `${candidates.map(t => t.key).join('\n')}\n${total}`
  const [measured, setMeasured] = useState(null)
  const measuring = measured?.key !== key
  const measureRef = useRef(null)
  const [rowRef, rowPx] = useTrackWidth()

  // The chips' natural widths, and the widest "and N more" there could be, read before paint.
  useLayoutEffect(() => {
    if (!measuring || !measureRef.current) return
    const items = [...measureRef.current.children]
    const link = total > 1 ? (items.pop()?.offsetWidth ?? 0) : 0
    setMeasured({ key, widths: items.map(el => el.offsetWidth), link })
  }, [measuring, key, total])
  // A web font that lands after the first measure changes every width: measure again once fonts are in.
  useEffect(() => {
    let live = true
    document.fonts?.ready?.then(() => { if (live) setMeasured(null) })
    return () => { live = false }
  }, [])

  const widths = measuring ? [] : measured.widths
  const known = widths.some(w => w > 0) && rowPx > 0
  const fits = known ? chipsThatFit(widths, measured.link, total, rowPx) : Math.min(candidates.length, LINE_ASK)
  const hidden = total - fits
  const asked = widths.slice(0, LINE_ASK)
  const ask = asked.reduce((sum, w) => sum + w, 0) + GAP * Math.max(0, asked.length - 1)
    + (total > asked.length && asked.length ? GAP + measured.link : 0)

  return (
    <div className="tag-list-line">
      <div className="tag-list-sizer" aria-hidden="true" style={{ gridTemplateColumns: `minmax(0, ${Math.ceil(ask)}px)` }} />
      <div className="tag-list-shown" ref={rowRef}>
        {drawn(candidates.slice(0, fits))}
        {hidden > 0 && more && <MoreLink more={more} hidden={hidden} />}
      </div>
      {measuring && (
        <div className="tag-list-measure" aria-hidden="true" style={{ visibility: 'hidden' }}>
          <div className="tag-list-measure-row" ref={measureRef}>
            {drawn(candidates)}
            {total > 1 && <span className="count-link tag-list-more">and {total - 1} more</span>}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * A tag list that collapses past `limit`, with a "+N" control to reveal the rest. Priority tags are
 * floated to the front before the cut, so a list collapsed past `limit` shows them first: the Cells
 * page pins an archived gateway. Each entry is `{ key, content, className?,
 * style?, title?, priority?, label? }`; `title` is the entry's tooltip, for a pointer, and `label`
 * is what the overflow tooltip reads, which differs from `key` where the identity is a UUID. An entry
 * with `chip`, a RecordChip, is drawn as it is, with the chip's own tooltip.
 *
 * `more`, `{ to, title, noun?, onNavigate? }`, makes the rest one link to the list that holds them, "and
 * N more", named "and N more {noun}", in place of "+N": a gateway's devices open on the Devices page
 * filtered to it, a cell's gateways in its drawer on this page (`onNavigate`).
 *
 * `line` is a table's chip column (OneLine): one line high, the whole chips that fit and then "and N
 * more", at most LINE_MOST of them, and at least one, cut with an ellipsis when it alone is too wide.
 * `limit` does not apply to it.
 */
export function TagList({ tags, limit = 2, more = null, line = false }) {
  const [expanded, setExpanded] = useState(false)

  const entries = (tags || []).filter(Boolean)
  if (entries.length === 0) return <span className="cell-meta">{NO_VALUE}</span>

  const ordered = [
    ...entries.filter(t => t.priority),
    ...entries.filter(t => !t.priority),
  ]

  if (line) return <OneLine ordered={ordered} more={more} />

  const hidden = Math.max(0, ordered.length - limit)
  const shown = expanded || hidden === 0 ? ordered : ordered.slice(0, limit)

  return (
    <div className="tag-list">
      {drawn(shown)}

      {hidden > 0 && more && <MoreLink more={more} hidden={hidden} />}

      {/* The hidden names go in the tooltip as well as behind the click, so the row can be
          scanned without changing its height. */}
      {hidden > 0 && !more && (
        <Tooltip text={expanded ? null : ordered.slice(limit).map(t => t.label ?? t.key).join(', ')}>
          <button
            type="button"
            className="tag-overflow"
            aria-expanded={expanded}
            onClick={() => setExpanded(e => !e)}
          >
            {expanded ? 'show less' : `+${hidden}`}
          </button>
        </Tooltip>
      )}
    </div>
  )
}
