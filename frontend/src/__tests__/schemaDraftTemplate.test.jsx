import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SchemaDetailModal, templateMoveNote } from '../components/modals/SchemaDetailModal'

/**
 * A draft moves to another template, or to none: the editor's Template field offers every template the rows
 * hold and No Template, says under it what the move does to the element each metric fills and to the semantic
 * id, and a save sends the template with the rest (api.js writes it, and the database works the elements out
 * again). A published version shows its template as text, as before.
 */

const FIXTURE = JSON.parse(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'test-harness', 'fixtures', 'schema-template-elements.json'), 'utf8'))
const TEMPLATE = FIXTURE.template.template_id
const TITLE = 'Fixture Template 1.0.0'
const SITE = 'https://example.com/aber/fixture/site'
const SITE_ROW = '7d0c5a3e-0000-4000-8000-000000000353'
const ELEMENTS = [
  ...FIXTURE.elements.map(e => ({ ...FIXTURE.template, ...e, semantic_id_type: e.semantic_id ? 'IRI' : null, site_template_id: null })),
  { template_id: SITE, template_name: 'Site Template', template_number: null, template_version: '0.9', site_template_id: SITE_ROW,
    path: 'Serial', parent_path: null, ordinal: 1, id_short: 'Serial', model_type: 'Property', semantic_id: 'urn:aber:fixture:0342:serial', semantic_id_type: 'IRI', cardinality: 'One' }
]
const CATALOG = FIXTURE.catalog.map(m => ({
  metric_uuid: `uuid-${m.name}`, name: m.name, datatype: 12, standard: null, description: '', deprecated: false,
  semantic_id: m.semantic_id, further_semantic_ids: m.further.map(id => ({ semantic_id: id, semantic_id_type: 'IRI' }))
}))
const NAME = 'Fixture_0342/NAME'
const LABEL = 'Fixture_0342/LABEL'
const STREET = 'Fixture_0342/STREET'
const SERIAL = 'Fixture_0342/SERIAL'

const version = (more) => ({
  schema_uuid: 'plate-v2', schema_name: 'Plate_v2', lineage_name: 'Plate', version: 2, status: 'draft', parent_schema_id: 'plate-v1',
  description: '', change_description: '', semantic_id: TEMPLATE, semantic_id_type: 'IRI', derived_metrics: [],
  schema_definition: { type: 'object', properties: { [NAME]: { type: 'string' }, [LABEL]: { type: 'string' }, [STREET]: { type: 'string' }, [SERIAL]: { type: 'string' } } },
  template_id: TEMPLATE,
  template_elements: {
    [NAME]: { path: 'Name', semantic_id: 'urn:aber:fixture:0342:name' },
    [LABEL]: { path: 'Label', semantic_id: 'urn:aber:fixture:0342:label' },
    [STREET]: { path: 'Address.Street', semantic_id: 'urn:aber:fixture:0342:street' },
    [SERIAL]: { path: 'Serial', semantic_id: 'urn:aber:fixture:0342:serial' }
  },
  ...more
})

const detail = (schema, props = {}) => {
  const onSaveDraft = vi.fn().mockResolvedValue()
  render(<SchemaDetailModal schema={schema} schemas={[schema]} catalog={CATALOG} templates={ELEMENTS} canManage
    onSaveDraft={onSaveDraft} onPublish={vi.fn()} onDiscard={vi.fn()} onClose={vi.fn()} onFork={vi.fn()} {...props} />)
  return { dialog: screen.getByRole('dialog'), onSaveDraft }
}
const field = (dialog) => within(dialog).getByLabelText(/^Template/)
const choose = (dialog, id) => fireEvent.change(field(dialog), { target: { value: id } })
const note = (dialog) => dialog.querySelector('#schema-detail-template-note')?.textContent ?? null
const semanticInput = (dialog) => within(dialog).queryByLabelText(/^Semantic ID/)
const saveDraft = (dialog) => fireEvent.click(within(dialog).getByRole('button', { name: 'Save Draft' }))

describe('a draft and its template', () => {
  it('offers No Template and every template on a draft saved with one, its own chosen, marking one the site added', () => {
    const { dialog } = detail(version())
    expect(field(dialog).value).toBe(TEMPLATE)
    expect([...field(dialog).options].map(o => o.textContent))
      .toEqual(['No template', `${TITLE} (FIXTURE 0342)`, 'Site Template 0.9 (added by this site)'])
    expect(field(dialog).getAttribute('aria-required')).toBeNull()
    expect(note(dialog)).toBeNull()
  })

  it('moves to another template: says what fills what and the semantic id it takes, and saves the template', async () => {
    const { dialog, onSaveDraft } = detail(version())
    choose(dialog, SITE)
    expect(note(dialog)).toBe(`Builds this draft from Site Template 0.9, in place of ${TITLE}. One ticked metric fills an element of Site Template 0.9. The semantic id becomes ${SITE}.`)
    // The semantic id is the template's, as text.
    expect(semanticInput(dialog)).toBeNull()
    expect(dialog.textContent).toContain(SITE)
    expect(dialog.querySelector('.schema-template summary').textContent).toMatch(/1 of 1 filled/)
    saveDraft(dialog)
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1))
    expect(onSaveDraft.mock.calls[0][0]).toMatchObject({ template_id: SITE, semantic_id: SITE, semantic_id_type: 'IRI' })
    expect(onSaveDraft.mock.calls[0][0]).not.toHaveProperty('schema_definition')
  })

  it('moves to none: says the metrics fill nothing and the semantic id stays, which can then be changed', async () => {
    const { dialog, onSaveDraft } = detail(version())
    choose(dialog, '')
    expect(note(dialog)).toBe(`Builds this draft from no template, in place of ${TITLE}. No metric fills an element of it, so each exports with its own semantic id. The semantic id stays ${TEMPLATE}, which claims that template's submodel: change or clear it below.`)
    expect(dialog.querySelector('.schema-template')).toBeNull()
    expect(semanticInput(dialog).value).toBe(TEMPLATE)
    saveDraft(dialog)
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1))
    expect(onSaveDraft.mock.calls[0][0]).toMatchObject({ template_id: null, semantic_id: TEMPLATE })
  })

  it('refuses to save a move to a template whose required elements nothing fills, in the database\'s words', () => {
    const { dialog, onSaveDraft } = detail(version({ template_id: SITE, semantic_id: SITE, template_elements: {} }))
    choose(dialog, TEMPLATE)
    fireEvent.click(within(dialog).getAllByRole('checkbox').find(b => b.closest('label').textContent.includes(STREET)))
    saveDraft(dialog)
    expect(dialog.querySelector('#schema-detail-template-error').textContent)
      .toContain(`No metric here fills Address.Street, which ${TITLE} requires.`)
    expect(onSaveDraft).not.toHaveBeenCalled()
  })

  it('goes back to its template after a move, and says nothing then', () => {
    const { dialog } = detail(version())
    choose(dialog, '')
    choose(dialog, TEMPLATE)
    expect(note(dialog)).toBeNull()
    expect(semanticInput(dialog)).toBeNull()
  })

  it('offers no template on a draft built without one, which keeps the form it had', () => {
    const own = 'https://example.com/aber/own-claim'
    const { dialog } = detail(version({ template_id: null, template_elements: null, semantic_id: own }))
    expect(within(dialog).queryByLabelText(/^Template/)).toBeNull()
    expect(semanticInput(dialog).value).toBe(own)
  })

  it('shows a published version\'s template as text, with nothing to choose', () => {
    const { dialog } = detail(version({ status: 'active', schema_uuid: 'plate-v1', version: 1, parent_schema_id: null }))
    expect(within(dialog).queryByRole('combobox', { name: /^Template/ })).toBeNull()
    expect(within(dialog).getByRole('link', { name: `${TITLE} (FIXTURE 0342)` })).toBeTruthy()
  })
})

describe('templateMoveNote()', () => {
  const plate = { id: TEMPLATE, title: TITLE }
  it('says nothing while the template is the one saved, and names a template the rows lack by its id', () => {
    expect(templateMoveNote({ from: plate, to: plate, filling: 3, semanticId: TEMPLATE })).toBeNull()
    expect(templateMoveNote({ from: null, to: null, filling: 0, semanticId: '' })).toBeNull()
    expect(templateMoveNote({ from: { id: 'https://example.com/gone', title: null }, to: null, filling: 0, semanticId: '' }))
      .toBe('Builds this draft from no template, in place of https://example.com/gone. No metric fills an element of it, so each exports with its own semantic id. It has no semantic id.')
    expect(templateMoveNote({ from: null, to: plate, filling: 0, semanticId: TEMPLATE }))
      .toBe(`Builds this draft from ${TITLE}. No ticked metric fills an element of ${TITLE}. The semantic id becomes ${TEMPLATE}.`)
  })
})
