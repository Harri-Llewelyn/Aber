/**
 * A `.btn` that cannot be pressed looks it. The `disabled` attribute alone takes the greyed look
 * `.btn-disabled` gives (App.css), except on a pending button, which keeps `btn-loading` and stays
 * legible. The help panel's Back is one: disabled on the first view, with its reason as its tooltip.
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

  it('leaves an enabled one as it was', () => {
    render(<button type="button" className="btn btn-ghost">Home</button>)
    expect(look(screen.getByRole('button'))).toEqual({ opacity: '1', cursor: 'pointer', filter: 'none' })
  })
})

describe("the help panel's Back", () => {
  const back = () => screen.getByRole('button', { name: /Back/ })

  it('is greyed on the first view, and its tooltip says why', () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    expect(back()).toBeDisabled()
    expect(look(back())).toEqual(GREYED)
    expect(back()).toHaveAccessibleDescription('Nothing to go back to yet')
    // Home beside it can always be pressed.
    expect(look(screen.getByRole('button', { name: 'Home' })).opacity).toBe('1')
  })

  it('looks pressable, with no tooltip, once there is a view to go back to', () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(back()).toBeEnabled()
    expect(look(back()).opacity).toBe('1')
    expect(back()).not.toHaveAccessibleDescription()

    fireEvent.click(back())
    expect(back()).toBeDisabled()
    expect(back()).toHaveAccessibleDescription('Nothing to go back to yet')
  })
})
