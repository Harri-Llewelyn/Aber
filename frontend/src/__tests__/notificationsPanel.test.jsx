/**
 * Settings › Notifications: the webhook's toolbar, its signing key shown once, a test in its menu
 * that shows how it went, and the delivery log's dialog, by role; and email, who it tells, whether
 * the site can send and a test of its own. Every role reads the log, the routes and whether the site
 * can send email; only an Administrator sees and changes the webhook and the roles told, as the
 * database decides (0247, 0248, 0262, 0263).
 */
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsTab } from '../components/tabs/SettingsTab'
import { api } from '../api'
import { SETTINGS_TABS } from '../navigation'
import { deliveryOutcome, parseHosts, peopleCount, roleLabel, SEVERITIES } from '../utils/notifications'
import { pressHeld } from '../test/dialogs'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(),
      patchSetting: vi.fn(),
      notificationWebhook: vi.fn(),
      notificationEmail: vi.fn(),
      sendTestEmailNotification: vi.fn(),
      notificationDeliveries: vi.fn(),
      setNotificationWebhookUrl: vi.fn(),
      clearNotificationWebhookUrl: vi.fn(),
      issueNotificationSigningKey: vi.fn(),
      sendTestNotification: vi.fn(),
      eventSubscriptions: vi.fn(),
    },
  }
})

// The Notifications rows alone, so the category is the page's first tab. The allowed hosts are
// edited in the webhook's dialog, so the table leaves them out.
const SETTINGS = [
  {
    id: '1', key: 'notifications.reminder_hours', value: 12, value_type: 'number', category: 'Notifications',
    label: 'Remind every (hours)', description: 'How often an alert still firing is sent again.',
    fallback_source: null, min_value: 1, max_value: 168,
  },
  {
    id: '2', key: 'notifications.webhook_allowed_hosts', value: ['hooks.example.net'], value_type: 'json',
    category: 'Notifications', label: 'Hosts the webhook may post to', description: 'The hosts.', fallback_source: null,
  },
  {
    id: '3', key: 'notifications.webhook_min_severity', value: 'warning', value_type: 'string', category: 'Notifications',
    label: 'Lowest severity the webhook sends', description: 'info, warning or critical.', fallback_source: null,
  },
]

const SET_UP = { visible: true, urlSet: true, signingKeyIssuedAt: '2026-11-05T08:00:00Z', allowedHosts: ['hooks.example.net'] }
const NOTHING = { visible: true, urlSet: false, signingKeyIssuedAt: null, allowedHosts: [] }
const HIDDEN = { visible: false, urlSet: false, signingKeyIssuedAt: null, allowedHosts: [] }

const EMAIL_OFF = { roles: [], minSeverity: 'warning', relay: { available: true, reason: null } }
const EMAIL_ON = { roles: ['Administrator', 'Shopfloor_Manager'], minSeverity: 'warning', relay: { available: true, reason: null } }
const NO_RELAY = {
  roles: ['Administrator'], minSeverity: 'warning',
  relay: { available: false, reason: "No mail relay is set up: the site's supabaseAuth.smtp.host is empty." },
}

const LOG = [
  { id: 'd-1', event: 'firing', channel: 'webhook', state: 'sent', attempts: 1, response_status: 204, last_error: null,
    created_at: '2026-11-05T09:00:00Z', platform_alerts: { alert_name: 'Device Offline', sparkplug_id: 'press-4' } },
  { id: 'd-2', event: 'reminder', channel: 'webhook', state: 'pending', attempts: 2, response_status: 503,
    last_error: 'The receiver answered 503.', created_at: '2026-11-05T08:00:00Z',
    platform_alerts: { alert_name: 'Gateway Stale', sparkplug_id: null } },
  { id: 'd-3', event: 'test', channel: 'webhook', state: 'dead', attempts: 1, response_status: null,
    last_error: "The webhook's host is not on its allowed hosts, so the message was refused.",
    created_at: '2026-11-05T07:00:00Z', platform_alerts: null },
  { id: 'd-4', event: 'firing', channel: 'email', state: 'sent', attempts: 1, response_status: 250, last_error: null,
    recipients: 3, refused: 0, created_at: '2026-11-05T06:00:00Z', platform_alerts: { alert_name: 'Gateway Stale', sparkplug_id: null } },
]

let showToast

const show = async ({ readOnly = false } = {}) => {
  await act(async () => { render(<SettingsTab showToast={showToast} readOnly={readOnly} />) })
  await screen.findByRole('button', { name: /^Delivery Log/ })
}

const toolbar = () => document.querySelector('.filter-bar')
/** The toolbar's controls by name: a button's words, or a chevron's label. */
const controls = () => within(toolbar()).getAllByRole('button').map(b => b.getAttribute('aria-label') || b.textContent.trim())

/** Opens a toolbar control's menu by its chevron (`menuLabel`), and returns its item named `name`. */
const menuItem = (menuLabel, name) => {
  fireEvent.click(within(toolbar()).getByRole('button', { name: menuLabel }))
  return within(screen.getByRole('menu', { name: menuLabel })).getByRole('menuitem', { name })
}

/** Opens the delivery log's dialog from the toolbar, and returns its table once the rows are in. */
const openLog = async () => {
  fireEvent.click(within(toolbar()).getByRole('button', { name: /^Delivery Log/ }))
  const dialog = screen.getByRole('dialog', { name: 'Delivery Log' })
  return within(dialog).findByRole('table')
}

beforeEach(() => {
  vi.clearAllMocks()
  showToast = vi.fn()
  window.history.replaceState(null, '', '/settings')
  api.get.mockResolvedValue(SETTINGS)
  api.notificationWebhook.mockResolvedValue(SET_UP)
  api.notificationDeliveries.mockResolvedValue(LOG)
  api.notificationEmail.mockResolvedValue(EMAIL_OFF)
  api.eventSubscriptions.mockResolvedValue([])
})

describe('the category', () => {
  it('is a tab of its own, described by what it holds', () => {
    const tab = SETTINGS_TABS.find(t => t.id === 'notifications')
    expect(tab.label).toBe('Notifications')
    expect(tab.description).toMatch(/webhook/)
  })

  it('lists its routes in the table, the severity as a choice, and leaves the hosts to the dialog', async () => {
    await show()
    expect(screen.getByRole('columnheader', { name: 'Setting' })).toBeInTheDocument()
    const severity = screen.getByLabelText('Lowest severity the webhook sends')
    expect(severity.tagName).toBe('SELECT')
    expect(within(severity).getAllByRole('option').map(o => o.value)).toEqual(SEVERITIES.map(s => s.value))
    expect(screen.getByLabelText('Remind every (hours)')).toBeInTheDocument()
    expect(screen.queryByText('Hosts the webhook may post to')).toBeNull()
  })
})

describe('for anyone but an Administrator', () => {
  it('shows no webhook control, says whose it is, and still shows the log and the routes', async () => {
    api.notificationWebhook.mockResolvedValue(HIDDEN)
    await show({ readOnly: true })
    // LOG holds one failed message, which the button counts.
    await waitFor(() => expect(within(toolbar()).getAllByRole('button').map(b => b.textContent.trim())).toEqual(['Delivery Log (1)']))
    expect(toolbar()).toHaveTextContent('Only an Administrator sees and changes the webhook')
    const table = await openLog()
    expect(within(table).getAllByText('Device Offline · press-4').length).toBeGreaterThan(0)
  })

  it('shows the routes as text, as every row of the Settings table is for such a role', async () => {
    api.notificationWebhook.mockResolvedValue(HIDDEN)
    await show({ readOnly: true })
    // The choice reads as its label, with no greyed select, and Actions says who can change it.
    expect(screen.queryByLabelText('Lowest severity the webhook sends')).toBeNull()
    const severity = screen.getByText('Lowest severity the webhook sends').closest('tr')
    expect(severity.querySelector('select, input')).toBeNull()
    expect(severity.querySelector('.setting-cell-value')).toHaveTextContent('Warning and above')
    expect(within(severity).getByText('Only an Administrator can change this')).toBeInTheDocument()
    const reminder = screen.getByText('Remind every (hours)').closest('tr')
    expect(reminder.querySelector('.setting-cell-value')).toHaveTextContent('12')
    expect(reminder.querySelector('select, input')).toBeNull()
  })
})

describe('for an Administrator', () => {
  it('marks a webhook with nothing set, and holds the test back until it can be signed', async () => {
    api.notificationWebhook.mockResolvedValue(NOTHING)
    await show()
    const setUp = within(toolbar()).getByRole('button', { name: /Set Up the Webhook/ })
    expect(setUp.closest('.split-button')).toHaveClass('split-button-warning')
    expect(setUp).toHaveAccessibleDescription('Nothing is sent: the webhook has no address.')
    // In the webhook's menu, listed and held, with the reason it cannot go yet.
    const test = menuItem('More webhook actions', /Send a Test/)
    expect(test).toHaveAttribute('aria-disabled', 'true')
    expect(test).toHaveAccessibleDescription('Set the webhook’s address first')
    fireEvent.click(test)
    expect(api.sendTestNotification).not.toHaveBeenCalled()
    // Its own button, not in the webhook's menu: the key signs every subscription's events too.
    expect(within(toolbar()).getByRole('button', { name: /Issue Signing Key/ })).toBeEnabled()
    expect(controls()).toEqual(['Issue Signing Key', 'Set Up the Webhook', 'More webhook actions', 'Set Up Email',
      'More email actions', 'Add Subscription', 'Delivery Log (1)'])
  })

  it('shows the signing key once, then never again', async () => {
    api.notificationWebhook.mockResolvedValueOnce({ ...SET_UP, signingKeyIssuedAt: null })
    api.issueNotificationSigningKey.mockResolvedValue('whsec_fixture-not-a-real-key')
    await show()
    fireEvent.click(within(toolbar()).getByRole('button', { name: /Issue Signing Key/ }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/shown/)).toBeInTheDocument()
    expect(within(dialog).queryByText(/whsec_/)).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Issue Key/ })) })

    expect(within(screen.getByRole('dialog')).getByText('whsec_fixture-not-a-real-key')).toBeInTheDocument()
    expect(screen.getByText('Copy this now — it is not shown again.')).toBeInTheDocument()
    expect(showToast).toHaveBeenCalledWith('Signing key issued', 'success', { to: '/settings/notifications' })

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/whsec_/)).toBeNull()

    // Issued now, so asking again is a rotation, and asks before it shows anything.
    await waitFor(() => expect(within(toolbar()).getByRole('button', { name: /Rotate Signing Key/ })).toBeInTheDocument())
    fireEvent.click(within(toolbar()).getByRole('button', { name: /Rotate Signing Key/ }))
    const again = screen.getByRole('dialog')
    expect(within(again).getByText(/The old key stops signing at once/)).toBeInTheDocument()
    expect(within(again).getByRole('button', { name: /Rotate Key/ })).toHaveClass('btn-danger')
    expect(within(again).queryByText(/whsec_/)).toBeNull()
    expect(api.issueNotificationSigningKey).toHaveBeenCalledTimes(1)
  })

  it('sends a test through the queue and says how it went', async () => {
    api.sendTestNotification.mockResolvedValue('t-1')
    api.notificationDeliveries.mockImplementation(async ({ id } = {}) => (id
      ? [{ id, event: 'test', state: 'sent', attempts: 1, response_status: 204, last_error: null, created_at: '2026-11-05T09:10:00Z' }]
      : LOG))
    await show()
    const test = menuItem('More webhook actions', /Send a Test/)
    await act(async () => { fireEvent.click(test) })
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Test sent: the receiver answered 204.', 'success',
      { to: '/settings/notifications?log=1&delivery=t-1' }), { timeout: 4000 })
    expect(api.notificationDeliveries).toHaveBeenCalledWith({ id: 't-1', limit: 1 })
  })

  it('says why a test failed, in the dispatcher’s words', async () => {
    api.sendTestNotification.mockResolvedValue('t-2')
    api.notificationDeliveries.mockImplementation(async ({ id } = {}) => (id
      ? [{ id, event: 'test', state: 'dead', attempts: 1, response_status: 302,
        last_error: 'The receiver answered 302, a redirect, which is not followed.', created_at: '2026-11-05T09:10:00Z' }]
      : LOG))
    await show()
    const test = menuItem('More webhook actions', /Send a Test/)
    await act(async () => { fireEvent.click(test) })
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'Test failed: The receiver answered 302, a redirect, which is not followed.', 'error', { to: '/settings/notifications?log=1&delivery=t-2' }),
    { timeout: 4000 })
  })

  it('saves the hosts and then the address, and warns of an address whose host is not allowed', async () => {
    api.notificationWebhook.mockResolvedValue({ ...NOTHING, allowedHosts: [] })
    api.patchSetting.mockResolvedValue({})
    api.setNotificationWebhookUrl.mockResolvedValue(true)
    await show()
    fireEvent.click(within(toolbar()).getByRole('button', { name: /Set Up the Webhook/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Address'), { target: { value: 'https://Hooks.Example.net/receiver/x' } })
    expect(within(dialog).getByTestId('webhook-host-unlisted')).toHaveTextContent('hooks.example.net is not an allowed host')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Allow It' }))
    expect(within(dialog).queryByTestId('webhook-host-unlisted')).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save Webhook' })) })

    expect(api.patchSetting).toHaveBeenCalledWith('notifications.webhook_allowed_hosts', ['hooks.example.net'])
    expect(api.setNotificationWebhookUrl).toHaveBeenCalledWith('https://Hooks.Example.net/receiver/x')
    expect(api.patchSetting.mock.invocationCallOrder[0]).toBeLessThan(api.setNotificationWebhookUrl.mock.invocationCallOrder[0])
    expect(showToast).toHaveBeenCalledWith('Webhook saved. Each alert is posted to it from now on.', 'success',
      { to: '/settings/notifications' })
  })

  it('removes the webhook after asking, and says what was dropped', async () => {
    api.clearNotificationWebhookUrl.mockResolvedValue(2)
    await show()
    fireEvent.click(within(toolbar()).getByRole('button', { name: /Change Webhook/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove Webhook' }))
    const question = screen.getByRole('dialog', { name: 'Remove Webhook' })
    expect(question).toHaveTextContent('Delivery Log keeps every row.')
    expect(api.clearNotificationWebhookUrl).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(question).getByRole('button', { name: 'Remove Webhook' })) })
    expect(api.clearNotificationWebhookUrl).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledWith('Webhook removed. 2 waiting messages were dropped.', 'success',
      { to: '/settings/notifications' })
  })
})

describe('the delivery log', () => {
  it('lists each message with its time, event, alert, outcome, attempts and last error', async () => {
    await show()
    const table = await openLog()
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent))
      .toEqual(['Time', 'Event', 'Channel', 'About', 'Outcome', 'Attempts', 'Last error'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => within(r).getAllByRole('cell')[1].textContent)).toEqual(['Firing', 'Reminder', 'Test', 'Firing'])
    expect(rows.map(r => within(r).getAllByRole('cell')[2].textContent)).toEqual(['Webhook', 'Webhook', 'Webhook', 'Email'])
    expect(rows.map(r => within(r).getAllByRole('cell')[4].textContent)).toEqual(['Sent', 'Retrying', 'Failed', 'Sent'])
    expect(within(rows[1]).getByText('The receiver answered 503.')).toBeInTheDocument()
    expect(within(rows[2]).getByText('A test, sent from this page')).toBeInTheDocument()
    expect(within(rows[0]).getByText('None')).toBeInTheDocument()
  })

  it('says when nothing has been sent', async () => {
    api.notificationDeliveries.mockResolvedValue([])
    await show()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'Delivery Log' }))
    expect(await within(screen.getByRole('dialog')).findByText('Nothing has been sent yet.')).toBeInTheDocument()
  })
})

describe('email', () => {
  it('tells another role nothing about who is emailed, and nothing at all while the site can send', async () => {
    api.notificationWebhook.mockResolvedValue(HIDDEN)
    api.notificationEmail.mockResolvedValue(EMAIL_ON)
    await show({ readOnly: true })
    await waitFor(() => expect(controls()).toEqual(['Delivery Log (1)']))
    expect(api.notificationEmail).toHaveBeenCalled()
    expect(screen.queryByText(/Alerts are emailed|Nobody is emailed/)).toBeNull()
    expect(screen.queryByText(/cannot be sent/)).toBeNull()
    expect(toolbar()).toHaveTextContent('Only an Administrator sees and changes the webhook and who is emailed, and changes where events go. Every role reads the delivery log.')
  })

  it('says in words that the site has no relay, to every role', async () => {
    api.notificationWebhook.mockResolvedValue(HIDDEN)
    api.notificationEmail.mockResolvedValue(NO_RELAY)
    await show({ readOnly: true })
    expect(await screen.findByText(/Email cannot be sent yet\. No mail relay is set up/)).toBeInTheDocument()
  })

  it('holds the test back without a relay, with the relay’s reason, and marks email as a warning', async () => {
    api.notificationEmail.mockResolvedValue(NO_RELAY)
    await show()
    expect(await screen.findByText(/Email cannot be sent yet\. No mail relay is set up/)).toBeInTheDocument()
    const change = within(toolbar()).getByRole('button', { name: /Change Email/ })
    expect(change.closest('.split-button')).toHaveClass('split-button-warning')
    expect(change).toHaveAccessibleDescription('Nothing is sent: this site has no mail relay yet.')
    const test = menuItem('More email actions', /Email a Test/)
    expect(test).toHaveAttribute('aria-disabled', 'true')
    expect(test).toHaveAccessibleDescription(NO_RELAY.relay.reason)
    fireEvent.click(test)
    expect(api.sendTestEmailNotification).not.toHaveBeenCalled()
  })

  it('marks email with no role told as a warning, and sets it up from the toolbar', async () => {
    await show()
    const setUp = await within(toolbar()).findByRole('button', { name: /Set Up Email/ })
    expect(setUp.closest('.split-button')).toHaveClass('split-button-warning')
    expect(setUp).toHaveAccessibleDescription('Nothing is emailed: no role is told.')
    expect(menuItem('More email actions', /Email a Test/)).not.toHaveAttribute('aria-disabled')
  })

  it('keeps who is emailed out of the settings table, which has the lowest severity as a choice', async () => {
    api.get.mockResolvedValue([...SETTINGS,
      { id: '4', key: 'notifications.email_roles', value: ['Administrator'], value_type: 'json', category: 'Notifications',
        label: 'Roles emailed', description: 'The roles.', fallback_source: null },
      { id: '5', key: 'notifications.email_min_severity', value: 'warning', value_type: 'string', category: 'Notifications',
        label: 'Lowest severity emailed', description: 'info, warning or critical.', fallback_source: null }])
    await show()
    expect(screen.queryByText('Roles emailed')).toBeNull()
    const severity = screen.getByLabelText('Lowest severity emailed')
    expect(severity.tagName).toBe('SELECT')
    expect(within(severity).getAllByRole('option').map(o => o.value)).toEqual(SEVERITIES.map(s => s.value))
  })

  it('saves the ticked roles in the dashboard’s order, and says who is told', async () => {
    api.patchSetting.mockResolvedValue({})
    api.notificationEmail.mockResolvedValueOnce(EMAIL_OFF).mockResolvedValue({ ...EMAIL_ON, roles: ['Administrator', 'Operator'] })
    await show()
    fireEvent.click(await within(toolbar()).findByRole('button', { name: /Set Up Email/ }))
    const dialog = screen.getByRole('dialog')
    const save = pressHeld(dialog, 'Save Email', 'Nothing has changed.')
    expect(api.patchSetting).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByLabelText(/Operator/))
    fireEvent.click(within(dialog).getByLabelText(/Administrator/))
    await act(async () => { fireEvent.click(save) })
    expect(api.patchSetting).toHaveBeenCalledWith('notifications.email_roles', ['Administrator', 'Operator'])
    expect(showToast).toHaveBeenCalledWith('Email saved. Alerts are emailed to the Administrator, Operator roles.', 'success',
      { to: '/settings/notifications' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('stops emailing when every role is cleared, and says so', async () => {
    api.patchSetting.mockResolvedValue({})
    api.notificationEmail.mockResolvedValue(EMAIL_ON)
    await show()
    fireEvent.click(await within(toolbar()).findByRole('button', { name: /Change Email/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText(/Administrator/))
    fireEvent.click(within(dialog).getByLabelText(/Shopfloor Manager/))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save Email' })) })
    expect(api.patchSetting).toHaveBeenCalledWith('notifications.email_roles', [])
    expect(showToast).toHaveBeenCalledWith('Email saved. Nobody is emailed about alerts now.', 'success', { to: '/settings/notifications' })
  })

  it('keeps the dialog open with the database’s refusal when the save fails', async () => {
    api.patchSetting.mockRejectedValue(new Error('notifications.email_roles names "Plumber", which is not a role'))
    await show()
    fireEvent.click(await within(toolbar()).findByRole('button', { name: /Set Up Email/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText(/Operator/))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save Email' })) })
    expect(within(screen.getByRole('dialog')).getByText(/which is not a role/)).toBeInTheDocument()
    expect(showToast).not.toHaveBeenCalled()
  })

  it('warns in the dialog that there is no relay, without refusing the save', async () => {
    api.notificationEmail.mockResolvedValue(NO_RELAY)
    await show()
    fireEvent.click(await within(toolbar()).findByRole('button', { name: /Change Email/ }))
    expect(within(screen.getByRole('dialog')).getByTestId('email-relay-unavailable')).toHaveTextContent('No mail relay is set up')
  })

  it('emails a test to the Administrator and says how it went', async () => {
    api.notificationEmail.mockResolvedValue(EMAIL_ON)
    api.sendTestEmailNotification.mockResolvedValue('t-3')
    api.notificationDeliveries.mockImplementation(async ({ id } = {}) => (id
      ? [{ id, event: 'test', channel: 'email', state: 'sent', attempts: 1, response_status: 250, last_error: null,
        recipients: 1, refused: 0, created_at: '2026-11-05T09:10:00Z' }]
      : LOG))
    await show()
    await within(toolbar()).findByRole('button', { name: /Change Email/ })
    const test = menuItem('More email actions', /Email a Test/)
    await act(async () => { fireEvent.click(test) })
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Test email sent: the mail relay accepted it for your address.',
      'success', { to: '/settings/notifications?log=1&delivery=t-3' }), { timeout: 4000 })
    expect(api.sendTestEmailNotification).toHaveBeenCalledTimes(1)
    expect(api.sendTestNotification).not.toHaveBeenCalled()
  })

  it('says why a test email failed, in the dispatcher’s words', async () => {
    api.notificationEmail.mockResolvedValue(EMAIL_ON)
    api.sendTestEmailNotification.mockResolvedValue('t-4')
    api.notificationDeliveries.mockImplementation(async ({ id } = {}) => (id
      ? [{ id, event: 'test', channel: 'email', state: 'dead', attempts: 1, response_status: null,
        last_error: "The relay's certificate has expired.", created_at: '2026-11-05T09:10:00Z' }]
      : LOG))
    await show()
    await within(toolbar()).findByRole('button', { name: /Change Email/ })
    const test = menuItem('More email actions', /Email a Test/)
    await act(async () => { fireEvent.click(test) })
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("Test email failed: The relay's certificate has expired.",
      'error', { to: '/settings/notifications?log=1&delivery=t-4' }), { timeout: 4000 })
  })

  it('does not stop the page when the dispatcher cannot be asked about the relay', async () => {
    api.notificationEmail.mockResolvedValue({ ...EMAIL_ON, relay: null })
    await show()
    await within(toolbar()).findByRole('button', { name: /Change Email/ })
    expect(screen.queryByText(/cannot be sent/)).toBeNull()
    expect(menuItem('More email actions', /Email a Test/)).not.toHaveAttribute('aria-disabled')
  })
})

describe('the helpers', () => {
  it('names a role as a sentence does, and a count of people', () => {
    expect(roleLabel('Shopfloor_Manager')).toBe('Shopfloor Manager')
    expect([peopleCount(0), peopleCount(1), peopleCount(3)]).toEqual(['0 people', '1 person', '3 people'])
  })

  it('says how many people an email went to, and how many the relay refused', () => {
    expect(deliveryOutcome({ state: 'sent', channel: 'email', recipients: 3, refused: 0 }).detail)
      .toBe('The mail relay took it for 3 people.')
    expect(deliveryOutcome({ state: 'sent', channel: 'email', recipients: 2, refused: 1 }).detail)
      .toBe('The mail relay took it for 2 people. The relay refused 1 address.')
  })

  it('reads hosts one a line, lower-cased, each once, and a pasted address as its host', () => {
    expect(parseHosts('Hooks.Example.net\n hooks.example.net, 10.0.0.7  https://chat.example.org/x/y'))
      .toEqual(['hooks.example.net', '10.0.0.7', 'chat.example.org'])
  })

  it('names every outcome in words, never by colour alone', () => {
    expect(['sent', 'dropped', 'dead'].map(state => deliveryOutcome({ state, attempts: 1 }).label))
      .toEqual(['Sent', 'Not sent', 'Failed'])
    expect(deliveryOutcome({ state: 'pending', attempts: 0 }).label).toBe('Waiting')
    expect(deliveryOutcome({ state: 'pending', attempts: 3 }).detail).toBe('Tried 3 times; it is tried again.')
  })
})
