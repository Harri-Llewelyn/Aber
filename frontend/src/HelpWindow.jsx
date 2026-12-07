import React, { useEffect, useLayoutEffect } from 'react'
import { HelpBrowser, HelpTrail, addressView, headingInView, useHelpHistory, viewAddress, viewTitle } from './components/common/HelpBrowser'
import { OverflowText } from './components/common/OverflowText'
import { Tooltip } from './components/common/Tooltip'
import { useFollowedTheme } from './hooks/useTheme'

/** Ends the help window's title, after the view's: "Installing Aber · Aber help". */
export const HELP_WINDOW_TITLE = 'Aber help'

/** The address the window shows now. */
const shownAddress = () => `${window.location.pathname}${window.location.search}${window.location.hash}`

/**
 * Help alone, in a window of its own: the root main.jsx draws in place of the App for a `/help`
 * address (routes.js), which Pop out opens (HelpPanel.jsx). It starts no session, channel or query,
 * so it stays readable after a sign-out in the dashboard. The help is bundled, and is the
 * repository's public documentation.
 *
 * It draws the panel's HelpBrowser and breadcrumb, so search, Back, Home and links work as they do
 * there. Its address follows the view and the heading at the top of it, so a reload keeps the place;
 * its title names the view, so the taskbar does. Its theme follows the dashboard's
 * (useFollowedTheme). It has no page of the dashboard, so a page's help is a file here, under Pages,
 * and Home has no This page.
 */
export function HelpWindow() {
  useFollowedTheme()
  const history = useHelpHistory(addressView(window.location))
  const { view, scroller, leave } = history
  const title = viewTitle(view, null)

  useEffect(() => { document.title = `${title} · ${HELP_WINDOW_TITLE}` }, [title])

  // A second Pop out at another heading of the same file moves only the address's #heading, which
  // the browser does without reloading: that is a step to the view the address names.
  useEffect(() => {
    const onHashChange = () => leave(addressView(window.location))
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [leave])

  // The address names the view and the heading at its top: set once HelpBrowser has scrolled a new
  // view (a child's effects run first), then on each scroll, at most once a frame. Until the view
  // leaves its top, the heading is the view's own, which help may still be loading to scroll to.
  // replaceState, not pushState: Back is help's own button.
  useLayoutEffect(() => {
    const box = scroller.current
    const follow = () => {
      const address = viewAddress(view, null, headingInView(box, view.anchor) ?? (box?.scrollTop > 0 ? null : view.anchor))
      if (address !== shownAddress()) window.history.replaceState(window.history.state, '', address)
    }
    follow()
    if (!box) return undefined
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => { frame = 0; follow() })
    }
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      box.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [view, scroller])

  return (
    <div className="help-window">
      <header className="context-panel-header">
        <div className="context-panel-heading">
          <Tooltip text={title} describe={false}>
            <h1 className="context-panel-title"><OverflowText>{title}</OverflowText></h1>
          </Tooltip>
          <div className="context-panel-subtitle"><HelpTrail history={history} tabId={null} /></div>
        </div>
      </header>
      <main className="help-window-body">
        <HelpBrowser history={history} tabId={null} />
      </main>
    </div>
  )
}
