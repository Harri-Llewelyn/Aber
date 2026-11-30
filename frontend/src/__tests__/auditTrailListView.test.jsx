/**
 * The Audit Trail's List view: a second view of the timeline's read, one row an event. The switch
 * is in the address, the list shows the events the filters and window choose, Time sorts both ways
 * on the server across pages, a row opens the drawer, and one transaction's rows sit together under
 * the drawer's words. It is a table with headers, so a screen reader moves through it in order.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { AuditTrailTab, appendAfter, transactionRuns } from '../components/tabs/AuditTrailTab'
import { api } from '../api'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { listUserAccounts: vi.fn(() => Promise.resolve([])), get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const DEVICES = [
  { asset_id: 'dev-1', asset_name: 'Press_01', last_birth_metrics: [] },
  { asset_id: 'dev-2', asset_name: 'Lathe_02', last_birth_metrics: [] },
]
const GATEWAYS = [{ gateway_id: 'gw-1', gateway_name: 'Line_A_Gateway', devices: [] }]

/** An event as mapAuditTrailRow leaves it. */
const event = (id, { at, entity = 'dev-1', type = 'devices', action = 'UPDATE', causation = null, rows = null, cls = 'operational', oldData = { status: 'OFFLINE' }, newData = { status: 'ONLINE' } } = {}) => ({
  event_id: id, id, entity_type: type, entity_id: entity, event_type: action, action,
  timestamp: at, recorded_at: at, description: `Action ${action} on ${type} [${entity}]`,
  changed_by: 'user-1', actor_source: 'user', causation_id: causation, transaction_rows: rows,
  old_data: oldData, new_data: newData, class: cls,
})

/** A page as api.get resolves it: the array, with the page's facts on it. */
function page (events, { nextCursor = null, totalMatching = events.length } = {}) {
  const rows = [...events]
  rows.nextCursor = nextCursor
  rows.truncated = Boolean(nextCursor)
  rows.purgedAssets = 0
  rows.totalMatching = totalMatching
  rows.matchingEntities = 2
  return rows
}

/** Newest first: a gateway's insert, then two rows one transaction wrote, then the oldest. */
const NEWEST = [
  event(14, { at: '2026-08-02T12:00:00Z', entity: 'gw-1', type: 'gateways', action: 'INSERT', cls: 'created', oldData: null, newData: { name: 'Line_A_Gateway' } }),
  event(13, { at: '2026-08-02T11:00:00Z', entity: 'dev-2', causation: 77, rows: 2 }),
  event(12, { at: '2026-08-02T11:00:00Z', entity: 'dev-1', causation: 77, rows: 2 }),
  event(11, { at: '2026-08-02T10:00:00Z', entity: 'dev-1', causation: 76, rows: 1 }),
]

/** The trail answers by its order: newest first by default, oldest first with `order=oldest`. */
function respond (trail = (url) => (url.includes('order=oldest') ? page([...NEWEST].reverse()) : page(NEWEST))) {
  api.get.mockImplementation((url) => {
    const path = String(url)
    if (path.startsWith('/api/v1/audit-trail')) return Promise.resolve(trail(path))
    if (path.startsWith('/api/v1/devices')) return Promise.resolve(DEVICES)
    if (path.startsWith('/api/v1/gateways')) return Promise.resolve(GATEWAYS)
    return Promise.resolve([])
  })
}

const trailCalls = () => api.get.mock.calls.map(c => String(c[0])).filter(u => u.startsWith('/api/v1/audit-trail'))
const bodyRows = () => [...document.querySelectorAll('table.trail-list tbody tr:not(.trail-list-transaction-head)')]

async function openList (search = '?view=list') {
  window.history.replaceState(null, '', `/audit-trail${search}`)
  render(<AuditTrailTab userRole="Shopfloor_Manager" />)
  await waitFor(() => expect(document.querySelector('table.trail-list')).toBeTruthy())
}

beforeEach(() => { vi.clearAllMocks(); respond() })
afterEach(() => { window.history.replaceState(null, '', '/') })

describe('the Timeline | List switch', () => {
  it('is a radio group in the toolbar, Timeline by default, and puts view=list in the address', async () => {
    window.history.replaceState(null, '', '/audit-trail')
    render(<AuditTrailTab userRole="Shopfloor_Manager" />)
    await waitFor(() => expect(screen.getByText('Line_A_Gateway')).toBeInTheDocument())
    const bar = document.querySelector('.filter-bar')
    const group = within(bar).getByRole('radiogroup', { name: 'View' })
    expect(within(group).getByRole('radio', { name: 'Timeline' })).toHaveAttribute('aria-checked', 'true')
    expect(document.querySelector('table.trail-list')).toBeNull()

    fireEvent.click(within(group).getByRole('radio', { name: 'List' }))
    await waitFor(() => expect(document.querySelector('table.trail-list')).toBeTruthy())
    expect(window.location.search).toContain('view=list')
    // The same read: a switch with the default order asks for nothing again.
    expect(trailCalls()).toHaveLength(1)

    fireEvent.click(within(group).getByRole('radio', { name: 'Timeline' }))
    await waitFor(() => expect(document.querySelector('table.trail-list')).toBeNull())
    expect(window.location.search).not.toContain('view=')
    expect(document.querySelector('.trail-swimlanes')).toBeTruthy()
  })

  it('opens on the list from an address that names it', async () => {
    await openList()
    expect(screen.getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'true')
    // The timeline's Expand all acts on sections the list does not draw; the key stays.
    const row = within(document.querySelector('.groups-header'))
    expect(row.queryByRole('button', { name: /^(Expand|Collapse) all$/ })).toBeNull()
    expect(row.getByRole('group', { name: 'Classes' })).toBeInTheDocument()
  })
})

describe('the list', () => {
  it('is a table with a caption, six column headers and a row an event, newest first', async () => {
    await openList()
    const table = screen.getByRole('table')
    expect(within(table).getByText(/events, newest first/)).toBeInTheDocument()
    const heads = within(table).getAllByRole('columnheader').map(th => th.textContent.trim())
    expect(heads).toEqual(['Time', 'Entity', 'Category', 'Action', 'Who', 'Changed fields'])
    expect(bodyRows()).toHaveLength(4)
    expect(bodyRows().map(tr => tr.querySelector('time').getAttribute('datetime')))
      .toEqual(NEWEST.map(e => e.timestamp))
  })

  it('names each cell as the timeline and the CSV do', async () => {
    await openList()
    const first = bodyRows()[0]
    // The entity as its lane is named, a link to its page, with its kind beside it.
    const chip = within(first).getByRole('link', { name: /Line_A_Gateway/ })
    expect(chip).toHaveAttribute('href', expect.stringContaining('gateway'))
    expect(within(first).getByText('GATEWAY')).toHaveClass('trail-list-kind')
    // The class with its marker, the action in the filter's words, and who, as a role that cannot
    // open Access Control reads them.
    expect(within(first).getByText('Created')).toBeInTheDocument()
    expect(first.querySelector('.trail-list-category svg.trail-node-created')).toBeTruthy()
    expect(within(first).getByText('Insert')).toBeInTheDocument()
    expect(within(first).getByText('User')).toBeInTheDocument()
    // The changed fields, and an empty one as the one muted dash.
    expect(within(first).getByText('name')).toBeInTheDocument()
    expect(within(bodyRows()[1]).getByText('status')).toBeInTheDocument()
  })

  it('names who as a chip to Access Control for a viewer who may open it, as the drawer links them', async () => {
    api.listUserAccounts.mockResolvedValueOnce([{ user_id: 'user-1', display_name: 'Ada Admin', email: 'ada@aber.local' }])
    window.history.replaceState(null, '', '/audit-trail?view=list')
    render(<AuditTrailTab userRole="Administrator" />)
    await waitFor(() => expect(document.querySelectorAll('td.trail-list-who a')).toHaveLength(4))
    const who = document.querySelector('td.trail-list-who a')
    expect(who.textContent).toContain('Ada Admin')
    expect(who.getAttribute('href')).toContain('person=user-1')
  })

  it('reads with the same search, filters and window as the timeline', async () => {
    await openList('?view=list&search=Press&action=UPDATE&class=operational&range=7d&deleted=1')
    const url = trailCalls()[0]
    for (const part of ['search=Press', 'action=UPDATE', 'class=operational', 'include_purged=true', 'since=', `limit=200`]) {
      expect(url).toContain(part)
    }
    expect(url).not.toContain('order=')
  })

  it('opens a row\'s event in the drawer, and closes it again', async () => {
    await openList()
    fireEvent.click(bodyRows()[1])
    await waitFor(() => expect(window.location.search).toContain('event=13'))
    expect(bodyRows()[1]).toHaveClass('row-selected')
    // The same drawer, with the same step buttons.
    expect(screen.getByRole('button', { name: /Previous Entity/ })).toBeInTheDocument()
    fireEvent.keyDown(bodyRows()[1], { key: 'Enter' })
    await waitFor(() => expect(window.location.search).not.toContain('event='))
  })

  it('heads one transaction\'s rows with Same transaction and their count', async () => {
    await openList()
    const groups = document.querySelectorAll('tbody.trail-list-transaction')
    expect(groups).toHaveLength(1)
    const head = within(groups[0]).getByRole('rowheader')
    expect(head).toHaveAttribute('scope', 'rowgroup')
    expect(head.textContent).toMatch(/Same transaction\s*2/)
    expect(groups[0].querySelectorAll('tr.row-selectable')).toHaveLength(2)
    // A transaction that wrote one row is not marked.
    expect(document.querySelectorAll('tr.trail-list-transaction-head')).toHaveLength(1)
  })
})

describe('Time sorts both ways, on the server', () => {
  it('asks for the oldest first, and the newest first again, with the sort in the address', async () => {
    await openList()
    // Read again each time: a new order is a new read, and the table is drawn again when it lands.
    const time = () => screen.getByRole('columnheader', { name: /Time/ })
    fireEvent.click(within(time()).getByRole('button'))
    await waitFor(() => expect(trailCalls().at(-1)).toContain('order=oldest'))
    expect(window.location.search).toContain('sort=time')
    await waitFor(() => expect(time()).toHaveAttribute('aria-sort', 'ascending'))
    await waitFor(() => expect(bodyRows()[0].querySelector('time').getAttribute('datetime')).toBe('2026-08-02T10:00:00Z'))
    expect(within(screen.getByRole('table')).getByText(/events, oldest first/)).toBeInTheDocument()

    fireEvent.click(within(time()).getByRole('button'))
    await waitFor(() => expect(time()).toHaveAttribute('aria-sort', 'descending'))
    await waitFor(() => expect(trailCalls().at(-1)).not.toContain('order='))
    await waitFor(() => expect(bodyRows()[0].querySelector('time').getAttribute('datetime')).toBe('2026-08-02T12:00:00Z'))
  })

  it('pages oldest first from the newest event of the page before', async () => {
    const first = [...NEWEST].reverse().slice(0, 2)
    const second = [...NEWEST].reverse().slice(2)
    respond((url) => (url.includes('after_id=') ? page(second, { totalMatching: 4 })
      : page(first, { nextCursor: { recorded_at: first[1].timestamp, id: first[1].event_id }, totalMatching: 4 })))
    await openList('?view=list&sort=time')
    expect(trailCalls()[0]).toContain('order=oldest')
    expect(bodyRows()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /^Show [0-9]+ More Events/ }))
    await waitFor(() => expect(bodyRows()).toHaveLength(4))
    const more = trailCalls().at(-1)
    expect(more).toContain('order=oldest')
    expect(more).toContain(`after_recorded_at=${encodeURIComponent(first[1].timestamp)}`)
    expect(more).toContain(`after_id=${first[1].event_id}`)
    expect(more).not.toContain('before_')
    expect(bodyRows().map(tr => tr.querySelector('time').getAttribute('datetime')))
      .toEqual([...NEWEST].reverse().map(e => e.timestamp))
  })

  it('reads on from the end when it polls oldest first, and appends what is new', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const fresh = event(15, { at: '2026-08-02T13:00:00Z', entity: 'dev-2' })
      respond((url) => (url.includes('after_id=14') ? page([fresh], { totalMatching: 5 }) : page([...NEWEST].reverse())))
      await openList('?view=list&sort=time')
      expect(bodyRows()).toHaveLength(4)
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      const poll = trailCalls().at(-1)
      expect(poll).toContain('order=oldest')
      expect(poll).toContain('after_id=14')
      expect(poll).toContain('counts=true')
      await vi.waitFor(() => expect(bodyRows()).toHaveLength(5))
      expect(bodyRows().at(-1).querySelector('time').getAttribute('datetime')).toBe('2026-08-02T13:00:00Z')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the helpers', () => {
  it('appendAfter adds what is not held, after it, and keeps the list when nothing is new', () => {
    const held = [event(1, { at: 'a' }), event(2, { at: 'b' })]
    expect(appendAfter(held, [event(2, { at: 'b' }), event(3, { at: 'c' })]).map(e => e.event_id)).toEqual([1, 2, 3])
    expect(appendAfter(held, [event(2, { at: 'b' })])).toBe(held)
  })

  it('transactionRuns joins the rows of one transaction that sit together, and nothing else', () => {
    const rows = [event(1, { causation: 9 }), event(2, { causation: 9 }), event(3, { causation: null }), event(4, { causation: null }), event(5, { causation: 9 })]
    expect(transactionRuns(rows).map(run => run.map(e => e.event_id))).toEqual([[1, 2], [3], [4], [5]])
  })
})
