/**
 * Settings › Notifications: where the platform's events go (0373). Every role reads the
 * subscriptions, by name and the events each is sent, in a dialog the toolbar's Subscriptions (n)
 * opens; the page itself shows one table. Only an Administrator adds, changes and removes one, in a
 * dialog that writes its address to the vault and warns of a host the webhook may not post to. The
 * delivery log lists an event's deliveries beside an alert's, its channel the subscription.
 */
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsTab } from '../components/tabs/SettingsTab'
import { api } from '../api'
import { deliveryChannel, deliveryOutcome, deliverySubject, OUTBOX_EVENTS, outboxEventLabel, subscriptionEvents } from '../utils/notifications'
import { pressHeld, wrongIn } from '../test/dialogs'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(),
      patchSetting: vi.fn(),
      notificationWebhook: vi.fn(),
      notificationEmail: vi.fn(),
      notificationDeliveries: vi.fn(),
      eventSubscriptions: vi.fn(),
      saveEventSubscription: vi.fn(),
      removeEventSubscription: vi.fn(),
    },
  }
})

const SETTINGS = [{
  id: '1', key: 'notifications.reminder_hours', value: 12, value_type: 'number', category: 'Notifications',
  label: 'Remind every (hours)', description: 'How often an alert still firing is sent again.',
  fallback_source: null, min_value: 1, max_value: 168,
}]

const SET_UP = { visible: true, urlSet: true, signingKeyIssuedAt: '2026-12-01T08:00:00Z', allowedHosts: ['hooks.example.net'] }
const HIDDEN = { visible: false, urlSet: false, signingKeyIssuedAt: null, allowedHosts: [] }
const EMAIL = { roles: [], minSeverity: 'warning', relay: { available: true, reason: null } }

const ERP = {
  id: 's-1', name: 'ERP', event_types: ['device.created', 'device.archived', 'device.deleted'],
  created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-02T09:00:00Z',
}
const CMMS = { id: 's-2', name: 'CMMS', event_types: ['gateway.credential_issued'], created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T09:00:00Z' }

const LOG = [
  { id: 'd-1', event: 'event', channel: 'webhook', state: 'sent', attempts: 1, response_status: 202, last_error: null,
    created_at: '2026-12-08T09:00:00Z', platform_alerts: null,
    event_outbox: { type: 'device.archived', entity_type: 'devices', entity_id: 'dev-1', subject_name: 'Press 4' },
    event_subscriptions: { name: 'ERP' } },
  { id: 'd-2', event: 'event', channel: 'webhook', state: 'dropped', attempts: 0, response_status: null, last_error: null,
    created_at: '2026-12-08T08:00:00Z', platform_alerts: null,
    event_outbox: { type: 'gateway.created', entity_type: 'gateways', entity_id: 'gw-1', subject_name: null },
    event_subscriptions: null },
  { id: 'd-3', event: 'firing', channel: 'webhook', state: 'sent', attempts: 1, response_status: 204, last_error: null,
    created_at: '2026-12-08T07:00:00Z', platform_alerts: { alert_name: 'Device Offline', sparkplug_id: 'press-4' } },
]

let showToast

const show = async ({ readOnly = false } = {}) => {
  await act(async () => { render(<SettingsTab showToast={showToast} readOnly={readOnly} />) })
  await screen.findByRole('button', { name: /^Delivery Log/ })
}

const toolbar = () => document.querySelector('.filter-bar')
/** The toolbar's controls by name: a button's words, or a chevron's label. */
const controls = () => within(toolbar()).getAllByRole('button').map(b => b.getAttribute('aria-label') || b.textContent.trim())

/** Opens the Subscriptions dialog from the toolbar, and returns it. */
const openList = async () => {
  fireEvent.click(await within(toolbar()).findByRole('button', { name: /^Subscriptions \(/ }))
  return screen.getByRole('dialog', { name: 'Subscriptions' })
}

/** Add Subscription, in the Subscriptions button's menu while there are any. */
const addOne = async () => {
  fireEvent.click(await within(toolbar()).findByRole('button', { name: 'More subscription actions' }))
  fireEvent.click(within(screen.getByRole('menu', { name: 'More subscription actions' })).getByRole('menuitem', { name: /Add Subscription/ }))
  return screen.getByRole('dialog', { name: 'Add Subscription' })
}

/** The page's tables, not a dialog's. */
const pageTables = () => [...document.querySelectorAll('table')].filter(t => !t.closest('dialog'))

beforeEach(() => {
  vi.clearAllMocks()
  showToast = vi.fn()
  window.history.replaceState(null, '', '/settings')
  api.get.mockResolvedValue(SETTINGS)
  api.notificationWebhook.mockResolvedValue(SET_UP)
  api.notificationEmail.mockResolvedValue(EMAIL)
  api.notificationDeliveries.mockResolvedValue(LOG)
  api.eventSubscriptions.mockResolvedValue([CMMS, ERP])
})

describe('for every role', () => {
  it('counts the subscriptions in the toolbar, and lists them in a dialog by name and events, with no address and nothing to press', async () => {
    api.notificationWebhook.mockResolvedValue(HIDDEN)
    await show({ readOnly: true })
    await waitFor(() => expect(controls()).toEqual(['Subscriptions (2)', 'Delivery Log']))
    expect(toolbar()).toHaveTextContent('where events go')
    // The page shows the settings table alone.
    expect(pageTables()).toHaveLength(1)

    const dialog = await openList()
    const table = within(dialog).getByRole('table')
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Subscription', 'Events sent', 'Changed'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => within(r).getAllByRole('cell')[0].textContent)).toEqual(['CMMS', 'ERP'])
    expect(within(rows[1]).getAllByRole('cell')[1]).toHaveTextContent('Device added, Device archived, Device deleted')
    // Each name is text: nothing in a row opens anything.
    expect(rows.flatMap(r => within(r).queryAllByRole('button'))).toEqual([])
    expect(dialog).not.toHaveTextContent(/https?:/)
    expect(within(dialog).queryByText('No event is sent until a signing key is issued.')).toBeNull()
  })

  it('sorts the dialog’s table by its columns', async () => {
    await show({ readOnly: true })
    const dialog = await openList()
    fireEvent.click(within(dialog).getByRole('button', { name: /Subscription/ }))
    const names = () => within(dialog).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[0].textContent)
    const first = names()
    fireEvent.click(within(dialog).getByRole('button', { name: /Subscription/ }))
    expect(names()).toEqual([...first].reverse())
  })

  it('shows another role no Subscriptions button while there are none', async () => {
    api.notificationWebhook.mockResolvedValue(HIDDEN)
    api.eventSubscriptions.mockResolvedValue([])
    await show({ readOnly: true })
    await waitFor(() => expect(api.eventSubscriptions).toHaveBeenCalled())
    expect(controls()).toEqual(['Delivery Log'])
    expect(screen.queryByText(/No other system is sent/)).toBeNull()
  })

  it('says why the list could not be read', async () => {
    api.eventSubscriptions.mockRejectedValue(new Error('Could not read the subscriptions'))
    await show({ readOnly: true })
    expect(await screen.findByText('Could not read the subscriptions')).toBeInTheDocument()
  })
})

describe('for an Administrator', () => {
  it('puts Subscriptions (n) and its menu between email and the log', async () => {
    await show()
    await waitFor(() => expect(controls()).toEqual(['Rotate Signing Key', 'Change Webhook', 'More webhook actions', 'Set Up Email',
      'More email actions', 'Subscriptions (2)', 'More subscription actions', 'Delivery Log']))
    const subs = within(toolbar()).getByRole('button', { name: /^Subscriptions \(/ })
    expect(subs.closest('.split-button')).not.toHaveClass('split-button-warning')
    expect(pageTables()).toHaveLength(1)
  })

  it('adds the first one from a plain Add Subscription, with no menu', async () => {
    api.eventSubscriptions.mockResolvedValue([])
    await show()
    const add = await within(toolbar()).findByRole('button', { name: /Add Subscription/ })
    expect(add).toHaveClass('btn', 'btn-primary')
    expect(within(toolbar()).queryByRole('button', { name: 'More subscription actions' })).toBeNull()
    expect(within(toolbar()).queryByRole('button', { name: /^Subscriptions/ })).toBeNull()
    fireEvent.click(add)
    expect(screen.getByRole('dialog', { name: 'Add Subscription' })).toBeInTheDocument()
  })

  it('warns that nothing is sent until the signing key is issued: amber in the toolbar, and in the dialog', async () => {
    api.notificationWebhook.mockResolvedValue({ ...SET_UP, signingKeyIssuedAt: null })
    await show()
    const subs = await within(toolbar()).findByRole('button', { name: /^Subscriptions \(/ })
    expect(subs.closest('.split-button')).toHaveClass('split-button-warning')
    expect(subs).toHaveAccessibleDescription('No event is sent until a signing key is issued.')
    const list = await openList()
    expect(list).toHaveTextContent('No event is sent until a signing key is issued.')
    fireEvent.click(within(list).getAllByRole('button', { name: 'Close' })[0])
    expect(within(await addOne()).getByTestId('subscription-unsigned')).toBeInTheDocument()
  })

  it('says what a new subscription still needs, and sends nothing until it has it', async () => {
    await show()
    const dialog = await addOne()
    pressHeld(dialog, 'Save Subscription', 'Give the subscription a name')
    expect(wrongIn(dialog)).toEqual(expect.arrayContaining(
      ['Give the subscription a name', 'Give the address to post to', 'Choose at least one event to send']))
    expect(api.saveEventSubscription).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'x'.repeat(81) } })
    expect(wrongIn(dialog)).toContain('A name is at most 80 characters')
  })

  it('offers every event, with its CloudEvents type', async () => {
    await show()
    const events = within(await addOne()).getByRole('group', { name: 'Events Sent' })
    expect(within(events).getAllByRole('checkbox')).toHaveLength(OUTBOX_EVENTS.length)
    expect(within(events).getByLabelText(/Device held in Quarantine/)).toBeInTheDocument()
    expect(events).toHaveTextContent('aber.gateway.credential_issued')
  })

  it('adds one, allowing its host first, and says it is sent from now on', async () => {
    api.patchSetting.mockResolvedValue({})
    api.saveEventSubscription.mockResolvedValue('s-3')
    await show()
    const dialog = await addOne()
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: '  MES  ' } })
    fireEvent.change(within(dialog).getByLabelText('Address'), { target: { value: 'https://MES.example.net/in/x' } })
    expect(within(dialog).getByTestId('subscription-host-unlisted')).toHaveTextContent('mes.example.net is not one of the webhook’s allowed hosts')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Allow It' }))
    expect(within(dialog).getByTestId('subscription-host-allowed')).toHaveTextContent('mes.example.net is added to the webhook’s allowed hosts when you save.')
    // Ticked out of order, saved in the vocabulary's.
    fireEvent.click(within(dialog).getByLabelText(/Device deleted/))
    fireEvent.click(within(dialog).getByLabelText(/Device added/))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save Subscription' })) })

    expect(api.patchSetting).toHaveBeenCalledWith('notifications.webhook_allowed_hosts', ['hooks.example.net', 'mes.example.net'])
    expect(api.saveEventSubscription).toHaveBeenCalledWith({
      id: null, name: 'MES', eventTypes: ['device.created', 'device.deleted'], url: 'https://MES.example.net/in/x',
    })
    expect(api.patchSetting.mock.invocationCallOrder[0]).toBeLessThan(api.saveEventSubscription.mock.invocationCallOrder[0])
    expect(showToast).toHaveBeenCalledWith('Subscription MES added. Its events are posted to it from now on.', 'success',
      { to: '/settings/notifications' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.eventSubscriptions).toHaveBeenCalledTimes(2)
  })

  it('opens one by its name over the list, keeps its address unless replaced, and changes its events', async () => {
    api.saveEventSubscription.mockResolvedValue('s-1')
    await show()
    fireEvent.click(within(await openList()).getByRole('button', { name: 'ERP' }))
    const dialog = screen.getByRole('dialog', { name: /Edit Subscription/ })
    expect(within(dialog).getByText('Stored in the vault')).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/Device archived/)).toBeChecked()
    pressHeld(dialog, 'Save Subscription', 'Nothing has changed.')
    expect(api.saveEventSubscription).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByLabelText(/Device archived/))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save Subscription' })) })
    expect(api.saveEventSubscription).toHaveBeenCalledWith({
      id: 's-1', name: 'ERP', eventTypes: ['device.created', 'device.deleted'], url: null,
    })
    expect(api.patchSetting).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('Subscription ERP saved.', 'success', { to: '/settings/notifications' })
    // Back on the list, read again.
    expect(screen.queryByRole('dialog', { name: /Edit Subscription/ })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Subscriptions' })).toBeInTheDocument()
    expect(api.eventSubscriptions).toHaveBeenCalledTimes(2)
  })

  it('keeps the dialog open with the database’s refusal', async () => {
    api.saveEventSubscription.mockRejectedValue(new Error("A subscription named 'ERP' already exists."))
    await show()
    const dialog = await addOne()
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'ERP' } })
    fireEvent.change(within(dialog).getByLabelText('Address'), { target: { value: 'https://hooks.example.net/x' } })
    fireEvent.click(within(dialog).getByLabelText(/Schema added/))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save Subscription' })) })
    expect(within(screen.getByRole('dialog')).getByText("A subscription named 'ERP' already exists.")).toBeInTheDocument()
    expect(within(screen.getByRole('dialog')).getByLabelText('Address')).toHaveValue('https://hooks.example.net/x')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('removes one after asking, and says what was dropped', async () => {
    api.removeEventSubscription.mockResolvedValue(3)
    await show()
    fireEvent.click(within(await openList()).getByRole('button', { name: 'ERP' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: /Edit Subscription/ })).getByRole('button', { name: 'Remove Subscription' }))
    const question = screen.getByRole('dialog', { name: /Remove Subscription/ })
    expect(question).toHaveTextContent('Delivery Log keeps every row.')
    expect(api.removeEventSubscription).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(question).getByRole('button', { name: 'Remove Subscription' })) })
    expect(api.removeEventSubscription).toHaveBeenCalledWith('s-1')
    expect(showToast).toHaveBeenCalledWith('Subscription ERP removed. 3 waiting events were dropped.', 'success',
      { to: '/settings/notifications' })
  })
})

describe('the delivery log', () => {
  it('lists an event beside an alert: the event, the subscription it went to, and what it was about', async () => {
    await show()
    fireEvent.click(within(toolbar()).getByRole('button', { name: /^Delivery Log/ }))
    const table = await within(screen.getByRole('dialog', { name: 'Delivery Log' })).findByRole('table')
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent))
      .toEqual(['Time', 'Event', 'Channel', 'About', 'Outcome', 'Attempts', 'Last error'])
    const rows = within(table).getAllByRole('row').slice(1)
    const cell = (i) => rows.map(r => within(r).getAllByRole('cell')[i].textContent)
    expect(cell(1)).toEqual(['Event', 'Event', 'Firing'])
    expect(cell(2)).toEqual(['ERP', 'A removed subscription', 'Webhook'])
    // What it was about is a link to the record, as the event left it, but for a deletion.
    expect(within(rows[0]).getByRole('link', { name: 'Device archived · Press 4' }))
      .toHaveAttribute('href', '/devices?search=dev-1&lifecycle=archived')
    expect(within(rows[1]).getByRole('link', { name: 'Gateway added · gw-1' })).toHaveAttribute('href', '/gateways?search=gw-1')
    expect(within(rows[2]).queryByRole('link')).toBeNull()
    expect(cell(4)).toEqual(['Sent', 'Not sent', 'Sent'])
  })
})

describe('a deleted record', () => {
  it('is named in the log, with no link', async () => {
    api.notificationDeliveries.mockResolvedValue([{ ...LOG[0], id: 'd-9',
      event_outbox: { type: 'device.deleted', entity_type: 'devices', entity_id: 'dev-1', subject_name: 'Press 4' } }])
    await show()
    fireEvent.click(within(toolbar()).getByRole('button', { name: /^Delivery Log/ }))
    const table = await within(screen.getByRole('dialog', { name: 'Delivery Log' })).findByRole('table')
    expect(within(table).getAllByText('Device deleted · Press 4').length).toBeGreaterThan(0)
    expect(within(table).queryByRole('link')).toBeNull()
  })
})

describe('the helpers', () => {
  it('names a subscription’s events in the vocabulary’s order, and a type it does not know as itself', () => {
    expect(subscriptionEvents(['schema.created', 'device.created'])).toBe('Device added, Schema added')
    expect(outboxEventLabel('device.exploded')).toBe('device.exploded')
  })

  it('says an event dropped was its subscription’s removal, and an event pruned is no longer kept', () => {
    expect(deliveryOutcome({ event: 'event', state: 'dropped' }).detail).toBe('Its subscription was removed before it was sent.')
    expect(deliverySubject({ event: 'event', event_outbox: null })).toBe('An event no longer kept')
    expect(deliveryChannel({ event: 'firing', channel: 'email' })).toBe('Email')
  })
})
