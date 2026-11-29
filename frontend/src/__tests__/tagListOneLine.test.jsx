/**
 * TagList's `line`, a table's chip column: one line of the whole chips that fit, then "and N more". jsdom
 * lays nothing out, so the cell's width (the shown row's clientWidth, watched by a ResizeObserver) and
 * each chip's natural width (its offsetWidth where it is measured) are given here, as the Audit Trail's
 * axis test gives its track's width.
 */
import React from 'react'
import { act, render, screen } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { TagList, chipsThatFit } from '../components/common/TagList'

let rowPx
let watchers
const saved = {}
const CHIP = 80
const LINK = 70

beforeEach(() => {
  rowPx = 0
  watchers = []
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; this.nodes = []; watchers.push(this) }
    observe(node) { this.nodes.push(node) }
    disconnect() { this.nodes = [] }
  }
  for (const prop of ['clientWidth', 'offsetWidth']) saved[prop] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return this.classList?.contains('tag-list-shown') ? rowPx : 0 },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      if (this.classList?.contains('tag-list-more')) return LINK
      return this.dataset?.w ? Number(this.dataset.w) : 0
    },
  })
})

afterEach(() => {
  delete globalThis.ResizeObserver
  for (const [prop, desc] of Object.entries(saved)) {
    if (desc) Object.defineProperty(HTMLElement.prototype, prop, desc)
    else delete HTMLElement.prototype[prop]
  }
})

const chips = (n, w = CHIP) => Array.from({ length: n }, (_, i) => ({
  key: `c${i + 1}`, label: `Chip ${i + 1}`, chip: <a href={`/x/${i + 1}`} className="chip" data-w={w}>{`Chip ${i + 1}`}</a>,
}))
const MORE = { to: '/devices?area=a1', title: 'Show every device in Hall B on the Devices page', noun: 'devices' }
const shown = () => [...document.querySelectorAll('.tag-list-shown > a.chip')].map(a => a.textContent)
const resized = (px) => act(() => {
  rowPx = px
  for (const w of watchers) if (w.nodes.length) w.callback([])
})

describe('a one-line chip column', () => {
  it('shows every chip when the cell is wide enough, and no link', () => {
    rowPx = 1000
    render(<TagList line tags={chips(5)} more={MORE} />)
    expect(shown()).toEqual(['Chip 1', 'Chip 2', 'Chip 3', 'Chip 4', 'Chip 5'])
    expect(screen.queryByRole('link', { name: /more/ })).toBeNull()
  })

  it('shows the whole chips that fit beside the link, and names the rest in the link', () => {
    // 80 + 4 + 80 and a 4px gap and the 70px link make 238; a third chip would make 322.
    rowPx = 300
    render(<TagList line tags={chips(5)} more={MORE} />)
    expect(shown()).toEqual(['Chip 1', 'Chip 2'])
    const more = screen.getByRole('link', { name: 'and 3 more devices' })
    expect(more).toHaveTextContent(/^and 3 more$/)
    expect(more).toHaveAttribute('href', '/devices?area=a1')
  })

  it('shows one chip, to be cut, where even one and the link do not fit', () => {
    rowPx = 50
    render(<TagList line tags={chips(5)} more={MORE} />)
    expect(shown()).toEqual(['Chip 1'])
    expect(screen.getByRole('link', { name: 'and 4 more devices' })).toBeInTheDocument()
  })

  it('counts again when the cell is resized', () => {
    rowPx = 1000
    render(<TagList line tags={chips(5)} more={MORE} />)
    expect(shown()).toHaveLength(5)
    resized(300)
    expect(shown()).toEqual(['Chip 1', 'Chip 2'])
    resized(400)
    // Three and the link make 322; a fourth and the link would make 406.
    expect(shown()).toEqual(['Chip 1', 'Chip 2', 'Chip 3'])
  })

  it('keeps hidden chips out of the page once measured: not in the tab order, not read', () => {
    rowPx = 300
    render(<TagList line tags={chips(5)} more={MORE} />)
    expect(document.querySelector('.tag-list-measure')).toBeNull()
    expect(screen.queryByText('Chip 3')).toBeNull()
    expect(screen.getAllByRole('link').map(a => a.textContent)).toEqual(['Chip 1', 'Chip 2', 'and 3 more'])
  })

  it('shows three before it is measured, as where nothing is laid out', () => {
    render(<TagList line tags={chips(5, 0)} more={MORE} />)
    expect(shown()).toEqual(['Chip 1', 'Chip 2', 'Chip 3'])
    expect(screen.getByRole('link', { name: 'and 2 more devices' })).toBeInTheDocument()
  })

  it('asks its column for room for three chips and the link, at their natural width', () => {
    rowPx = 300
    render(<TagList line tags={chips(5)} more={MORE} />)
    // 80 · 3 + 4 · 2, then 4 and the 70px link: the sizer's one track is at most that and at least nothing.
    expect(document.querySelector('.tag-list-sizer').style.gridTemplateColumns).toBe('minmax(0, 322px)')
  })
})

describe('chipsThatFit', () => {
  it('fits whole chips with room for the link while any is left out, and never fewer than one', () => {
    expect(chipsThatFit([80, 80, 80], 70, 3, 248)).toBe(3)
    expect(chipsThatFit([80, 80, 80], 70, 5, 248)).toBe(2)
    expect(chipsThatFit([80, 80, 80], 70, 5, 10)).toBe(1)
    expect(chipsThatFit([200], 0, 1, 100)).toBe(1)
  })
})
