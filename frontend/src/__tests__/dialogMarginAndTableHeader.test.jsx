/**
 * Every dialog keeps a margin from the window's edge, and a table in a dialog's body keeps its
 * header row in view while its rows scroll. jsdom computes no layout, so what is asserted is what
 * the layout is built from: the `.modal` width and the gutter it leaves, the sticky header rule, and
 * that the rule reaches the tables the dialogs draw, with nothing between them and the body that
 * scrolls on its own. The pixels are measured in a real browser.
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AssetConfigModal } from '../components/modals/AssetConfigModal'
import { DeliveryLogModal } from '../components/modals/DeliveryLogModal'
import { api } from '../api'

vi.mock('../api', () => ({ api: { get: vi.fn() } }))

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\r\n/g, '\n')
const CSS = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, '')

/** Every rule as [selectors, body], innermost first where a block is nested in an at-rule. */
const RULES = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => [
  selectors.split(',').map(s => s.trim()), body
])
/** The body of the one rule whose selector list is exactly `selector`. */
const ruleFor = (selector) => {
  const found = RULES.filter(([selectors]) => selectors.join(', ') === selector)
  expect(found, `App.css has one "${selector}" rule`).toHaveLength(1)
  return found[0][1]
}
/** A declaration's value, by its property's whole name, so `width` is not `max-width`. */
const declared = (body, property) => body.split(';').map(d => d.trim())
  .find(d => d.startsWith(`${property}:`))?.slice(property.length + 1).trim()

/** The selector of the rule that stops a table's wrap scrolling in a dialog's body. */
const FREED_WRAP = RULES.find(([selectors]) => selectors.some(s => s.startsWith('.modal-body .table-wrap')))?.[0].join(', ')

describe("a dialog's margin from the window", () => {
  it("leaves the page's gutter on each side of .modal at every width", () => {
    expect(declared(ruleFor('.modal'), 'width')).toBe('calc(100% - 2 * var(--gutter))')
    const root = CSS.match(/\n:root, \[data-theme="dark"\] \{([^}]*)\}/)[1]
    expect(declared(root, '--gutter')).toMatch(/^\d+px$/)
  })

  it('lets no width step but full set a width of its own, so the margin holds at every step', () => {
    for (const step of ['sm', 'md', 'lg', 'xl', 'wide']) {
      const body = ruleFor(`.modal-${step}`)
      expect(declared(body, 'width'), `.modal-${step}`).toBeUndefined()
      expect(declared(body, 'max-width'), `.modal-${step}`).toMatch(/^\d+px$/)
    }
  })
})

describe("a table's header in a dialog's body", () => {
  it('is sticky at the top of the body, over the rows and opaque', () => {
    const row = ruleFor('.modal-body thead tr')
    expect(declared(row, 'position')).toBe('sticky')
    expect(declared(row, 'top')).toBe('0')
    expect(declared(row, 'z-index')).toBe('2')
    // The base header colour (`thead th`) is opaque, so rows do not show through.
    expect(declared(ruleFor('thead tr, thead th'), 'background')).toBe('var(--bg-base)')
  })

  it("frees a table's wrap from scrolling, unless it scrolls inside itself", () => {
    expect(FREED_WRAP).toBe('.modal-body .table-wrap:not(.table-scroll, .modal-fill)')
    expect(declared(ruleFor(FREED_WRAP), 'overflow')).toBe('visible')
  })
})

/**
 * Between the table and the dialog's body: the elements the header's pin passes through. Each is the
 * table's wrap, which the rule above frees, or an element App.css gives no class that scrolls.
 */
const scrollingClasses = new Set(RULES
  .filter(([, body]) => /(?:^|[;\s])overflow(?:-[xy])?:\s*(?:auto|scroll|hidden)/.test(body))
  .flatMap(([selectors]) => selectors)
  .map(s => s.match(/^\.([\w-]+)$/)?.[1])
  .filter(Boolean))

function expectPinsToTheBody(table) {
  const body = table.closest('.modal-body')
  expect(body).toBeTruthy()
  expect(table.querySelector('thead tr').matches('.modal-body thead tr')).toBe(true)
  for (let el = table.parentElement; el !== body; el = el.parentElement) {
    if (el.classList.contains('table-wrap')) {
      expect(el.matches(FREED_WRAP), 'the wrap the rule frees').toBe(true)
      continue
    }
    const scrolls = [...el.classList].filter(c => scrollingClasses.has(c))
    expect(scrolls, `${el.className} between the table and the body`).toEqual([])
  }
}

const deliveries = Array.from({ length: 40 }, (_, i) => ({
  id: `d-${i}`,
  created_at: `2026-12-0${(i % 3) + 1}T0${i % 10}:00:00Z`,
  event: i % 2 ? 'firing' : 'resolved',
  channel: 'webhook',
  state: 'sent',
  attempts: 1,
  last_error: null,
  platform_alerts: { alert_name: `Spindle temperature ${i}`, sparkplug_id: null },
}))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('the dialogs that hold a table', () => {
  it("pins the Delivery Log's header to the body, and its sort buttons still sort", async () => {
    render(<DeliveryLogModal rows={deliveries} error={null} onRead={vi.fn()} onClose={vi.fn()} />)
    const table = screen.getByRole('table')
    expectPinsToTheBody(table)

    const header = within(table).getByRole('columnheader', { name: /Outcome/ })
    expect(header).not.toHaveAttribute('aria-sort')
    fireEvent.click(within(header).getByRole('button'))
    await waitFor(() => expect(header).toHaveAttribute('aria-sort'))
  })

  it("pins Device Configuration Parameters' header to the body", async () => {
    api.get.mockResolvedValue([{
      metric_name: 'Axes/X/DISPLACEMENT', val_double: 1, val_string: null, val_bool: null,
      datatype: 10, updated_at: '2026-08-10T10:00:00Z',
    }])
    render(
      <AssetConfigModal
        asset={{ asset_id: 'dev-1', asset_name: 'Simulated_CNC_01', status: 'ONLINE', last_birth_metrics: ['Axes/X/DISPLACEMENT'] }}
        schemas={[]}
        onClose={vi.fn()}
      />
    )
    const table = await screen.findByRole('table')
    expectPinsToTheBody(table)
  })
})
