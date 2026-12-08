/**
 * The top bar's alert counter (common/AlertPill.jsx) has the shape of the bar's other controls
 * (`.topbar-icon-button`: the bell, Keyboard shortcuts and Help): their corners and height, and at rest
 * their width, so the row reads as one shape. Read from App.css, since jsdom lays nothing out.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { declaration } from '../test/themeColours'

const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'App.css'), 'utf8')
const counter = (prop) => declaration(css, '.alert-pill', prop)
const control = (prop) => declaration(css, '.topbar-icon-button', prop)

describe("the alert counter takes the top bar's shape", () => {
  it('has the corners of the controls beside it, not a pill', () => {
    expect(control('border-radius')).toBe('var(--radius-sm)')
    expect(counter('border-radius')).toBe(control('border-radius'))
  })

  it('is as high as they are, and at rest as wide', () => {
    expect(counter('height')).toBe(control('height'))
    expect(counter('min-width')).toBe(control('width'))
  })

  it('leaves room for its glyph inside that width at rest', () => {
    // A 15px glyph, the padding each side and a 1px border each side fit the 28px.
    const pad = Number.parseFloat(counter('padding').split(/\s+/)[1])
    expect(15 + 2 * pad + 2).toBeLessThanOrEqual(Number.parseFloat(control('width')))
  })
})
