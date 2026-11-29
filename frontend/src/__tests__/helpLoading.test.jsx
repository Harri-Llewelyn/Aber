/**
 * Help's token trees are a file of their own, fetched once the first page is drawn and then kept.
 * Here the build's path: the corpus module names a file, and fetch() answers for the server. The
 * panel says the trees are loading, says when they did not arrive with Try Again, and once they are
 * in, opens with the server unreachable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { HelpPanel } from '../components/common/HelpPanel'
import { __resetHelpCorpus, helpCorpusState, loadHelp, prefetchHelp } from '../help'

vi.mock('virtual:help-corpus', async (importOriginal) => ({
  ...(await importOriginal()),
  corpusFile: 'assets/help-test.json',
  inlineCorpus: null,
}))

const { inlineCorpus: CORPUS } = await vi.importActual('virtual:help-corpus')
const corpusResponse = () => new Response(CORPUS, { status: 200, headers: { 'Content-Type': 'application/json' } })
const unreachable = () => Promise.reject(new TypeError('Failed to fetch'))

/** Something only the Gateways page's help says, so the panel shows that file and no other. */
const GATEWAYS_TEXT = /AWAITING_BIRTH/
const openOnGateways = () => render(<HelpPanel open tabId="gateways" onClose={() => {}} />)

beforeEach(() => __resetHelpCorpus())
afterEach(() => vi.unstubAllGlobals())

describe('the trees', () => {
  it('are fetched once, from the file the build names, and kept', async () => {
    const fetch = vi.fn(async () => corpusResponse())
    vi.stubGlobal('fetch', fetch)
    const trees = await loadHelp()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('/assets/help-test.json')
    expect(trees).toEqual(JSON.parse(CORPUS))
    expect(await loadHelp()).toBe(trees)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('read an answer that is not a 200 as not arrived, and the next load fetches again', async () => {
    const fetch = vi.fn(async () => new Response('<!doctype html>', { status: 404 }))
    vi.stubGlobal('fetch', fetch)
    await expect(loadHelp()).rejects.toThrow(/answered 404/)
    expect(helpCorpusState()).toEqual({ trees: null, failed: true })
    fetch.mockImplementation(async () => corpusResponse())
    await loadHelp()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(helpCorpusState().failed).toBe(false)
  })

  it('are fetched when the browser is next idle, once the first page is drawn', async () => {
    const fetch = vi.fn(async () => corpusResponse())
    vi.stubGlobal('fetch', fetch)
    let idle = null
    vi.stubGlobal('requestIdleCallback', (callback) => { idle = callback })
    prefetchHelp()
    expect(fetch).not.toHaveBeenCalled()
    idle()
    await waitFor(() => expect(helpCorpusState().trees).not.toBeNull())
  })
})

describe('the help panel', () => {
  it('says help is loading while the trees are on their way, then draws the page', async () => {
    let arrive
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { arrive = () => resolve(corpusResponse()) })))
    openOnGateways()
    expect(screen.getByRole('status')).toHaveTextContent('Loading help…')
    // The title is in the bundle, so it is there before the trees.
    expect(screen.getByText('Gateways', { selector: '.context-panel-title *' })).toBeInTheDocument()
    arrive()
    expect((await screen.findAllByText(GATEWAYS_TEXT)).length).toBeGreaterThan(0)
    expect(screen.queryByText('Loading help…')).toBeNull()
  })

  it('says when the trees did not arrive, and Try Again fetches them', async () => {
    const fetch = vi.fn(unreachable)
    vi.stubGlobal('fetch', fetch)
    openOnGateways()
    expect(await screen.findByText(/Help could not be loaded from the server/)).toBeInTheDocument()
    fetch.mockImplementation(async () => corpusResponse())
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }))
    expect((await screen.findAllByText(GATEWAYS_TEXT)).length).toBeGreaterThan(0)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('opens with the server unreachable once the trees are in', async () => {
    const fetch = vi.fn(async () => corpusResponse())
    vi.stubGlobal('fetch', fetch)
    await loadHelp()
    fetch.mockImplementation(unreachable)
    openOnGateways()
    expect(screen.getAllByText(GATEWAYS_TEXT).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
