import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SchemaDetailModal, releaseMoveNote } from '../components/modals/SchemaDetailModal'
import { AddTemplateModal, releaseProblem } from '../components/modals/AddTemplateModal'
import { VocabularyTab } from '../components/tabs/VocabularyTab'
import { api } from '../api'
import { compareReleases, elementsBuiltFrom, templateReleases, versionRelease } from '../utils/idtaTemplates'
import { tabBar, tabLink } from '../test/tabBar'
import { fileOf } from './aasFixtures'
import { schemasBuiltFromTemplateUrl } from '../routes'

/**
 * A site's own template takes a later release (0371). The fixture's template is the site's at release 1.1.0,
 * which requires Serial, and its release 1.0.0 is an earlier one (site_template_releases). A version built from
 * 1.0.0 reads it, in the schema editor and on the Templates tab; a draft moves to 1.1.0; Add Template adds a
 * later release, and says a release the site holds, or an earlier one, as the database does.
 */
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), addSiteTemplate: vi.fn(), removeSiteTemplate: vi.fn() }
  }
})

const FIXTURE = JSON.parse(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'test-harness', 'fixtures', 'schema-template-elements.json'), 'utf8'))
const TEMPLATE = FIXTURE.template.template_id
const SITE_ROW = '7d0c5a3e-0000-4000-8000-000000000371'
const ADMIN = 'a0d17371-0000-4000-8000-0000000371a1'
const NAME = 'Fixture_0342/NAME'
const LABEL = 'Fixture_0342/LABEL'
const STREET = 'Fixture_0342/STREET'
const SERIAL = 'Fixture_0342/SERIAL'

const element = (e) => ({ ...e, semantic_id_type: e.semantic_id ? 'IRI' : null, supplemental_semantic_ids: [] })
/** Release 1.1.0, the one the template is at: Serial is required. */
const ELEMENTS = FIXTURE.elements.map(e => ({
  ...element(e), template_id: TEMPLATE, template_name: 'Fixture Template', template_number: 'FIXTURE 0342',
  template_version: '1.1.0', site_template_id: SITE_ROW, ...(e.path === 'Serial' ? { cardinality: 'One' } : {})
}))
const SITE = [{ id: SITE_ROW, template_id: TEMPLATE, name: 'Fixture Template', number: 'FIXTURE 0342', version: '1.1.0',
  source_format: 'aas-json', sha256: 'a'.repeat(64), added_by: ADMIN, added_at: '2026-12-05T09:00:00+00:00' }]
/** Release 1.0.0, as site_template_releases holds it. */
const RELEASES = [{ id: 'r-100', template_id: TEMPLATE, name: 'Fixture Template', number: 'FIXTURE 0342', version: '1.0.0',
  source_format: 'aas-json', sha256: 'b'.repeat(64), added_by: ADMIN, added_at: '2026-11-30T09:00:00+00:00',
  replaced_at: '2026-12-05T09:00:00+00:00', elements: FIXTURE.elements.map(element) }]
const CATALOG = FIXTURE.catalog.map(m => ({
  metric_uuid: `uuid-${m.name}`, name: m.name, datatype: 12, standard: null, description: '', deprecated: false,
  semantic_id: m.semantic_id, further_semantic_ids: m.further.map(id => ({ semantic_id: id, semantic_id_type: 'IRI' }))
}))
const FILLED = FIXTURE.cases[0].filled

const version = (more) => ({
  schema_uuid: 'plate-v2', schema_name: 'Plate_v2', lineage_name: 'Plate', version: 2, status: 'draft', parent_schema_id: 'plate-v1',
  description: '', change_description: '', semantic_id: TEMPLATE, semantic_id_type: 'IRI', derived_metrics: [],
  schema_definition: { type: 'object', properties: { [NAME]: { type: 'string' }, [LABEL]: { type: 'string' }, [STREET]: { type: 'string' } } },
  template_id: TEMPLATE, template_version: '1.0.0', template_elements: FILLED,
  ...more
})

describe('the release a version is built from', () => {
  it('puts two releases in order as idta_template_release() does, and leaves another shape out of order', () => {
    expect(compareReleases('1.0.10', '1.0.9')).toBeGreaterThan(0)
    expect(compareReleases('1.0', '1.0.0')).toBeLessThan(0)
    expect(compareReleases('2', '2')).toBe(0)
    expect(compareReleases('2026-12 draft', '1.0')).toBeNull()
  })

  it('is the earlier one a version names, the first the site holds for one that names none, and none otherwise', () => {
    expect(versionRelease(version(), ELEMENTS, RELEASES)).toMatchObject({ title: 'Fixture Template 1.0.0', current: '1.1.0' })
    expect(versionRelease(version({ template_version: null }), ELEMENTS, RELEASES)?.release.version).toBe('1.0.0')
    expect(versionRelease(version({ template_version: '1.1.0' }), ELEMENTS, RELEASES)).toBeNull()
    expect(versionRelease(version({ template_version: null }), ELEMENTS, [])).toBeNull()
    expect(versionRelease(version({ template_id: null }), ELEMENTS, RELEASES)).toBeNull()
    const built = versionRelease(version(), ELEMENTS, RELEASES)
    const rows = elementsBuiltFrom(ELEMENTS, built)
    expect(rows.find(e => e.path === 'Serial')).toMatchObject({ cardinality: 'ZeroToOne', template_version: '1.0.0', site_template_id: SITE_ROW })
    expect(rows).toHaveLength(FIXTURE.elements.length)
  })

  it('lists a template\'s releases, the one it is at first, with the versions built from each', () => {
    const schemas = [version({ schema_uuid: 'a' }), version({ schema_uuid: 'b', template_version: null }),
      version({ schema_uuid: 'c', template_version: '1.1.0' }), version({ schema_uuid: 'd', template_id: 'other' })]
    const template = { id: TEMPLATE, version: '1.1.0', site: SITE_ROW }
    expect(templateReleases(template, RELEASES, schemas).map(r => [r.version, r.current, r.versions.map(s => s.schema_uuid)]))
      .toEqual([['1.1.0', true, ['c']], ['1.0.0', false, ['a', 'b']]])
  })

  it('says what a draft built from an earlier release keeps, and what a save builds it from', () => {
    const release = versionRelease(version(), ELEMENTS, RELEASES)
    expect(releaseMoveNote({ release, rebuilt: false })).toBe('Built from Fixture Template 1.0.0. The template is at 1.1.0 now.')
    expect(releaseMoveNote({ release, rebuilt: true, title: 'Fixture Template 1.1.0', filling: 3 }))
      .toBe('Builds this draft from Fixture Template 1.1.0, in place of Fixture Template 1.0.0. 3 ticked metrics fill an element of Fixture Template 1.1.0.')
    expect(releaseMoveNote({ release: null, rebuilt: true })).toBeNull()
  })
})

describe('a version built from an earlier release, in the schema editor', () => {
  const detail = (schema, props = {}) => {
    const onSaveDraft = vi.fn().mockResolvedValue()
    render(<SchemaDetailModal schema={schema} schemas={[schema]} catalog={CATALOG} templates={ELEMENTS} releases={RELEASES} canManage
      onSaveDraft={onSaveDraft} onPublish={vi.fn()} onDiscard={vi.fn()} onClose={vi.fn()} onFork={vi.fn()} {...props} />)
    return { dialog: screen.getByRole('dialog'), onSaveDraft }
  }
  const field = (dialog) => within(dialog).getByLabelText(/^Template/)
  const note = (dialog) => dialog.querySelector('#schema-detail-template-note')?.textContent ?? null
  const move = (dialog) => within(dialog).queryByRole('checkbox', { name: /the release the template is at/ })

  it('reads its own release: its title, and no element it did not require', () => {
    const { dialog } = detail(version())
    expect(field(dialog).selectedOptions[0].textContent).toBe('Fixture Template 1.0.0 (FIXTURE 0342, added by this site)')
    expect(note(dialog)).toBe('Built from Fixture Template 1.0.0. The template is at 1.1.0 now.')
    expect(dialog.textContent).not.toMatch(/No metric here fills/)
  })

  it('a published one shows its release as text', () => {
    const { dialog } = detail(version({ status: 'active' }))
    expect(dialog.querySelector('.schema-editor-template').textContent).toContain('Fixture Template 1.0.0')
    expect(move(dialog)).toBeNull()
  })

  it('moves to the release the template is at, says what fills what, and is checked by it', () => {
    const { dialog, onSaveDraft } = detail(version())
    fireEvent.click(move(dialog))
    expect(note(dialog)).toBe('Builds this draft from Fixture Template 1.1.0, in place of Fixture Template 1.0.0. '
      + '3 ticked metrics fill an element of Fixture Template 1.1.0.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Draft' }))
    expect(dialog.textContent).toMatch(/No metric here fills Serial, which Fixture Template 1\.1\.0 requires/)
    expect(onSaveDraft).not.toHaveBeenCalled()
  })

  it('saves the move, for the database to build it again', async () => {
    const definition = { type: 'object', properties: { [NAME]: { type: 'string' }, [LABEL]: { type: 'string' }, [STREET]: { type: 'string' }, [SERIAL]: { type: 'string' } } }
    const { dialog, onSaveDraft } = detail(version({ schema_definition: definition }))
    fireEvent.click(move(dialog))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Draft' }))
    await waitFor(() => expect(onSaveDraft).toHaveBeenCalledTimes(1))
    expect(onSaveDraft.mock.calls[0][0]).toMatchObject({ template_version: '1.1.0' })
    expect(onSaveDraft.mock.calls[0][0]).not.toHaveProperty('template_id')
  })
})

describe('Add Template, for a later release', () => {
  const robot = 'https://example.com/templates/Robot/1/0'
  const held = { id: 'robot-row', template_id: robot, name: 'Robot Arm', version: '1.1', added_at: '2026-12-01T09:00:00+00:00' }
  const earlier = [{ template_id: robot, name: 'Robot Arm', version: '1.0', added_at: '2026-11-30T09:00:00+00:00' }]
  const environment = (version) => JSON.stringify({
    assetAdministrationShells: [], conceptDescriptions: [],
    submodels: [{
      idShort: 'RobotArm', kind: 'Template', id: 'https://example.com/submodels/robot',
      semanticId: { type: 'ExternalReference', keys: [{ type: 'GlobalReference', value: robot }] },
      administration: { version: version.split('.')[0], revision: version.split('.')[1] },
      submodelElements: [{ idShort: 'Reach', modelType: 'Property', valueType: 'xs:double' }]
    }]
  })
  const dialog = (version) => {
    const onAdded = vi.fn()
    const showToast = vi.fn()
    render(<AddTemplateModal elements={[]} siteTemplates={[held]} releases={earlier} showToast={showToast} onAdded={onAdded} onClose={vi.fn()} />)
    const modal = screen.getByRole('dialog')
    fireEvent.change(modal.querySelector('[data-testid="template-file"]'), { target: { files: [fileOf(environment(version), 'robot.json')] } })
    return { modal, onAdded, showToast }
  }

  it('refuses a release the site holds, the one it is at or an earlier one, and one before it, in the database\'s words', () => {
    expect(releaseProblem(held, '1.1', earlier)).toBe('This site holds this release of the template already, as Robot Arm 1.1 (added on 2026-12-01). A later release has another version.')
    expect(releaseProblem(held, '1.0', earlier)).toBe('This site holds this release of the template already, as Robot Arm 1.0 (added on 2026-11-30). A later release has another version.')
    expect(releaseProblem(held, '1.0.5', earlier)).toBe('Release 1.0.5 comes before 1.1, the release of Robot Arm this site holds. Only a later release is added.')
    expect(releaseProblem(held, '1.2', earlier)).toBeNull()
    expect(releaseProblem(held, 'next', earlier)).toBeNull()
    expect(releaseProblem(null, '1.0', earlier)).toBeNull()
  })

  it('says which release a later one revises, and toasts that it was added', async () => {
    api.addSiteTemplate.mockResolvedValue({ id: 'robot-row', template_id: robot, elements: 1, revises: '1.1' })
    const { modal, onAdded, showToast } = dialog('1.2')
    await within(modal).findByText(robot)
    expect(modal.querySelector('.site-import-facts').textContent)
      .toContain('A later release of Robot Arm 1.1, which this site added on 2026-12-01. The versions built from 1.1 keep it.')
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Template' }))
    await waitFor(() => expect(onAdded).toHaveBeenCalled())
    expect(showToast).toHaveBeenCalledWith("Template 'Robot Arm 1.2' added, a later release of 1.1: 1 element", 'success', { to: '/vocabulary/templates' })
  })

  it('says at the version that an earlier release is not added, and adds nothing', async () => {
    const { modal } = dialog('1.0')
    await within(modal).findByText(robot)
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Template' }))
    expect(await within(modal).findAllByText(/^This site holds this release of the template already, as Robot Arm 1\.0/)).toHaveLength(2)
    expect(api.addSiteTemplate).not.toHaveBeenCalled()
  })
})

describe('the Templates tab, for a template with an earlier release', () => {
  const schemas = [
    ...[1, 2, 3, 4, 5].map(n => version({ schema_uuid: `plate-v${n}`, version: n, template_version: '1.0.0' })),
    version({ schema_uuid: 'arm-v1', lineage_name: 'Arm', version: 1, template_version: '1.1.0' })
  ]
  beforeEach(() => {
    vi.clearAllMocks()
    const table = { '/api/v1/idta-template-elements': ELEMENTS, '/api/v1/site-templates': SITE, '/api/v1/schemas': schemas,
      '/api/v1/site-template-releases': RELEASES }
    api.get.mockImplementation((route) => Promise.resolve(table[Object.keys(table).find(r => route.startsWith(r))] ?? []))
  })

  it('lists each release, with the versions built from it as chips that open them, and the rest as one link', async () => {
    render(<VocabularyTab hasPermission={() => false} onUseEntry={vi.fn()} showToast={vi.fn()} />)
    await waitFor(() => expect(tabBar()).toBeTruthy())
    fireEvent.click(tabLink(/Templates/))
    const card = document.querySelector('.card')
    fireEvent.click(within(card).getByRole('button', { name: /^Fixture Template/ }))
    const releases = card.querySelector('.template-releases')
    expect([...releases.querySelectorAll('dt')].map(dt => dt.textContent))
      .toEqual(['Release 1.1.0, the one it is at', expect.stringMatching(/^Release 1\.0\.0, replaced on 5 Dec 2026/)])
    const [atNow, before] = [...releases.querySelectorAll('dd')]
    expect(within(atNow).getAllByRole('link').map(a => a.textContent)).toEqual(['Arm v1'])
    const links = within(before).getAllByRole('link')
    expect(links.map(a => a.textContent)).toEqual(['Plate v1', 'Plate v2', 'Plate v3', 'Plate v4', 'and 1 more'])
    expect(links.at(-1).getAttribute('href')).toBe(schemasBuiltFromTemplateUrl(TEMPLATE))
    expect(new URLSearchParams(schemasBuiltFromTemplateUrl(TEMPLATE).split('?')[1]).get('search')).toBe(TEMPLATE)
  })
})
