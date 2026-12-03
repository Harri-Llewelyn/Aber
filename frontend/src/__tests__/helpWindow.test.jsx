/**
 * The help window: help alone, the root main.jsx draws for a `/help` address in place of the App.
 * It restores no session, draws the panel's browser, keeps its place in its address, names the view
 * in its title, and follows the dashboard's theme.
 */
import React from 'react'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HELP_WINDOW_TITLE, HelpWindow } from '../HelpWindow'
import { addressView, viewAddress } from '../components/common/HelpBrowser'
import { helpSearchUrl, helpUrl, isHelpAddress } from '../routes'
import { loadHelp } from '../help'
import { THEME_KEY } from '../hooks/useTheme'

// What the window must never load: the App, and through it the client that restores the session.
const reached = vi.hoisted(() => ({ app: false, session: false, appGone: false }))
const theApp = vi.hoisted(() => () => {
  reached.app = true
  return { default: () => null }
})
vi.mock('../App.jsx', theApp)
// Vitest wraps a factory's error, so the one Vite would report cannot be the one the import throws:
// here a root that could not be loaded is the case where the App's file has gone.
vi.mock('../utils/chunkLoadErrors', async (original) => ({
  ...(await original()),
  isChunkLoadError: () => reached.appGone,
}))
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
  reached.app = false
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

describe('main.jsx', () => {
  const boot = async (address) => {
    at(address)
    document.body.innerHTML = '<div id="root"></div>'
    vi.resetModules()
    // main.jsx renders as a module does, outside the test renderer's act().
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    try {
      await import('../main.jsx')
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true
    }
  }
  afterEach(() => { document.body.innerHTML = '' })

  it('draws the help window for a /help address, and never loads the App or the session', async () => {
    await boot('/help/guides/glossary')
    await waitFor(() => expect(document.querySelector('.help-window h1')).toHaveTextContent('Glossary'))
    expect(reached.app).toBe(false)
    expect(reached.session).toBe(false)
  })

  it('draws the App for any other address', async () => {
    await boot('/devices')
    await waitFor(() => expect(reached.app).toBe(true))
    expect(document.querySelector('.help-window')).toBeNull()
  })

  it('offers Reload where the root could not be loaded', async () => {
    reached.appGone = true
    vi.doMock('../App.jsx', () => { throw new Error('Failed to fetch dynamically imported module') })
    try {
      await boot('/devices')
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Aber could not be loaded.'))
      expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
    } finally {
      reached.appGone = false
      vi.doMock('../App.jsx', theApp)
    }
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
