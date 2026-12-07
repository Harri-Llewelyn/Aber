import React from 'react'
import { ActionButton } from './ActionButton'
import { IconChevronDown, IconChevronUp } from './Icons'

/**
 * One button that opens or closes every collapsible section or group of a list. It reads
 * "Collapse all" while any of them is open and "Expand all" otherwise, so a click always does what
 * the label says. It is the first control of the row above the groups (`.groups-header`), never in
 * the toolbar.
 *
 * Collapsing has to win over a search: a list that opens the sections a search matched must close
 * them when `onCollapseAll` runs, so record each one as closed rather than clearing the state.
 *
 * @param {boolean} anyOpen Whether at least one of the sections shown is open.
 * @param {Function} onExpandAll Opens every section.
 * @param {Function} onCollapseAll Closes every section, those a search opened included.
 * @param {string} [noun] What the list calls its sections, plural, for the tooltip.
 * @param {boolean} [disabled] True when there is nothing to open, such as an empty search. The button is
 * then held, and its tooltip says so (ActionButton).
 *
 *   <ExpandAllToggle anyOpen={groups.some(g => isOpen(g.key))} noun="groups"
 *     onExpandAll={() => setOpen(groups, true)} onCollapseAll={() => setOpen(groups, false)} />
 */
export function ExpandAllToggle({ anyOpen, onExpandAll, onCollapseAll, noun = 'sections', disabled = false }) {
  return (
    <ActionButton
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={anyOpen ? onCollapseAll : onExpandAll}
      disabled={disabled}
      title={disabled ? `No ${noun} are shown, so there is nothing to open` : anyOpen ? `Close all the ${noun}` : `Open all the ${noun}`}
    >
      {anyOpen ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
      {anyOpen ? 'Collapse all' : 'Expand all'}
    </ActionButton>
  )
}
