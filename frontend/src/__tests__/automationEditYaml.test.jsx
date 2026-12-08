import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { diagnosticCount } from '@codemirror/lint'
import { AutomationsTab } from '../components/tabs/AutomationsTab'
import { AUTOMATION_EXAMPLE, AUTOMATION_WRITE_TITLE } from '../utils/automations'
import { api } from '../api'
import { pressHeld } from '../test/dialogs'
import { tooltipOf } from '../test/tooltips'

/**
 * Edit YAML, the dialog an automation's drawer opens: its YAML in the editor, rendered from
 * the database with a comment beside each device id; Save checks the text and shows what it would do
 * before it changes anything, and closes to the drawer; closing on an edit nobody saved asks first,
 * and so does a reload; a new automation opens the same dialog on the example; and for a role that may
 * not write the editor is read-only and Save and Try Against History are held with who may. The
 * list's Upload shares Save's check.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      readAutomations: vi.fn(),
      automationsDocument: vi.fn(),
      applyAutomations: vi.fn(),
      setAutomationEnabled: vi.fn(),
      deleteAutomation: vi.fn(),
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
const TRIGGER = 'aaaaaaaa-0000-4000-8000-000000000001'
const NOW = new Date('2026-11-09T12:00:00Z').getTime()

const stored = {
  id: 'lathe-3-spindle-hot', alias: 'Lathe 3 spindle bearing hot', description: 'Check the coolant.', enabled: true,
  triggers: [{ trigger: 'threshold', device: LATHE, metric: 'Spindle/BEARING_TEMPERATURE', above: 80, for: '5m' }],
  actions: [{ action: 'alert', severity: 'warning' }],
}
const devices = { [LATHE]: { name: 'Lathe 3', place: 'Cell 2 · Machining' } }
const rendered = [
  '- id: lathe-3-spindle-hot',
  '  alias: Lathe 3 spindle bearing hot',
  '  description: Check the coolant.',
  '  enabled: true',
  '  triggers:',
  '    - trigger: threshold',
  `      device: ${LATHE} # Lathe 3 · Cell 2 · Machining`,
  '      metric: Spindle/BEARING_TEMPERATURE',
  '      above: 80',
  '      for: 5m',
  '  actions:',
  '    - action: alert',
  '      severity: warning',
  '',
].join('\n')

/** What the list reads, which the drawer and its dialogs are opened from. */
const listed = (automation = stored) => ({
  automations: [automation],
  devices,
  rows: [{ id: 'row-1', key: automation.id, updated_at: '2026-11-01T00:00:00Z', automation_triggers: [{ id: TRIGGER, is_archived: false }] }],
  active: [],
  history: [],
})

const EDIT = '/automations/lathe-3-spindle-hot?edit=1'
const show = async ({ role = 'Shopfloor_Manager', toast = vi.fn(), url = EDIT } = {}) => {
  window.history.replaceState(null, '', url)
  await act(async () => { render(<AutomationsTab showToast={toast} userRole={role} hasPermission={() => true} />) })
  return toast
}

const editorView = () => EditorView.findFromDOM(document.querySelector('.automation-editor').shadowRoot.querySelector('.cm-editor'))
const editorText = () => editorView().state.doc.toString()
/** Replaces the editor's whole text, as typing would. */
const type = (text) => act(() => { const v = editorView(); v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }) })
/** The open dialogs, oldest first: Save's check and the question open over the editor's. */
const opened = () => [...document.querySelectorAll('dialog[open]')]
const editor = () => within(opened()[0])
const dialog = () => within(opened().at(-1))
/** The editor dialog's footer, as it reads. */
const footer = () => [...opened()[0].querySelectorAll('.modal-actions button')].map(b => b.textContent.trim())
const save = () => act(async () => { fireEvent.click(editor().getByRole('button', { name: /^Save$/ })) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  api.readAutomations.mockResolvedValue(listed())
  api.automationsDocument.mockResolvedValue({ automations: [stored], devices })
  api.get.mockResolvedValue([])
  api.setAutomationEnabled.mockResolvedValue({})
  api.deleteAutomation.mockResolvedValue(undefined)
})
afterEach(() => { vi.useRealTimers() })

describe('Edit YAML', () => {
  it("shows its YAML as the database renders it, with the device's name and place beside its id", async () => {
    await show()
    expect(api.automationsDocument).toHaveBeenCalledWith(['lathe-3-spindle-hot'])
    expect(editorText()).toBe(rendered)
    expect(editor().getByRole('heading', { level: 2 })).toHaveTextContent(/Edit YAML/)
    expect(editor().getByRole('heading', { level: 2 })).toHaveTextContent(/Lathe 3 spindle bearing hot/)
    expect(opened()[0].querySelector('.modal')).toHaveClass('modal-wide')
  })

  it('says in one line that comments are not kept, and where words go', async () => {
    await show()
    const note = editor().getByText(/Comments you type here are not kept/)
    expect(note).toHaveTextContent('put words in description:')
    expect(note).toHaveTextContent('written again every time this opens')
  })

  it("gives the line to paste in VS Code, pointing at this site's schema", async () => {
    await show()
    expect(editor().getByText(/In VS Code, start your own file with this line/)).toBeInTheDocument()
    expect(editor().getByRole('button', { name: /schema line/ })).toBeInTheDocument()
    const line = `# yaml-language-server: $schema=${window.location.origin}/json-schema/automations.schema.json`
    expect(document.querySelector('.automation-schema-line')).toHaveTextContent(line.slice(0, 30))
  })

  it('reads Cancel, Try Against History and Save, Save last and filled', async () => {
    await show()
    expect(footer()).toEqual(['Cancel', 'Try Against History', 'Save'])
    expect(editor().getByRole('button', { name: /^Save$/ })).toHaveClass('btn-primary')
    expect(editor().getByRole('button', { name: /Try Against History/ })).toHaveClass('btn-ghost')
  })

  it('opens an automation whose id is `new` with ?open=1, where /automations/new is the starter', async () => {
    api.readAutomations.mockResolvedValue(listed({ ...stored, id: 'new' }))
    api.automationsDocument.mockResolvedValue({ automations: [{ ...stored, id: 'new' }], devices })
    await show({ url: '/automations/new?open=1&edit=1' })
    expect(api.automationsDocument).toHaveBeenCalledWith(['new'])
    expect(editorText()).toContain('- id: new')
  })
})

describe('a new automation', () => {
  it('opens the same dialog on the example in the reference, over the list, and reads nothing from the database for it', async () => {
    await show({ url: '/automations' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /New Automation/ })) })
    expect(window.location.pathname).toBe('/automations/new')
    expect(editorText()).toBe(AUTOMATION_EXAMPLE)
    expect(api.automationsDocument).not.toHaveBeenCalled()
    expect(editor().getByRole('heading', { level: 2 })).toHaveTextContent('New Automation')
    expect(editor().getByText(/Starts from the example in the reference/)).toBeInTheDocument()
    expect(footer()).toEqual(['Cancel', 'Try Against History', 'Save'])
    // The list stays behind it, with no drawer open.
    expect(document.querySelector('.context-panel-open')).toBeNull()
  })

  it('closes to the list, keeping its search', async () => {
    await show({ url: '/automations/new?search=lathe' })
    fireEvent.click(editor().getAllByRole('button', { name: 'Cancel' }).at(-1))
    expect(`${window.location.pathname}${window.location.search}`).toBe('/automations?search=lathe')
    expect(opened()).toHaveLength(0)
  })
})

describe('Save', () => {
  it('says Nothing has changed when pressed before an edit, and sends nothing', async () => {
    await show()
    pressHeld(opened()[0], /^Save$/, 'Nothing has changed.')
    expect(api.applyAutomations).not.toHaveBeenCalled()
    type(rendered.replace('above: 80', 'above: 90'))
    expect(editor().getByRole('button', { name: /^Save$/ })).toBeEnabled()
  })

  it('checks the text with the database first and shows what it would do, before anything is written', async () => {
    api.applyAutomations.mockResolvedValue([{ index: 0, key: stored.id, status: 'changed', id: 'row-1', changes: ['triggers'], reasons: [] }])
    await show()
    type(rendered.replace('above: 80', 'above: 90'))
    await save()
    // The JSON the YAML parses to, as a dry run.
    expect(api.applyAutomations).toHaveBeenCalledTimes(1)
    const [doc, dryRun] = api.applyAutomations.mock.calls[0]
    expect(dryRun).toBe(true)
    expect(doc).toEqual([{ ...stored, triggers: [{ ...stored.triggers[0], above: 90 }] }].map(a => ({ id: a.id, alias: a.alias, description: a.description, enabled: true, triggers: a.triggers, actions: a.actions })))
    const d = dialog()
    expect(d.getByText('1 changed')).toBeInTheDocument()
    expect(d.getByText('changes triggers')).toBeInTheDocument()
    // The confirm repeats the act and the count.
    expect(d.getByRole('button', { name: 'Save 1 Automation' })).toBeEnabled()
  })

  it('applies it, with false, only when confirmed, ends with a toast that links to the automation, and closes to the drawer', async () => {
    api.applyAutomations.mockResolvedValue([{ index: 0, key: stored.id, status: 'changed', id: 'row-1', changes: ['triggers'], reasons: [] }])
    const toast = await show()
    type(rendered.replace('above: 80', 'above: 90'))
    await save()
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Save 1 Automation' })) })
    expect(api.applyAutomations).toHaveBeenCalledTimes(2)
    expect(api.applyAutomations.mock.calls[1][1]).toBe(false)
    expect(toast).toHaveBeenCalledWith("Automation 'lathe-3-spindle-hot' changed", 'success', { to: '/automations/lathe-3-spindle-hot' })
    // The list is read again, and the drawer shows what the database now holds.
    expect(api.readAutomations).toHaveBeenCalledTimes(2)
    expect(opened()).toHaveLength(0)
    expect(`${window.location.pathname}${window.location.search}`).toBe('/automations/lathe-3-spindle-hot')
    expect(document.querySelector('.context-panel-open')).not.toBeNull()
  })

  it('writes nothing when cancelled, and the editor keeps the edit', async () => {
    api.applyAutomations.mockResolvedValue([{ index: 0, key: stored.id, status: 'changed', changes: ['triggers'], reasons: [] }])
    await show()
    type(rendered.replace('above: 80', 'above: 90'))
    await save()
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
    expect(api.applyAutomations).toHaveBeenCalledTimes(1)
    expect(opened()).toHaveLength(1)
    expect(editorText()).toContain('above: 90')
  })

  it('shows every reason of a refusal on its line, holds the confirm, and marks the lines in the editor', async () => {
    api.applyAutomations.mockResolvedValue([{
      index: 0, key: stored.id, status: 'refused', id: null, changes: [],
      reasons: [
        { path: '$[0].triggers[0].above', message: '`above` is a number.' },
        { path: '$[0].triggers[0].device', message: 'No device has the id 3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13.' },
      ],
    }])
    await show()
    type(rendered.replace('above: 80', 'above: hot'))
    await save()
    const d = dialog()
    expect(d.getByText('1 refused')).toBeInTheDocument()
    expect(d.getByText('Line 9')).toBeInTheDocument()
    expect(d.getByText('`above` is a number.')).toBeInTheDocument()
    expect(d.getByText('Line 7')).toBeInTheDocument()
    // Why it cannot go ahead, said above the buttons; the confirm looks refused.
    expect(opened().at(-1).querySelector('.modal-problem')).toHaveTextContent('1 automation refused. Fix the lines named above, then try again.')
    const confirm = d.getByRole('button', { name: 'Save 0 Automations' })
    expect(confirm).toBeDisabled()
    expect(confirm).toHaveClass('btn-disabled')
    // Closing it leaves the marks on the lines the refusal named.
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(diagnosticCount(editorView().state)).toBe(2))
    expect(api.applyAutomations).toHaveBeenCalledTimes(1)
  })

  it('names the line of a syntax error without asking the database', async () => {
    await show()
    type('- id: a\n  alias: one\n  alias: two\n')
    await save()
    const d = dialog()
    expect(d.getByText('Line 3')).toBeInTheDocument()
    expect(d.getByText('Map keys must be unique')).toBeInTheDocument()
    expect(opened().at(-1).querySelector('.modal-problem')).toHaveTextContent('The file is not YAML the page can read')
    expect(api.applyAutomations).not.toHaveBeenCalled()
    expect(d.getByRole('button', { name: /^Save 0 Automations$/ })).toBeDisabled()
  })

  it('says an empty text cannot be saved', async () => {
    await show({ url: '/automations/new' })
    type('# nothing yet\n')
    await save()
    expect(opened().at(-1).querySelector('.modal-problem')).toHaveTextContent('The file is empty')
    expect(api.applyAutomations).not.toHaveBeenCalled()
  })

  it('shows what the database refused at the second call, as it worded it, and stays open', async () => {
    api.applyAutomations
      .mockResolvedValueOnce([{ index: 0, key: stored.id, status: 'changed', changes: ['triggers'], reasons: [] }])
      .mockRejectedValueOnce(new Error('A second factor is required to change the platform. Add one on your Profile.'))
    await show()
    type(rendered.replace('above: 80', 'above: 90'))
    await save()
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Save 1 Automation' })) })
    expect(document.querySelector('.modal-error')).toHaveTextContent('A second factor is required to change the platform.')
    expect(opened()).toHaveLength(2)
  })

  it('says nothing would change when every automation is as it was, and a press sends nothing', async () => {
    api.applyAutomations.mockResolvedValue([{ index: 0, key: stored.id, status: 'unchanged', changes: [], reasons: [] }])
    await show()
    type(`${rendered}\n`)
    await save()
    const d = dialog()
    expect(d.getByText(/Nothing would change/)).toBeInTheDocument()
    pressHeld(opened().at(-1), 'Save 0 Automations', 'Nothing has changed.')
    expect(api.applyAutomations).toHaveBeenCalledTimes(1)
  })

  it('moves to the automation saved under a new id, which is a new one, and leaves the old one as it was', async () => {
    api.applyAutomations.mockResolvedValue([{ index: 0, key: 'lathe-4', status: 'new', id: 'row-2', changes: [], reasons: [] }])
    const toast = await show()
    type(rendered.replace('id: lathe-3-spindle-hot', 'id: lathe-4'))
    await save()
    expect(dialog().getByText('New')).toBeInTheDocument()
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Save 1 Automation' })) })
    expect(toast).toHaveBeenCalledWith("Automation 'lathe-4' created", 'success', { to: '/automations/lathe-4' })
    expect(`${window.location.pathname}${window.location.search}`).toBe('/automations/lathe-4')
    expect(opened()).toHaveLength(0)
  })

  it('saves a new automation, and opens its drawer', async () => {
    api.applyAutomations.mockResolvedValue([{ index: 0, key: stored.id, status: 'new', id: 'row-1', changes: [], reasons: [] }])
    const toast = await show({ url: '/automations/new' })
    await save()
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Save 1 Automation' })) })
    expect(toast).toHaveBeenCalledWith("Automation 'lathe-3-spindle-hot' created", 'success', { to: '/automations/lathe-3-spindle-hot' })
    expect(`${window.location.pathname}${window.location.search}`).toBe('/automations/lathe-3-spindle-hot')
    expect(opened()).toHaveLength(0)
    expect(document.querySelector('.context-panel-open')).not.toBeNull()
  })
})

describe('closing on an edit nobody saved', () => {
  const edited = async () => {
    await show()
    type(rendered.replace('above: 80', 'above: 90'))
  }

  it('closes at once when nothing was typed', async () => {
    await show()
    fireEvent.click(editor().getAllByRole('button', { name: 'Cancel' }).at(-1))
    expect(opened()).toHaveLength(0)
    expect(window.location.search).toBe('')
  })

  it('asks first, and Cancel goes back to the editor with the edit as it was', async () => {
    await edited()
    fireEvent.click(editor().getAllByRole('button', { name: 'Cancel' }).at(-1))
    expect(opened()).toHaveLength(2)
    const d = dialog()
    expect(d.getByRole('heading', { level: 2 })).toHaveTextContent('Discard Changes')
    expect(d.getByText(/has not been saved/)).toBeInTheDocument()
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }))
    expect(opened()).toHaveLength(1)
    expect(editorText()).toContain('above: 90')
    expect(window.location.search).toBe('?edit=1')
  })

  it('asks on the header close and on Escape too', async () => {
    await edited()
    fireEvent.click(editor().getAllByRole('button', { name: /^Close/ })[0])
    expect(dialog().getByRole('heading', { level: 2 })).toHaveTextContent('Discard Changes')
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(opened()).toHaveLength(2)
  })

  it('closes on Discard Changes, writing nothing', async () => {
    await edited()
    fireEvent.click(editor().getAllByRole('button', { name: 'Cancel' }).at(-1))
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Discard Changes' })) })
    expect(opened()).toHaveLength(0)
    expect(window.location.search).toBe('')
    expect(api.applyAutomations).not.toHaveBeenCalled()
  })

  it('asks the browser too before a reload, and stops asking once the edit is undone', async () => {
    await edited()
    const reload = () => {
      const e = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(reload()).toBe(true)
    type(rendered)
    expect(reload()).toBe(false)
  })
})

describe('for a role that may not write', () => {
  it('shows the YAML to read, with Save and Try Against History held and saying who may', async () => {
    await show({ role: 'Operator' })
    expect(editorView().state.readOnly).toBe(true)
    expect(opened()[0].querySelector('.modal-lead')).toHaveTextContent('Only an Administrator or a Shopfloor Manager can change it')
    for (const name of [/^Save$/, /Try Against History/]) {
      const button = editor().getByRole('button', { name })
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(tooltipOf(button)).toBe(AUTOMATION_WRITE_TITLE)
    }
    // Nothing can be lost, so the dismiss says Close.
    expect(footer()[0]).toBe('Close')
  })

  it('lets a writer edit', async () => {
    await show({ role: 'Administrator' })
    expect(editorView().state.readOnly).toBe(false)
  })
})

describe('Upload', () => {
  const file = (text, name = 'automations.yaml') => new File([text], name, { type: 'application/yaml' })
  const openUpload = () => fireEvent.click(screen.getByRole('button', { name: /Upload/ }))
  const choose = async (f) => {
    if (!screen.queryByTestId('automations-file')) openUpload()
    await act(async () => { fireEvent.change(screen.getByTestId('automations-file'), { target: { files: [f] } }) })
  }
  const FILE_TEXT = [
    '- id: one', '  alias: One', '  triggers:', '    - trigger: threshold', `      device: ${LATHE}`, '      metric: Spindle/LOAD', '      above: 1',
    '  actions:', '    - action: alert', '      severity: info',
    '- id: two', '  alias: Two', '  triggers: []', '  enabled: false', '  actions:', '    - action: alert', '      severity: info',
    '- id: three', '  alias: Three', '',
  ].join('\n')
  const results = [
    { index: 0, key: 'one', status: 'new', id: null, changes: [], reasons: [] },
    { index: 1, key: 'two', status: 'changed', id: 'r2', changes: ['alias'], reasons: [] },
    { index: 2, key: 'three', status: 'unchanged', id: 'r3', changes: [], reasons: [] },
  ]

  it('parses the file in the browser and previews each automation as new, changed or unchanged', async () => {
    api.applyAutomations.mockResolvedValue(results)
    await show({ url: '/automations' })
    await choose(file(FILE_TEXT))
    expect(api.applyAutomations).toHaveBeenCalledTimes(1)
    expect(api.applyAutomations.mock.calls[0][1]).toBe(true)
    expect(api.applyAutomations.mock.calls[0][0].map(a => a.id)).toEqual(['one', 'two', 'three'])
    const d = dialog()
    expect(d.getByText('1 new, 1 changed, 1 unchanged')).toBeInTheDocument()
    expect(d.getByText('changes alias')).toBeInTheDocument()
    expect(d.getByRole('heading', { name: /Apply Automations — automations\.yaml/ })).toBeInTheDocument()
    // The confirm repeats the act and the count of what it writes.
    expect(d.getByRole('button', { name: 'Apply 2 Automations' })).toBeEnabled()
  })

  it('says it deletes nothing, and that it is all or none', async () => {
    api.applyAutomations.mockResolvedValue(results)
    await show({ url: '/automations' })
    await choose(file(FILE_TEXT))
    expect(document.querySelector('.modal-lead')).toHaveTextContent('all of it or none')
    expect(document.querySelector('.modal-lead')).toHaveTextContent('deletes nothing')
  })

  it('applies the whole file in one call with false, when confirmed, and ends with a toast', async () => {
    api.applyAutomations.mockResolvedValue(results)
    const toast = await show({ url: '/automations' })
    await choose(file(FILE_TEXT))
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Apply 2 Automations' })) })
    expect(api.applyAutomations).toHaveBeenCalledTimes(2)
    expect(api.applyAutomations.mock.calls[1][1]).toBe(false)
    expect(toast).toHaveBeenCalledWith('Applied 2 automations from automations.yaml (1 new, 1 changed)', 'success', { to: '/automations' })
    expect(document.querySelector('dialog')).toBeNull()
    // The list is read again.
    expect(api.readAutomations.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('links the toast to the automation when the file wrote just one', async () => {
    api.applyAutomations.mockResolvedValue([results[0]])
    const toast = await show({ url: '/automations' })
    await choose(file(FILE_TEXT))
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: 'Apply 1 Automation' })) })
    expect(toast).toHaveBeenCalledWith("Automation 'one' created from automations.yaml", 'success', { to: '/automations/one' })
  })

  it('lists a bad trigger with every reason and its line, and applies nothing', async () => {
    api.applyAutomations.mockResolvedValue([
      results[0],
      {
        index: 1, key: 'two', status: 'refused', id: null, changes: [],
        reasons: [{ path: '$[1].triggers', message: '`triggers` is the list of what starts the automation.' }, { path: '$[1].enabled', message: '`enabled` is true or false.' }],
      },
    ])
    await show({ url: '/automations' })
    await choose(file(FILE_TEXT))
    const d = dialog()
    // Refusals first, the line each is on, and the file's own words for why.
    const heads = [...document.querySelectorAll('.apply-result-head')].map(h => h.textContent)
    expect(heads[0]).toMatch(/^Refused/)
    expect(heads[1]).toMatch(/^New/)
    expect(d.getByText('Line 13')).toBeInTheDocument()
    expect(d.getByText('Line 14')).toBeInTheDocument()
    expect(d.getByText('`enabled` is true or false.')).toBeInTheDocument()
    expect(document.querySelector('.modal-problem')).toHaveTextContent('1 automation refused')
    expect(d.getByRole('button', { name: 'Apply 1 Automation' })).toBeDisabled()
    expect(api.applyAutomations).toHaveBeenCalledTimes(1)
  })

  it('names the line of a syntax error in the file without asking the database', async () => {
    await show({ url: '/automations' })
    await choose(file('- id: a\n  alias: one\n  alias: two\n'))
    expect(dialog().getByText('Line 3')).toBeInTheDocument()
    expect(api.applyAutomations).not.toHaveBeenCalled()
  })

  it('refuses a file that is too large to be a file of automations', async () => {
    await show({ url: '/automations' })
    const big = file('x', 'big.yaml')
    Object.defineProperty(big, 'size', { value: 3 * 1024 * 1024 })
    await choose(big)
    expect(dialog().getByRole('alert')).toHaveTextContent('big.yaml is larger than 2 MiB, more than a file of automations holds')
    expect(api.applyAutomations).not.toHaveBeenCalled()
  })

  it('offers Upload to a writer through the toolbar button, whose dialog asks for a file first', async () => {
    await show({ url: '/automations' })
    openUpload()
    expect(screen.getByRole('dialog', { name: 'Upload Automations' })).toBeInTheDocument()
    const input = screen.getByTestId('automations-file')
    const click = vi.spyOn(input, 'click')
    fireEvent.click(dialog().getByRole('button', { name: /^File/ }))
    expect(click).toHaveBeenCalledTimes(1)
    expect(input).toHaveAttribute('accept', expect.stringContaining('.yaml'))
  })
})
