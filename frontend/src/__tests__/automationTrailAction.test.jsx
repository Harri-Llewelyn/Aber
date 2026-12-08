import React from 'react'
import { act, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { PERMISSION_UUIDS } from '../constants'
import { api } from '../api'

/**
 * An automation's View in Audit Trail is one of its drawer's acts: after Export and before Delete
 * Automation, drawn as the drawer's other actions are, and it opens the automation's own lane. A role
 * that may not read the trail has none, and a new automation, in its dialog, has no drawer yet.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      readAutomations: vi.fn(),
      get: vi.fn(),
    },
  }
})

const stored = {
  id: 'press-cycle-slow', alias: 'Press cycle slow', enabled: true,
  triggers: [{ trigger: 'threshold', device: '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13', metric: 'Press/CYCLE_TIME', above: 30 }],
  actions: [{ action: 'alert', severity: 'warning' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  api.readAutomations.mockResolvedValue({
    automations: [stored], devices: {}, rows: [{ id: 'row-7', key: stored.id, automation_triggers: [] }], active: [], history: [],
  })
  api.get.mockResolvedValue([])
})

const show = async ({ url = `/automations/${stored.id}`, permitted = () => true } = {}) => {
  window.history.replaceState(null, '', url)
  await act(async () => { render(<AutomationsTab showToast={vi.fn()} userRole="Shopfloor_Manager" hasPermission={permitted} />) })
}

const drawer = () => document.querySelector('.context-panel')
/** The drawer's actions, by the words each shows. */
const actions = () => [...drawer().querySelectorAll('.context-panel-actions .context-action')].map(el => el.textContent.trim())

describe("an automation's View in Audit Trail", () => {
  it('sits in the drawer after Export and before Delete Automation, drawn as the actions beside it', async () => {
    await show()
    const link = within(drawer()).getByRole('link', { name: /View in Audit Trail/ })
    expect(actions()).toEqual(['Edit YAML', 'Recent Firings', 'Disable', 'Export', 'View in Audit Trail', 'Delete Automation'])
    expect(link).toHaveClass('btn', 'btn-sm', 'btn-ghost', 'context-action')
    expect(link.querySelector('svg')).toHaveAttribute('width', '13')
    expect(link).toHaveAttribute('href', '/audit-trail?search=row-7&type=AUTOMATION')
  })

  it('is left out for a role that may not read the Audit Trail, and the drawer keeps its other acts', async () => {
    await show({ permitted: (p) => p !== PERMISSION_UUIDS.AUDIT_TRAIL_READ })
    expect(screen.queryByRole('link', { name: /View in Audit Trail/ })).toBeNull()
    expect(actions()).toEqual(['Edit YAML', 'Recent Firings', 'Disable', 'Export', 'Delete Automation'])
  })

  it('is nowhere for a new automation, which opens in its dialog with no drawer and no history yet', async () => {
    await show({ url: '/automations/new' })
    expect(drawer()).not.toHaveClass('context-panel-open')
    expect(screen.queryByRole('link', { name: /View in Audit Trail/ })).toBeNull()
  })
})
