import { useCallback, useEffect, useLayoutEffect, useState } from 'react'

/** The gap under the button, the same as the top bar's panels: room for the arrow. */
const GAP = 8
/** The panel's margin from the window's edge. */
const MARGIN = 8
/** How near the panel's corner the arrow may sit: its 8px radius and the arrow's half-width. */
const ARROW_INSET = 16

/**
 * Where a panel `width` wide goes under a button at `rect` in a window `innerWidth` wide: 8px below
 * it, from its left edge, moved left to stay inside the window. `arrowX` is the button's centre
 * from the panel's left edge, kept off its rounded corners.
 */
export function placeUnder(rect, innerWidth, width) {
  const left = Math.max(MARGIN, Math.min(rect.left, innerWidth - width - MARGIN))
  const fitted = Math.min(width, innerWidth - 2 * MARGIN)
  const arrowX = Math.max(ARROW_INSET, Math.min(rect.left + rect.width / 2 - left, fitted - ARROW_INSET))
  return { top: rect.bottom + GAP, left, arrowX }
}

/**
 * A panel portalled to <body> and fixed under a toolbar button (`buttonRef`), because the card that
 * holds the row clips its overflow: ToolbarPopover's panel and SplitButton's menu. While `open` it
 * returns where the panel goes (placeUnder), null until placed. Escape and a pointer down outside
 * the panel and the button close it and return focus to the button (`close`); scrolling anything
 * but the panel, or resizing the window, closes it where focus is. An Escape a control inside has
 * already used does not close it.
 *
 * @returns {{ pos: {top: number, left: number, arrowX: number}|null, close: Function }}
 */
export function usePanelUnder({ buttonRef, panelRef, open, setOpen, width }) {
  const [pos, setPos] = useState(null)

  const close = useCallback(() => {
    setOpen(false)
    buttonRef.current?.focus()
  }, [setOpen, buttonRef])

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) { setPos(null); return }
    setPos(placeUnder(buttonRef.current.getBoundingClientRect(), window.innerWidth, width))
  }, [open, buttonRef, width])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) close() }
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || buttonRef.current?.contains(e.target)) return
      close()
    }
    const dismiss = (e) => { if (!(e.target instanceof Node && panelRef.current?.contains(e.target))) setOpen(false) }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [open, close, panelRef, buttonRef, setOpen])

  return { pos, close }
}
