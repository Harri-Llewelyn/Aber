import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RouteLink } from './RouteLink'
import { Tooltip } from './Tooltip'
import { NO_VALUE } from '../../utils/format'
import { useTrackWidth } from '../../hooks/useTrackWidth'
import { OverflowText } from './OverflowText'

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

/** A count of records in words, "2 devices" or "1 device", from the plural noun `more` names them by. */
const countWords = (n, noun) => (n === 1 ? `1 ${noun === 'people' ? 'person' : noun.replace(/s\b/, '')}` : `${n} ${noun}`)

/**
 * The link to the list that holds the records not shown: "and N more", named "and N more {noun}", or,
 * with no chip beside it (`alone`), the count itself, "2 devices". It is never wider than the room left:
 * its words are an OverflowText, cut with an ellipsis that slides.
 */
const MoreLink = ({ more, hidden, alone = false }) => (
  <RouteLink
    className="count-link tag-list-more"
    to={more.to}
    title={more.title}
    onNavigate={more.onNavigate}
    aria-label={!alone && more.noun ? `and ${hidden} more ${more.noun}` : undefined}
  >
    <OverflowText>{alone ? countWords(hidden, more.noun || 'more') : `and ${hidden} more`}</OverflowText>
  </RouteLink>
)

/**
 * How many of the chips measured at `widths` fit on a line `px` wide, whole, with room for "and N more"
 * (`link` wide) while any of the `total` is left out. The first chip may be cut, but never below `least`,
 * its icon, dot and flags and four letters of its name; where even that and the link do not fit, none:
 * the link stands alone.
 */
export function chipsThatFit({ widths, link, total, px, least }) {
  let used = 0
  for (let k = 0; k < widths.length; k += 1) {
    const next = used + (k ? GAP : 0) + widths[k]
    const room = total > k + 1 ? GAP + link : 0
    if (next + room > px + 0.5) {
      if (k > 0) return k
      return Math.min(least, widths[0]) + room <= px + 0.5 ? 1 : 0
    }
    used = next
  }
  return widths.length
}

/**
 * A table's chip column: one line of the whole chips that fit, then "and N more". The cell's width is
 * the table's: the shown row adds nothing to its column (`contain: inline-size`), and a sizer asks the
 * column for room for LINE_ASK chips at their natural width, measured once off-screen, so what is shown
 * never changes the width it is measured against. A cell with no room for one readable chip shows the
 * count alone, as its link. Unmeasured, as in jsdom, it shows LINE_ASK.
 */
function OneLine({ ordered, more, count = null }) {
  const candidates = ordered.slice(0, LINE_MOST)
  const total = Math.max(ordered.length, count ?? 0)
  const key = `${candidates.map(t => t.key).join('\n')}\n${total}`
  const [measured, setMeasured] = useState(null)
  const measuring = measured?.key !== key
  const measureRef = useRef(null)
  const [rowRef, rowPx] = useTrackWidth()

  // The chips' natural widths, the widest "and N more" there could be, and the least the first chip may
  // be cut to: all of it but its name, and four letters of that in the chips' own font. Read before paint.
  useLayoutEffect(() => {
    if (!measuring || !measureRef.current) return
    const row = measureRef.current
    const items = [...row.querySelectorAll(':scope > [data-measure="chip"]')]
    const letters = row.querySelector('[data-measure="letters"]')?.offsetWidth ?? 0
    // A chip's name is its one OverflowText.
    const leastOf = (item) => {
      const name = item.querySelector('.overflow-text')?.offsetWidth ?? 0
      return item.offsetWidth - name + Math.min(name, letters)
    }
    setMeasured({
      key,
      widths: items.map(el => el.offsetWidth),
      least: items.length ? leastOf(items[0]) : 0,
      link: row.querySelector(':scope > [data-measure="link"]')?.offsetWidth ?? 0,
    })
  }, [measuring, key])
  // A web font that lands after the first measure changes every width: measure again once fonts are in.
  useEffect(() => {
    let live = true
    document.fonts?.ready?.then(() => { if (live) setMeasured(null) })
    return () => { live = false }
  }, [])
  // A column measured while a narrower card hid it read every chip as 0: measure again once it shows,
  // once, so chips that are 0 wide however they are read cannot measure for ever.
  const seen = !measuring && measured.widths.some(w => w > 0)
  const unseen = !measuring && candidates.length > 0 && !seen
  const retried = useRef(false)
  useEffect(() => {
    if (seen) retried.current = false
    else if (unseen && rowPx > 0 && !retried.current) {
      retried.current = true
      setMeasured(null)
    }
  }, [seen, unseen, rowPx])

  const widths = measuring ? [] : measured.widths
  const known = widths.some(w => w > 0) && rowPx > 0
  const counted = known
    ? chipsThatFit({ widths, link: measured.link, total, px: rowPx, least: measured.least })
    : Math.min(candidates.length, LINE_ASK)
  // With nowhere to send the reader, a chip is cut rather than left out.
  const fits = counted === 0 && !more ? 1 : counted
  const hidden = total - fits
  const asked = widths.slice(0, LINE_ASK)
  const ask = asked.reduce((sum, w) => sum + w, 0) + GAP * Math.max(0, asked.length - 1)
    + (total > asked.length && asked.length ? GAP + measured.link : 0)

  return (
    <div className="tag-list-line">
      <div className="tag-list-sizer" aria-hidden="true" style={{ gridTemplateColumns: `minmax(0, ${Math.ceil(ask)}px)` }} />
      <div className="tag-list-shown" ref={rowRef}>
        {drawn(candidates.slice(0, fits))}
        {hidden > 0 && more && <MoreLink more={more} hidden={hidden} alone={fits === 0} />}
      </div>
      {measuring && (
        <div className="tag-list-measure" aria-hidden="true" style={{ visibility: 'hidden' }}>
          <div className="tag-list-measure-row" ref={measureRef}>
            {candidates.map(tag => <span key={tag.key} data-measure="chip" className="tag-list-measure-item">{drawn([tag])}</span>)}
            {total > 1 && <span data-measure="link" className="count-link tag-list-more">and {total - 1} more</span>}
            <span className="chip"><span data-measure="letters">0000</span></span>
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
 *
 * `count`, with `line` and `more`, is how many records there are when `tags` holds only the first
 * of them, as a list read with its count does: "and N more" counts the rest. With no tags at all,
 * the count alone is the link.
 */
export function TagList({ tags, limit = 2, more = null, line = false, count = null }) {
  const [expanded, setExpanded] = useState(false)

  const entries = (tags || []).filter(Boolean)
  const counted = line && more && count > entries.length
  if (entries.length === 0 && !counted) return <span className="cell-meta">{NO_VALUE}</span>

  const ordered = [
    ...entries.filter(t => t.priority),
    ...entries.filter(t => !t.priority),
  ]

  if (line) return <OneLine ordered={ordered} more={more} count={counted ? count : null} />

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
