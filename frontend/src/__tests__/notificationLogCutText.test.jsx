/**
 * Settings › Notifications: the delivery log dialog's Alert and Last error cells cut their words to one line,
 * and their tooltip carries the whole of them. The tooltip repeats the words, so it does not describe
 * the cell as well: a screen reader hears them once.
 */
import React from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsTab } from '../components/tabs/SettingsTab'
import { api } from '../api'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: { get: vi.fn(), notificationWebhook: vi.fn(), notificationEmail: vi.fn(), notificationDeliveries: vi.fn() },
  }
})

const LOG = [
  { id: 'd-1', event: 'reminder', channel: 'webhook', state: 'pending', attempts: 2, response_status: 503,
    last_error: 'The receiver answered 503.', created_at: '2026-11-05T08:00:00Z',
    platform_alerts: { alert_name: 'Device Offline', sparkplug_id: 'press-4' } },
]

// A Notifications row alone, so the category is the page's first tab.
const SETTINGS = [{
  id: '1', key: 'notifications.reminder_hours', value: 12, value_type: 'number', category: 'Notifications',
  label: 'Remind every (hours)', description: 'How often an alert still firing is sent again.',
  fallback_source: null, min_value: 1, max_value: 168,
}]

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/settings')
  api.get.mockResolvedValue(SETTINGS)
  api.notificationWebhook.mockResolvedValue({ visible: false, urlSet: false, signingKeyIssuedAt: null, allowedHosts: [] })
  api.notificationEmail.mockResolvedValue({ roles: [], minSeverity: 'warning', relay: { available: true, reason: null } })
  api.notificationDeliveries.mockResolvedValue(LOG)
})

describe('the delivery log\'s cut cells', () => {
  it.each([
    ['About', 'Device Offline · press-4'],
    ['Last error', 'The receiver answered 503.'],
  ])('%s shows its whole text in a tooltip that does not describe the words it repeats', async (_, text) => {
    await act(async () => { render(<SettingsTab showToast={vi.fn()} readOnly />) })
    fireEvent.click(await screen.findByRole('button', { name: 'Delivery Log' }))
    const table = await within(screen.getByRole('dialog', { name: 'Delivery Log' })).findByRole('table')
    const cut = within(table).getByText(text).closest('.notification-log-cut')
    expect(cut).not.toHaveAttribute('aria-describedby')
    expect(cut).toHaveAccessibleDescription('')
    fireEvent.mouseEnter(cut)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(text)
  })
})
