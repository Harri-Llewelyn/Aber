import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { HelpMarkdown } from './HelpMarkdown'
import { HelpLink } from './HelpLink'
import { SearchInput } from './SearchInput'
import { IconBookOpen, IconChevronRight, IconRefreshCw } from './Icons'
import { OverflowText } from './OverflowText'
import { Callout } from './Callout'
import { LoadingState } from './LoadingState'
import { Tooltip } from './Tooltip'
import { Breadcrumb } from './Breadcrumb'
import { CONTENTS_FILE, HELP_FILES, THIS_PAGE_SECTION, helpCorpusState, helpSection, helpTitle, loadHelp, pageHelpFile } from '../../help'
import { useHelpCorpus } from '../../hooks/useHelpCorpus'
import { helpTarget } from '../../help/openHelp'
import { HELP_RESULT_LIMIT, searchHelp } from '../../help/searchIndex'
import { HELP_PATH, helpSearchUrl, helpUrl } from '../../routes'

/**
 * What the help panel shows, and the panel's own history of it. A view is one of:
 *   { kind: 'page' }                  the help for the page the person is on, following the page
 *   { kind: 'file', file, anchor }    a file of help/, scrolled to a heading
 *   { kind: 'home', anchor? }         the start page: help/README.md, after a link to this page's help
 *   { kind: 'search', query }         the search results
 * Back steps through this history, not the browser's: the panel is not a route. The help window
 * puts the view in its address (viewAddress), so a reload keeps the place.
 */
export const PAGE_VIEW = { kind: 'page' }
const HOME_VIEW = { kind: 'home' }

/**
 * The history, and where each view was scrolled to when it was left, so Back returns there
 * (`placeOf`). `scroller` is the element that scrolls the view, which HelpBrowser sets; `leave(next)`
 * keeps the current view's place and goes on. `reset` forgets both.
 */
export function useHelpHistory(first = PAGE_VIEW) {
  const [stack, setStack] = useState(() => [first])
  const places = useRef(new WeakMap())
  const scroller = useRef(null)
  const view = stack[stack.length - 1]
  const go = useCallback((next) => setStack((s) => [...s, next]), [])
  const leave = useCallback((next) => {
    if (scroller.current) places.current.set(view, scroller.current.scrollTop)
    go(next)
  }, [go, view])
  const replace = useCallback((next) => setStack((s) => [...s.slice(0, -1), next]), [])
  const back = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), [])
  const reset = useCallback((next = PAGE_VIEW) => {
    places.current = new WeakMap()
    setStack([next])
  }, [])
  const placeOf = useCallback((at) => places.current.get(at), [])
  return { view, canGoBack: stack.length > 1, go, leave, replace, back, reset, placeOf, scroller }
}

const viewFile = (view, tabId) => (view.kind === 'page' ? pageHelpFile(tabId) : view.file)

/**
 * The help window's address for a view (routes.js), at `heading` or the view's own. A page's help is
 * its file there, so the window stays on it while the person moves around the dashboard.
 */
export function viewAddress(view, tabId, heading = view.anchor) {
  if (view.kind === 'search') return helpSearchUrl(view.query)
  return helpUrl(view.kind === 'home' ? '' : viewFile(view, tabId), heading)
}

const decoded = (text) => {
  try { return decodeURIComponent(text) } catch { return text }
}

/** The view a help window's address names (viewAddress, reversed). Home for a file not bundled. */
export function addressView({ pathname = HELP_PATH, search = '', hash = '' }) {
  const query = new URLSearchParams(search).get('q')
  if (query !== null) return { kind: 'search', query }
  const anchor = hash.length > 1 ? decoded(hash.slice(1)) : null
  const file = decoded(pathname.slice(HELP_PATH.length + 1))
  const target = file ? helpTarget(file, anchor) : null
  return target ? { kind: 'file', ...target } : { kind: 'home', anchor }
}

/**
 * The id of the heading at the top of what `box` (a history's `scroller`) shows: the last one
 * scrolled to or past, which a heading reached by its link sits at (its `scroll-margin-top`). Null
 * while the view is at its top. Scrolled to its end, the browser could not bring a late heading to
 * the top, so the view's own heading (`own`), while it is in sight, is still the place.
 */
export function headingInView(box, own = null) {
  if (!box || box.scrollTop <= 0) return null
  const { top, bottom } = box.getBoundingClientRect()
  const atEnd = box.scrollTop >= box.scrollHeight - box.clientHeight - 1
  const mine = own && atEnd && [...box.querySelectorAll('.help-view [data-heading]')].find((h) => h.dataset.heading === own)
  if (mine) {
    const at = mine.getBoundingClientRect().top
    if (at >= top && at < bottom) return own
  }
  let found = null
  for (const heading of box.querySelectorAll('.help-view [data-heading]')) {
    const margin = parseFloat(window.getComputedStyle(heading).scrollMarginTop) || 0
    if (heading.getBoundingClientRect().top - top > margin + 1) break
    found = heading.dataset.heading
  }
  return found
}

/** The drawer's title for a view: the file's or the page's name, or what the view is. */
export function viewTitle(view, tabId) {
  if (view.kind === 'home') return 'Home'
  if (view.kind === 'search') return 'Search help'
  const file = viewFile(view, tabId)
  const title = helpTitle(file)
  return title === file ? 'Help' : title
}

/**
 * Where the view sits in help, as a breadcrumb (Breadcrumb.jsx): Home, the view's section, then the
 * view. The section is the document's place (helpSection), however it was reached; Back keeps the
 * way taken. Home opens Home, and a section opens Home at its heading. Each crumb's address is the
 * help window's, for a new tab.
 */
export function HelpTrail({ history, tabId }) {
  const { view, leave } = history
  const home = { label: 'Home', to: helpUrl(), onSelect: () => leave(HOME_VIEW) }
  if (view.kind === 'home') return <Breadcrumb items={[{ label: 'Home' }]} />
  if (view.kind === 'search') return <Breadcrumb items={[home, { label: 'Search help' }]} />
  const section = helpSection(viewFile(view, tabId), tabId)
  return (
    <Breadcrumb
      items={[
        home,
        ...(section ? [{ label: section.title, to: helpUrl('', section.heading), onSelect: () => leave({ kind: 'home', anchor: section.heading }) }] : []),
        { label: viewTitle(view, tabId) },
      ]}
    />
  )
}

/** The element that scrolls the browser: the panel's body, the help dialog's, or the help window's. */
const SCROLLER = '.context-panel-body, .modal-body, .help-window-body'

/** A plain left click, which a link's own target would otherwise take. */
export const plainClick = (e) => !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey

function Results({ query, results, onOpen }) {
  const shown = results.slice(0, HELP_RESULT_LIMIT)
  const asked = query.trim()
  return (
    <div className="help-results">
      <p className="help-results-count" role="status">
        {!asked ? 'Type a word to search every page of help.'
          : !shown.length ? `Nothing in the help matches “${asked}”.`
            : results.length > shown.length ? `The first ${shown.length} results. Add a word to narrow them.`
              : `${shown.length} ${shown.length === 1 ? 'result' : 'results'}`}
      </p>
      {shown.length > 0 && (
        <ul className="help-results-list">
          {shown.map((r) => (
            <li key={`${r.file}#${r.id}`}>
              <button type="button" className="help-result" onClick={() => onOpen({ kind: 'file', file: r.file, anchor: r.id || null })}>
                <span className="help-result-title">
                  {r.heading}
                  {r.heading !== r.page && <span className="help-result-page"> · {r.page}</span>}
                </span>
                {r.snippet && <OverflowText className="help-result-snippet">{r.snippet}</OverflowText>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Home({ tabId, trees }) {
  const page = pageHelpFile(tabId)
  return (
    <nav className="help-contents" aria-label="Help home">
      {HELP_FILES[page] && (
        <div className="help-prose">
          <h3 id={`help-${THIS_PAGE_SECTION.heading}`} data-heading={THIS_PAGE_SECTION.heading}>{THIS_PAGE_SECTION.title}</h3>
          <ul><li><HelpLink to={page}>{helpTitle(page)}</HelpLink></li></ul>
        </div>
      )}
      <HelpMarkdown tokens={trees[CONTENTS_FILE]} />
    </nav>
  )
}

/**
 * What the view shows until the trees are in (loadHelp): that they are loading, or that they did
 * not arrive, with Try Again.
 */
function NotLoaded({ failed }) {
  if (!failed) return <LoadingState label="help" />
  return (
    <Callout
      tone="danger"
      role="status"
      action={(
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadHelp().catch(() => {})}>
          <IconRefreshCw size={13} />
          Try Again
        </button>
      )}
    >
      Help could not be loaded from the server. Check the connection, then try again.
    </Callout>
  )
}

/**
 * The help panel's contents: a search box, Back and Home, then the view. The help dialog draws
 * the same thing over a dialog, where the panel cannot be reached. A plain click on a link to a help
 * file is a step in `history`; a heading a view names is scrolled to, and a view Back returns to
 * gets its scroll position back. Opening it loads the trees if they are not in yet. `trail` draws the
 * breadcrumb over the search box, for a host with no subtitle line to hold it (the help dialog).
 */
export function HelpBrowser({ history, tabId, trail = false }) {
  const { view, canGoBack, leave, replace, back, placeOf, scroller } = history
  const viewRef = useRef(null)
  const { trees, failed } = useHelpCorpus()
  useEffect(() => { if (!helpCorpusState().trees) loadHelp().catch(() => {}) }, [])
  useLayoutEffect(() => {
    scroller.current = viewRef.current?.closest(SCROLLER) ?? null
    return () => { scroller.current = null }
  }, [scroller])

  // The page's help follows the page, so a move to another page is a new view to scroll for.
  const page = view.kind === 'page' ? tabId : null
  useLayoutEffect(() => {
    const root = viewRef.current
    const box = root?.closest(SCROLLER)
    if (!root || !box) return
    const heading = view.anchor && [...root.querySelectorAll('[data-heading]')].find((h) => h.dataset.heading === view.anchor)
    if (heading) heading.scrollIntoView?.({ block: 'start' })
    else box.scrollTop = placeOf(view) ?? 0
    // The control that moved here can go with the old view, which drops focus to the page.
    if (!document.activeElement || document.activeElement === document.body) root.focus({ preventScroll: true })
    if (!heading || !document.fonts?.ready) return undefined
    // Text drawn before the web fonts arrived reflows when they do, which moves the heading: it is
    // scrolled to again then, unless the reader has scrolled in the meantime.
    let stay = true
    const moved = () => { stay = false }
    const READER = ['wheel', 'touchstart', 'keydown', 'pointerdown']
    READER.forEach((type) => box.addEventListener(type, moved, { passive: true }))
    document.fonts.ready.then(() => { if (stay) heading.scrollIntoView?.({ block: 'start' }) })
    return () => {
      stay = false
      READER.forEach((type) => box.removeEventListener(type, moved))
    }
  }, [view, placeOf, page, trees])

  const onClick = (e) => {
    if (!plainClick(e)) return
    const link = e.target.closest?.('a[data-help]')
    const target = link && viewRef.current?.contains(link) && helpTarget(link.getAttribute('data-help'))
    if (!target) return
    e.preventDefault()
    leave({ kind: 'file', ...target })
  }

  const query = view.kind === 'search' ? view.query : ''
  const onSearch = (next) => {
    if (view.kind === 'search') replace({ kind: 'search', query: next })
    else if (next) leave({ kind: 'search', query: next })
  }
  const results = useMemo(
    () => (view.kind === 'search' && trees ? searchHelp(view.query, { currentFile: pageHelpFile(tabId), limit: HELP_RESULT_LIMIT + 1 }) : []),
    [view, tabId, trees]
  )

  const file = view.kind === 'page' || view.kind === 'file' ? viewFile(view, tabId) : null
  return (
    // A click on a help link inside the view is taken here, before the document's handler. Enter
    // on a focused link is a click too.
    <div className="help-browser" onClick={onClick}>
      <div className="help-toolbar">
        {trail && <div className="help-toolbar-trail"><HelpTrail history={history} tabId={tabId} /></div>}
        <SearchInput value={query} onChange={onSearch} placeholder="Search help…" ariaLabel="Search help" />
        <div className="help-toolbar-nav context-buttons">
          {/* On the first view Back is `aria-disabled`, not `disabled`, as the Audit Trail drawer's
              step buttons are: it keeps its Tab stop, a press does nothing, and its tooltip says why. */}
          <Tooltip text={canGoBack ? null : 'Nothing to go back to yet'}>
            <button
              type="button"
              className={`btn btn-ghost btn-sm context-action${canGoBack ? '' : ' btn-disabled'}`}
              aria-disabled={canGoBack ? undefined : 'true'}
              onClick={() => { if (canGoBack) back() }}
            >
              <IconChevronRight size={13} className="help-back-icon" />
              Back
            </button>
          </Tooltip>
          <button type="button" className="btn btn-ghost btn-sm context-action" onClick={() => { if (view.kind !== 'home') leave(HOME_VIEW) }}>
            <IconBookOpen size={13} />
            Home
          </button>
        </div>
      </div>
      <div className="help-view" ref={viewRef} tabIndex={-1}>
        {!trees ? <NotLoaded failed={failed} />
          : view.kind === 'search' ? <Results query={query} results={results} onOpen={leave} />
            : view.kind === 'home' ? <Home tabId={tabId} trees={trees} />
              : HELP_FILES[file] ? <HelpMarkdown tokens={trees[file]} />
                : (
                  /* A page with no help file fails check-docs-drift, so this is only reachable from a
                     bundle built past a red check. */
                  <p className="help-prose help-missing">No help has been written for this page yet.</p>
                )}
      </div>
    </div>
  )
}
