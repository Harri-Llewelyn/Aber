import React, { useState } from 'react'
import { RouteLink } from './RouteLink'
import { Tooltip } from './Tooltip'

/**
 * A tag list that collapses past `limit`, with a "+N" control to reveal the rest. Priority tags are
 * floated to the front before the cut, so a list collapsed past `limit` shows them first: the Cells
 * page pins an archived gateway. Each entry is `{ key, content, className?,
 * style?, title?, priority?, label? }`; `title` is the entry's tooltip, for a pointer, and `label`
 * is what the overflow tooltip reads, which differs from `key` where the identity is a UUID.
 * An entry with `parts: [{ key, content, className? }]` instead of `content` is drawn as that many
 * badges in one group, which wraps between them and counts as one entry toward `limit`. An entry
 * with `chip`, a RecordChip, is drawn as it is, with the chip's own tooltip.
 *
 * `more`, `{ to, title }`, makes the rest one link to the list that holds them, "and N more", in place
 * of "+N": a gateway's devices open on the Devices page filtered to it.
 */
export function TagList({ tags, limit = 2, more = null }) {
  const [expanded, setExpanded] = useState(false)

  const entries = (tags || []).filter(Boolean)
  if (entries.length === 0) return '—'

  const ordered = [
    ...entries.filter(t => t.priority),
    ...entries.filter(t => !t.priority),
  ]

  const hidden = Math.max(0, ordered.length - limit)
  const shown = expanded || hidden === 0 ? ordered : ordered.slice(0, limit)

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
      {shown.map(tag => (tag.chip ? <React.Fragment key={tag.key}>{tag.chip}</React.Fragment> : (
        <Tooltip key={tag.key} text={tag.title}>
          {tag.parts
            ? <span className="tag-group">{tag.parts.map(p => <span key={p.key} className={p.className}>{p.content}</span>)}</span>
            : <span className={tag.className} style={tag.style}>{tag.content}</span>}
        </Tooltip>
      )))}

      {hidden > 0 && more && (
        <RouteLink className="count-link" to={more.to} title={more.title}>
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
