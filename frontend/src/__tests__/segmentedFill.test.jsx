import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { SegmentedControl } from '../components/common/SegmentedControl'
import { NotificationHistory } from '../components/common/NotificationHistory'

const SRC = path.resolve(__dirname, '..')
const APP_CSS = fs.readFileSync(path.join(SRC, 'App.css'), 'utf8').replace(/\r\n/g, '\n')
/** The body of the rule whose selector starts a line and is exactly `selector`. */
const rule = (selector) => {
  const at = APP_CSS.indexOf(`\n${selector} {`)
  if (at < 0) return undefined
  const open = at + selector.length + 3
  return APP_CSS.slice(open, APP_CSS.indexOf('}', open))
}
/** The `<SegmentedControl …/>` elements a source file draws, each as its text. */
const controlsIn = (file) => {
  const text = fs.readFileSync(path.join(SRC, file), 'utf8')
  const out = []
  for (let at = text.indexOf('<SegmentedControl'); at >= 0; at = text.indexOf('<SegmentedControl', at + 1)) {
    out.push(text.slice(at, text.indexOf('/>', at)))
  }
  return out
}
const setsFill = (element) => /\sfill(\s|$)/.test(element)

/**
 * The segmented switch in its two placements. With `fill` (the account menu and the notification
 * list) it runs edge to edge: no outline round it, no padding round its section, its segments
 * sharing the row equally and as tall as a menu item. Inline in a row it keeps its outline. In both
 * the chosen segment has no border of its own: a fill and a 2px accent bar along its bottom edge
 * mark it. jsdom does no layout, so the look is asserted against App.css.
 */

const OPTIONS = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' }
]

describe('the fill prop', () => {
  it('adds segmented-fill, in a radio group and in a menu', () => {
    const { unmount } = render(<SegmentedControl fill label="Theme" value="dark" onChange={() => {}} options={OPTIONS} />)
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toHaveClass('segmented', 'segmented-fill')
    unmount()
    render(<div role="menu"><SegmentedControl menu fill label="Theme" value="dark" onChange={() => {}} options={OPTIONS} /></div>)
    expect(screen.getByRole('group', { name: 'Theme' })).toHaveClass('segmented', 'segmented-fill')
  })

  it('is off unless asked for', () => {
    render(<SegmentedControl label="Theme" value="dark" onChange={() => {}} options={OPTIONS} />)
    expect(screen.getByRole('radiogroup', { name: 'Theme' }).className).toBe('segmented')
  })

  it('is set by the notification list on its filter', () => {
    render(<NotificationHistory entries={[{ id: 1, msg: 'Saved', type: 'success', group: 'info', at: Date.now(), read: true, count: 1 }]} />)
    fireEvent.click(screen.getByRole('button', { name: /^notifications/i }))
    const filter = within(screen.getByRole('dialog', { name: 'Notifications' })).getByRole('radiogroup', { name: 'Show' })
    expect(filter).toHaveClass('segmented-fill')
    expect(filter.parentElement).toHaveClass('notif-filter')
  })

  it('is set by both of the account menu\'s switches, and by no control inline in a row', () => {
    const menu = controlsIn('App.jsx')
    expect(menu).toHaveLength(2)
    for (const element of menu) expect(setsFill(element), element).toBe(true)
    for (const file of [
      'components/common/TimeWindowControl.jsx',
      'components/common/HistoryGroupHead.jsx',
      'components/tabs/HistoryArea.jsx',
      'components/tabs/AuditTrailTab.jsx',
      'components/modals/ServiceTokenModal.jsx'
    ]) {
      const inline = controlsIn(file)
      expect(inline.length, file).toBeGreaterThan(0)
      for (const element of inline) expect(setsFill(element), `${file}: ${element}`).toBe(false)
    }
  })
})

describe('the stylesheet', () => {
  it('keeps the outline round an inline switch', () => {
    expect(rule('.segmented')).toMatch(/border:\s*1px solid var\(--border\)/)
  })

  it('draws no border on a segment, chosen or not, and marks the chosen one with a fill and a 2px accent bar', () => {
    expect(rule('.segmented-option')).toMatch(/border:\s*none/)
    const chosen = rule('.segmented-option-checked')
    expect(chosen).not.toMatch(/border|box-shadow/)
    expect(chosen).toMatch(/background:\s*var\(--bg-base\)/)
    // The bar is a border, which forced-colours mode keeps, along the segment's bottom edge.
    const bar = rule('.segmented-option-checked::after')
    expect(bar).toMatch(/border-bottom:\s*2px solid var\(--accent\)/)
    expect(bar).toMatch(/inset:\s*0/)
    expect(bar).toMatch(/border-radius:\s*inherit/)
    expect(rule('.segmented-option')).toMatch(/position:\s*relative/)
    // Its icon keeps its option's tone.
    expect(rule('.segmented-option-checked .segmented-icon')).toMatch(/color:\s*var\(--signal-tone\)/)
  })

  it('takes the outline and the inset away from a filling switch, and squares its segments', () => {
    const fill = rule('.segmented-fill')
    expect(fill).toMatch(/border:\s*none/)
    expect(fill).toMatch(/padding:\s*0/)
    expect(fill).toMatch(/gap:\s*0/)
    const segment = rule('.segmented-fill .segmented-option')
    expect(segment).toMatch(/border-radius:\s*0/)
    expect(segment).toMatch(/min-width:\s*0/)
    expect(segment).toMatch(/height:\s*auto/)
  })

  it('makes a filling segment as tall as a menu item: the same vertical padding on the same type', () => {
    const vertical = (body) => body.match(/padding:\s*(\d+px)/)[1]
    const fontSize = (body) => body.match(/font-size:\s*(\d+px)/)[1]
    expect(vertical(rule('.segmented-fill .segmented-option'))).toBe(vertical(rule('.user-popover-action')))
    expect(fontSize(rule('.segmented-option'))).toBe(fontSize(rule('.user-popover-action')))
  })

  it('draws a filling segment\'s focus ring inside it, where the pop-up does not clip it', () => {
    expect(rule('.segmented-fill .segmented-option:focus-visible')).toMatch(/outline-offset:\s*-2px/)
    expect(rule('.user-popover-action:focus-visible')).toMatch(/outline-offset:\s*-2px/)
  })

  it('rules each pop-up section off, so the switch sits between rules', () => {
    expect(rule('.user-popover-head')).toMatch(/border-bottom:\s*1px solid var\(--border\)/)
    expect(rule('.user-popover-theme')).toMatch(/border-bottom:\s*1px solid var\(--border\)/)
    expect(rule('.user-popover-sidebar')).toMatch(/border-bottom:\s*1px solid var\(--border\)/)
    expect(rule('.notif-filter')).toMatch(/border-top:\s*1px solid var\(--border\)/)
    expect(rule('.notif-panel-top')).toMatch(/border-bottom:\s*1px solid var\(--border\)/)
  })

  it('raises the chosen segment on a History group head, whose ground is the sunken fill\'s colour', () => {
    expect(rule('.history-group-head')).toMatch(/background:\s*var\(--bg-base\)/)
    expect(rule('.history-group-head .segmented-option-checked')).toMatch(/background:\s*var\(--bg-card\)/)
  })
})
