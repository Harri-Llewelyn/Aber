import React from 'react'
import { TipButton } from './TipButton'
import { IconMaximize2 } from './Icons'

/**
 * The button that opens what it sits on in a window-sized dialog: one icon wherever it sits, its
 * hover text `tip` ("Expand plan" on an area's plan, "Expand table" on a drawer's table). The
 * accessible name adds which one (`name`), since a page can hold several. The Modal hands focus back
 * to it on close.
 *
 * On a view it sits in the top-right corner of what it enlarges (`.expand-corner`), so put it beside
 * that view inside an `.expand-frame`: never inside a link, which a button cannot sit in. A table's
 * corner is its last column's heading, which a narrow drawer fills, so on a table it ends the
 * section's heading row instead (`corner={false}`, `.expand-heading`).
 */
export function ExpandButton({ name, onClick, tip = 'Expand plan', corner = true }) {
  return (
    <TipButton
      label={name ? `${tip}: ${name}` : tip}
      tip={tip}
      className={`btn btn-ghost btn-icon ${corner ? 'expand-corner' : 'expand-heading'}`}
      onClick={onClick}
    >
      <IconMaximize2 size={15} />
    </TipButton>
  )
}
