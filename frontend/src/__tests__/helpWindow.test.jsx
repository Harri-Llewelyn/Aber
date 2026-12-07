/**
 * The help window: help alone, the root main.jsx draws for a `/help` address in place of the App
 * (helpWindowRoot.test.jsx). It restores no session, draws the panel's browser, keeps its place in its
 * address, names the view in its title, and follows the dashboard's theme.
 */
import React from 'react'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HELP_WINDOW_TITLE, HelpWindow } from '../HelpWindow'
import { addressView, viewAddress } from '../components/common/HelpBrowser'
import { helpSearchUrl, helpUrl, isHelpAddress } from '../routes'
import { loadHelp } from '../help'
import { THEME_KEY } from '../hooks/useTheme'

// What the window must never load: the client that restores the session.
const reached = vi.hoisted(() => ({ session: false }))
vi.mock('../lib/supabaseClient', () => {
  reached.session = true
  return { supabase: {}, SUPABASE_URL: 'http://api.test', SUPABASE_GATEWAY_KEY: 'not-a-real-key' }
})

await loadHelp()

const at = (address) => window.history.replaceState(null, '', address)
const shown = () => `${window.location.pathname}${window.location.search}${window.location.hash}`
const heading = () => screen.getByRole('heading', { level: 1 }).textContent
const scrolledTo = () => Element.prototype.scrollIntoView.mock.contexts.map((el) => el.dataset.heading)

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  reached.session = false
})
afterEach(() => {
  vi.restoreAllMocks()
  delete Element.prototype.scrollIntoView
  at('/')
  document.title = 'Aber'
})

describe('the help window’s addresses', () => {
  it('are /help and below it, and nothing else', () => {
    expect(['/help', '/help/', '/help/site/install'].map(isHelpAddress)).toEqual([true, true, true])
    expect(['/', '/helpful', '/devices', '/settings/help'].map(isHelpAddress)).toEqual([false, false, false, false])
  })

  it('name each kind of view, and read back as the same view', () => {
    const cases = [
      [{ kind: 'page' }, '/help/pages/gateways', { kind: 'file', file: 'pages/gateways', anchor: null }],
      [{ kind: 'file', file: 'site/install', anchor: 'accounts' }, '/help/site/install#accounts', { kind: 'file', file: 'site/install', anchor: 'accounts' }],
      [{ kind: 'file', file: 'guides/glossary', anchor: null }, '/help/guides/glossary', { kind: 'file', file: 'guides/glossary', anchor: null }],
      [{ kind: 'home' }, '/help', { kind: 'home', anchor: null }],
      [{ kind: 'home', anchor: 'guides' }, '/help#guides', { kind: 'home', anchor: 'guides' }],
      [{ kind: 'search', query: 'broker password' }, '/help?q=broker+password', { kind: 'search', query: 'broker password' }],
    ]
    for (const [view, address, back] of cases) {
      expect(viewAddress(view, 'gateways')).toBe(address)
      const url = new URL(address, 'http://app.test')
      expect(addressView(url)).toEqual(back)
    }
    expect(helpUrl('site/install', 'accounts')).toBe('/help/site/install#accounts')
    expect(helpSearchUrl('a&b')).toBe('/help?q=a%26b')
  })

  it('read a file this bundle does not carry, or a broken escape, as Home', () => {
    expect(addressView({ pathname: '/help/site/not-a-page', search: '', hash: '' })).toEqual({ kind: 'home', anchor: null })
    expect(addressView({ pathname: '/help/%E0%A4%A', search: '', hash: '#%' })).toEqual({ kind: 'home', anchor: '%' })
    expect(addressView({ pathname: '/help/', search: '', hash: '' })).toEqual({ kind: 'home', anchor: null })
  })
})

describe('the help window', () => {
  it('draws the file its address names, at its heading, and names both in its title', () => {
    at('/help/site/install#accounts')
    render(<HelpWindow />)
    expect(heading()).toBe('Installing Aber')
    expect(scrolledTo()).toContain('accounts')
    expect(document.title).toBe(`Installing Aber · ${HELP_WINDOW_TITLE}`)
    expect(HELP_WINDOW_TITLE).toBe('Aber help')
    // Help alone: no drawer, no close, no Pop out, and nothing reached for a session.
    expect(document.querySelector('.context-panel')).toBeNull()
    expect(screen.queryByRole('button', { name: /Close|Pop out/ })).toBeNull()
    expect(reached.session).toBe(false)
  })

  it('draws a page’s help as its file, and Home without a This page section', () => {
    at('/help/pages/devices')
    render(<HelpWindow />)
    expect(heading()).toBe('Devices')
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    const home = screen.getByRole('navigation', { name: 'Help home' })
    expect([...home.querySelectorAll('h3')].map((h) => h.textContent).slice(0, 3)).toEqual(['Site', 'Guides', 'Pages'])
  })

  it('draws search results for a search address', () => {
    at('/help?q=broker')
    render(<HelpWindow />)
    expect(heading()).toBe('Search help')
    expect(screen.getByRole('searchbox', { name: 'Search help' })).toHaveValue('broker')
    expect(screen.getByRole('status')).toHaveTextContent(/result/)
  })

  it('draws Home for /help, scrolled to a heading the address names', () => {
    at('/help#guides')
    render(<HelpWindow />)
    expect(heading()).toBe('Home')
    expect(scrolledTo()).toContain('guides')
  })

  it('keeps the view in its address, without adding to the browser’s history', () => {
    at('/help')
    const length = window.history.length
    render(<HelpWindow />)
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Help home' })).getByRole('link', { name: 'Glossary' }))
    expect(shown()).toBe('/help/guides/glossary')
    expect(document.title).toBe('Glossary · Aber help')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'quarantine' } })
    expect(shown()).toBe('/help?q=quarantine')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(shown()).toBe('/help/guides/glossary')
    expect(window.history.length).toBe(length)
  })

  it('moves to the heading a second Pop out names in the same file, which reloads nothing', async () => {
    at('/help/site/install')
    render(<HelpWindow />)
    window.location.hash = '#accounts'
    await waitFor(() => expect(scrolledTo()).toContain('accounts'))
    expect(heading()).toBe('Installing Aber')
    // A step Back returns from.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(shown()).toBe('/help/site/install')
  })

  describe('once the web fonts are in, which reflow the text above its heading', () => {
    let arrive
    beforeEach(() => {
      Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise((done) => { arrive = done }) } })
    })
    afterEach(() => { delete document.fonts })
    const times = () => scrolledTo().filter((h) => h === 'accounts').length

    it('scrolls to its heading again', async () => {
      at('/help/site/install#accounts')
      render(<HelpWindow />)
      expect(times()).toBe(1)
      await act(async () => { arrive() })
      expect(times()).toBe(2)
    })

    it('leaves it where the reader has scrolled to', async () => {
      at('/help/site/install#accounts')
      render(<HelpWindow />)
      fireEvent.wheel(document.querySelector('.help-window-body'))
      await act(async () => { arrive() })
      expect(times()).toBe(1)
    })
  })

  it('keeps a late heading it was opened at, scrolled to the end with that heading in sight', async () => {
    at('/help/site/install#accounts')
    render(<HelpWindow />)
    const box = document.querySelector('.help-window-body')
    const headings = [...box.querySelectorAll('.help-view [data-heading]')]
    const own = headings.findIndex((h) => h.dataset.heading === 'accounts')
    // The browser could not bring Accounts to the top: the heading before it is there, Accounts lower down.
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ top: 60, bottom: 960 })
    headings.forEach((h, i) => {
      h.style.scrollMarginTop = '92px'
      vi.spyOn(h, 'getBoundingClientRect').mockReturnValue({ top: 60 + 92 + (i - own + 1) * 400 })
    })
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 9000 })
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 900 })
    box.scrollTop = 8100
    fireEvent.scroll(box)
    await waitFor(() => expect(shown()).toBe('/help/site/install#accounts'))
    // Scrolled back from the end, the heading at the top is the place again.
    box.scrollTop = 7000
    fireEvent.scroll(box)
    await waitFor(() => expect(shown()).toBe(`/help/site/install#${headings[own - 1].dataset.heading}`))
  })

  it('keeps the heading at the top of the view in its address as the reader scrolls', async () => {
    at('/help/site/install')
    render(<HelpWindow />)
    const box = document.querySelector('.help-window-body')
    const headings = [...box.querySelectorAll('.help-view [data-heading]')]
    const target = headings.findIndex((h) => h.dataset.heading === 'add-gateways')
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ top: 60 })
    headings.forEach((h, i) => {
      h.style.scrollMarginTop = '92px'
      vi.spyOn(h, 'getBoundingClientRect').mockReturnValue({ top: 60 + 92 + (i - target) * 400 })
    })
    box.scrollTop = 2000
    fireEvent.scroll(box)
    await waitFor(() => expect(shown()).toBe('/help/site/install#add-gateways'))
  })

  it('takes the dashboard’s theme, and follows a change made in the dashboard', () => {
    localStorage.setItem(THEME_KEY, 'light')
    const stored = vi.spyOn(Storage.prototype, 'setItem')
    at('/help')
    render(<HelpWindow />)
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    // It stores nothing of its own.
    expect(stored.mock.calls.filter(([key]) => key === THEME_KEY)).toEqual([])
    stored.mockRestore()

    localStorage.setItem(THEME_KEY, 'dark')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY, newValue: 'dark' })) })
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    // Another key is not the theme.
    localStorage.setItem(THEME_KEY, 'light')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'aber_sidebar_mode', newValue: 'hover' })) })
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })
})
