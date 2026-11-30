import React from 'react'
import { IconChevronDown, IconChevronUp } from './Icons'

/**
 * The chevron of disclosure navigation, beside the link it belongs to: a button that shows or hides
 * a list of links under it (`aria-expanded`, `aria-controls`, and a name of its own, `label`, such as
 * "Show the Devices tabs"). Not a tree: Tab reaches the link, this chevron, then the open list, and no
 * arrow keys are involved. It points down while the list is closed and up while it is open, 28px
 * square. The sidebar's pages (SidebarPage) and a place's tree (PlaceTree) use it; the page keeps
 * which list is open and hides it.
 */
export function DisclosureButton({ open, onToggle, controls, label, className = '' }) {
  const Chevron = open ? IconChevronUp : IconChevronDown
  return (
    <button
      type="button"
      className={`disclosure-toggle${className ? ` ${className}` : ''}`}
      aria-expanded={open}
      aria-controls={controls}
      aria-label={label}
      onClick={onToggle}
    >
      <Chevron size={14} aria-hidden="true" />
    </button>
  )
}
