/**
 * TagList's `line` in a column a narrower card hides (`fit-N`, display: none): measured while hidden,
 * every chip reads 0 wide. Once the column shows, it measures again and counts the chips that fit,
 * rather than drawing chips cut to nothing. jsdom lays nothing out, so the widths are given here, as
 * in tagListOneLine.test.jsx.
 */
import React from 'react'
import { act, render } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { TagList } from '../components/common/TagList'

let hidden
let rowPx
let watchers
const saved = {}

beforeEach(() => {
  hidden = true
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
      if (hidden) return 0
      const role = this.dataset?.measure
      if (role === 'link') return 70
      if (role === 'letters') return 24
      if (role === 'chip') return 80
      return this.classList?.contains('overflow-text') ? 50 : 0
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

const chips = (n) => Array.from({ length: n }, (_, i) => ({
  key: `c${i + 1}`,
  label: `Chip ${i + 1}`,
  chip: <a href={`/x/${i + 1}`} className="chip"><span className="overflow-text">{`Chip ${i + 1}`}</span></a>,
}))
const MORE = { to: '/devices?gateway=g1', title: 'Show every device on Line_A on the Devices page', noun: 'devices' }
const shown = () => [...document.querySelectorAll('.tag-list-shown > a.chip')].map(a => a.textContent)
const shows = (px) => act(() => {
  hidden = false
  rowPx = px
  for (const w of watchers) if (w.nodes.length) w.callback([])
})

describe('a one-line chip column measured while its column was hidden', () => {
  it('measures again once the column shows, and shows the whole chips that fit', () => {
    render(<TagList line tags={chips(5)} more={MORE} />)
    // Measured at 0: the three it shows unmeasured, which a hidden column does not draw.
    expect(shown()).toEqual(['Chip 1', 'Chip 2', 'Chip 3'])

    // 80 + 4 + 80, a 4px gap and the 70px link make 238; a third chip would make 322.
    shows(300)
    expect(shown()).toEqual(['Chip 1', 'Chip 2'])
    expect(document.querySelector('.tag-list-sizer').style.gridTemplateColumns).toBe('minmax(0, 322px)')
  })

  it('measures again only once where the chips still read 0 wide', () => {
    render(<TagList line tags={chips(5)} more={MORE} />)
    // Shown, but every chip still 0 wide: one more measure, and then no loop of them.
    act(() => {
      rowPx = 300
      for (const w of watchers) if (w.nodes.length) w.callback([])
    })
    expect(shown()).toEqual(['Chip 1', 'Chip 2', 'Chip 3'])
    expect(document.querySelector('.tag-list-measure')).toBeNull()
  })
})
