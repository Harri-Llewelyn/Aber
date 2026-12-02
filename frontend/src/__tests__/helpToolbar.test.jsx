/**
 * The help panel's Back and Home: two equal buttons in one row under the search box, laid out as a
 * drawer's pair of actions is (`.context-buttons`, each a `.context-action`). Home is the panel's
 * start page, by that name on the button and as the view's title.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { HelpPanel } from '../components/common/HelpPanel'
import { loadHelp } from '../help'

await loadHelp()

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
const title = () => document.querySelector('.context-panel-title').textContent

describe("the help panel's Back and Home", () => {
  it('are the two buttons of one Actions grid under the search box, Back first', () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    const nav = document.querySelector('.help-toolbar > .help-toolbar-nav')
    expect(nav.previousElementSibling.querySelector('input[aria-label="Search help"]')).not.toBeNull()
    expect(nav).toHaveClass('context-buttons')
    const buttons = within(nav).getAllByRole('button')
    expect(buttons.map((b) => b.textContent.trim())).toEqual(['Back', 'Home'])
    for (const b of buttons) expect(b).toHaveClass('btn', 'btn-ghost', 'btn-sm', 'context-action')
  })

  it('share the row equally at every width, whatever the grid does elsewhere', () => {
    const rule = APP_CSS.match(/\n\.help-toolbar-nav\.context-buttons \{([^}]*)\}/)
    expect(rule?.[1]).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    // The pair draws no size of its own: a drawer's action buttons are the size of these.
    expect(APP_CSS).not.toMatch(/\.help-toolbar-nav \.btn/)
  })

  it('names the start page Home, and Home returns to it from anywhere', () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    expect(screen.queryByRole('button', { name: /Contents/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(title()).toBe('Home')
    expect(screen.getByRole('navigation', { name: 'Help home' })).toBeInTheDocument()

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Help home' })).getByRole('link', { name: 'Glossary' }))
    expect(title()).toBe('Glossary')
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(title()).toBe('Home')
    // Back steps through the pages visited: the glossary, Home, then the page's help.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(title()).toBe('Glossary')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(title()).toBe('Home')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(title()).toBe('Devices')
    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('adds no step when Home is pressed on Home', () => {
    render(<HelpPanel open tabId="devices" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(title()).toBe('Devices')
  })
})
