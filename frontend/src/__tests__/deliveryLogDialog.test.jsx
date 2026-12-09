/**
 * Settings › Notifications' delivery log is a dialog the toolbar's Delivery Log opens, for every
 * role. What is pinned: where the button stands, that it warns with the number failed among the
 * newest messages, that the tab no longer polls the log while the dialog is closed and the dialog does
 * while it is open, the dialog's address (a test's row highlighted), and that it sorts by Time,
 * Event, Channel and Outcome.
 */
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsTab } from '../components/tabs/SettingsTab'
import { api } from '../api'
import { currentUrl, navigate } from '../hooks/useUrlState'

const { polls } = vi.hoisted(() => ({ polls: [] }))

// Each poll that runs, with its interval and its read: read once as it starts, as usePolling's
// first turn is. A test calls `load` for a later turn.
vi.mock('../hooks/usePolling', async () => {
  const { useEffect } = await vi.importActual('react')
  return {
    usePolling: (load, intervalMs, enabled) => {
      useEffect(() => {
        if (!enabled) return undefined
        const poll = { intervalMs, load, running: true }
        polls.push(poll)
        Promise.resolve(load(new AbortController().signal)).catch(() => {})
        return () => { poll.running = false }
      }, [load, intervalMs, enabled])
    },
  }
})

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(),
      notificationWebhook: vi.fn(),
      notificationEmail: vi.fn(),
      notificationDeliveries: vi.fn(),
      sendTestNotification: vi.fn(),
      eventSubscriptions: vi.fn().mockResolvedValue([]),
    },
  }
})

// A Notifications row alone, so the category is the page's first tab.
const SETTINGS = [{
  id: '1', key: 'notifications.reminder_hours', value: 12, value_type: 'number', category: 'Notifications',
  label: 'Remind every (hours)', description: 'How often an alert still firing is sent again.',
  fallback_source: null, min_value: 1, max_value: 168,
}]

const SET_UP = { visible: true, urlSet: true, signingKeyIssuedAt: '2026-11-05T08:00:00Z', allowedHosts: ['hooks.example.net'] }
const HIDDEN = { visible: false, urlSet: false, signingKeyIssuedAt: null, allowedHosts: [] }
const EMAIL_ON = { roles: ['Administrator'], minSeverity: 'warning', relay: { available: true, reason: null } }

const alert = (name) => ({ alert_name: name, sparkplug_id: null })
/** Newest first, as the server returns them: one of each outcome, one of them Failed. */
const LOG = [
  { id: 'd-1', event: 'firing', channel: 'webhook', state: 'sent', attempts: 1, response_status: 204, last_error: null,
    created_at: '2026-11-05T09:00:00Z', platform_alerts: alert('Device Offline') },
  { id: 'd-2', event: 'reminder', channel: 'webhook', state: 'pending', attempts: 2, response_status: 503,
    last_error: 'The receiver answered 503.', created_at: '2026-11-05T08:00:00Z', platform_alerts: alert('Gateway Stale') },
  { id: 'd-3', event: 'test', channel: 'webhook', state: 'dead', attempts: 1, response_status: null,
    last_error: 'The webhook\'s host is not on its allowed hosts.', created_at: '2026-11-05T07:00:00Z', platform_alerts: null },
  { id: 'd-4', event: 'firing', channel: 'email', state: 'sent', attempts: 1, response_status: 250, last_error: null,
    recipients: 2, refused: 0, created_at: '2026-11-05T06:00:00Z', platform_alerts: alert('Gateway Stale') },
  { id: 'd-5', event: 'resolved', channel: 'email', state: 'dropped', attempts: 0, response_status: null, last_error: null,
    created_at: '2026-11-05T05:00:00Z', platform_alerts: alert('Device Offline') },
]
const ALL_SENT = LOG.filter(row => row.state === 'sent')

const toolbar = () => document.querySelector('.filter-bar')
const logButton = () => within(toolbar()).getByRole('button', { name: /^Delivery Log/ })
const dialog = () => screen.queryByRole('dialog', { name: 'Delivery Log' })
/** The ids of the dialog's rows, in the order shown. */
const order = () => [...dialog().querySelectorAll('tbody tr')].map(tr => tr.dataset.delivery)
/** The log reads the tab has made for the whole log, not for one test's row. */
const logReads = () => api.notificationDeliveries.mock.calls.filter(([args]) => !args?.id).length
/** The dialog's own Close, in its footer; the header's X has the same name. */
const closeLog = () => fireEvent.click(within(dialog().querySelector('.modal-actions')).getByRole('button', { name: 'Close' }))
const runningPolls = () => polls.filter(p => p.running).map(p => p.intervalMs)

async function show({ readOnly = false, webhook = SET_UP, log = LOG, address = '/settings' } = {}) {
  window.history.replaceState(null, '', address)
  api.notificationWebhook.mockResolvedValue(webhook)
  api.notificationDeliveries.mockResolvedValue(log)
  await act(async () => { render(<SettingsTab showToast={vi.fn()} readOnly={readOnly} />) })
  await screen.findByRole('button', { name: /^Delivery Log/ })
}

let scrolled
beforeEach(() => {
  vi.clearAllMocks()
  polls.length = 0
  scrolled = []
  Element.prototype.scrollIntoView = vi.fn(function scrollIntoView() { scrolled.push(this) })
  api.get.mockResolvedValue(SETTINGS)
  api.notificationEmail.mockResolvedValue(EMAIL_ON)
})
afterEach(() => { delete Element.prototype.scrollIntoView })

describe('the Delivery Log button', () => {
  it('ends an Administrator\'s toolbar', async () => {
    await show({ log: ALL_SENT })
    await waitFor(() => expect(within(toolbar()).getAllByRole('button').map(b => b.getAttribute('aria-label') || b.textContent.trim())).toEqual(
      ['Rotate Signing Key', 'Change Webhook', 'More webhook actions', 'Change Email', 'More email actions', 'Add Subscription',
        'Delivery Log']))
  })

  it('stands beside the note for every other role, whose only button it is', async () => {
    await show({ readOnly: true, webhook: HIDDEN, log: ALL_SENT })
    expect(toolbar()).toHaveTextContent('Only an Administrator sees and changes the webhook')
    expect(within(toolbar()).getAllByRole('button')).toEqual([logButton()])
  })

  it('is plain while nothing among the newest messages failed', async () => {
    await show({ log: ALL_SENT })
    expect(logButton()).toHaveTextContent(/^Delivery Log$/)
    expect(logButton()).toHaveClass('btn-primary')
    expect(logButton()).not.toHaveClass('btn-warning')
  })

  it('warns while messages are failing, says how many, and its tooltip says so', async () => {
    await show({ readOnly: true, webhook: HIDDEN })
    await waitFor(() => expect(logButton()).toHaveTextContent('Delivery Log (1)'))
    expect(logButton()).toHaveClass('btn-warning')
    expect(logButton()).toHaveAccessibleDescription('1 of the newest 50 messages failed. The log says why.')
    fireEvent.mouseEnter(logButton())
    expect(await screen.findByRole('tooltip')).toHaveTextContent('1 of the newest 50 messages failed. The log says why.')
  })
})

describe('reading the log', () => {
  it('is done once as the tab opens, and polled only while the dialog is open', async () => {
    await show()
    await waitFor(() => expect(logReads()).toBe(1))
    expect(runningPolls()).toEqual([])

    fireEvent.click(logButton())
    await waitFor(() => expect(logReads()).toBe(2))
    expect(runningPolls()).toEqual([30_000])

    closeLog()
    await waitFor(() => expect(dialog()).toBeNull())
    expect(runningPolls()).toEqual([])
  })

  it('counts what the dialog reads, so the button follows a message that fails while it is open', async () => {
    await show({ log: ALL_SENT })
    fireEvent.click(logButton())
    await waitFor(() => expect(runningPolls()).toEqual([30_000]))
    api.notificationDeliveries.mockResolvedValue(LOG)
    await act(async () => { await polls.find(p => p.running).load() })
    expect(logButton()).toHaveTextContent('Delivery Log (1)')
    expect(order()).toEqual(['d-1', 'd-2', 'd-3', 'd-4', 'd-5'])
  })
})

describe('the dialog', () => {
  it('has an address, and Close leaves it', async () => {
    await show()
    fireEvent.click(logButton())
    expect(currentUrl()).toBe('/settings?log=1')
    expect(within(dialog()).getByText(/^The newest 50 messages, newest first\. A message that fails is tried again/)).toBeInTheDocument()
    closeLog()
    expect(currentUrl()).toBe('/settings')
    expect(dialog()).toBeNull()
  })

  it('opens at a message\'s row, highlighted and scrolled to, from its address', async () => {
    await show({ address: '/settings/notifications?log=1&delivery=d-3' })
    const row = await waitFor(() => {
      const found = dialog().querySelector('tr.setting-row-found')
      expect(found).not.toBeNull()
      return found
    })
    expect(row.dataset.delivery).toBe('d-3')
    expect(dialog().querySelectorAll('tr.setting-row-found')).toHaveLength(1)
    expect(scrolled).toContain(row)
  })

  it('is where a failed test\'s toast leads, at the test\'s row', async () => {
    const showToast = vi.fn()
    const test = { id: 't-9', event: 'test', channel: 'webhook', state: 'dead', attempts: 1, response_status: 302,
      last_error: 'The receiver answered 302, a redirect, which is not followed.', created_at: '2026-11-05T10:00:00Z', platform_alerts: null }
    api.notificationWebhook.mockResolvedValue(SET_UP)
    api.sendTestNotification.mockResolvedValue('t-9')
    api.notificationDeliveries.mockImplementation(async ({ id } = {}) => (id ? [test] : [test, ...LOG]))
    window.history.replaceState(null, '', '/settings')
    await act(async () => { render(<SettingsTab showToast={showToast} />) })
    fireEvent.click(await within(toolbar()).findByRole('button', { name: 'More webhook actions' }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /Send a Test/ }))
    await waitFor(() => expect(showToast).toHaveBeenCalled(), { timeout: 4000 })
    const [, tone, { to }] = showToast.mock.calls[0]
    expect(tone).toBe('error')

    act(() => { navigate(to) })
    await waitFor(() => expect(dialog()?.querySelector('tr.setting-row-found')?.dataset.delivery).toBe('t-9'))
    expect(logButton()).toHaveTextContent('Delivery Log (2)')
  })

  it('sorts by Time, Event, Channel and Outcome, and keeps the newest first until asked', async () => {
    await show()
    fireEvent.click(logButton())
    await waitFor(() => expect(order()).toEqual(['d-1', 'd-2', 'd-3', 'd-4', 'd-5']))
    const table = within(dialog()).getByRole('table')
    const sortBy = (name) => fireEvent.click(within(table).getByRole('button', { name }))

    sortBy('Outcome')
    expect(order()).toEqual(['d-3', 'd-2', 'd-5', 'd-1', 'd-4'])
    sortBy('Time')
    expect(order()).toEqual(['d-5', 'd-4', 'd-3', 'd-2', 'd-1'])
    sortBy('Event')
    expect(order()).toEqual(['d-1', 'd-4', 'd-2', 'd-5', 'd-3'])
    sortBy('Channel')
    expect(order()).toEqual(['d-4', 'd-5', 'd-1', 'd-2', 'd-3'])

    for (const name of ['Alert', 'Attempts', 'Last error']) {
      expect(within(table).queryByRole('button', { name })).toBeNull()
    }
  })
})
