import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ContextPanel } from './ContextPanel'
import { HelpBrowser, HelpTrail, PAGE_VIEW, headingInView, plainClick, useHelpHistory, viewAddress, viewTitle } from './HelpBrowser'
import { Modal, topDialog } from './Modal'
import { IconHelp, IconPopOut } from './Icons'
import { Tooltip } from './Tooltip'
import { helpTarget, onHelpRequest, openHelpWindow } from '../../help/openHelp'

/** What a blocked pop-up leaves on screen, in a toast or the help dialog's error box. */
export const HELP_WINDOW_BLOCKED = 'The browser blocked the help window. Allow pop-ups for this site, then select Pop out help again.'

/** Where Expand, which Pop out replaced, kept its choice. Nothing reads it; the panel removes it. */
const RETIRED_EXPANDED_KEY = 'aber_help_expanded'

/**
 * Help, in the same ContextPanel drawer the pages use. It sits in `.app-body` as a sibling of
 * `.content`, not inside the page, so a tab switch cannot unmount it and it works on pages with no
 * drawer of their own. From 1440px wide it opens beside a page's drawer. Narrower, it replaces it:
 * the page's drawer is hidden, not closed, until help closes, and a page's drawer that opens or
 * changes subject closes help (`ONE_DRAWER_QUERY` in ContextPanel.jsx).
 *
 * It opens on the current page's help (the top bar's ?) or wherever it is sent: `openHelpAt()`, or
 * a plain click on any `a[data-help]` outside it. While a dialog is open the page behind it is
 * inert, so then the help opens in a dialog of its own over that one. `onOpen` asks the App to open
 * the drawer. Closing forgets the history, so the ? always starts on the page's help.
 *
 * Pop out, beside the X, opens what the panel shows in the help window (HelpWindow.jsx) and closes
 * the panel. A blocked pop-up leaves the panel open, and `showToast` says so.
 */
export function HelpPanel({ open, tabId, onClose, onOpen, showToast }) {
  const history = useHelpHistory()
  const { go, reset } = history
  const [dialog, setDialog] = useState(null)
  const shown = useRef({ open, onOpen })
  shown.current = { open, onOpen }

  useEffect(() => { if (!open) reset(PAGE_VIEW) }, [open, reset])

  useEffect(() => {
    try { window.localStorage.removeItem(RETIRED_EXPANDED_KEY) } catch { /* storage unavailable */ }
  }, [])

  useEffect(() => {
    let opened = 0
    const show = (target) => {
      if (topDialog()) {
        opened += 1
        setDialog({ ...target, key: opened })
        return
      }
      const view = { kind: 'file', ...target }
      if (shown.current.open) go(view)
      else reset(view)
      shown.current.onOpen?.()
    }
    const onClick = (e) => {
      if (!plainClick(e)) return
      const link = e.target.closest?.('a[data-help]')
      const target = link && helpTarget(link.getAttribute('data-help'))
      // A file this bundle does not carry: the link's href, on GitHub, is the fallback.
      if (!target) return
      e.preventDefault()
      show(target)
    }
    document.addEventListener('click', onClick)
    const unsubscribe = onHelpRequest(show)
    return () => {
      document.removeEventListener('click', onClick)
      unsubscribe()
    }
  }, [go, reset])

  const popOut = () => {
    if (popOutHelp(history, tabId)) onClose()
    else showToast?.(HELP_WINDOW_BLOCKED, 'error')
  }

  /* The drawer stays mounted (ContextPanel needs the width transition) but its contents do not: the
     title is a <div> holding the page name, and left mounted while closed the prose would put a
     second copy of it into the document for find-in-page and for tests. */
  return (
    <>
      <ContextPanel
        open={open}
        title={open ? viewTitle(history.view, tabId) : ''}
        /* The title is the document; the subtitle line says where in help it sits. */
        subtitle={open ? <HelpTrail history={history} tabId={tabId} /> : null}
        subject="help"
        className="context-panel-app"
        headerActions={open ? <PopOutButton className="context-panel-pop-out" size={16} onClick={popOut} /> : null}
        onClose={onClose}
      >
        {open ? <HelpBrowser history={history} tabId={tabId} /> : null}
      </ContextPanel>
      {dialog && createPortal(
        <HelpDialog key={dialog.key} target={dialog} tabId={tabId} onClose={() => setDialog(null)} />,
        document.body
      )}
    </>
  )
}

/**
 * Opens what `history` shows in the help window, at the heading in view. A page's help opens as its
 * file. Returns the window, or null where the browser blocked it.
 */
const popOutHelp = (history, tabId) => openHelpWindow(viewAddress(history.view, tabId, headingInView(history.scroller.current, history.view.anchor)))

/**
 * Pop out: an act, not a toggle, so it has no `aria-pressed`. Its icon is a window, never
 * IconExternalLink, which marks a link to another site. Drawn in the host's header style: the
 * drawer's icon box, or a dialog's ghost icon button.
 */
function PopOutButton({ className, size, onClick }) {
  return (
    <Tooltip text="Open help in its own window">
      <button type="button" className={className} aria-label="Pop out help" onClick={onClick}>
        <IconPopOut size={size} />
      </button>
    </Tooltip>
  )
}

/**
 * Help over an open dialog: the panel's browser in a dialog of its own, on top of the other. Pop
 * out closes this dialog only; blocked, it says so in the dialog, where the toasts cannot be seen.
 */
function HelpDialog({ target, tabId, onClose }) {
  const history = useHelpHistory({ kind: 'file', file: target.file, anchor: target.anchor })
  const [blocked, setBlocked] = useState(false)
  const popOut = () => {
    if (popOutHelp(history, tabId)) onClose()
    else setBlocked(true)
  }
  return (
    <Modal
      title={viewTitle(history.view, tabId)}
      icon={<IconHelp size={18} />}
      size="lg"
      onClose={onClose}
      closeOnOverlay
      headerActions={<PopOutButton className="btn btn-ghost btn-icon" size={15} onClick={popOut} />}
      error={blocked ? HELP_WINDOW_BLOCKED : null}
    >
      <HelpBrowser history={history} tabId={tabId} trail />
    </Modal>
  )
}
