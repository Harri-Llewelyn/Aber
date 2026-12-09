import React, { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePanelUnder } from '../../hooks/usePanelUnder'
import { IconChevronDown } from './Icons'
import { Tooltip } from './Tooltip'

/** The menu's width (App.css, `.split-menu`). */
const MENU_WIDTH = 240

const menuItems = (menu) => [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])]

/**
 * Actions on one thing as one control, as Refresh and its interval are (RefreshButton): one filled
 * shape whose left half does the main action (`onClick`, `children`) and whose right half, a
 * chevron named `menuLabel`, opens a menu of the rest (WAI-ARIA menu button). `label` names the
 * pair. `tone="warning"` turns both halves amber, as `.btn-warning` marks what needs finishing, and
 * `description` says why: the main half's description, and its tooltip unless `tip` is given.
 *
 * Each of `items` is `{ key, label, icon, tip, onSelect, disabledReason, pending, pendingLabel }`.
 * One with a `disabledReason` stays listed, `aria-disabled`, the reason its tooltip and its
 * description; a `pending` one reads `pendingLabel` and is held. The menu opens under the chevron
 * (usePanelUnder) with focus on its first item, or on its last after ↑. ↑ and ↓ move round the
 * items, Home and End go to the ends, and Escape, Tab, a click outside and a chosen item close it,
 * returning focus to the chevron.
 *
 *   <SplitButton label="Webhook" menuLabel="More webhook actions" onClick={edit} tip="…"
 *     items={[{ key: 'test', label: 'Send a Test', icon: <IconZap size={14} />, onSelect: test }]}>
 *     <IconGlobe size={14} /> Change Webhook
 *   </SplitButton>
 */
export function SplitButton({ label, menuLabel, onClick, tip, tone = 'primary', description = null, items, children }) {
  const menuId = useId()
  const descriptionId = useId()
  const reasonIds = useId()
  const chevronRef = useRef(null)
  const menuRef = useRef(null)
  const startAt = useRef('first')
  const [open, setOpen] = useState(false)
  const { pos, close } = usePanelUnder({ buttonRef: chevronRef, panelRef: menuRef, open, setOpen, width: MENU_WIDTH })

  // Once placed: not scrolled to, which would close it.
  const placed = pos !== null
  useEffect(() => {
    if (!placed) return
    const all = menuItems(menuRef.current)
    all[startAt.current === 'last' ? all.length - 1 : 0]?.focus({ preventScroll: true })
  }, [placed])

  const openAt = (where) => { startAt.current = where; setOpen(true) }

  const onChevronKey = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    openAt(e.key === 'ArrowUp' ? 'last' : 'first')
  }

  const onMenuKey = (e) => {
    const all = menuItems(menuRef.current)
    const at = all.indexOf(document.activeElement)
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key]
    if (to !== undefined) {
      e.preventDefault()
      all[to]?.focus()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      close()
    }
  }

  const reasonOf = (item) => (item.pending ? null : item.disabledReason || null)
  const reasonId = (item) => `${reasonIds}-${item.key}`

  return (
    <>
      <div className={`split-button${tone === 'warning' ? ' split-button-warning' : ''}`} role="group" aria-label={label}>
        <Tooltip text={tip || description} describe={!description}>
          <button type="button" className="split-button-main" onClick={onClick} aria-describedby={description ? descriptionId : undefined}>
            {children}
          </button>
        </Tooltip>
        <Tooltip text={open ? null : menuLabel} describe={false}>
          <button
            ref={chevronRef}
            type="button"
            className="split-button-side split-button-menu"
            aria-label={menuLabel}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={open ? menuId : undefined}
            onClick={() => (open ? close() : openAt('first'))}
            onKeyDown={onChevronKey}
          >
            <IconChevronDown size={12} className="popover-chevron" aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      {description && <span id={descriptionId} className="sr-only">{description}</span>}
      {/* Outside the menu, which holds its items alone. */}
      {items.filter(reasonOf).map(item => <span key={item.key} id={reasonId(item)} className="sr-only">{reasonOf(item)}</span>)}
      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          tabIndex={-1}
          aria-label={menuLabel}
          className="filters-popover split-menu"
          onKeyDown={onMenuKey}
          // Unplaced, transparent rather than hidden, as ToolbarPopover's panel is, so focus can land.
          style={pos ? { top: pos.top, left: pos.left, '--arrow-x': `${pos.arrowX}px` } : { opacity: 0, pointerEvents: 'none' }}
        >
          {items.map(item => {
            const reason = reasonOf(item)
            const held = Boolean(reason || item.pending)
            return (
              <Tooltip key={item.key} text={reason || item.tip} describe={!reason}>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="user-popover-action"
                  aria-disabled={held || undefined}
                  aria-busy={item.pending || undefined}
                  aria-describedby={reason ? reasonId(item) : undefined}
                  onClick={held ? undefined : () => { close(); item.onSelect() }}
                >
                  {item.icon}
                  <span>{item.pending ? item.pendingLabel : item.label}</span>
                </button>
              </Tooltip>
            )
          })}
        </div>,
        document.body,
      )}
    </>
  )
}
