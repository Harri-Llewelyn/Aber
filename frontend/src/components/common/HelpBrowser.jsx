import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { HelpMarkdown } from './HelpMarkdown'
import { HelpLink } from './HelpLink'
import { SearchInput } from './SearchInput'
import { IconBookOpen, IconChevronRight, IconRefreshCw } from './Icons'
import { OverflowText } from './OverflowText'
import { Callout } from './Callout'
import { LoadingState } from './LoadingState'
import { Tooltip } from './Tooltip'
import { CONTENTS_FILE, HELP_FILES, helpCorpusState, helpTitle, loadHelp, pageHelpFile } from '../../help'
import { useHelpCorpus } from '../../hooks/useHelpCorpus'
import { helpTarget } from '../../help/openHelp'
import { HELP_RESULT_LIMIT, searchHelp } from '../../help/searchIndex'

/**
 * What the help panel shows, and the panel's own history of it. A view is one of:
 *   { kind: 'page' }                  the help for the page the person is on, following the page
 *   { kind: 'file', file, anchor }    a file of help/, scrolled to a heading
 *   { kind: 'home' }                  the start page: help/README.md, after a link to this page's help
 *   { kind: 'search', query }         the search results
 * Back steps through this history, not the browser's: the panel is not a route.
 */
export const PAGE_VIEW = { kind: 'page' }
const HOME_VIEW = { kind: 'home' }

export function useHelpHistory(first = PAGE_VIEW) {
  const [stack, setStack] = useState(() => [first])
  const go = useCallback((view) => setStack((s) => [...s, view]), [])
  const replace = useCallback((view) => setStack((s) => [...s.slice(0, -1), view]), [])
  const back = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), [])
  const reset = useCallback((view = PAGE_VIEW) => setStack([view]), [])
  return { view: stack[stack.length - 1], canGoBack: stack.length > 1, go, replace, back, reset }
}

const viewFile = (view, tabId) => (view.kind === 'page' ? pageHelpFile(tabId) : view.file)

/** The drawer's title for a view: the file's or the page's name, or what the view is. */
export function viewTitle(view, tabId) {
  if (view.kind === 'home') return 'Home'
  if (view.kind === 'search') return 'Search help'
  const file = viewFile(view, tabId)
  const title = helpTitle(file)
  return title === file ? 'Help' : title
}

/** The element that scrolls the browser: the panel's body, or the help dialog's. */
const SCROLLER = '.context-panel-body, .modal-body'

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
          <h3>This page</h3>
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
 * gets its scroll position back. Opening it loads the trees if they are not in yet.
 */
export function HelpBrowser({ history, tabId }) {
  const { view, canGoBack, go, replace, back } = history
  const viewRef = useRef(null)
  const [scrolled] = useState(() => new WeakMap())
  const { trees, failed } = useHelpCorpus()
  useEffect(() => { if (!helpCorpusState().trees) loadHelp().catch(() => {}) }, [])

  const leave = useCallback((next) => {
    const box = viewRef.current?.closest(SCROLLER)
    if (box) scrolled.set(view, box.scrollTop)
    go(next)
  }, [go, scrolled, view])

  // The page's help follows the page, so a move to another page is a new view to scroll for.
  const page = view.kind === 'page' ? tabId : null
  useLayoutEffect(() => {
    const root = viewRef.current
    const box = root?.closest(SCROLLER)
    if (!root || !box) return
    const heading = view.anchor && [...root.querySelectorAll('[data-heading]')].find((h) => h.dataset.heading === view.anchor)
    if (heading) heading.scrollIntoView?.({ block: 'start' })
    else box.scrollTop = scrolled.get(view) ?? 0
    // The control that moved here can go with the old view, which drops focus to the page.
    if (!document.activeElement || document.activeElement === document.body) root.focus({ preventScroll: true })
  }, [view, scrolled, page, trees])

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
