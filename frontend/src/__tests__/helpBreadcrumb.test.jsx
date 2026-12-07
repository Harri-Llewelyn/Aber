/**
 * Where a help document sits: the breadcrumb in the help panel's subtitle line, the help dialog's
 * toolbar and the help window's header. The trail is the document's place (helpSection), however it
 * was reached: Home, its section, then the document. The shared Breadcrumb is the dashboard's first.
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Breadcrumb } from '../components/common/Breadcrumb'
import { HelpPanel } from '../components/common/HelpPanel'
import { HelpLink } from '../components/common/HelpLink'
import { Modal } from '../components/common/Modal'
import { HelpWindow } from '../HelpWindow'
import { HELP_SECTIONS, THIS_PAGE_SECTION, helpSection, loadHelp } from '../help'
import { openHelpAt } from '../help/openHelp'

await loadHelp()

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\r\n/g, '\n')
/** The declarations of the rule `selector` opens at the start of a line, or '' for none. */
const rule = (selector) => {
  const at = APP_CSS.indexOf(`\n${selector} {`)
  return at === -1 ? '' : APP_CSS.slice(at + selector.length + 3, APP_CSS.indexOf('}', at))
}

/** The trail as read: each crumb's text, the current one marked. */
const trail = (root = document) => {
  const nav = within(root).getByRole('navigation', { name: 'Breadcrumb' })
  return [...nav.querySelectorAll('li')].map((li) => {
    const here = li.querySelector('[aria-current="page"]')
    return here ? `[${here.textContent}]` : li.querySelector('a').textContent
  }).join(' › ')
}
const panel = () => document.querySelector('.context-panel-app')
const title = () => panel().querySelector('.context-panel-title').textContent
const crumb = (name, root = document) => within(within(root).getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name })
const scrolledTo = () => Element.prototype.scrollIntoView.mock.contexts.map((el) => el.dataset.heading)

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => {
  delete Element.prototype.scrollIntoView
  window.history.replaceState(null, '', '/')
})

describe('Breadcrumb', () => {
  const goHome = vi.fn()
  const items = [{ label: 'Home', to: '/help', onSelect: goHome }, { label: 'Site', to: '/help#site' }, { label: 'Installing Aber' }]

  it('is a nav labelled Breadcrumb round an ordered list, the last crumb current and not a link', () => {
    render(<Breadcrumb items={items} />)
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(nav.firstElementChild.tagName).toBe('OL')
    expect(within(nav).getAllByRole('listitem')).toHaveLength(3)
    expect(within(nav).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['Home', '/help'], ['Site', '/help#site']])
    const here = nav.querySelector('[aria-current="page"]')
    expect(here).toHaveTextContent('Installing Aber')
    expect(here.closest('a')).toBeNull()
    // Cut, it slides: the last crumb is an OverflowText.
    expect(here.querySelector('.overflow-text')).not.toBeNull()
    // The separators are drawn, not read.
    expect([...nav.querySelectorAll('.breadcrumb-separator')].map((s) => [s.textContent, s.getAttribute('aria-hidden')])).toEqual([['›', 'true'], ['›', 'true']])
  })

  it('runs a crumb’s onSelect on a plain click, and leaves a Ctrl or Shift click to the browser', () => {
    render(<Breadcrumb items={items} />)
    expect(fireEvent.click(screen.getByRole('link', { name: 'Home' }))).toBe(false)
    expect(goHome).toHaveBeenCalledTimes(1)
    expect(fireEvent.click(screen.getByRole('link', { name: 'Home' }), { ctrlKey: true })).toBe(true)
    expect(fireEvent.click(screen.getByRole('link', { name: 'Home' }), { shiftKey: true })).toBe(true)
    expect(goHome).toHaveBeenCalledTimes(1)
  })

  it('stays one line: the crumbs keep their width and the last one shrinks', () => {
    expect(rule('.breadcrumb-list')).toMatch(/display: flex;/)
    expect(rule('.breadcrumb-list')).toMatch(/white-space: nowrap;/)
    expect(rule('.breadcrumb-list')).toMatch(/min-width: 0;/)
    expect(rule('.breadcrumb-item')).toMatch(/flex: none;/)
    expect(rule('.breadcrumb-item-here, .breadcrumb-here')).toMatch(/flex: 0 1 auto; min-width: 0;/)
    expect(rule('.breadcrumb')).toMatch(/min-width: 0; max-width: 100%;/)
  })

  it('draws its links as accent text with no resting underline', () => {
    expect(rule('.breadcrumb-link')).toMatch(/color: var\(--accent-text\); text-decoration: none;/)
  })
})

describe('the sections of help', () => {
  it('are each folder of help/, and This page for the open page’s own help', () => {
    expect(HELP_SECTIONS.map((s) => s.title)).toEqual(['Site', 'Guides', 'Pages'])
    expect(helpSection('site/install')).toMatchObject({ title: 'Site', heading: 'site' })
    expect(helpSection('guides/tutorial')).toMatchObject({ title: 'Guides', heading: 'guides' })
    expect(helpSection('pages/devices')).toMatchObject({ title: 'Pages', heading: 'pages' })
    expect(helpSection('pages/devices', 'devices')).toBe(THIS_PAGE_SECTION)
    expect(helpSection('pages/devices', 'gateways')).toMatchObject({ title: 'Pages' })
    expect(helpSection('pages/archives', 'entities')).toBe(THIS_PAGE_SECTION)
    expect(helpSection('README')).toBeNull()
  })
})

describe('the help panel’s breadcrumb', () => {
  function Harness({ tabId = 'devices', children = null }) {
    const [open, setOpen] = React.useState(true)
    return (
      <>
        {children}
        <HelpPanel open={open} tabId={tabId} onClose={() => setOpen(false)} onOpen={() => setOpen(true)} />
      </>
    )
  }

  it('takes the subtitle line, and the title stays the document’s name', () => {
    render(<Harness />)
    const subtitle = panel().querySelector('.context-panel-subtitle')
    expect(subtitle.querySelector('nav[aria-label="Breadcrumb"]')).not.toBeNull()
    expect(panel()).not.toHaveTextContent('Documentation and Guide')
    expect(title()).toBe('Devices')
  })

  it('places a page’s help under This page', () => {
    render(<Harness />)
    expect(trail(panel())).toBe('Home › This page › [Devices]')
  })

  it('places a Site document and a Guide under their sections', () => {
    render(<Harness />)
    act(() => { openHelpAt('site/install') })
    expect(trail(panel())).toBe('Home › Site › [Installing Aber]')
    expect(title()).toBe('Installing Aber')
    act(() => { openHelpAt('guides/tutorial') })
    expect(trail(panel())).toBe('Home › Guides › [Build your first machine]')
  })

  it('places another page’s help under Pages', () => {
    render(<Harness />)
    act(() => { openHelpAt('pages/gateways') })
    expect(trail(panel())).toBe('Home › Pages › [Gateways]')
  })

  it('is Home alone on Home, and Home › Search help on the results', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(trail(panel())).toBe('[Home]')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'glossary' } })
    expect(trail(panel())).toBe('Home › [Search help]')
  })

  it('is the document’s place however it was reached: from a search result as from Home', () => {
    render(<Harness />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'install' } })
    const result = [...panel().querySelectorAll('.help-result')].find((b) => b.textContent.includes('Installing Aber'))
    fireEvent.click(result)
    expect(trail(panel())).toBe('Home › Site › [Installing Aber]')
    // Back keeps the way taken.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(trail(panel())).toBe('Home › [Search help]')
  })

  it('opens Home at the section’s heading from the section crumb, and Back returns', () => {
    render(<Harness />)
    act(() => { openHelpAt('site/install') })
    fireEvent.click(crumb('Site', panel()))
    expect(title()).toBe('Home')
    expect(scrolledTo()).toEqual(['site'])
    expect(panel().querySelector('[data-heading="site"]')).toHaveTextContent('Site')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(title()).toBe('Installing Aber')
  })

  it('lands each section crumb on a heading Home draws', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    for (const s of [...HELP_SECTIONS, THIS_PAGE_SECTION]) {
      const heading = panel().querySelector(`.help-contents [data-heading="${s.heading}"]`)
      expect(heading, s.heading).not.toBeNull()
      expect(heading.textContent).toBe(s.title)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(crumb('This page', panel()))
    expect(scrolledTo()).toEqual(['this-page'])
  })

  it('opens Home from its Home crumb, and gives each crumb the help window’s address', () => {
    render(<Harness />)
    expect(crumb('Home', panel())).toHaveAttribute('href', '/help')
    expect(crumb('This page', panel())).toHaveAttribute('href', '/help#this-page')
    fireEvent.click(crumb('Home', panel()))
    expect(title()).toBe('Home')
  })
})

describe('the help dialog’s breadcrumb', () => {
  it('sits over its search box, in the dialog’s toolbar', () => {
    render(
      <>
        <Modal title="Broker credential" icon={null} onClose={() => {}}>
          <HelpLink to="guides/glossary#quarantine">what quarantine is</HelpLink>
        </Modal>
        <HelpPanel open={false} tabId="devices" onClose={() => {}} />
      </>
    )
    fireEvent.click(screen.getByRole('link', { name: 'what quarantine is' }))
    const dialog = document.querySelectorAll('dialog[open]')[1]
    const toolbar = dialog.querySelector('.help-toolbar')
    expect(toolbar.firstElementChild).toHaveClass('help-toolbar-trail')
    expect(trail(dialog)).toBe('Home › Guides › [Glossary]')
    fireEvent.click(crumb('Guides', dialog))
    expect(dialog.querySelector('.modal-title').textContent).toBe('Home')
    expect(trail(dialog)).toBe('[Home]')
  })
})

describe('the help window’s breadcrumb', () => {
  it('is under its title, and a page’s help there is under Pages', () => {
    window.history.replaceState(null, '', '/help/pages/devices')
    render(<HelpWindow />)
    const header = document.querySelector('.help-window > header')
    expect(header.querySelector('.context-panel-subtitle nav[aria-label="Breadcrumb"]')).not.toBeNull()
    expect(trail(header)).toBe('Home › Pages › [Devices]')
  })

  it('opens Home at the section in the window, and the address follows', () => {
    window.history.replaceState(null, '', '/help/site/upgrading')
    render(<HelpWindow />)
    fireEvent.click(crumb('Site'))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Home')
    expect(scrolledTo()).toContain('site')
    expect(`${window.location.pathname}${window.location.hash}`).toBe('/help#site')
  })
})
