import React from 'react'
import { clockWords } from '../../utils/timeWindow'

/**
 * The row under a time axis's labels while its window reaches now: the part after now hatched, and
 * the Now badge at its start, a flag on the line, held to the line's left near the window's end.
 * A row of its own, so the badge never covers a label. `fraction` is where now falls in the window,
 * `left` the same place as a CSS length across the row (an axis with end padding passes its own),
 * and `children` the words the hatch says after the badge, if any. ChartAxis, the Audit Trail's
 * axis and Overview's draw it.
 */
export function AxisNowRow({ fraction, now, left = `${fraction * 100}%`, children = null }) {
  return (
    <div className="axis-now-row">
      <div className="trail-shade trail-shade-future" style={{ left }}>{children}</div>
      <div className={`trail-now${fraction > 0.85 ? ' trail-now-end' : ' trail-now-start'}`} style={{ left }}>
        Now {clockWords(new Date(now))}
      </div>
    </div>
  )
}
