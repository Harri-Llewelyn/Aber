/**
 * A drawer's table opens expanded: the Audit Trail's change table and the Approvals drawer's each end
 * their heading's row with the plans' Expand button, hover text "Expand table", named for the table.
 * It opens the same table in a `window` dialog, titled by the heading with the record after it, a
 * viewer that Close, Escape or the backdrop shuts, handing focus back to the button. The Approvals
 * table takes the Audit Trail table's grid and wraps a long value. jsdom lays nothing out, so the
 * widths are asserted as App.css declares them; a browser measures them.
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExpandButton } from '../components/common/ExpandButton'
import { TOOLTIP_DELAY_MS } from '../components/common/Tooltip'
import { AuditTrailTab } from '../components/tabs/AuditTrailTab'
import { ApprovalsTab } from '../components/tabs/ApprovalsTab'
import { api } from '../api'
import { tabLink } from '../test/tabBar'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      listUserAccounts: vi.fn(), get: vi.fn(), post: vi.fn(), put: vi.fn(),
      getAuditTrailRow: vi.fn(), displayNamesFor: vi.fn(),
    },
  }
})

const CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
/** A declaration of the one rule whose selector list is exactly `selector`. */
const declared = (selector, property) => {
  const found = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) => selectors.trim() === selector)
  expect(found, `App.css has one "${selector}" rule`).toHaveLength(1)
  return found[0][2].split(';').map(d => d.trim()).find(d => d.startsWith(`${property}:`))?.slice(property.length + 1).trim()
}

const dialog = () => document.querySelector('dialog[open]')
const esc = () => fireEvent.keyDown(document, { key: 'Escape' })
/** Focused first, as a real press focuses it: the dialog hands focus back to what had it. */
const press = (button) => { button.focus(); fireEvent.click(button) }
/** A table's header labels, and its rows' cells, as text. */
const headings = (table) => [...table.querySelectorAll('thead th')].map(th => th.textContent)
const cells = (table) => [...table.querySelectorAll('tbody tr')].map(tr => [...tr.children].map(c => c.textContent))

beforeEach(() => {
  vi.clearAllMocks()
  api.listUserAccounts.mockResolvedValue([])
  api.displayNamesFor.mockResolvedValue([])
  api.post.mockResolvedValue({})
  api.put.mockResolvedValue({})
  api.getAuditTrailRow.mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.history.replaceState({}, '', '/')
})

describe('ExpandButton', () => {
  it('says "Expand plan" on a plan, in a corner, as before', () => {
    render(<ExpandButton name="North Shop" onClick={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Expand plan: North Shop' })
    expect(button).toHaveClass('expand-corner')
    expect(button).not.toHaveClass('expand-heading')
  })

  it('takes its words from `tip`, and sits in a heading\'s row when it is not in a corner', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<ExpandButton tip="Expand table" name="Changed properties" corner={false} onClick={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Expand table: Changed properties' })
    expect(button).toHaveClass('btn-icon', 'expand-heading')
    expect(button).not.toHaveClass('expand-corner')
    expect(button).not.toHaveAttribute('title')
    fireEvent.mouseEnter(button)
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 10)
    await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent(/^Expand table$/))
  })

  it('is drawn like the corner button: the same ground and border, which hold under hover', () => {
    for (const property of ['background', 'border']) {
      expect(declared('.btn-icon.expand-heading', property)).toBe(declared('.btn-icon.expand-corner', property))
    }
    expect(declared('.expand-heading-row', 'display')).toBe('flex')
    expect(declared('.expand-heading-row', 'justify-content')).toBe('space-between')
  })
})

// ---------------------------------------------------------------------------------------------------
// The Audit Trail
// ---------------------------------------------------------------------------------------------------

const DEVICES = [{ asset_id: 'dev-1', asset_name: 'Simulated_CNC_01', last_birth_metrics: [] }]
const LONG = 'spBv1.0/Aber/DDATA/Host_Gateway_NodeRED/Simulated_CNC_01/Spindle/BEARING_TEMPERATURE/with/a/long/tail'
const change = (over = {}) => ({
  event_id: 7, entity_type: 'devices', entity_id: 'dev-1', event_type: 'UPDATE',
  timestamp: '2026-11-04T10:00:00Z', causation_id: 701, transaction_rows: 1,
  description: 'Action UPDATE on devices [dev-1]', changed_by: 'user-1', actor_source: 'user',
  old_data: { name: 'Simulated_CNC_01', description: 'Lathe by the door', topic: 'spBv1.0/Aber/old' },
  new_data: { name: 'Simulated_CNC_01', description: 'Lathe by the north door', topic: LONG },
  ...over,
})

let served
const openTrail = async () => {
  api.get.mockImplementation((p) => Promise.resolve(
    p.startsWith('/api/v1/audit-trail') ? served : p.startsWith('/api/v1/devices') ? DEVICES : []))
  window.history.replaceState({}, '', '/audit-trail?event=7')
  render(<AuditTrailTab userRole="Shopfloor_Manager" />)
  await waitFor(() => expect(document.querySelector('.context-panel-open .trail-diff')).toBeTruthy())
  return document.querySelector('.trail-diff')
}

describe("the Audit Trail drawer's change", () => {
  beforeEach(() => { served = [change()] })

  it('ends the heading\'s row with Expand table, named for the table', async () => {
    const diff = await openTrail()
    const row = diff.querySelector(':scope > .expand-heading-row')
    expect(row.querySelector('.context-panel-section-label')).toHaveTextContent('Changed properties')
    const expand = within(row).getByRole('button', { name: 'Expand table: Changed properties' })
    expect(expand).toHaveClass('expand-heading')
  })

  it('opens the same table in a window dialog titled by the heading, with the record after it', async () => {
    const diff = await openTrail()
    const drawn = diff.querySelector(':scope > .trail-diff-table')
    press(within(diff).getByRole('button', { name: 'Expand table: Changed properties' }))

    const open = dialog()
    expect(open.querySelector('.modal')).toHaveClass('modal-window')
    expect(within(open).getByRole('heading', { name: 'Changed Properties — Simulated_CNC_01' })).toBeInTheDocument()
    const shown = open.querySelector('.modal-body > .trail-diff-table')
    expect(shown.className).toBe(drawn.className)
    expect(headings(shown)).toEqual(['Property', 'Previous', 'New'])
    expect(headings(shown)).toEqual(headings(drawn))
    expect(cells(shown)).toEqual(cells(drawn))
    expect(cells(shown)).toContainEqual(['topic', 'spBv1.0/Aber/old', LONG])
    // A viewer: Close, and nothing else to press.
    expect(within(open).getAllByRole('button').map(b => b.textContent || b.getAttribute('aria-label'))).toEqual(['Close', 'Close'])
  })

  it('hands focus back to the button on Escape, and on Close', async () => {
    const diff = await openTrail()
    const expand = within(diff).getByRole('button', { name: 'Expand table: Changed properties' })
    press(expand)
    expect(document.activeElement.closest('dialog')).toBe(dialog())
    esc()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(expand)

    press(expand)
    fireEvent.click(within(dialog()).getByText('Close', { selector: 'button' }))
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(expand)
  })

  it('closes on a click on the backdrop, since it holds no input', async () => {
    const diff = await openTrail()
    press(within(diff).getByRole('button', { name: 'Expand table: Changed properties' }))
    fireEvent.click(dialog())
    expect(dialog()).toBeNull()
  })

  it('titles a one-sided act by its own heading', async () => {
    served = [change({ event_type: 'INSERT', old_data: null })]
    const diff = await openTrail()
    press(within(diff).getByRole('button', { name: 'Expand table: Initial properties' }))
    expect(within(dialog()).getByRole('heading', { name: 'Initial Properties — Simulated_CNC_01' })).toBeInTheDocument()
    expect(headings(dialog().querySelector('.trail-diff-table'))).toEqual(['Property', 'Created'])
  })

  it('offers no Expand where there is no table', async () => {
    served = [change({ old_data: { name: 'Simulated_CNC_01', updated_at: 'a' }, new_data: { name: 'Simulated_CNC_01', updated_at: 'b' } })]
    const diff = await openTrail()
    expect(diff.querySelector('.trail-diff-none')).not.toBeNull()
    expect(within(diff).queryByRole('button', { name: /Expand table/ })).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------------
// Approvals
// ---------------------------------------------------------------------------------------------------

const MANAGER_ID = 'aaaaaaaa-0000-4000-8000-000000000002'
const URL_VALUE = 'https://files.example.test/manuals/lathe-01/operating-and-maintenance-instructions-rev-7.pdf'
const proposal = (over = {}) => ({
  id: 'p-device', entity_type: 'devices', entity_id: 'dev-1',
  patch: { name: 'Cell 4 Lathe', description: URL_VALUE }, rationale: null, status: 'open',
  proposed_by: 'aaaaaaaa-0000-4000-8000-000000000001', proposed_by_email: 'ops.person@aber.test',
  proposed_at: '2026-12-01T09:00:00Z', decided_by: null, decided_at: null, decision_reason: null,
  applied_trail_id: null, target_label: 'Lathe_01', target_missing: false,
  current: { name: 'Lathe_01', description: null },
  ...over,
})

const openProposal = async (p, { decided = false } = {}) => {
  api.get.mockImplementation((u) => Promise.resolve(u === '/api/v1/proposals' ? [p] : []))
  render(<ApprovalsTab showToast={vi.fn()} hasPermission={() => true} userRole="Shopfloor_Manager" currentUserId={MANAGER_ID} />)
  if (decided) fireEvent.click(tabLink('Decided'))
  fireEvent.click((await screen.findAllByTestId('proposal-row'))[0])
  return document.querySelector('.context-panel-open')
}

describe("the Approvals drawer's change table", () => {
  it('ends the heading\'s row with Expand table, and opens the same table at the window step', async () => {
    const panel = await openProposal(proposal())
    const row = panel.querySelector('.expand-heading-row')
    expect(row.querySelector('.context-panel-section-label')).toHaveTextContent('What would change')
    const expand = within(row).getByRole('button', { name: 'Expand table: What would change' })
    expect(expand).toHaveClass('expand-heading')
    const drawn = row.parentElement.querySelector(':scope > table')

    press(expand)
    const open = dialog()
    expect(open.querySelector('.modal')).toHaveClass('modal-window')
    expect(within(open).getByRole('heading', { name: 'What Would Change — Lathe_01' })).toBeInTheDocument()
    const shown = open.querySelector('.modal-body > table')
    expect(shown.className).toBe(drawn.className)
    expect(headings(shown)).toEqual(['Field', 'Now', 'Proposed'])
    expect(cells(shown)).toEqual(cells(drawn))
    expect(cells(shown)).toContainEqual(['Description', '—', URL_VALUE])

    esc()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(expand)
    press(expand)
    fireEvent.click(within(dialog()).getByText('Close', { selector: 'button' }))
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(expand)
  })

  it('opens What changed with its Before and After', async () => {
    api.getAuditTrailRow.mockResolvedValue({ replaced: { name: 'Lathe_01', description: null } })
    const panel = await openProposal(proposal({
      status: 'applied', decided_by: MANAGER_ID, decided_at: '2026-12-02T09:00:00Z', applied_trail_id: 4321,
    }), { decided: true })
    const expand = await within(panel).findByRole('button', { name: 'Expand table: What changed' })
    press(expand)
    expect(within(dialog()).getByRole('heading', { name: 'What Changed — Lathe_01' })).toBeInTheDocument()
    expect(headings(dialog().querySelector('.modal-body > table'))).toEqual(['Field', 'Before', 'After'])
  })

  it('opens What was proposed, the one value beside each field', async () => {
    const panel = await openProposal(proposal({
      status: 'rejected', decided_by: MANAGER_ID, decided_at: '2026-12-02T09:00:00Z', decision_reason: 'not yet',
    }), { decided: true })
    press(within(panel).getByRole('button', { name: 'Expand table: What was proposed' }))
    const shown = dialog().querySelector('.modal-body > table')
    expect(headings(shown)).toEqual(['Field', 'Proposed'])
    expect(shown).toHaveClass('proposal-diff-table', 'proposal-diff-onesided')
  })

  it('offers no Expand while the old values are read, and the table is not yet drawn', async () => {
    api.getAuditTrailRow.mockReturnValue(new Promise(() => {}))
    const reading = await openProposal(proposal({
      status: 'applied', decided_by: MANAGER_ID, decided_at: '2026-12-02T09:00:00Z', applied_trail_id: 4321,
    }), { decided: true })
    expect(within(reading).getByText('Reading the audit record…')).toBeInTheDocument()
    expect(within(reading).queryByRole('button', { name: /Expand table/ })).toBeNull()
  })

  it('offers no Expand on a proposal that changes nothing', async () => {
    const nothing = await openProposal(proposal({ patch: {} }))
    expect(within(nothing).getByText('This proposal changes nothing.')).toBeInTheDocument()
    expect(within(nothing).queryByRole('button', { name: /Expand table/ })).toBeNull()
  })

  it("takes the Audit Trail table's grid and wraps a long value", async () => {
    const panel = await openProposal(proposal())
    const table = panel.querySelector('.expand-heading-row').parentElement.querySelector(':scope > table')
    expect(table).toHaveClass('modal-table', 'proposal-diff-table')
    expect(table).not.toHaveClass('proposal-diff-onesided')

    // Fixed layout, from .modal-table, so the columns are the rules' and not the longest value's.
    expect(declared('.modal-table', 'table-layout')).toBe('fixed')
    // Equal thirds, as Changed properties has them, and the field 130px beside one value.
    expect(declared('.proposal-diff-table :is(th, td):nth-child(1)', 'width')).toBe(declared('.trail-diff-table th:nth-child(1),\n.trail-diff-table td:nth-child(1)', 'width'))
    expect(declared('.proposal-diff-table :is(th, td):nth-child(2)', 'width')).toBe(declared('.trail-diff-table th:nth-child(2),\n.trail-diff-table td:nth-child(2)', 'width'))
    expect(declared('.proposal-diff-onesided :is(th, td):nth-child(1)', 'width')).toBe('130px')
    expect(declared('.proposal-diff-onesided :is(th, td):nth-child(2)', 'width')).toBe('auto')
    // A long value breaks anywhere rather than spill past its cell, as the sibling's does.
    expect(declared('.proposal-diff-table :is(th, td)', 'overflow-wrap')).toBe('anywhere')
    expect(declared('.proposal-diff-table :is(th, td)', 'vertical-align')).toBe('top')
    expect(declared('.proposal-diff-table :is(th, td)', 'padding')).toBe('6px 12px')
    // The two tables' rows are one size, names and values alike, under the same 11px headings.
    expect(declared('.proposal-diff-table td', 'font-size')).toBe('12px')
    expect(declared('.trail-diff-table td', 'font-size')).toBe('12px')
    expect(declared('.trail-diff-table tbody th', 'font-size')).toBe('12px')
    expect(declared('.proposal-diff-table thead th', 'font-size')).toBe(declared('.trail-diff-table thead th', 'font-size'))
    // Neither has a line under its last row: the Audit Trail's property name is a th, which the
    // global `tr:last-child td` rule misses, so its table drops that line itself.
    expect(declared('tr:last-child td', 'border-bottom')).toBe('none')
    expect(declared('.trail-diff-table tbody tr:last-child th', 'border-bottom')).toBe('none')
  })
})
