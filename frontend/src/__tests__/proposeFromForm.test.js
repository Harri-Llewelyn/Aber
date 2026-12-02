import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  PROPOSAL_FORMS,
  patchFromForm,
  formFromPatch,
  nonProposableFields,
  submitProposal,
  proposalNotice,
} from '../utils/proposeFromForm'
import { api } from '../api'
import { proposalUrl } from '../routes'

vi.mock('../api', () => ({ api: { post: vi.fn(), put: vi.fn() } }))

beforeEach(() => {
  vi.clearAllMocks()
  api.post.mockResolvedValue({})
  api.put.mockResolvedValue({})
})

/**
 * The translation layer between a form and the kind of change it files: this is what lets a form
 * end in a proposal instead of a write.
 */
describe('what a form would change', () => {
  const current = {
    asset_name: 'CNC_01',
    description: 'the old one',
    cell_id: 'cell-1',
    location_scope: 'cell',
    active_gateway_id: 'gw-1'
  }

  it('sends only what actually moved', () => {
    // A form is seeded from the current row, so the patch carries only what changed; sending every
    // field would make a row snapshot that reverts whatever moved underneath it.
    const patch = patchFromForm('device', current, { ...current, asset_name: 'CNC_01_renamed' })
    expect(patch).toEqual({ name: 'CNC_01_renamed' })
  })

  it('says nothing when nothing moved', () => {
    expect(patchFromForm('device', current, { ...current })).toEqual({})
  })

  it('translates the form’s names into the table’s', () => {
    // `asset_name` is the box; `name` is the column. api.js already translates on the way to a
    // PUT, and getting this wrong would produce a patch every proposal is refused for.
    const patch = patchFromForm('device', current, { ...current, asset_name: 'X' })
    expect(Object.keys(patch)).toEqual(['name'])
  })

  it('never proposes a cell’s removed dashboard address', () => {
    // `cells.grafana_url` is gone: a cell's dashboard is one of its Attached Links. A stale form
    // key, or the column's old name, is dropped rather than refused at the insert.
    expect(Object.values(PROPOSAL_FORMS.cell.fields)).not.toContain('grafana_url')
    const patch = patchFromForm('cell',
      { cell_name: 'Cell 1', access_url: 'https://old', grafana_url: 'https://old' },
      { cell_name: 'Cell 1', access_url: 'https://new', grafana_url: 'https://new' })
    expect(patch).toEqual({})
  })

  it('never proposes a device’s connection method', () => {
    // Devices have no such column: the form has no box for it, so a stale form key is dropped, and
    // an open proposal filed before 1.10.0 that names it fills no box.
    expect(Object.values(PROPOSAL_FORMS.device.fields)).not.toContain('connection_method')
    const patch = patchFromForm('device',
      { ...current, connection_method: 'Sparkplug B' },
      { ...current, connection_method: 'Modbus TCP', asset_name: 'CNC_01_renamed' })
    expect(patch).toEqual({ name: 'CNC_01_renamed' })
    expect(formFromPatch('device', { connection_method: 'Modbus TCP' })).toEqual({})
  })

  it('translates the area form’s area_name onto name', () => {
    // Same shape as the cell pair above: `area_name` is the box, `name` is the column, and it is
    // what reaches MQTT as the <area> segment of every uns/ topic beneath it.
    const patch = patchFromForm('area',
      { area_name: 'North Shop', description: null, icon: 'Factory' },
      { area_name: 'Press Hall', description: null, icon: 'Factory' })
    expect(patch).toEqual({ name: 'Press Hall' })
  })

  it('carries all three of an area’s chosen columns and nothing else', () => {
    /* `id` and `created_at` are the platform's, and the database's own allowlist refuses them --
       but a form that offered a box for one would be refused at the INSERT rather than here. */
    expect(Object.values(PROPOSAL_FORMS.area.fields).sort())
      .toEqual(['description', 'icon', 'name'])
    expect(PROPOSAL_FORMS.area.kind).toBe('areas')
    expect(PROPOSAL_FORMS.area.idField).toBe('area_id')
  })

  it('treats an emptied box as a proposal to clear the field', () => {
    // Dropping it would silently turn "remove the description" into a proposal that changes
    // nothing -- which the database would then refuse as an empty patch.
    const patch = patchFromForm('device', current, { ...current, description: '' })
    expect(patch).toEqual({ description: null })
  })

  it('does not mistake an untouched empty field for a change', () => {
    const patch = patchFromForm('device', { ...current, description: null },
      { ...current, description: '' })
    expect(patch).toEqual({})
  })

  it('compares across the type boundary a form always crosses', () => {
    // A form gives back strings; a row gives back typed values. Compared naively, a year the
    // person never touched would look changed on every open.
    const patch = patchFromForm('device_nameplate',
      { year_of_construction: 2024 },
      { year_of_construction: '2024' })
    expect(patch).toEqual({})
  })

  it('refuses to carry a field that is not proposable', () => {
    // A device's gateway is its DATA PATH. It is disabled in the form, and it would be dropped
    // here even if that control were ever bypassed.
    const patch = patchFromForm('device', current, { ...current, active_gateway_id: 'gw-9' })
    expect(patch).toEqual({})
  })
})

describe('seeding a form from a proposal already open', () => {
  it('puts the earlier request back in the boxes', () => {
    // One open proposal per asset per person, so a second field extends the request that exists.
    expect(formFromPatch('device', { name: 'CNC_01_renamed' }))
      .toEqual({ asset_name: 'CNC_01_renamed' })
  })

  it('round-trips a cleared field as cleared, not as the string "null"', () => {
    const form = formFromPatch('device', { description: null })
    expect(form).toEqual({ description: '' })
    expect(patchFromForm('device', { description: 'was here' }, form))
      .toEqual({ description: null })
  })

  it('ignores a column this form has no box for', () => {
    expect(formFromPatch('device', { model_3d_path: '/x.glb' })).toEqual({})
  })
})

describe('the fields a proposal may not name', () => {
  it('explains each one rather than only refusing it', () => {
    // Withheld, not hidden: hiding them would make two different dialogs out of one, and would
    // conceal that a gateway assignment exists at all.
    const withheld = nonProposableFields('device')
    expect(Object.keys(withheld).sort())
      .toEqual(['active_gateway_id', 'conformance_policy', 'schema_ids'])
    for (const sentence of Object.values(withheld)) {
      expect(sentence.length, sentence).toBeGreaterThan(20)
    }
  })

  it('opens every sentence with what a proposal cannot do, then says why', () => {
    for (const kind of ['device', 'gateway']) {
      for (const sentence of Object.values(nonProposableFields(kind))) {
        expect(sentence).toMatch(/^A proposal can’t change this\. \S/)
      }
    }
    expect(nonProposableFields('area')).toEqual({})
  })

  it('withholds what a gateway IS, not what it is called', () => {
    // Its Sparkplug group is in no form: a gateway keeps the site's.
    expect(Object.keys(nonProposableFields('gateway')).sort())
      .toEqual(['deployment', 'is_simulated'])
  })

  it('names every withheld field as one this form actually has', () => {
    // A sentence under a field that does not exist is furniture nobody sees; the failure is
    // silent, which is why it is asserted rather than eyeballed.
    for (const [kind, def] of Object.entries(PROPOSAL_FORMS)) {
      for (const key of Object.keys(def.withheld)) {
        expect(def.fields[key], `${kind}.${key} is both proposable and withheld`).toBeUndefined()
      }
    }
  })
})

describe('filing it', () => {
  it('posts a new proposal in the lane for that asset', async () => {
    await submitProposal({ kind: 'cell', entityId: 'c-1', patch: { name: 'X' }, rationale: 'why' })
    expect(api.post).toHaveBeenCalledWith('/api/v1/proposals', {
      entity_type: 'cells', entity_id: 'c-1', patch: { name: 'X' }, rationale: 'why'
    })
  })

  it('puts to the one already open rather than filing a second', async () => {
    await submitProposal({ kind: 'device', entityId: 'd-1', patch: { name: 'X' }, proposalId: 'p-9' })
    expect(api.put).toHaveBeenCalledWith('/api/v1/proposals/p-9', expect.objectContaining({
      entity_type: 'devices'
    }))
    expect(api.post).not.toHaveBeenCalled()
  })

  it('refuses an empty patch here, where the message can be useful', async () => {
    // The database refuses it too, as "patch is not an object or is empty". This one can say the
    // half that helps: nothing on the form was changed.
    await expect(submitProposal({ kind: 'device', entityId: 'd-1', patch: {} }))
      .rejects.toThrow(/change something first/i)
    expect(api.post).not.toHaveBeenCalled()
  })

  /* No test files a link proposal: the database admits none (archived migration
     0108_a_link_is_attached_never_proposed.sql). A link is attached through EntityLinksModal,
     whose suite is entityLinks.test.jsx. */
})

/** The notification filing reports (#1019): it names the record, and links to the proposal. */
describe('what filing reports', () => {
  it('names the record and links to the new proposal', () => {
    expect(proposalNotice('Press Hall', 'p-1')).toEqual({
      msg: "Change to 'Press Hall' proposed. An approver applies it, or says why not.",
      to: proposalUrl('p-1')
    })
    expect(proposalUrl('p-1')).toBe('/approvals?proposal=p-1')
  })

  it('says an update is an update, and links to the proposal it updated', () => {
    const { msg, to } = proposalNotice('Press Hall', 'p-1', true)
    expect(msg).toBe("Your proposal for 'Press Hall' was updated. An approver decides from here.")
    expect(to).toBe('/approvals?proposal=p-1')
  })

  it('falls back to Approvals when the id did not come back', () => {
    expect(proposalNotice('Press Hall', undefined).to).toBe('/approvals')
  })
})
