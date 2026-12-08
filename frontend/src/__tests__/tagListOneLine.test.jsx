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
// Four letters of the chips' font; a chip's least is all of it but its name, and these.
const LETTERS = 24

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
      const role = this.dataset?.measure
      if (role === 'link') return LINK
      if (role === 'letters') return LETTERS
      if (role === 'chip') return Number(this.firstElementChild?.dataset?.w ?? 0)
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
  key: `c${i + 1}`,
  label: `Chip ${i + 1}`,
  // 80 wide, 50 of it the name: cut to four letters, 54.
  chip: <a href={`/x/${i + 1}`} className="chip" data-w={w}><span className="overflow-text" data-w={w ? w - 30 : 0}>{`Chip ${i + 1}`}</span></a>,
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

  it('shows one chip, its name cut to no fewer than four letters, where one whole and the link do not fit', () => {
    // 80 and the link make 154; cut to its least, 54, and the link, 128.
    rowPx = 150
    render(<TagList line tags={chips(5)} more={MORE} />)
    expect(shown()).toEqual(['Chip 1'])
    expect(screen.getByRole('link', { name: 'and 4 more devices' })).toBeInTheDocument()
  })

  it('shows no chip where not even a cut one fits beside the link: the count alone, as the link', () => {
    rowPx = 100
    render(<TagList line tags={chips(5)} more={MORE} />)
    expect(shown()).toEqual([])
    const link = screen.getByRole('link', { name: '5 devices' })
    expect(link).toHaveAttribute('href', '/devices?area=a1')
    expect(link.parentElement).toHaveClass('tag-list-shown')
  })

  it('cuts the link alone with an ellipsis rather than let it spill, and says one in the singular', () => {
    rowPx = 20
    render(<TagList line tags={chips(1)} more={MORE} />)
    const link = screen.getByRole('link', { name: '1 device' })
    // Its words are an OverflowText, the one line that cuts and slides; the link may shrink to nothing.
    expect(link.querySelector('.overflow-text')).toHaveTextContent('1 device')
    expect(link).toHaveClass('tag-list-more')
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

  it('counts the records it was not given, where it holds only the first of them (count)', () => {
    rowPx = 300
    render(<TagList line tags={chips(6)} count={9} more={MORE} />)
    expect(shown()).toEqual(['Chip 1', 'Chip 2'])
    expect(screen.getByRole('link', { name: 'and 7 more devices' })).toHaveAttribute('href', '/devices?area=a1')
  })

  it('is the count alone, as the link, when it holds none of them; and a dash when there are none', () => {
    const PEOPLE = { ...MORE, noun: 'people' }
    const { unmount } = render(<TagList line tags={[]} count={4} more={PEOPLE} />)
    expect(screen.getByRole('link', { name: '4 people' })).toHaveAttribute('href', '/devices?area=a1')
    unmount()
    const one = render(<TagList line tags={undefined} count={1} more={PEOPLE} />)
    expect(screen.getByRole('link', { name: '1 person' })).toBeInTheDocument()
    one.unmount()
    render(<TagList line tags={[]} count={0} more={PEOPLE} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('—')).toHaveClass('cell-meta')
  })

  it('asks its column for room for three chips and the link, at their natural width', () => {
    rowPx = 300
    render(<TagList line tags={chips(5)} more={MORE} />)
    // 80 · 3 + 4 · 2, then 4 and the 70px link: the sizer's one track is at most that and at least nothing.
    expect(document.querySelector('.tag-list-sizer').style.gridTemplateColumns).toBe('minmax(0, 322px)')
  })
})

describe('chipsThatFit', () => {
  const fit = (widths, total, px) => chipsThatFit({ widths, link: 70, total, px, least: 40 })
  // least: the first chip cut to its icon, dot, flags and four letters.
  it('fits whole chips with room for the link while any is left out', () => {
    expect(fit([80, 80, 80], 3, 248)).toBe(3)
    expect(fit([80, 80, 80], 5, 248)).toBe(2)
  })
  it('cuts one chip to no less than the least, and else leaves the link alone', () => {
    expect(fit([80, 80, 80], 5, 114)).toBe(1)
    expect(fit([80, 80, 80], 5, 113)).toBe(0)
    // A lone record with no link: cut while the least fits, else its count alone.
    expect(fit([200], 1, 100)).toBe(1)
    expect(fit([200], 1, 30)).toBe(0)
  })
})
