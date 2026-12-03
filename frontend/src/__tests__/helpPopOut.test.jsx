/**
 * Help's Pop out: the act in the panel's header, and in the help dialog's, that opens what help shows
 * in a window of its own (HelpWindow.jsx) and closes the panel. The Shell is the App's wiring
 * (App.jsx): the ?, a page's drawer under the drawer context, and help beside it.
 */
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ContextPanel, HelpDrawerContext } from '../components/common/ContextPanel'
import { HELP_WINDOW_BLOCKED, HelpPanel } from '../components/common/HelpPanel'
import { HelpLink } from '../components/common/HelpLink'
import { Modal } from '../components/common/Modal'
import { HELP_WINDOW_NAME, HELP_WINDOW_WIDTH, openHelpAt } from '../help/openHelp'
import { loadHelp } from '../help'

await loadHelp()

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\r\n/g, '\n')

// Stable, as the App's closeHelp is: a page's drawer re-runs its check when the function changes.
const noop = () => {}

function Shell({ initialHelp = true, onCloseHelp = noop, showToast = noop, children = null }) {
  const [help, setHelp] = React.useState(initialHelp)
  const [selected, setSelected] = React.useState(null)
  const closeHelp = React.useCallback(() => { onCloseHelp(); setHelp(false) }, [onCloseHelp])
  const openHelp = React.useCallback(() => setHelp(true), [])
  const helpDrawer = React.useMemo(() => ({ close: closeHelp }), [closeHelp])
  return (
    <>
      <button type="button" onClick={() => setHelp(v => !v)}>Help for this page</button>
      <button type="button" onClick={() => setSelected('Line 1 Gateway')}>Select Line 1</button>
      <div className="app-body">
        <HelpDrawerContext.Provider value={helpDrawer}>
          <main className="content">
            {children}
            <ContextPanel open={!!selected} type="Gateway" title={selected || ''} onClose={() => setSelected(null)} />
          </main>
        </HelpDrawerContext.Provider>
        <HelpPanel open={help} tabId="gateways" onClose={closeHelp} onOpen={openHelp} showToast={showToast} />
      </div>
    </>
  )
}

const help = () => document.querySelector('.context-panel-app')
const title = () => help().querySelector('.context-panel-title').textContent
const popOut = () => screen.getByRole('button', { name: 'Pop out help' })
const press = (name) => fireEvent.click(screen.getByRole('button', { name }))

/** A window the browser opened: what window.open answers. */
const opened = () => ({ closed: false, focus: vi.fn() })
let open
beforeEach(() => {
  open = vi.spyOn(window, 'open').mockImplementation(opened)
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
})
afterEach(() => {
  vi.restoreAllMocks()
  delete Element.prototype.scrollIntoView
})

const address = (call = 0) => open.mock.calls[call][0]

/**
 * Puts the panel's view `scrollTop` down, with `heading` at its top as the browser would draw it:
 * at the heading's scroll margin under the sticky toolbar. jsdom lays nothing out.
 */
function scrollTo(heading, box = help().querySelector('.context-panel-body')) {
  box.scrollTop = 600
  const headings = [...box.querySelectorAll('.help-view [data-heading]')]
  const at = headings.findIndex(h => h.dataset.heading === heading)
  expect(at).toBeGreaterThan(-1)
  vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ top: 100 })
  headings.forEach((h, i) => {
    vi.spyOn(h, 'getBoundingClientRect').mockReturnValue({ top: 100 + 92 + (i - at) * 300 })
    h.style.scrollMarginTop = '92px'
  })
}

describe('Pop out in the help panel’s header', () => {
  it('sits just before the X, as an act with its own name, a tooltip, and a window for its icon', () => {
    render(<Shell />)
    const header = help().querySelector('.context-panel-header')
    expect([...header.children].map(c => c.className).slice(-2)).toEqual(['context-panel-pop-out', 'context-panel-close'])
    expect(popOut()).toHaveAttribute('type', 'button')
    expect(popOut()).not.toHaveAttribute('aria-pressed')
    expect(popOut()).not.toHaveAttribute('title')
    fireEvent.focus(popOut())
    expect(screen.getByRole('tooltip')).toHaveTextContent('Open help in its own window')
    // A window, its title bar drawn: not the external-link square, which marks another site.
    const svg = popOut().querySelector('svg')
    expect(svg.querySelector('rect')).not.toBeNull()
    expect(svg).toHaveAttribute('width', '16')
  })

  it('is drawn only on the open help panel, never on a page’s drawer', () => {
    render(<Shell initialHelp={false} />)
    expect(screen.queryByRole('button', { name: 'Pop out help' })).toBeNull()
    press('Select Line 1')
    expect(document.querySelector('.content .context-panel-pop-out')).toBeNull()
  })
})

describe('pressing Pop out', () => {
  it('opens the page’s help as its file in the one help window, and closes the panel', () => {
    const onCloseHelp = vi.fn()
    render(<Shell onCloseHelp={onCloseHelp} />)
    fireEvent.click(popOut())
    expect(open).toHaveBeenCalledTimes(1)
    const [to, name, features] = open.mock.calls[0]
    expect(to).toBe('/help/pages/gateways')
    expect(name).toBe(HELP_WINDOW_NAME)
    expect(name).toBe('aber-help')
    // A handle is kept, to reuse the window and to see a block: not noopener.
    expect(features).not.toMatch(/noopener/)
    expect(features).toContain(`width=${HELP_WINDOW_WIDTH}`)
    expect(HELP_WINDOW_WIDTH).toBe(720)
    expect(open.mock.results[0].value.focus).toHaveBeenCalled()
    expect(onCloseHelp).toHaveBeenCalledTimes(1)
    expect(help()).not.toHaveClass('context-panel-open')
  })

  it('opens as tall as the screen, at its right-hand edge', () => {
    vi.spyOn(window, 'screen', 'get').mockReturnValue({ availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0 })
    render(<Shell />)
    fireEvent.click(popOut())
    expect(open.mock.calls[0][2]).toBe('popup,width=720,height=1040,left=1200,top=0')
  })

  it('opens the view the panel shows: a file, at the heading at the top of the panel', () => {
    render(<Shell />)
    act(() => { openHelpAt('site/install', 'accounts') })
    expect(title()).toBe('Installing Aber')
    scrollTo('accounts')
    fireEvent.click(popOut())
    expect(address()).toBe('/help/site/install#accounts')
  })

  it('takes the heading the reader scrolled to, not the one the panel was sent to', () => {
    render(<Shell />)
    act(() => { openHelpAt('site/install', 'accounts') })
    scrollTo('add-gateways')
    fireEvent.click(popOut())
    expect(address()).toBe('/help/site/install#add-gateways')
  })

  it('opens a view still at its top without a heading', () => {
    render(<Shell />)
    act(() => { openHelpAt('guides/glossary') })
    fireEvent.click(popOut())
    expect(address()).toBe('/help/guides/glossary')
  })

  it('opens Home, and search results with their words', () => {
    render(<Shell />)
    press('Home')
    fireEvent.click(popOut())
    expect(address(0)).toBe('/help')

    press('Help for this page')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'broker password' } })
    fireEvent.click(popOut())
    expect(address(1)).toBe('/help?q=broker+password')
  })

  it('loads into the same window when pressed again', () => {
    render(<Shell />)
    fireEvent.click(popOut())
    press('Help for this page')
    press('Home')
    fireEvent.click(popOut())
    expect(open).toHaveBeenCalledTimes(2)
    expect(open.mock.calls.map(c => c[1])).toEqual(['aber-help', 'aber-help'])
    expect(address(1)).toBe('/help')
  })

  it('keeps the panel open and says so when the browser blocks the window', () => {
    open.mockReturnValue(null)
    const showToast = vi.fn()
    const onCloseHelp = vi.fn()
    render(<Shell showToast={showToast} onCloseHelp={onCloseHelp} />)
    fireEvent.click(popOut())
    expect(onCloseHelp).not.toHaveBeenCalled()
    expect(help()).toHaveClass('context-panel-open')
    expect(showToast).toHaveBeenCalledWith(HELP_WINDOW_BLOCKED, 'warning')
    expect(HELP_WINDOW_BLOCKED).toMatch(/^The browser blocked the help window\./)
  })

  it('treats a window the browser closed at once, or a refusal it throws, as blocked', () => {
    const showToast = vi.fn()
    open.mockReturnValueOnce({ closed: true, focus: vi.fn() }).mockImplementationOnce(() => { throw new Error('SecurityError') })
    render(<Shell showToast={showToast} />)
    fireEvent.click(popOut())
    fireEvent.click(popOut())
    expect(showToast).toHaveBeenCalledTimes(2)
    expect(help()).toHaveClass('context-panel-open')
  })
})

describe('while the help window is open', () => {
  it('the ? and a page’s help link still open the panel, and leave the window where it is', () => {
    render(<Shell><HelpLink to="guides/glossary">the glossary</HelpLink></Shell>)
    fireEvent.click(popOut())
    expect(help()).not.toHaveClass('context-panel-open')

    press('Help for this page')
    expect(help()).toHaveClass('context-panel-open')
    expect(title()).toBe('Gateways')
    press('Close help')

    fireEvent.click(screen.getByRole('link', { name: 'the glossary' }))
    expect(help()).toHaveClass('context-panel-open')
    expect(title()).toBe('Glossary')
    expect(open).toHaveBeenCalledTimes(1)
  })
})

describe('Pop out in the help dialog', () => {
  const Dialog = () => (
    <Shell initialHelp={false}>
      <Modal title="Broker credential" icon={null} onClose={noop}>
        <HelpLink to="guides/glossary#quarantine">what quarantine is</HelpLink>
      </Modal>
    </Shell>
  )
  const helpDialog = () => document.querySelectorAll('dialog[open]')[1]

  it('sits in its header beside the close button, and closes only the help dialog', () => {
    render(<Dialog />)
    fireEvent.click(screen.getByRole('link', { name: 'what quarantine is' }))
    const button = helpDialog().querySelector('.modal-header-controls [aria-label="Pop out help"]')
    expect(button).toHaveClass('btn', 'btn-ghost', 'btn-icon')
    scrollTo('quarantine', helpDialog().querySelector('.modal-body'))
    fireEvent.click(button)
    expect(address()).toBe('/help/guides/glossary#quarantine')
    const dialogs = document.querySelectorAll('dialog[open]')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].querySelector('.modal-title').textContent).toBe('Broker credential')
  })

  it('says a block in the dialog, where the toasts cannot be seen, and stays open', () => {
    open.mockReturnValue(null)
    render(<Dialog />)
    fireEvent.click(screen.getByRole('link', { name: 'what quarantine is' }))
    fireEvent.click(helpDialog().querySelector('[aria-label="Pop out help"]'))
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(2)
    expect(helpDialog()).toHaveTextContent(HELP_WINDOW_BLOCKED)
  })
})

describe('Expand is gone', () => {
  it('leaves no rule, width or class of its own', () => {
    expect(APP_CSS).not.toMatch(/context-panel-expand/)
    expect(APP_CSS).not.toMatch(/--context-panel-width-expanded/)
    // Every drawer reads --context-panel-width, and only :root declares it.
    const declared = [...APP_CSS.matchAll(/\n\s*([^\n{}]+?)\s*\{[^}]*--context-panel-width:/g)].map(m => m[1].trim())
    expect(declared).toEqual([':root'])
  })

  it('has its stored choice removed as help is drawn', () => {
    localStorage.setItem('aber_help_expanded', 'on')
    render(<Shell initialHelp={false} />)
    expect(localStorage.getItem('aber_help_expanded')).toBeNull()
  })
})

describe('a wide table or command keeps the panel’s width', () => {
  it('scrolls sideways inside its own box, inside a drawer of fixed width', () => {
    expect(APP_CSS.match(/\n\.help-table-wrap \{([^}]*)\}/)[1]).toMatch(/overflow-x:\s*auto/)
    expect(APP_CSS.match(/\n\.help-code pre \{([^}]*)\}/)[1]).toMatch(/overflow-x:\s*auto/)
    // The shell holds the drawer's width, so content wider than it cannot widen the drawer.
    expect(APP_CSS.match(/\n\.context-panel-inner \{([^}]*)\}/)[1]).toMatch(/width:\s*var\(--context-panel-width\)/)
  })
})
