import React, { lazy, Suspense } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isChunkLoadError, reloadPage, watchChunkLoadErrors } from '../utils/chunkLoadErrors'
import { NEWER_VERSION_TEXT, NewerVersionBoundary } from '../components/common/NewerVersion'

/**
 * A tab opened before an upgrade asks for chunks that have gone. Vite reports each failed import as
 * `vite:preloadError` on window, with the error the import then rejects with; jsdom has no Vite, so
 * the event is dispatched here as Vite's preload helper dispatches it. The page area then says so,
 * with Reload, rather than the whole dashboard unmounting, and nothing reloads by itself.
 */
vi.mock('../utils/chunkLoadErrors', async (importOriginal) => ({ ...await importOriginal(), reloadPage: vi.fn() }))

/** What Vite's preload helper does with a failed import: the event, then the error. */
function viteReports(error, target = window) {
  const event = new Event('vite:preloadError', { cancelable: true })
  event.payload = error
  target.dispatchEvent(event)
  return event
}

/** A lazy page whose chunk could not be fetched, as Vite's build reports it. */
const goneLazy = () => lazy(() => {
  const error = new TypeError('Failed to fetch dynamically imported module: /assets/MetricsTab-old.js')
  viteReports(error)
  return Promise.reject(error)
})

/** Stands in for whatever is above the page area: catches what the boundary passes on. */
class Above extends React.Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  render() { return this.state.error ? <p>above caught {this.state.error.message}</p> : this.props.children }
}

/** React in development rethrows a caught error onto window, which jsdom prints; these are planted. */
const quiet = (event) => event.preventDefault()

let unwatch
beforeEach(() => {
  unwatch = watchChunkLoadErrors()
  window.addEventListener('error', quiet)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  unwatch()
  window.removeEventListener('error', quiet)
  vi.restoreAllMocks()
  reloadPage.mockClear()
})

describe('watchChunkLoadErrors', () => {
  it('knows an error Vite reported, and no other', () => {
    const reported = new TypeError('Failed to fetch dynamically imported module')
    viteReports(reported)
    expect(isChunkLoadError(reported)).toBe(true)
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
    expect(isChunkLoadError('Failed to fetch')).toBe(false)
  })

  it('leaves the import to reject: it never prevents the default', () => {
    expect(viteReports(new Error('Unable to preload CSS for /assets/HistoryTab-old.css')).defaultPrevented).toBe(false)
  })

  it('ignores a payload that is not an object, and stops when asked', () => {
    expect(() => viteReports('gone')).not.toThrow()
    const target = new EventTarget()
    const stop = watchChunkLoadErrors(target)
    stop()
    const later = new Error('after')
    viteReports(later, target)
    expect(isChunkLoadError(later)).toBe(false)
  })
})

describe('NewerVersionBoundary', () => {
  it('shows a page whose chunk has gone as a callout with Reload, and reloads only on a click', async () => {
    const Gone = goneLazy()
    render(
      <NewerVersionBoundary resetKey="metrics">
        <Suspense fallback={<p>Loading view…</p>}><Gone /></Suspense>
      </NewerVersionBoundary>
    )

    const callout = await screen.findByRole('status')
    expect(callout).toHaveClass('callout', 'callout-danger', 'callout-page')
    expect(callout).toHaveTextContent('This page could not be loaded.')
    expect(callout).toHaveTextContent(NEWER_VERSION_TEXT)
    expect(reloadPage).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('passes any other error on up, as before', async () => {
    const Broken = () => { throw new Error('a render bug') }
    render(
      <Above>
        <NewerVersionBoundary resetKey="metrics"><Broken /></NewerVersionBoundary>
      </Above>
    )
    expect(await screen.findByText('above caught a render bug')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
  })

  it('draws the next page once the person opens another', async () => {
    const Gone = goneLazy()
    const page = (tab) => (
      <NewerVersionBoundary resetKey={tab}>
        <Suspense fallback={<p>Loading view…</p>}>
          {tab === 'metrics' ? <Gone /> : <p>Devices page</p>}
        </Suspense>
      </NewerVersionBoundary>
    )
    const { rerender } = render(page('metrics'))
    await screen.findByRole('button', { name: 'Reload' })

    rerender(page('devices'))
    expect(await screen.findByText('Devices page')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()

    // React keeps the failed import, so the page that has gone says so again.
    rerender(page('metrics'))
    expect(await screen.findByRole('button', { name: 'Reload' })).toBeInTheDocument()
  })
})
