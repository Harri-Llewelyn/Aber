import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { VocabularyTab } from '../components/tabs/VocabularyTab'
import { AddTemplateModal } from '../components/modals/AddTemplateModal'
import { api } from '../api'
import { readSubmodelTemplateFile, AasFileRefusal } from '../utils/aasReader'
import { siteTemplateOf, templateRows } from '../utils/submodelTemplate'
import { tabBar, tabLink } from '../test/tabBar'
import { tooltipOf } from '../test/tooltips'
import { fileOf } from './aasFixtures'

/**
 * A site's own submodel templates (0353): the file read by the reader the seeded templates are generated with,
 * Add Template on the Templates tab, a site's template listed after the seeded ones and marked, one a later
 * release set aside, and Remove, which names the schema versions that keep a template instead of removing it.
 */
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), addSiteTemplate: vi.fn(), removeSiteTemplate: vi.fn() }
  }
})

const ROOT = path.resolve(__dirname, '../../..')
const vendored = (name) => fs.readFileSync(path.join(ROOT, 'scripts', 'vocabularies', name), 'utf8')
const AID_FILE = 'idta-02017-1-0-1-asset-interfaces-description.json'
const AID = 'https://admin-shell.io/idta/AssetInterfacesDescription/1/0/Submodel'
const NAMEPLATE = 'https://admin-shell.io/idta/nameplate/3/0/Nameplate'
const ROBOT = 'https://example.com/templates/Robot/1/0'
const ROBOT_ROW = '5a7e0000-0000-4000-8000-000000000353'
const ASIDE_ROW = '5a7e0000-0000-4000-8000-0000000003a5'
const ADMIN = 'a0d17353-0000-4000-8000-0000000353a1'

/** A small template of the site's own, as a JSON environment. */
const robotEnvironment = (more = {}) => ({
  assetAdministrationShells: [],
  submodels: [{
    idShort: 'RobotArm', kind: 'Template', id: 'https://example.com/submodels/robot',
    semanticId: { type: 'ExternalReference', keys: [{ type: 'GlobalReference', value: ROBOT }] },
    administration: { version: '1', revision: '0' },
    submodelElements: [
      { idShort: 'Reach', modelType: 'Property', valueType: 'xs:double',
        semanticId: { type: 'ExternalReference', keys: [{ type: 'GlobalReference', value: 'https://example.com/concepts/Reach' }] },
        qualifiers: [{ type: 'SMT/Cardinality', valueType: 'xs:string', value: 'One' }] },
      { idShort: 'Joints', modelType: 'SubmodelElementCollection', value: [
        { idShort: 'Count', modelType: 'Property', valueType: 'xs:int' }
      ] }
    ],
    ...more
  }],
  conceptDescriptions: []
})

const seeded = (template_id, template_name, template_number, template_version, path, ordinal) => ({
  template_id, template_name, template_number, template_version, path, parent_path: null, ordinal, id_short: path,
  model_type: 'Property', value_type: 'xs:string', semantic_id: null, semantic_id_type: null, supplemental_semantic_ids: [],
  cardinality: 'One', definition: null, example_value: null, site_template_id: null
})
const ELEMENTS = [
  seeded(NAMEPLATE, 'Digital Nameplate', 'IDTA 02006', '3.0.3', 'SerialNumber', 1),
  { ...seeded(ROBOT, 'Robot Arm', null, '1.0', 'Reach', 1), site_template_id: ROBOT_ROW }
]
const SITE = [
  { id: ROBOT_ROW, template_id: ROBOT, name: 'Robot Arm', number: null, version: '1.0', source_format: 'aas-json',
    sha256: 'a'.repeat(64), added_by: ADMIN, added_at: '2026-11-30T09:00:00+00:00' },
  { id: ASIDE_ROW, template_id: NAMEPLATE, name: 'Nameplate copy', number: 'IDTA 02006', version: '3.0.9', source_format: 'aas-json',
    sha256: 'b'.repeat(64), added_by: ADMIN, added_at: '2026-11-29T09:00:00+00:00' }
]

describe('reading a template the site adds', () => {
  it('reads IDTA\'s file by the seed\'s rules, and suggests its name, number and version', () => {
    const environment = JSON.parse(vendored(AID_FILE))
    const read = siteTemplateOf([environment], { fileName: 'IDTA 02017-1-0-1_Template_Asset_Interfaces_Description.json' })
    expect(read.templateId).toBe(AID)
    // The seed's reader, row for row. The seed also names this file's filler text, which a site's file has not.
    expect(read.rows).toEqual(templateRows(environment).rows)
    expect(read.rows).toHaveLength(360)
    expect([read.name, read.number, read.version, read.dictionaryTexts]).toEqual(['Asset Interfaces Description', 'IDTA 02017', '1.0.1', 0])
  })

  it('leaves out the IEC CDD and ECLASS texts a file carries, as the seed does, and counts them', () => {
    const environment = robotEnvironment()
    environment.conceptDescriptions.push({
      id: '0173-1#02-AAO677#002', modelType: 'ConceptDescription',
      embeddedDataSpecifications: [{ dataSpecificationContent: { modelType: 'DataSpecificationIec61360', definition: [{ language: 'en', text: 'An ECLASS text.' }] } }]
    })
    const read = siteTemplateOf([environment])
    expect(read.dictionaryTexts).toBe(1)
    expect(read.rows.map(r => [r.path, r.parent_path, r.ordinal, r.cardinality])).toEqual([
      ['Reach', null, 1, 'One'], ['Joints', null, 2, null], ['Joints.Count', 'Joints', 3, null]
    ])
    expect([read.name, read.number, read.version]).toEqual(['Robot Arm', '', '1.0'])
  })

  it('refuses a file with no template, with two, with an id that is no IRI, or one it stops in', () => {
    expect(() => siteTemplateOf([{ submodels: [] }])).toThrow('The file holds no submodel, so it holds no template.')
    expect(() => siteTemplateOf([robotEnvironment({ kind: 'Instance' })])).toThrow(/no submodel of kind Template/)
    const two = robotEnvironment()
    two.submodels.push({ ...two.submodels[0], idShort: 'Other' })
    expect(() => siteTemplateOf([two])).toThrow('The file holds 2 submodel templates (RobotArm, Other). Add them one file at a time.')
    expect(() => siteTemplateOf([robotEnvironment({ semanticId: { type: 'ExternalReference', keys: [{ type: 'GlobalReference', value: '0173-1#01-ABC123#001' }] } })]))
      .toThrow('The template\'s id, 0173-1#01-ABC123#001, is not an IRI. A submodel template is named by one.')
    const odd = robotEnvironment()
    odd.submodels[0].submodelElements[0].qualifiers.push({ type: 'Odd', value: 'x' })
    expect(() => siteTemplateOf([odd])).toThrow('The template cannot be read: Reach: the qualifier "Odd" is not read.')
  })

  it('reads a file the person chose, and refuses one that holds no template with its reason', async () => {
    const read = await readSubmodelTemplateFile(fileOf(JSON.stringify(robotEnvironment()), 'robot.json'))
    expect([read.format, read.templateId, read.rows.length]).toEqual(['aas-json', ROBOT, 3])
    expect(read.sha256).toMatch(/^[0-9a-f]{64}$/)
    const error = await readSubmodelTemplateFile(fileOf(JSON.stringify({ submodels: [], conceptDescriptions: [] }), 'empty.json')).catch(e => e)
    expect(error).toBeInstanceOf(AasFileRefusal)
    expect(error.reason).toBe('The file holds no submodel, so it holds no template.')
  })
})

describe('Add Template', () => {
  beforeEach(() => vi.clearAllMocks())
  const dialog = (props = {}) => {
    const onAdded = vi.fn()
    const showToast = vi.fn()
    render(<AddTemplateModal elements={ELEMENTS} siteTemplates={SITE} showToast={showToast} onAdded={onAdded} onClose={vi.fn()} {...props} />)
    return { modal: screen.getByRole('dialog'), onAdded, showToast }
  }
  const drop = (modal, environment, name = 'robot-arm.json') =>
    fireEvent.change(modal.querySelector('[data-testid="template-file"]'), { target: { files: [fileOf(JSON.stringify(environment), name)] } })

  it('shows what the file holds and starts each field as the file suggests it', async () => {
    const { modal } = dialog({ siteTemplates: [] , elements: ELEMENTS.slice(0, 1) })
    drop(modal, robotEnvironment())
    await within(modal).findByText(ROBOT)
    expect(within(modal).getByLabelText(/^Name/).value).toBe('Robot Arm')
    expect(within(modal).getByLabelText(/^Version/).value).toBe('1.0')
    expect(within(modal).getByLabelText(/^IDTA Number/).value).toBe('')
    expect(modal.querySelector('.site-import-facts').textContent).toMatch(/3 elements, 2 at the top/)
  })

  it('says at once that the site holds this release of the template already, in the database\'s words, and adds nothing', async () => {
    const { modal } = dialog()
    drop(modal, robotEnvironment())
    await within(modal).findByText(ROBOT)
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Template' }))
    // Beside the version, and as the problem the button names. A later release is added (siteTemplateReleases.test.jsx).
    expect(await within(modal).findAllByText('This site holds this release of the template already, as Robot Arm 1.0 (added on 2026-11-30). A later release has another version.'))
      .toHaveLength(2)
    expect(api.addSiteTemplate).not.toHaveBeenCalled()
  })

  it('hands the rows and what the person named it to the database, then toasts with a link to the Templates tab', async () => {
    api.addSiteTemplate.mockResolvedValue({ id: ROBOT_ROW, template_id: ROBOT, elements: 3 })
    const { modal, onAdded, showToast } = dialog({ siteTemplates: [], elements: ELEMENTS.slice(0, 1) })
    drop(modal, robotEnvironment())
    await within(modal).findByText(ROBOT)
    fireEvent.change(within(modal).getByLabelText(/^IDTA Number/), { target: { value: '' } })
    fireEvent.change(within(modal).getByLabelText(/^Version/), { target: { value: '1.0.2' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Template' }))
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({ id: ROBOT_ROW, template_id: ROBOT, elements: 3 }))
    const [described, rows] = api.addSiteTemplate.mock.calls[0]
    expect(described).toEqual({ template_id: ROBOT, name: 'Robot Arm', version: '1.0.2', source_format: 'aas-json', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(rows.map(r => r.path)).toEqual(['Reach', 'Joints', 'Joints.Count'])
    expect(showToast).toHaveBeenCalledWith("Template 'Robot Arm 1.0.2' added: 3 elements", 'success', { to: '/vocabulary/templates' })
  })

  it('keeps a refusal in the dialog, as the database worded it', async () => {
    api.addSiteTemplate.mockRejectedValue(new Error('Element 2 (Joints): It has `colour`, which an element does not take.'))
    const { modal, onAdded } = dialog({ siteTemplates: [], elements: ELEMENTS.slice(0, 1) })
    drop(modal, robotEnvironment())
    await within(modal).findByText(ROBOT)
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Template' }))
    expect(await within(modal).findByText(/It has `colour`/)).toBeTruthy()
    expect(onAdded).not.toHaveBeenCalled()
  })
})

describe('the Templates tab with the site\'s templates', () => {
  const routes = (schemas = []) => ({
    '/api/v1/idta-template-elements': ELEMENTS, '/api/v1/site-templates': SITE, '/api/v1/schemas': schemas
  })
  const serve = (table) => api.get.mockImplementation((route) => {
    const key = Object.keys(table).find(r => route.startsWith(r))
    return Promise.resolve(key ? table[key] : [])
  })
  beforeEach(() => { vi.clearAllMocks(); serve(routes()) })
  const cardEl = () => document.querySelector('.card')
  const open = async (props) => {
    render(<VocabularyTab hasPermission={() => true} onUseEntry={vi.fn()} showToast={vi.fn()} {...props} />)
    await waitFor(() => expect(tabBar()).toBeTruthy())
    fireEvent.click(tabLink(/Templates/))
  }
  const heads = () => [...cardEl().querySelectorAll('.vocab-section-head')]
    .map(h => [h.querySelector('.table-group-label').textContent, h.querySelector('.group-heading-detail .sr-only')?.textContent ?? ''])

  it('lists the seeded templates first, then the site\'s marked added here, and one a later release seeds set aside', async () => {
    await open()
    expect(heads()).toEqual([
      ['Digital Nameplate 3.0.3', ''], ['Robot Arm 1.0', ', added here'], ['Nameplate copy 3.0.9', ', set aside']
    ])
    fireEvent.click(within(cardEl()).getByRole('button', { name: /^Robot Arm/ }))
    expect(cardEl().querySelector('.template-about').textContent).toMatch(/Added by.+on 30 Nov 2026/)
  })

  it('offers Add Template to an Administrator, and greys it with who may for anyone else', async () => {
    await open({ hasPermission: () => false })
    const add = within(cardEl()).getByRole('button', { name: /Add Template/ })
    expect(add.getAttribute('aria-disabled')).toBe('true')
    expect(tooltipOf(add)).toMatch(/^Requires/)
  })

  it('removes a template no version is built from, after asking', async () => {
    api.removeSiteTemplate.mockResolvedValue({ id: ROBOT_ROW, name: 'Robot Arm', version: '1.0', elements: 1 })
    await open()
    fireEvent.click(within(cardEl()).getByRole('button', { name: /^Robot Arm/ }))
    fireEvent.click(within(cardEl()).getByRole('button', { name: /Remove Template/ }))
    const ask = await screen.findByRole('dialog')
    expect(ask.textContent).toMatch(/No schema version is built from it/)
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove Template' }))
    await waitFor(() => expect(api.removeSiteTemplate).toHaveBeenCalledWith(ROBOT_ROW))
  })

  it('keeps a template versions are built from, and names each as a link to it', async () => {
    serve(routes([
      { schema_uuid: 'arm-v1', lineage_name: 'Arm', version: 1, template_id: ROBOT },
      { schema_uuid: 'arm-v2', lineage_name: 'Arm', version: 2, template_id: ROBOT },
      { schema_uuid: 'plate-v1', lineage_name: 'Plate', version: 1, template_id: NAMEPLATE }
    ]))
    await open()
    fireEvent.click(within(cardEl()).getByRole('button', { name: /^Robot Arm/ }))
    fireEvent.click(within(cardEl()).getByRole('button', { name: /Remove Template/ }))
    const said = await screen.findByRole('dialog')
    expect(said.textContent).toMatch(/2 schema versions are built from it, so it stays/)
    expect(within(said).getAllByRole('link').map(a => a.textContent)).toEqual(['Arm v1', 'Arm v2'])
    expect(within(said).queryByRole('button', { name: 'Remove Template' })).toBeNull()
    expect(api.removeSiteTemplate).not.toHaveBeenCalled()
  })

  it('removes a copy a later release set aside, whatever is built from the seeded one', async () => {
    serve(routes([{ schema_uuid: 'plate-v1', lineage_name: 'Plate', version: 1, template_id: NAMEPLATE }]))
    api.removeSiteTemplate.mockResolvedValue({ id: ASIDE_ROW, name: 'Nameplate copy', version: '3.0.9', elements: 36 })
    await open()
    fireEvent.click(within(cardEl()).getByRole('button', { name: /^Nameplate copy/ }))
    fireEvent.click(within(cardEl()).getByRole('button', { name: /Remove Template/ }))
    const ask = await screen.findByRole('dialog')
    expect(ask.textContent).toMatch(/Aber seeds a template with its id, so nothing uses this copy/)
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove Template' }))
    await waitFor(() => expect(api.removeSiteTemplate).toHaveBeenCalledWith(ASIDE_ROW))
  })
})
