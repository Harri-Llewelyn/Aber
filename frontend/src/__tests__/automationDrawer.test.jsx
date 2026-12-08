import React from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { AUTOMATION_WRITE_TITLE } from '../utils/automations'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'

/**
 * One automation, in its drawer beside the list: its id, description, what it watches,
 * whether it is enabled, the devices it applies to and when it last fired, then what it is firing
 * now. A row opens it at its own address, and the list keeps its search. Its actions open its YAML and
 * its Recent Firings as dialogs, each at an address of its own; Disable and Enable act at once; Export
 * takes it alone; Delete asks for its name; and for a role that may not write, the writes are held
 * with who may.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      readAutomations: vi.fn(),
      automationsDocument: vi.fn(),
      setAutomationEnabled: vi.fn(),
      deleteAutomation: vi.fn(),
      get: vi.fn(),
    },
  }
})

const download = vi.hoisted(() => ({ blobs: [] }))
vi.mock('../utils/downloadBlob', () => ({ downloadBlob: (blob, name) => download.blobs.push({ blob, name }) }))

const LATHE = '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13'
const TRIGGER = 'aaaaaaaa-0000-4000-8000-000000000001'
const NOW = new Date('2026-11-09T12:00:00Z').getTime()

const stored = {
  id: 'lathe-3-spindle-hot', alias: 'Lathe 3 spindle bearing hot', description: 'Check the coolant.', enabled: true,
  triggers: [{ trigger: 'threshold', device: LATHE, metric: 'Spindle/BEARING_TEMPERATURE', above: 80, for: '5m' }],
  actions: [{ action: 'alert', severity: 'warning' }],
}
const other = {
  id: 'press-slow', alias: 'Press cycle slow', enabled: true,
  triggers: [{ trigger: 'threshold', device: LATHE, metric: 'Press/CYCLE_TIME', above: 30 }],
  actions: [{ action: 'alert', severity: 'info' }],
}
const devices = { [LATHE]: { name: 'Lathe 3', place: 'Cell 2 · Machining' } }
const FINGERPRINT = `condition:${TRIGGER}:${LATHE}:Spindle/BEARING_TEMPERATURE`

const alerts = {
  active: [{ id: 'f2', fingerprint: FINGERPRINT, entity_id: LATHE, severity: 'warning', starts_at: '2026-11-09T11:00:00Z' }],
  history: [
    {
      id: 'f2', fingerprint: FINGERPRINT, status: 'firing', ends_at: null,
      starts_at: '2026-11-09T11:00:00Z', entity_id: LATHE, sparkplug_id: 'devlathe', severity: 'warning',
      labels: { severity: 'warning', metric: 'Spindle/BEARING_TEMPERATURE' }, values: { value: 83.5, threshold: 80 },
    },
    {
      id: 'f1', fingerprint: FINGERPRINT, status: 'resolved',
      starts_at: '2026-11-08T08:00:00Z', ends_at: '2026-11-08T08:30:00Z', entity_id: LATHE, sparkplug_id: 'devlathe', severity: 'critical',
      labels: { severity: 'critical' }, values: { value: 81, threshold: 80 },
    },
    // Another automation's alert: not this one's firing.
    {
      id: 'f9', fingerprint: `condition:bbbbbbbb-0000-4000-8000-000000000002:${LATHE}:Press/CYCLE_TIME`, status: 'resolved',
      starts_at: '2026-11-08T07:00:00Z', ends_at: '2026-11-08T07:30:00Z', entity_id: LATHE, severity: 'critical', labels: {}, values: {},
    },
  ],
}

/** What the list reads: the two automations, their rows and the alerts. */
const listed = ({ automation = stored, ...extra } = {}) => ({
  automations: [automation, other],
  devices,
  rows: [
    { id: 'row-1', key: automation.id, updated_at: '2026-11-01T00:00:00Z', automation_triggers: [{ id: TRIGGER, is_archived: false }] },
    { id: 'row-2', key: other.id, updated_at: '2026-11-01T00:00:00Z', automation_triggers: [{ id: 'bbbbbbbb-0000-4000-8000-000000000002', is_archived: false }] },
  ],
  ...alerts,
  ...extra,
})

const show = async ({ role = 'Shopfloor_Manager', toast = vi.fn(), url = '/automations/lathe-3-spindle-hot', permitted = () => true } = {}) => {
  window.history.replaceState(null, '', url)
  await act(async () => { render(<AutomationsTab showToast={toast} userRole={role} hasPermission={permitted} />) })
  return toast
}

const drawer = () => document.querySelector('.context-panel')
const inDrawer = () => within(drawer())
const isOpen = () => drawer().classList.contains('context-panel-open')
const fieldOf = (label) => [...drawer().querySelectorAll('.context-field')].find(f => f.querySelector('dt').textContent.trim() === label)
/** The topmost open dialog: a question opens over the dialog it asks about. */
const top = () => within([...document.querySelectorAll('dialog[open]')].at(-1))
const rowOf = (alias) => screen.getByText(alias, { selector: '.fit-name strong *, .fit-name strong' }).closest('tr')

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  download.blobs.length = 0
  api.readAutomations.mockResolvedValue(listed())
  api.automationsDocument.mockResolvedValue({ automations: [stored], devices })
  api.get.mockResolvedValue([])
  api.setAutomationEnabled.mockResolvedValue({})
  api.deleteAutomation.mockResolvedValue(undefined)
})
afterEach(() => { vi.useRealTimers() })

describe('a row of the list', () => {
  it('opens the automation in a drawer beside the list, at its own address, and keeps the search', async () => {
    await show({ url: '/automations?search=lathe' })
    expect(isOpen()).toBe(false)
    fireEvent.click(rowOf('Lathe 3 spindle bearing hot'))
    expect(window.location.pathname).toBe('/automations/lathe-3-spindle-hot')
    expect(window.location.search).toBe('?search=lathe')
    expect(isOpen()).toBe(true)
    expect(rowOf('Lathe 3 spindle bearing hot')).toHaveClass('row-selected')
    // The list is still there beside it.
    expect(screen.getByRole('table', { name: /Automations, with what each watches/ })).toBeInTheDocument()
  })

  it('closes it on a second press, or by its close, and the list keeps its search', async () => {
    await show({ url: '/automations/lathe-3-spindle-hot?search=lathe' })
    expect(isOpen()).toBe(true)
    fireEvent.click(rowOf('Lathe 3 spindle bearing hot'))
    expect(window.location.pathname).toBe('/automations')
    expect(window.location.search).toBe('?search=lathe')
    fireEvent.click(rowOf('Lathe 3 spindle bearing hot'))
    fireEvent.click(inDrawer().getByRole('button', { name: /^Close/ }))
    expect(`${window.location.pathname}${window.location.search}`).toBe('/automations?search=lathe')
  })

  it('opens on Enter, as a row that selects does', async () => {
    await show({ url: '/automations' })
    fireEvent.keyDown(rowOf('Press cycle slow'), { key: 'Enter' })
    expect(window.location.pathname).toBe('/automations/press-slow')
  })

  it('leaves the switch and the tick to themselves: neither opens the drawer', async () => {
    await show({ url: '/automations' })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Lathe 3 spindle bearing hot' }))
    expect(window.location.pathname).toBe('/automations')
  })
})

describe('the drawer', () => {
  it('shows its id, description, what it watches, whether it is on, what it applies to and when it last fired', async () => {
    await show()
    expect(drawer()).toHaveAttribute('aria-label', 'Lathe 3 spindle bearing hot automation details')
    const labels = [...drawer().querySelectorAll('.context-field dt')].map(dt => dt.textContent.trim())
    expect(labels).toEqual(['Automation ID', 'Description', 'Watches', 'Enabled', 'Applies To', 'Last Fired'])
    expect(inDrawer().getByRole('button', { name: 'Copy automation id lathe-3-spindle-hot' })).toBeInTheDocument()
    expect(fieldOf('Description')).toHaveTextContent('Check the coolant.')
    expect(fieldOf('Watches')).toHaveTextContent('Spindle/BEARING_TEMPERATURE')
    expect(fieldOf('Watches')).toHaveTextContent('Lathe 3')
    expect(fieldOf('Enabled')).toHaveTextContent('On')
    expect(within(fieldOf('Applies To')).getByRole('link', { name: /Lathe 3/ })).toHaveAttribute('href', `/devices?search=${LATHE}`)
    expect(fieldOf('Last Fired')).toHaveTextContent('1h ago')
  })

  it('says Site-wide where a trigger names no device, as the device page does', async () => {
    const siteWide = { ...stored, triggers: [{ trigger: 'threshold', metric: 'Spindle/BEARING_TEMPERATURE', above: 80 }] }
    api.readAutomations.mockResolvedValue(listed({ automation: siteWide }))
    await show()
    expect(fieldOf('Applies To')).toHaveTextContent('Site-wide')
    expect(within(fieldOf('Applies To')).queryByRole('link')).toBeNull()
  })

  it('lists what it is firing now, a row an alert, with its severity, device and metric', async () => {
    await show()
    const firing = inDrawer().getByRole('region', { name: 'Firing now' })
    const items = within(firing).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveTextContent('Warning')
    expect(within(items[0]).getByRole('link', { name: 'Lathe 3' })).toHaveAttribute('href', `/devices?search=${LATHE}`)
    expect(items[0]).toHaveTextContent('Spindle/BEARING_TEMPERATURE · Started 1h ago')
    // Acknowledge comes from App's live alerts and who is looking (AlertActs); outside App, none.
    expect(within(firing).queryByRole('button')).toBeNull()
  })

  it('says Not firing when it raises nothing', async () => {
    api.readAutomations.mockResolvedValue(listed({ active: [], history: [] }))
    await show()
    expect(inDrawer().getByRole('region', { name: 'Firing now' })).toHaveTextContent('Not firing')
    expect(fieldOf('Last Fired')).toHaveTextContent('Never')
  })

  it('says so over the list, with no drawer, when no automation has the id', async () => {
    await show({ url: '/automations/gone' })
    expect(screen.getByRole('status')).toHaveTextContent('No automation has the id gone. It may have been deleted.')
    expect(isOpen()).toBe(false)
    expect(screen.getByRole('table', { name: /Automations, with what each watches/ })).toBeInTheDocument()
  })

  it('opens an automation whose id is `new` with ?open=1, where /automations/new is the starter', async () => {
    api.readAutomations.mockResolvedValue(listed({ automation: { ...stored, id: 'new' } }))
    await show({ url: '/automations/new?open=1' })
    expect(isOpen()).toBe(true)
    expect(inDrawer().getByRole('button', { name: 'Copy automation id new' })).toBeInTheDocument()
    expect(document.querySelector('dialog[open]')).toBeNull()
  })
})

describe('its dialogs, each at an address of its own', () => {
  it('opens Edit YAML over the drawer, and its close goes back to the drawer', async () => {
    await show()
    await act(async () => { fireEvent.click(inDrawer().getByRole('button', { name: 'Edit YAML' })) })
    expect(window.location.search).toBe('?edit=1')
    expect(top().getByRole('heading', { level: 2 })).toHaveTextContent(/Edit YAML/)
    expect(api.automationsDocument).toHaveBeenCalledWith(['lathe-3-spindle-hot'])
    fireEvent.click(top().getAllByRole('button', { name: /Cancel/ }).at(-1))
    expect(window.location.pathname).toBe('/automations/lathe-3-spindle-hot')
    expect(window.location.search).toBe('')
    expect(isOpen()).toBe(true)
  })

  it('lists its recent firings in a dialog, with their labels and values, and leaves out another automation\'s', async () => {
    await show()
    fireEvent.click(inDrawer().getByRole('button', { name: 'Recent Firings' }))
    expect(window.location.search).toBe('?firings=1')
    const d = top()
    expect(d.getByRole('heading', { level: 2 })).toHaveTextContent(/Recent Firings/)
    expect(d.getByRole('heading', { level: 2 })).toHaveTextContent(/Lathe 3 spindle bearing hot/)
    const rows = d.getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Lathe 3')
    expect(rows[0]).toHaveTextContent('Spindle/BEARING_TEMPERATURE')
    expect(rows[0]).toHaveTextContent('Firing · 1 h so far')
    expect(rows[0]).toHaveTextContent('severity=warning, metric=Spindle/BEARING_TEMPERATURE')
    expect(rows[0]).toHaveTextContent('value=83.5, threshold=80')
    expect(rows[1]).toHaveTextContent('Ended · 30 min')
    expect(within(rows[0]).getByRole('link', { name: 'Lathe 3' })).toHaveAttribute('href', `/devices?search=${LATHE}`)
    expect(d.getByRole('link', { name: 'Alert history' })).toHaveAttribute('href', '/history/alerts')
  })

  it('sorts the firings by the column chosen', async () => {
    await show({ url: '/automations/lathe-3-spindle-hot?firings=1' })
    const d = top()
    const severities = () => d.getAllByRole('row').slice(1).map(r => r.querySelectorAll('td')[3].textContent)
    expect(severities()).toEqual(['Warning', 'Critical'])
    fireEvent.click(d.getByRole('button', { name: 'Severity' }))
    expect(severities()).toEqual(['Critical', 'Warning'])
  })

  it('says when it has not fired yet', async () => {
    api.readAutomations.mockResolvedValue(listed({ active: [], history: [] }))
    await show({ url: '/automations/lathe-3-spindle-hot?firings=1' })
    expect(top().getByText('This automation has not fired yet.')).toBeInTheDocument()
  })
})

describe('Delete', () => {
  const typeName = () => fireEvent.change(top().getByLabelText('Type the automation name to confirm'),
    { target: { value: 'Lathe 3 spindle bearing hot' } })

  it('asks first, naming the automation, and the confirm repeats the act', async () => {
    await show()
    fireEvent.click(inDrawer().getByRole('button', { name: 'Delete Automation' }))
    const d = top()
    expect(d.getByText('Lathe 3 spindle bearing hot', { selector: 'strong' })).toBeInTheDocument()
    expect(d.getByText(/open alerts resolve/)).toBeInTheDocument()
    expect(api.deleteAutomation).not.toHaveBeenCalled()
    typeName()
    await act(async () => { fireEvent.click(d.getByRole('button', { name: 'Delete Automation' })) })
    expect(api.deleteAutomation).toHaveBeenCalledWith('lathe-3-spindle-hot')
  })

  it('ends with a toast and the list, read again, with the drawer closed', async () => {
    const toast = await show({ url: '/automations/lathe-3-spindle-hot?search=lathe' })
    fireEvent.click(inDrawer().getByRole('button', { name: 'Delete Automation' }))
    typeName()
    await act(async () => { fireEvent.click(top().getByRole('button', { name: 'Delete Automation' })) })
    expect(toast).toHaveBeenCalledWith("Automation 'Lathe 3 spindle bearing hot' deleted", 'success', { to: '/automations' })
    expect(`${window.location.pathname}${window.location.search}`).toBe('/automations?search=lathe')
    expect(api.readAutomations.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the dialog open with the refusal when the database refuses', async () => {
    api.deleteAutomation.mockRejectedValue(new Error('Only a Shopfloor Manager or an Administrator may delete an automation.'))
    await show()
    fireEvent.click(inDrawer().getByRole('button', { name: 'Delete Automation' }))
    typeName()
    await act(async () => { fireEvent.click(top().getByRole('button', { name: 'Delete Automation' })) })
    expect(document.querySelector('.modal-error')).toHaveTextContent('Only a Shopfloor Manager or an Administrator may delete an automation.')
    expect(window.location.pathname).toBe('/automations/lathe-3-spindle-hot')
  })

  it('can be cancelled', async () => {
    await show()
    fireEvent.click(inDrawer().getByRole('button', { name: 'Delete Automation' }))
    fireEvent.click(top().getByRole('button', { name: 'Cancel' }))
    expect(api.deleteAutomation).not.toHaveBeenCalled()
    expect(document.querySelector('dialog[open]')).toBeNull()
  })
})

describe('Disable, Enable and Export', () => {
  it('disables at once, with a toast that links to it, and reads the list again', async () => {
    const toast = await show()
    await act(async () => { fireEvent.click(inDrawer().getByRole('button', { name: 'Disable' })) })
    expect(api.setAutomationEnabled).toHaveBeenCalledWith('lathe-3-spindle-hot', false)
    expect(toast).toHaveBeenCalledWith("Automation 'Lathe 3 spindle bearing hot' disabled", 'success', { to: '/automations/lathe-3-spindle-hot' })
    expect(api.readAutomations).toHaveBeenCalledTimes(2)
  })

  it('offers Enable for a disabled one', async () => {
    api.readAutomations.mockResolvedValue(listed({ automation: { ...stored, enabled: false } }))
    const toast = await show()
    expect(fieldOf('Enabled')).toHaveTextContent('Off')
    await act(async () => { fireEvent.click(inDrawer().getByRole('button', { name: 'Enable' })) })
    expect(api.setAutomationEnabled).toHaveBeenCalledWith('lathe-3-spindle-hot', true)
    expect(toast).toHaveBeenCalledWith("Automation 'Lathe 3 spindle bearing hot' enabled", 'success', { to: '/automations/lathe-3-spindle-hot' })
  })

  it('exports this automation alone, as automations.yaml', async () => {
    const toast = await show()
    await act(async () => { fireEvent.click(inDrawer().getByRole('button', { name: 'Export' })) })
    expect(api.automationsDocument).toHaveBeenLastCalledWith(['lathe-3-spindle-hot'])
    expect(download.blobs[0].name).toBe('automations.yaml')
    expect(await download.blobs[0].blob.text()).toContain('- id: lathe-3-spindle-hot')
    expect(toast).toHaveBeenCalledWith('Exported 1 automation to automations.yaml', 'success')
  })
})

describe('for a role that may not write', () => {
  it('holds Disable and Delete, saying who may, and leaves reading, Recent Firings and Export open', async () => {
    await show({ role: 'Operator' })
    for (const name of ['Disable', 'Delete Automation']) {
      const button = inDrawer().getByRole('button', { name })
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(tooltipOf(button)).toBe(AUTOMATION_WRITE_TITLE)
    }
    fireEvent.click(inDrawer().getByRole('button', { name: 'Delete Automation' }))
    expect(document.querySelector('dialog[open]')).toBeNull()
    for (const name of ['Edit YAML', 'Recent Firings', 'Export']) expect(inDrawer().getByRole('button', { name })).toBeEnabled()
  })
})
