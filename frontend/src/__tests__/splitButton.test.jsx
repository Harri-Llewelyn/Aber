/**
 * common/SplitButton.jsx: actions on one thing as one control, as Refresh and its interval are. The
 * filled half does the main action; the chevron opens a menu of the rest, which the keyboard moves
 * through and leaves as the WAI-ARIA menu button pattern says. An action that cannot go ahead stays
 * listed with its reason. Amber turns both halves.
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SplitButton } from '../components/common/SplitButton'
import { RefreshButton } from '../components/common/RefreshButton'

const draw = (props = {}) => {
  const main = vi.fn()
  const test = vi.fn()
  const other = vi.fn()
  render(
    <SplitButton
      label="Webhook"
      menuLabel="More webhook actions"
      onClick={main}
      tip="Posts to an address on hooks.example.net"
      items={[
        { key: 'test', label: 'Send a Test', tip: 'Post an aber.test message', onSelect: test },
        { key: 'other', label: 'Something Else', onSelect: other },
      ]}
      {...props}
    >
      Change Webhook
    </SplitButton>,
  )
  return { main, test, other, group: screen.getByRole('group', { name: 'Webhook' }) }
}

const chevron = () => screen.getByRole('button', { name: 'More webhook actions' })
const menu = () => screen.queryByRole('menu', { name: 'More webhook actions' })
const items = () => within(menu()).getAllByRole('menuitem')
const press = (key, target = document.activeElement) => fireEvent.keyDown(target, { key })

describe('the split button', () => {
  it('is one group: the main action, then the chevron that opens its menu', () => {
    const { group } = draw()
    const parts = [...group.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || b.textContent.trim())
    expect(parts).toEqual(['Change Webhook', 'More webhook actions'])
    expect(chevron()).toHaveAttribute('aria-haspopup', 'menu')
    expect(chevron()).toHaveAttribute('aria-expanded', 'false')
    expect(menu()).toBeNull()
  })

  it('does the main action on the filled half, and opens nothing', () => {
    const { main, test } = draw()
    fireEvent.click(screen.getByRole('button', { name: 'Change Webhook' }))
    expect(main).toHaveBeenCalledTimes(1)
    expect(test).not.toHaveBeenCalled()
    expect(menu()).toBeNull()
  })

  it('opens its menu on the chevron, with focus on the first item, and closes it on the chevron again', () => {
    draw()
    fireEvent.click(chevron())
    expect(chevron()).toHaveAttribute('aria-expanded', 'true')
    expect(items().map(i => i.textContent)).toEqual(['Send a Test', 'Something Else'])
    expect(document.activeElement).toBe(items()[0])
    fireEvent.click(chevron())
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(chevron())
  })

  it('does a chosen item, closes the menu and returns focus to the chevron', () => {
    const { main, test } = draw()
    fireEvent.click(chevron())
    fireEvent.click(items()[0])
    expect(test).toHaveBeenCalledTimes(1)
    expect(main).not.toHaveBeenCalled()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(chevron())
  })

  it('moves round the items with the arrows, and to the ends with Home and End', () => {
    draw()
    fireEvent.click(chevron())
    press('ArrowDown')
    expect(document.activeElement).toBe(items()[1])
    press('ArrowDown')
    expect(document.activeElement).toBe(items()[0])
    press('ArrowUp')
    expect(document.activeElement).toBe(items()[1])
    press('Home')
    expect(document.activeElement).toBe(items()[0])
    press('End')
    expect(document.activeElement).toBe(items()[1])
  })

  it('opens from the keyboard on the chevron: ↓ at the first item, ↑ at the last', () => {
    draw()
    press('ArrowDown', chevron())
    expect(document.activeElement).toBe(items()[0])
    press('Escape')
    expect(menu()).toBeNull()
    press('ArrowUp', chevron())
    expect(document.activeElement).toBe(items()[1])
  })

  it('closes on Escape, on Tab and on a click outside, returning focus to the chevron', () => {
    draw()
    for (const close of [() => press('Escape'), () => press('Tab'), () => fireEvent.mouseDown(document.body)]) {
      fireEvent.click(chevron())
      expect(menu()).not.toBeNull()
      act(close)
      expect(menu()).toBeNull()
      expect(document.activeElement).toBe(chevron())
    }
  })

  it('keeps an item that cannot go ahead listed, held, with its reason as its tooltip and description', () => {
    const { test } = draw({
      items: [{ key: 'test', label: 'Send a Test', tip: 'Post an aber.test message', disabledReason: 'Set the webhook’s address first', onSelect: vi.fn() }],
    })
    fireEvent.click(chevron())
    const [item] = items()
    expect(item).toHaveTextContent('Send a Test')
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveAccessibleDescription('Set the webhook’s address first')
    fireEvent.focus(item)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Set the webhook’s address first')
    fireEvent.click(item)
    expect(test).not.toHaveBeenCalled()
    expect(menu()).not.toBeNull()
  })

  it('names a pending item by what it is doing, and holds it', () => {
    const onSelect = vi.fn()
    draw({ items: [{ key: 'test', label: 'Send a Test', onSelect, pending: true, pendingLabel: 'Sending…' }] })
    fireEvent.click(chevron())
    const [item] = items()
    expect(item).toHaveTextContent('Sending…')
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(item)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('turns both halves amber, and says why as the main half\'s tooltip and description', () => {
    const { group } = draw({ tip: null, tone: 'warning', description: 'Nothing is sent: the webhook has no address.' })
    expect(group).toHaveClass('split-button', 'split-button-warning')
    expect(screen.getByRole('button', { name: 'Change Webhook' })).toHaveAccessibleDescription('Nothing is sent: the webhook has no address.')
    expect(chevron().closest('.split-button-warning')).toBe(group)
  })

  it('is filled at rest, as a toolbar\'s actions are', () => {
    const { group } = draw()
    expect(group).toHaveClass('split-button')
    expect(group).not.toHaveClass('split-button-warning')
    expect(screen.getByRole('button', { name: 'Change Webhook' })).toHaveAccessibleDescription('Posts to an address on hooks.example.net')
  })
})

describe('one shape with Refresh', () => {
  const CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = (selector) => [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, s]) => s.trim() === selector)?.[2] ?? ''

  it('draws RefreshButton in the same classes, so the two cannot drift apart', () => {
    render(<RefreshButton onRefresh={() => {}} every={0} onEveryChange={() => {}} choices={[{ value: 0, label: 'Off' }]} />)
    const group = screen.getByRole('group', { name: 'Refresh' })
    expect(group).toHaveClass('split-button')
    expect(within(group).getByRole('button', { name: 'Refresh' })).toHaveClass('split-button-main')
    expect(group.querySelector('.refresh-split-every')).toHaveClass('split-button-side')
  })

  it('fills the shape with the accent, or the amber that marks what needs finishing, in its own ink', () => {
    expect(rule('.split-button')).toMatch(/background: var\(--accent-strong\)/)
    expect(rule('.split-button')).toMatch(/--split-ink: var\(--accent-contrast\)/)
    expect(rule('.split-button-warning')).toMatch(/background: var\(--warning-strong\)/)
    expect(rule('.split-button-warning')).toMatch(/--split-ink: var\(--warning-contrast\)/)
  })

  it('opens its menu at the width the stylesheet gives it', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../components/common/SplitButton.jsx'), 'utf8')
    const width = src.match(/const MENU_WIDTH = (\d+)/)?.[1]
    expect(rule('.filters-popover.split-menu')).toMatch(new RegExp(`width: ${width}px`))
  })
})
