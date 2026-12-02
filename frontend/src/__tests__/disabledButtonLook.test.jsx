/**
 * A `.btn` that cannot be pressed looks it. The `disabled` attribute alone takes the greyed look
 * `.btn-disabled` gives (App.css), except on a pending button, which keeps `btn-loading` and stays
 * legible. The help panel's Back on the first view takes the look too, `aria-disabled` so that it
 * keeps its Tab stop and its tooltip can say why.
 * frontend/README.md, "A held act is greyed".
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { HelpPanel } from '../components/common/HelpPanel'
import { loadHelp } from '../help'

// Help's trees arrive once the app is drawn (src/help/index.js); these cases start with them in.
await loadHelp()

// jsdom computes a style from the sheets in the document, so the real stylesheet is put in it.
let sheet
beforeAll(() => {
  sheet = document.createElement('style')
  sheet.textContent = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
  document.head.appendChild(sheet)
})
afterAll(() => sheet.remove())

const look = (el) => {
  const s = getComputedStyle(el)
  return { opacity: s.opacity, cursor: s.cursor, filter: s.filter }
}
const GREYED = { opacity: '0.45', cursor: 'not-allowed', filter: 'grayscale(0.9)' }

describe('a disabled .btn', () => {
  it('takes the greyed look whatever its variant', () => {
    render(
      <>
        <button type="button" className="btn btn-ghost btn-sm" disabled>Ghost</button>
        <button type="button" className="btn btn-primary" disabled>Primary</button>
        <button type="button" className="btn btn-danger btn-sm" disabled>Danger</button>
        <button type="button" className="btn btn-primary btn-disabled">Refused</button>
      </>
    )
    for (const name of ['Ghost', 'Primary', 'Danger', 'Refused']) {
      expect(look(screen.getByRole('button', { name })), name).toEqual(GREYED)
    }
  })

  // The sign-in forms set `cursor: pointer` inline; the greyed look still wins.
  it('takes it over an inline cursor', () => {
    render(<button type="submit" className="btn btn-primary" disabled style={{ cursor: 'pointer' }}>Sign In</button>)
    expect(look(screen.getByRole('button'))).toEqual(GREYED)
  })

  it('keeps a pending one legible, though it is disabled too', () => {
    render(<button type="button" className="btn btn-primary btn-loading" disabled>Saving…</button>)
    const { opacity, cursor } = look(screen.getByRole('button'))
    expect(opacity).toBe('0.9')
    expect(cursor).toBe('wait')
  })

  // jsdom has no pointer, so the hover rules are read from the stylesheet: each variant whose hover
  // changes a colour is given its resting colour back while it is greyed.
  it('changes nothing when pointed at: each variant keeps its resting colours', () => {
    const css = sheet.textContent
    const rule = (selector) => {
      // The rule whose selector is the whole line, not one ending in it.
      const at = css.indexOf(`\n${selector} {`)
      expect(at, selector).toBeGreaterThanOrEqual(0)
      return css.slice(at, css.indexOf('}', at))
    }
    // A declaration's value, by its property's whole name, so `color` is not `border-color`.
    const value = (body, prop) => body.slice(body.indexOf('{') + 1).split(';')
      .map(d => d.trim()).find(d => d.startsWith(`${prop}:`))?.slice(prop.length + 1).trim()
    const greyed = (variant) => rule(`${variant}:is(.btn-disabled, :disabled:not(.btn-loading)):hover`)
    for (const [variant, props] of [['.btn-ghost', ['color', 'border-color']], ['.btn-icon', ['color', 'background']], ['.btn-danger.btn-danger-reveal', ['color', 'background']]]) {
      const rest = rule(variant)
      for (const prop of props) {
        const resting = value(rest, prop) ?? value(rest, 'border')?.split(' ').slice(2).join(' ')
        expect(value(greyed(variant), prop), `${variant} ${prop}`).toBe(resting)
      }
    }
    expect(value(greyed('.btn-danger'), 'background')).toBe(value(rule('.btn-danger'), 'background'))
  })

  it('leaves an enabled one as it was', () => {
    render(<button type="button" className="btn btn-ghost">Home</button>)
    expect(look(screen.getByRole('button'))).toEqual({ opacity: '1', cursor: 'pointer', filter: 'none' })
  })
})

describe("the help panel's Back", () => {
  const back = () => screen.getByRole('button', { name: /Back/ })

  it('is greyed on the first view, and its tooltip says why', () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    expect(back()).toHaveAttribute('aria-disabled', 'true')
    // Not `disabled`: React drops the pointer's arrival on a disabled button, and it takes no focus,
    // so its tooltip would never show.
    expect(back()).not.toHaveAttribute('disabled')
    expect(look(back())).toEqual(GREYED)
    expect(back()).toHaveAccessibleDescription('Nothing to go back to yet')
    // Home beside it can always be pressed.
    expect(look(screen.getByRole('button', { name: 'Home' })).opacity).toBe('1')
  })

  it('shows its tooltip to the keyboard and the pointer, and a press does nothing', async () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    fireEvent.focus(back())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Nothing to go back to yet')
    fireEvent.blur(back())
    fireEvent.mouseEnter(back())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Nothing to go back to yet')

    fireEvent.click(back())
    expect(screen.getByText('Devices', { selector: '.context-panel-title *' })).toBeInTheDocument()
    expect(back()).toHaveAttribute('aria-disabled', 'true')
  })

  it('looks pressable, with no tooltip, once there is a view to go back to', () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(back()).not.toHaveAttribute('aria-disabled')
    expect(look(back()).opacity).toBe('1')
    expect(back()).not.toHaveAccessibleDescription()

    fireEvent.click(back())
    expect(back()).toHaveAttribute('aria-disabled', 'true')
    expect(back()).toHaveAccessibleDescription('Nothing to go back to yet')
  })
})
