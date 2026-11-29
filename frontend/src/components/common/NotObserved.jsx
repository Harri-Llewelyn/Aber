import React from 'react'
import { NOT_OBSERVED } from '../../utils/systemFigures'

/**
 * A figure with no fresh value, where the figure would be: Not observed, in the muted words of a
 * drawer's empty field, never a zero or the last value. A System tile and a gateway's drawer row draw
 * it alike; the tile's rule in App.css sets it at the size of the card's other lines.
 */
export function NotObserved() {
  return <span className="context-field-empty">{NOT_OBSERVED}</span>
}
