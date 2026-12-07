/**
 * main.jsx draws the help window (HelpWindow.jsx) for a `/help` address in place of the App, and
 * never loads the App or the client that restores the session. A file of its own: each case leaves
 * main.jsx's root mounted, listening to the window, where no other case's events can reach it.
 */
import { screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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

beforeEach(() => {
  reached.app = false
  reached.session = false
})
afterEach(() => {
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

describe('main.jsx', () => {
  const boot = async (address) => {
    window.history.replaceState(null, '', address)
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
