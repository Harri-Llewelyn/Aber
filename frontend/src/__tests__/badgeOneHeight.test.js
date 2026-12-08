import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { declaration } from '../test/themeColours'

/**
 * Every badge is one height, bordered or not, so a table's rows are one height whichever badges they
 * hold. The base rule gives every badge a 1px border, transparent unless its variant draws one, inside
 * the same 3px a tinted badge had as padding. jsdom lays nothing out, so the rules are read here.
 */

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '..', 'App.css'), 'utf8')

/** Each top-level rule whose selector names a badge variant (`.badge-neutral`), with its body. */
const variants = () => [...APP_CSS.matchAll(/\n(\.badge-[a-z-]+(?:,\s*\.badge-[a-z-]+)*)\s*\{([^}]*)\}/g)]
  .map(m => ({ selector: m[1], body: m[2] }))

describe('a badge\'s height', () => {
  it('takes a transparent 1px border inside the 3px a tinted badge had', () => {
    expect(declaration(APP_CSS, '.badge', 'border')).toBe('1px solid transparent')
    expect(declaration(APP_CSS, '.badge', 'padding')).toBe('2px 9px')
  })

  it('draws a variant\'s border at that 1px, so no variant is taller', () => {
    const bordered = variants().filter(v => /\bborder:/.test(v.body))
    expect(bordered.map(v => v.selector)).toEqual(expect.arrayContaining(['.badge-neutral', '.badge-pending', '.badge-provisioned']))
    for (const { selector, body } of bordered) {
      expect(body.match(/\bborder:\s*([^;]+);/)[1], selector).toMatch(/^1px (solid|dashed) /)
    }
  })

  it('keeps a page\'s closer badge inside the same outer size', () => {
    expect(APP_CSS).toContain('.table-entities td > .badge-line > .badge { padding: 2px 5px;')
    expect(APP_CSS).toContain('.table-system td .badge { padding: 2px 5px;')
  })
})
