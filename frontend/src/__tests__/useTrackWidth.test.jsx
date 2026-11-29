/**
 * useTrackWidth(): a track's width as it mounts, again each time it changes (a rail opening), and
 * a track drawn only later is measured as it appears. jsdom has no ResizeObserver, so a stand-in
 * records what is observed and lets the test say when the width changed.
 */
import React, { useState } from 'react'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { useTrackWidth } from '../hooks/useTrackWidth'

let watchers
let widths
let clientWidth
beforeEach(() => {
  watchers = []
  widths = new Map()
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; this.nodes = []; watchers.push(this) }
    observe(node) { this.nodes.push(node) }
    disconnect() { this.nodes = [] }
  }
  clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return widths.get(this.dataset.track) ?? 0 },
  })
})
afterEach(() => {
  delete globalThis.ResizeObserver
  if (clientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidth)
  else delete HTMLElement.prototype.clientWidth
})

/** A track that appears on a press, as a timeline does once its read lands, and says its width. */
function Timeline() {
  const [shown, setShown] = useState(false)
  const [ref, px] = useTrackWidth()
  return (
    <>
      <button onClick={() => setShown(s => !s)}>Toggle</button>
      {shown && <div data-track="axis" ref={ref} />}
      <output>{px}</output>
    </>
  )
}

const resized = (px) => act(() => {
  widths.set('axis', px)
  for (const w of watchers) if (w.nodes.length) w.callback([])
})

describe('useTrackWidth', () => {
  it('measures a track drawn after the first render, and again when it narrows', () => {
    widths.set('axis', 1572)
    render(<Timeline />)
    expect(screen.getByRole('status')).toHaveTextContent('0')
    fireEvent.click(screen.getByText('Toggle'))
    expect(screen.getByRole('status')).toHaveTextContent('1572')
    resized(192)
    expect(screen.getByRole('status')).toHaveTextContent('192')
  })

  it('stops watching a track once it is gone', () => {
    widths.set('axis', 900)
    render(<Timeline />)
    fireEvent.click(screen.getByText('Toggle'))
    expect(watchers.filter(w => w.nodes.length)).toHaveLength(1)
    fireEvent.click(screen.getByText('Toggle'))
    expect(watchers.filter(w => w.nodes.length)).toHaveLength(0)
  })
})
