import React from 'react'
import { OverflowText } from './OverflowText'
import { TagList } from './TagList'
import { Tooltip } from './Tooltip'

/**
 * The birth payload of a quarantined device: its metric names as one line of chips, then "and N more",
 * which opens the row's drawer, where every one is listed (`more`, TagList's). One line, so every row
 * of the queue is one height, and a device announcing many metrics cannot push Approve & Onboard off
 * the right-hand edge. `className` is the cell's, such as the table's fit step.
 */
export function QuarantinePayloadCell({ metrics, fallbackJson, className, more = null }) {
  // reported_metrics is the array; birth_payload is the same data stringified. Prefer the array,
  // but stay renderable if only the string reaches us.
  let names = Array.isArray(metrics) ? metrics : []
  if (names.length === 0 && fallbackJson) {
    try {
      const parsed = JSON.parse(fallbackJson)
      if (Array.isArray(parsed)) names = parsed
    } catch {
      // Not the array we expect -- show the raw string rather than nothing, cut to one line.
      return (
        <td className={className}>
          <div className="cut-line">
            <Tooltip text={fallbackJson} describe={false}>
              <code className="quarantine-payload-raw"><OverflowText>{fallbackJson}</OverflowText></code>
            </Tooltip>
          </div>
        </td>
      )
    }
  }

  if (names.length === 0) return <td className={`${className || ''} cell-meta`}>No metrics reported</td>

  // A name is not a record here, so a plain chip, as the drawer draws a name the catalog lacks.
  return (
    <td className={className}>
      <TagList
        line
        tags={names.map(name => ({ key: name, label: name, className: 'chip', content: <OverflowText className="chip-name">{name}</OverflowText> }))}
        more={more}
      />
    </td>
  )
}
