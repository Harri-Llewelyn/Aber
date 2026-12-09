import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { automationEntries } from '../utils/automations'
import { api } from '../api'

/**
 * The Automations tab with blueprints (0376): `?blueprint=<id>` narrows the list to the automations made
 * from one, as `?entity=` narrows it to one device; such an automation's drawer says which blueprint it
 * is made from, opening it, and Detach From Blueprint keeps its rows and drops the link; Use Blueprint
 * opens the editor on a new one made from it, with its inputs to fill in; and Try Against History tries
 * one made from a blueprint as it expands, a refusal placed back on its input.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      readAutomations: vi.fn(),
      automationsDocument: vi.fn(),
      automationsForEntity: vi.fn(),
      findEntities: vi.fn(),
      detachAutomationBlueprint: vi.fn(),
      readAutomationBlueprint: vi.fn(),
      expandAutomationBlueprints: vi.fn(),
      backtestAutomation: vi.fn(),
      get: vi.fn(),
    },
  }
})

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getBoundingClientRect = () => rect
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} })
})

const LATHE = '3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13'
const MILL = '8f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b14'
const ROWS = [{ trigger: 'threshold', device: [LATHE, MILL], metric: 'Spindle/TEMP', above: 85 }]
const made = {
  id: 'lathes-hot', alias: 'Lathes hot', enabled: true,
  use_blueprint: { blueprint: 'bearing-hot', input: { machines: [LATHE, MILL], limit: 85 } },
  // Beside it, as api.readAutomations() puts them from `expanded`.
  triggers: ROWS, actions: [{ action: 'alert', severity: 'warning' }],
}
const whole = {
  id: 'press-slow', alias: 'Press cycle slow', enabled: true,
  triggers: [{ trigger: 'threshold', device: LATHE, metric: 'Press/CYCLE_TIME', above: 12 }], actions: [{ action: 'alert', severity: 'info' }],
}
const read = () => ({
  automations: [made, whole],
  devices: { [LATHE]: { name: 'Lathe 3', place: 'Cell 2' }, [MILL]: { name: 'Mill 1', place: null } },
  rows: [
    { id: 'row-made', key: made.id, automation_triggers: [], automation_blueprints: { key: 'bearing-hot', name: 'Bearing too hot' } },
    { id: 'row-whole', key: whole.id, automation_triggers: [], automation_blueprints: null },
  ],
  active: [], history: [],
})
const BLUEPRINT = {
  id: 'bb000000-0000-4000-8000-000000000001', key: 'bearing-hot', name: 'Bearing too hot', description: '',
  inputs: [
    { input: 'machines', name: 'Machines', selector: { device: { multiple: true } } },
    { input: 'limit', name: 'Limit', default: 80, selector: { number: {} } },
  ],
  triggers: [{ trigger: 'threshold', device: { '!input': 'machines' }, metric: 'Spindle/TEMP', above: { '!input': 'limit' } }],
  conditions: [], actions: [{ action: 'alert', severity: 'warning' }], automations: [{ key: made.id, alias: made.alias }],
}

const show = async ({ role = 'Shopfloor_Manager', toast = vi.fn(), url = '/automations' } = {}) => {
  window.history.replaceState(null, '', url)
  await act(async () => { render(<AutomationsTab showToast={toast} userRole={role} hasPermission={() => true} />) })
  return toast
}
const listed = () => [...document.querySelectorAll('tbody tr')].map(tr => tr.querySelector('.fit-name strong').textContent)
const drawer = () => document.querySelector('.context-panel')
const inDrawer = () => within(drawer())
const fieldOf = (label) => [...drawer().querySelectorAll('.context-field')].find(f => f.querySelector('dt').textContent.trim() === label)
const opened = () => [...document.querySelectorAll('dialog[open]')]
const top = () => within(opened().at(-1))
const editorView = () => EditorView.findFromDOM(document.querySelector('dialog[open] .automation-editor').shadowRoot.querySelector('.cm-editor'))

beforeEach(() => {
  vi.clearAllMocks()
  api.readAutomations.mockResolvedValue(read())
  api.automationsForEntity.mockResolvedValue([])
  api.findEntities.mockResolvedValue([])
  api.get.mockResolvedValue([])
  api.readAutomationBlueprint.mockResolvedValue(BLUEPRINT)
  api.automationsDocument.mockResolvedValue({
    automations: [{ id: made.id, alias: made.alias, enabled: true, use_blueprint: made.use_blueprint }],
    devices: read().devices,
  })
})
afterEach(() => { window.history.replaceState(null, '', '/') })

describe('the list, narrowed to a blueprint', () => {
  it('lists only the automations made from it, its name opening it, and clears like any filter', async () => {
    await show({ url: '/automations?blueprint=bearing-hot' })
    expect(listed()).toEqual(['Lathes hot'])
    const chip = document.querySelector('.automation-chip')
    expect(chip).toHaveTextContent('Made from Bearing too hot')
    expect(within(chip).getByRole('link', { name: 'Bearing too hot' })).toHaveAttribute('href', '/automations/blueprints?blueprint=bearing-hot')
    fireEvent.click(screen.getByRole('button', { name: 'Show every automation, not only those made from this blueprint' }))
    expect(listed()).toEqual(['Lathes hot', 'Press cycle slow'])
  })

  it('says what its rows watch, from the blueprint, as for any other', async () => {
    await show()
    expect(document.querySelector('tbody tr')).toHaveTextContent('Spindle/TEMP above 85 on 2 devices')
  })

  it('says so when none is made from it', async () => {
    await show({ url: '/automations?blueprint=spare' })
    expect(screen.getByText(/No automation is made from this blueprint/)).toBeInTheDocument()
  })
})

describe('an automation made from a blueprint, in its drawer', () => {
  it('says the blueprint it is made from, opening it on the Blueprints tab', async () => {
    await show({ url: '/automations/lathes-hot' })
    expect(within(fieldOf('Made From')).getByRole('link', { name: /Bearing too hot/ })).toHaveAttribute('href', '/automations/blueprints?blueprint=bearing-hot')
    // One written whole says nothing of a blueprint.
    cleanup()
    await show({ url: '/automations/press-slow' })
    expect(fieldOf('Made From')).toBeUndefined()
  })

  it('detaches it after asking: it keeps its rows, and the list is read again', async () => {
    api.detachAutomationBlueprint.mockResolvedValue(undefined)
    const toast = await show({ url: '/automations/lathes-hot' })
    fireEvent.click(inDrawer().getByRole('button', { name: 'Detach From Blueprint' }))
    expect(top().getByText(/keeps its triggers and actions as they are now/)).toBeInTheDocument()
    expect(api.detachAutomationBlueprint).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(top().getByRole('button', { name: 'Detach' })) })
    expect(api.detachAutomationBlueprint).toHaveBeenCalledWith('lathes-hot')
    expect(toast).toHaveBeenCalledWith("Automation 'Lathes hot' detached from its blueprint", 'success', { to: '/automations/lathes-hot' })
    expect(api.readAutomations.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('offers no Detach for one written whole, and holds it for a role that may not write', async () => {
    await show({ url: '/automations/press-slow' })
    expect(inDrawer().queryByRole('button', { name: 'Detach From Blueprint' })).toBeNull()
    cleanup()
    await show({ url: '/automations/lathes-hot', role: 'Operator' })
    expect(inDrawer().getByRole('button', { name: 'Detach From Blueprint' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('is written in Edit YAML as its use_blueprint, so editing it is editing its inputs', async () => {
    await show({ url: '/automations/lathes-hot?edit=1' })
    await waitFor(() => expect(editorView().state.doc.toString()).toContain('use_blueprint:'))
    expect(editorView().state.doc.toString()).not.toContain('triggers:')
    expect(editorView().state.doc.toString()).toContain(`        - ${LATHE} # Lathe 3 · Cell 2\n`)
  })
})

describe('Use Blueprint', () => {
  it('opens the editor on a new automation made from it, on a free id, with its inputs to fill in', async () => {
    await show({ url: '/automations/new?from=bearing-hot' })
    await waitFor(() => expect(editorView().state.doc.toString()).toContain('blueprint: bearing-hot'))
    expect(api.readAutomationBlueprint).toHaveBeenCalledWith('bearing-hot')
    const text = editorView().state.doc.toString()
    expect(text).toContain('- id: bearing-hot-1\n')
    expect(text).toContain('      machines: []\n')
    expect(text).toContain('      # limit: 80\n')
    expect(top().getByRole('heading', { level: 2 })).toHaveTextContent('Bearing too hot')
  })

  it('says so for a blueprint that is not there', async () => {
    api.readAutomationBlueprint.mockResolvedValue(null)
    await show({ url: '/automations/new?from=gone' })
    expect(await top().findByText(/No blueprint has the id/)).toHaveTextContent('gone')
  })
})

describe('Try Against History of one made from a blueprint', () => {
  const tried = {
    status: 'tried', from: '2026-11-26T12:00:00Z', to: '2026-12-03T12:00:00Z', minutes: 10081, every_seconds: 60, series: 1, read: 1,
    count: 0, seconds: 0, short: 0, still_firing: 0, short_seconds: 0, listed_at_most: 500, occurrences: [],
    near_misses: { count: 0, held_short: 0, within_a_minute: 0, listed: [] }, devices: [],
  }
  const expanded = {
    document: [{ id: made.id, alias: made.alias, enabled: true, triggers: ROWS, actions: made.actions }],
    uses: [{ index: 0, blueprint: 'bearing-hot', input: made.use_blueprint.input, reasons: [], paths: [{ from: '$[0].triggers[0].above', to: '$[0].use_blueprint.input.limit', blueprint: '$.blueprint.input.limit' }] }],
  }
  const tryIt = () => act(async () => { fireEvent.click(within(opened()[0]).getByRole('button', { name: /Try Against History/ })) })

  it('expands it first, as Save does, and tries the expanded automation', async () => {
    api.expandAutomationBlueprints.mockResolvedValue(expanded)
    api.backtestAutomation.mockResolvedValue(tried)
    await show({ url: '/automations/lathes-hot?edit=1' })
    await waitFor(() => expect(editorView().state.doc.toString()).toContain('use_blueprint:'))
    await tryIt()
    expect(api.expandAutomationBlueprints).toHaveBeenCalledWith([expect.objectContaining({ use_blueprint: made.use_blueprint })])
    expect(api.backtestAutomation).toHaveBeenCalledWith(expanded.document, expect.any(String), expect.any(String))
  })

  it('places a refusal of the expanded automation on the input it comes from', async () => {
    api.expandAutomationBlueprints.mockResolvedValue(expanded)
    api.backtestAutomation.mockResolvedValue({ status: 'refused', reasons: [{ path: '$[0].triggers[0].above', message: 'Too high for this metric.' }] })
    await show({ url: '/automations/lathes-hot?edit=1' })
    await waitFor(() => expect(editorView().state.doc.toString()).toContain('use_blueprint:'))
    await tryIt()
    const line = editorView().state.doc.toString().split('\n').findIndex(l => l.includes('limit: 85')) + 1
    expect(top().getByText('Too high for this metric.').closest('li')).toHaveTextContent(`Line ${line}`)
  })

  it('lists what the expansion refuses, and tries nothing', async () => {
    api.expandAutomationBlueprints.mockResolvedValue({
      document: [{ id: made.id, alias: made.alias }],
      uses: [{ index: 0, blueprint: 'bearing-hot', input: {}, reasons: [{ path: '$[0].use_blueprint.input.limit', message: '`limit` is a number, with no unit.' }], paths: [] }],
    })
    await show({ url: '/automations/lathes-hot?edit=1' })
    await waitFor(() => expect(editorView().state.doc.toString()).toContain('use_blueprint:'))
    await tryIt()
    expect(top().getByText('`limit` is a number, with no unit.')).toBeInTheDocument()
    expect(api.backtestAutomation).not.toHaveBeenCalled()
  })
})

describe('the list entries', () => {
  it('carry the blueprint each is made from, by its name where the row has it', () => {
    const [first, second] = automationEntries(read())
    expect(first.blueprint).toEqual({ key: 'bearing-hot', name: 'Bearing too hot' })
    expect(second.blueprint).toBeNull()
  })
})
