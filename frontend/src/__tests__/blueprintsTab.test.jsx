import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { AUTOMATION_WRITE_TITLE } from '../utils/automations'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'

/**
 * The Blueprints tab of the Automations page (0376): one rule with inputs, used for many machines. A row
 * says the blueprint's name and id, its description, its inputs and the automations made from it, as
 * chips that open each, past a handful "and N more" opening the Automations tab on all of them. A row
 * opens its drawer (#1223): its id, its description, its inputs, the automations made from it, its
 * file read-only in the editor, then Use Blueprint, View in Automations, Export, View in Audit Trail and
 * Delete Blueprint, which is held while an automation is made from it. Upload previews a file, saying
 * what a change does to the automations made from it, before it saves. A role that may not write has
 * every write held, with who may.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      readAutomationBlueprints: vi.fn(),
      readAutomationBlueprint: vi.fn(),
      applyAutomationBlueprint: vi.fn(),
      deleteAutomationBlueprint: vi.fn(),
      readAutomations: vi.fn(),
      get: vi.fn(),
    },
  }
})

const download = vi.hoisted(() => ({ blobs: [] }))
vi.mock('../utils/downloadBlob', () => ({ downloadBlob: (blob, name) => download.blobs.push({ blob, name }) }))

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getBoundingClientRect = () => rect
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} })
})

const USES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf'].map(a => ({ key: a.toLowerCase(), alias: `${a} bearing hot` }))
const HOT = {
  id: 'bb000000-0000-4000-8000-000000000001', key: 'bearing-hot', name: 'Bearing too hot', description: 'A bearing over its limit for a while.',
  inputs: [
    { input: 'machines', name: 'Machines', selector: { device: { multiple: true } } },
    { input: 'limit', name: 'Limit', default: 80, selector: { number: { min: 0 } } },
  ],
  triggers: [{ trigger: 'threshold', device: { '!input': 'machines' }, metric: 'Spindle/TEMP', above: { '!input': 'limit' } }],
  conditions: [],
  actions: [{ action: 'alert', severity: 'warning' }],
  created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-02T09:00:00Z',
  automations: USES,
}
const SPARE = { ...HOT, id: 'bb000000-0000-4000-8000-000000000002', key: 'spare', name: 'Spare rule', description: '', automations: [] }

const show = async ({ role = 'Shopfloor_Manager', toast = vi.fn(), url = '/automations/blueprints', trail = true } = {}) => {
  window.history.replaceState(null, '', url)
  await act(async () => { render(<AutomationsTab showToast={toast} userRole={role} hasPermission={() => trail} />) })
  await waitFor(() => expect(document.querySelector('table')).toBeTruthy())
  return toast
}
const row = (name) => screen.getByText(name, { selector: 'tbody strong *, tbody strong' }).closest('tr')
const drawer = () => document.querySelector('.context-panel')
const inDrawer = () => within(drawer())
const fieldOf = (label) => [...drawer().querySelectorAll('.context-field')].find(f => f.querySelector('dt').textContent.trim() === label)
const top = () => within([...document.querySelectorAll('dialog[open]')].at(-1))

beforeEach(() => {
  vi.clearAllMocks()
  download.blobs.length = 0
  api.readAutomationBlueprints.mockResolvedValue([HOT, SPARE])
  api.readAutomationBlueprint.mockImplementation(async key => [HOT, SPARE].find(b => b.key === key) ?? null)
  api.get.mockResolvedValue([])
})
afterEach(() => { window.history.replaceState(null, '', '/') })

describe('the list', () => {
  it('is the second tab of the Automations page, between the automations and the built-in alerts', async () => {
    await show()
    const tabs = [...document.querySelectorAll('.tab-strip a, [role="tablist"] a')].map(a => a.textContent)
    expect(tabs).toEqual(['Automations', 'Blueprints', 'Built-in'])
    expect(screen.getByRole('link', { name: 'Blueprints' })).toHaveAttribute('aria-current', 'page')
  })

  it('says each blueprint by its name and id, its description and its inputs', async () => {
    await show()
    expect(row('Bearing too hot')).toHaveTextContent('bearing-hot')
    expect(row('Bearing too hot')).toHaveTextContent('A bearing over its limit for a while.')
    expect(row('Bearing too hot')).toHaveTextContent('Machines, Limit')
  })

  it('names the automations made from each as links, then "and N more" to the Automations tab on all of them', async () => {
    await show()
    const cell = row('Bearing too hot').lastElementChild
    expect(within(cell).getByRole('link', { name: /Alpha bearing hot/ })).toHaveAttribute('href', '/automations/alpha')
    const more = within(cell).getByRole('link', { name: /and \d+ more automations/ })
    expect(more).toHaveAttribute('href', '/automations?blueprint=bearing-hot')
    // One made from none says so by its absence alone.
    expect(within(row('Spare rule').lastElementChild).queryByRole('link')).toBeNull()
  })

  it('narrows to what a search names, by name, id, input or an automation made from it', async () => {
    window.history.replaceState(null, '', '/automations/blueprints?search=foxtrot')
    await act(async () => { render(<AutomationsTab showToast={vi.fn()} userRole="Operator" hasPermission={() => true} />) })
    await waitFor(() => expect(row('Bearing too hot')).toBeTruthy())
    expect(screen.queryByText('Spare rule')).toBeNull()
  })

  it('says how to add one when there is none: no blueprint ships with Aber', async () => {
    api.readAutomationBlueprints.mockResolvedValue([])
    window.history.replaceState(null, '', '/automations/blueprints')
    await act(async () => { render(<AutomationsTab showToast={vi.fn()} userRole="Shopfloor_Manager" hasPermission={() => true} />) })
    expect(await screen.findByText(/No blueprint yet/)).toHaveTextContent('the Automations reference has example files')
  })
})

describe('the drawer', () => {
  it('opens from the row at ?blueprint=, with its id, description, inputs and the automations made from it', async () => {
    await show()
    fireEvent.click(row('Bearing too hot'))
    expect(window.location.search).toBe('?blueprint=bearing-hot')
    expect(drawer()).toHaveClass('context-panel-open')
    const labels = [...drawer().querySelectorAll('.context-field dt')].map(dt => dt.textContent.trim())
    expect(labels.slice(0, 2)).toEqual(['Blueprint ID', 'Description'])
    expect(fieldOf('Inputs')).toHaveTextContent('Machines (machines): several devices.')
    expect(fieldOf('Inputs')).toHaveTextContent('Limit (limit): a number of at least 0. Left out, it is 80.')
    expect(within(fieldOf('Used By')).getAllByRole('link', { name: /bearing hot/ })).toHaveLength(5)
    expect(within(fieldOf('Used By')).getByRole('link', { name: 'and 2 more automations' })).toHaveAttribute('href', '/automations?blueprint=bearing-hot')
  })

  it('shows its file, read-only, in the editor, `!input` where an input goes', async () => {
    await show({ url: '/automations/blueprints?blueprint=bearing-hot' })
    const view = EditorView.findFromDOM(drawer().querySelector('.automation-editor').shadowRoot.querySelector('.cm-editor'))
    expect(view.state.readOnly).toBe(true)
    expect(view.state.doc.toString()).toContain('    above: !input limit\n')
  })

  it('offers Use Blueprint, View in Automations, Export, View in Audit Trail and Delete Blueprint, in that order', async () => {
    await show({ url: '/automations/blueprints?blueprint=spare' })
    const actions = [...drawer().querySelectorAll('.context-panel-actions .context-action')].map(a => a.textContent.trim())
    expect(actions).toEqual(['Use Blueprint', 'View in Automations', 'Export', 'View in Audit Trail', 'Delete Blueprint'])
    expect(inDrawer().getByRole('link', { name: /View in Automations/ })).toHaveAttribute('href', '/automations?blueprint=spare')
    fireEvent.click(inDrawer().getByRole('button', { name: 'Use Blueprint' }))
    expect(`${window.location.pathname}${window.location.search}`).toBe('/automations/new?from=spare')
  })

  it('exports its file as <id>.yaml, which applies back as it is', async () => {
    const toast = await show({ url: '/automations/blueprints?blueprint=bearing-hot' })
    fireEvent.click(inDrawer().getByRole('button', { name: 'Export' }))
    expect(download.blobs[0].name).toBe('bearing-hot.yaml')
    const text = await download.blobs[0].blob.text()
    expect(text).toContain('blueprint:\n  id: bearing-hot\n')
    expect(toast).toHaveBeenCalledWith("Exported blueprint 'Bearing too hot' to bearing-hot.yaml", 'success')
  })

  it('holds Delete Blueprint while an automation is made from it, saying what to do first', async () => {
    await show({ url: '/automations/blueprints?blueprint=bearing-hot' })
    const button = inDrawer().getByRole('button', { name: 'Delete Blueprint' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(tooltipOf(button)).toBe('7 automations are made from it. Detach them from it, or delete them, first')
    fireEvent.click(button)
    expect(document.querySelector('dialog[open]')).toBeNull()
  })

  it('deletes one no automation is made from, after its name is typed, and closes', async () => {
    const toast = await show({ url: '/automations/blueprints?blueprint=spare' })
    fireEvent.click(inDrawer().getByRole('button', { name: 'Delete Blueprint' }))
    fireEvent.change(top().getByLabelText('Type the blueprint name to confirm'), { target: { value: 'Spare rule' } })
    await act(async () => { fireEvent.click(top().getByRole('button', { name: 'Delete Blueprint' })) })
    expect(api.deleteAutomationBlueprint).toHaveBeenCalledWith('spare')
    expect(toast).toHaveBeenCalledWith("Blueprint 'Spare rule' deleted", 'success', { to: '/automations/blueprints' })
    expect(window.location.search).toBe('')
  })
})

describe('Upload', () => {
  const file = (text) => new File([text], 'bearing-hot.yaml', { type: 'application/yaml' })
  const TEXT = 'blueprint:\n  id: bearing-hot\n  name: Bearing too hot\n  input:\n    limit:\n      selector:\n        number: {}\ntriggers:\n  - trigger: threshold\n    device: []\n    metric: Spindle/TEMP\n    above: !input limit\nactions:\n  - action: alert\n    severity: critical\n'
  const choose = async (text) => {
    fireEvent.click(screen.getByRole('button', { name: /Upload/ }))
    await act(async () => { fireEvent.change(screen.getByTestId('blueprint-file'), { target: { files: [file(text)] } }) })
  }
  const changed = [{
    index: 0, key: 'bearing-hot', status: 'changed', id: HOT.id, changes: ['actions'], reasons: [],
    uses: [
      { key: 'alpha', alias: 'Alpha bearing hot', status: 'changed', changes: ['actions'], reasons: [] },
      { key: 'bravo', alias: 'Bravo bearing hot', status: 'changed', changes: ['actions'], reasons: [] },
      { key: 'charlie', alias: 'Charlie bearing hot', status: 'unchanged', changes: [], reasons: [] },
    ],
  }]

  it('sends the file as JSON, `!input` as {"!input": name}, and says what the change does to each automation made from it first', async () => {
    api.applyAutomationBlueprint.mockResolvedValue(changed)
    await show()
    await choose(TEXT)
    expect(api.applyAutomationBlueprint).toHaveBeenCalledWith(expect.objectContaining({
      triggers: [expect.objectContaining({ above: { '!input': 'limit' } })],
    }), true)
    const d = top()
    expect(d.getByRole('status', { name: '' })).toBeTruthy()
    expect(d.getByText('This changes 2 automations. 1 other made from it stays as it is.')).toBeInTheDocument()
    const listed = within(d.getByRole('list', { name: /as the change leaves them/ }))
    expect(listed.getByRole('link', { name: /Alpha bearing hot/ })).toHaveAttribute('href', '/automations/alpha')
    expect(listed.queryByText('Charlie bearing hot')).toBeNull()
    expect(api.applyAutomationBlueprint).toHaveBeenCalledTimes(1)
  })

  it('saves on confirm, with a toast that links to the blueprint, and opens it', async () => {
    api.applyAutomationBlueprint.mockResolvedValue(changed)
    const toast = await show()
    await choose(TEXT)
    await act(async () => { fireEvent.click(top().getByRole('button', { name: 'Save Blueprint' })) })
    expect(api.applyAutomationBlueprint).toHaveBeenLastCalledWith(expect.any(Object), false)
    expect(toast).toHaveBeenCalledWith("Blueprint 'Bearing too hot' changed, and 2 automations made from it", 'success', { to: '/automations/blueprints?blueprint=bearing-hot' })
    expect(window.location.search).toBe('?blueprint=bearing-hot')
  })

  it('shows a refused change on the lines of the blueprint that cause it, naming each automation, and saves nothing', async () => {
    api.applyAutomationBlueprint.mockResolvedValue([{
      index: 0, key: 'bearing-hot', status: 'refused', id: HOT.id, changes: [],
      reasons: [{ path: '$.blueprint.input.limit', message: 'Alpha bearing hot (alpha): `limit` needs a value: the blueprint gives it no default.' }],
      uses: [{ key: 'alpha', alias: 'Alpha bearing hot', status: 'refused', changes: [], reasons: [] }],
    }])
    await show()
    await choose(TEXT)
    const d = top()
    expect(d.getByText(/Alpha bearing hot \(alpha\): `limit` needs a value/).closest('li')).toHaveTextContent('Line 5')
    expect(d.getByText('It would leave 1 automation made from it refused, so it cannot be saved as it is.')).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Save Blueprint' }))
    expect(api.applyAutomationBlueprint).toHaveBeenCalledTimes(1)
  })
})

describe('for a role that may not write', () => {
  it('holds Upload, Use Blueprint and Delete Blueprint, saying who may, and leaves reading and Export open', async () => {
    await show({ role: 'Operator', url: '/automations/blueprints?blueprint=spare' })
    const upload = screen.getByRole('button', { name: /Upload/ })
    expect(upload).toHaveAttribute('aria-disabled', 'true')
    expect(tooltipOf(upload)).toBe(AUTOMATION_WRITE_TITLE)
    for (const name of ['Use Blueprint', 'Delete Blueprint']) {
      const button = inDrawer().getByRole('button', { name })
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(tooltipOf(button)).toBe(AUTOMATION_WRITE_TITLE)
    }
    expect(inDrawer().getByRole('button', { name: 'Export' })).toBeEnabled()
  })

  it('leaves View in Audit Trail out for a role that does not read the trail', async () => {
    await show({ url: '/automations/blueprints?blueprint=spare', trail: false })
    expect(inDrawer().queryByRole('link', { name: /View in Audit Trail/ })).toBeNull()
  })
})
