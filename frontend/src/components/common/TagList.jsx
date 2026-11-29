import React, { useState } from 'react'
import { RouteLink } from './RouteLink'
import { Tooltip } from './Tooltip'
import { NO_VALUE } from '../../utils/format'

/**
 * A tag list that collapses past `limit`, with a "+N" control to reveal the rest. Priority tags are
 * floated to the front before the cut, so a list collapsed past `limit` shows them first: the Cells
 * page pins an archived gateway. Each entry is `{ key, content, className?,
 * style?, title?, priority?, label? }`; `title` is the entry's tooltip, for a pointer, and `label`
 * is what the overflow tooltip reads, which differs from `key` where the identity is a UUID. An entry
 * with `chip`, a RecordChip, is drawn as it is, with the chip's own tooltip.
 *
 * `more`, `{ to, title, onNavigate? }`, makes the rest one link to the list that holds them, "and N
 * more", in place of "+N": a gateway's devices open on the Devices page filtered to it, a cell's gateways
 * in its drawer on this page (`onNavigate`). `line` keeps the list to one
 * line, as a table's chip column is: the chips shrink and cut their names rather than wrap, the link
 * stays whole, and the row never grows taller for them.
 */
export function TagList({ tags, limit = 2, more = null, line = false }) {
  const [expanded, setExpanded] = useState(false)

  const entries = (tags || []).filter(Boolean)
  if (entries.length === 0) return <span className="cell-meta">{NO_VALUE}</span>

  const ordered = [
    ...entries.filter(t => t.priority),
    ...entries.filter(t => !t.priority),
  ]

  const hidden = Math.max(0, ordered.length - limit)
  const shown = expanded || hidden === 0 ? ordered : ordered.slice(0, limit)

  const drawn = shown.map(tag => (tag.chip ? <React.Fragment key={tag.key}>{tag.chip}</React.Fragment> : (
    <Tooltip key={tag.key} text={tag.title}>
      <span className={tag.className} style={tag.style}>{tag.content}</span>
    </Tooltip>
  )))

  return (
    <div className={line ? 'tag-list tag-list-line' : 'tag-list'}>
      {/* On one line the entries are a grid of tracks that may shrink to nothing, so the column they
          sit in is no wider at its narrowest for them, and only "and N more" keeps its width. */}
      {line ? <div className="tag-list-entries">{drawn}</div> : drawn}

      {hidden > 0 && more && (
        <RouteLink className="count-link tag-list-more" to={more.to} title={more.title} onNavigate={more.onNavigate}>
          and {hidden} more
        </RouteLink>
      )}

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
