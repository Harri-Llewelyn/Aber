import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { ToastStack } from '../components/common/Toast'
import { NotificationHistory } from '../components/common/NotificationHistory'
import { useToast, isSafeDestination, HISTORY_STORAGE_KEY } from '../hooks/useToast'
import { GRAFANA_URL, grafanaAlertUrl } from '../constants'

/**
 * No toast and no history row leads outside the dashboard. A destination that is not a path in
 * this app is refused as the message comes in and as the history is read back, so the message
 * shows as plain text. Grafana's own addresses are refused like any other site's.
 */

const OUTSIDE = [
  ['an http address', 'http://evil.example/devices'],
  ['an https address', 'https://evil.example/devices'],
  ['the configured Grafana', GRAFANA_URL],
  ["a Grafana rule's address", grafanaAlertUrl({ rule_uid: 'aber-job-failed' })],
  ['a protocol-relative address', '//evil.example/devices'],
  ['a javascript: value', 'javascript:alert(1)'],
  ['a javascript: value in capitals', 'JAVASCRIPT:alert(1)']
]

let hook
function Harness() {
  hook = useToast()
  return <ToastStack toasts={hook.toasts} onDismiss={hook.dismissToast} onExpire={hook.expireToast} />
}
const toastFor = (text) => screen.getByText(text).closest('.toast')

beforeEach(() => {
  window.sessionStorage.clear()
  window.history.pushState({}, '', '/site-map')
})
afterEach(() => {
  window.sessionStorage.clear()
})

describe('a toast leads only inside the dashboard', () => {
  it.each(OUTSIDE)('refuses %s', (_, to) => {
    expect(isSafeDestination(to)).toBe(false)
  })

  it.each(OUTSIDE)('shows a toast given %s as plain text, and records no destination', (_, to) => {
    render(<Harness />)
    act(() => { hook.showToast('Belt Slip', 'warning', { to }) })
    expect(within(toastFor('Belt Slip')).queryByRole('link')).toBeNull()
    expect(hook.toasts[0]).not.toHaveProperty('to')
    expect(hook.history[0]).not.toHaveProperty('to')
  })

  it.each(OUTSIDE)('lists a stored entry with %s as plain text', (_, to) => {
    window.sessionStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify([
      { id: 1, msg: 'Belt Slip', type: 'warning', group: 'warning', to, at: Date.now(), read: true, count: 1 }
    ]))
    function History() {
      const { history } = useToast()
      return <NotificationHistory entries={history} />
    }
    render(<History />)
    fireEvent.click(screen.getByRole('button', { name: /^notifications/i }))
    const panel = screen.getByRole('dialog', { name: 'Notifications' })
    expect(within(panel).getByText('Belt Slip')).toBeInTheDocument()
    expect(within(panel).queryByRole('link')).toBeNull()
  })

  it('keeps a path in this app, as a link that opens in this tab', () => {
    render(<Harness />)
    act(() => { hook.showToast("Cell 'Bay 3' saved", 'success', { to: '/cells?search=c1' }) })
    const link = within(toastFor("Cell 'Bay 3' saved")).getByRole('link', { name: /Bay 3/ })
    expect(link).toHaveAttribute('href', '/cells?search=c1')
    expect(link).not.toHaveAttribute('target')
    expect(hook.history[0].to).toBe('/cells?search=c1')
  })
})
