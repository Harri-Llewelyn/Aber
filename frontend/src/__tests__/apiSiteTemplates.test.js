import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * What api.js reads and writes for the templates a site adds (0353): every template's elements from the view
 * that holds the seeded and the site's, the site's own rows, the two functions with their arguments, and a draft's
 * template sent with the rest of a save, as null for none.
 */

const state = { responses: {}, calls: [], rpcs: [] }

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn(table => {
      const call = { table, filters: [], orders: [] }
      state.calls.push(call)
      const builder = {
        select: cols => { call.select = cols; return builder },
        update: patch => { call.update = patch; return builder },
        eq: (col, val) => { call.filters.push([col, val]); return builder },
        order: (col, opts) => { call.orders.push([col, opts?.ascending]); return builder },
        range: (from, to) => { call.range = [from, to]; return builder },
        then: (ok, fail) => Promise.resolve(state.responses[table] ?? { data: [], error: null }).then(ok, fail)
      }
      return builder
    }),
    rpc: vi.fn((name, args) => {
      state.rpcs.push([name, args])
      return Promise.resolve(state.responses[`rpc:${name}`] ?? { data: null, error: null })
    })
  }
}))

const { api } = await import('../api')

beforeEach(() => {
  state.calls.length = 0
  state.rpcs.length = 0
  state.responses = {}
})

describe('the templates a site adds', () => {
  it('reads every template\'s elements from template_elements, in each template\'s order', async () => {
    state.responses.template_elements = { data: [{ template_id: 'a', path: 'X', site_template_id: 'row' }], error: null }
    expect(await api.get('/api/v1/idta-template-elements')).toEqual([{ template_id: 'a', path: 'X', site_template_id: 'row' }])
    expect(state.calls.map(c => [c.table, c.orders])).toEqual([
      ['template_elements', [['template_id', true], ['ordinal', true]]]
    ])
  })

  it('reads the site\'s templates, newest first', async () => {
    state.responses.site_templates = { data: [{ id: 'row', name: 'Robot' }], error: null }
    expect(await api.get('/api/v1/site-templates')).toEqual([{ id: 'row', name: 'Robot' }])
    expect(state.calls.map(c => [c.table, c.orders])).toEqual([['site_templates', [['added_at', false]]]])
  })

  it('adds and removes one through its functions, and says a refusal as the database worded it', async () => {
    state.responses['rpc:add_site_template'] = { data: { id: 'row', elements: 3 }, error: null }
    expect(await api.addSiteTemplate({ template_id: 'https://example.com/T' }, [{ path: 'X' }])).toEqual({ id: 'row', elements: 3 })
    state.responses['rpc:remove_site_template'] = { data: null, error: { message: 'Robot 1.0 stays: schema versions are built from it (Arm v1).' } }
    await expect(api.removeSiteTemplate('row')).rejects.toThrow('Robot 1.0 stays: schema versions are built from it (Arm v1).')
    expect(state.rpcs).toEqual([
      ['add_site_template', { p_template: { template_id: 'https://example.com/T' }, p_elements: [{ path: 'X' }] }],
      ['remove_site_template', { p_id: 'row' }]
    ])
  })
})

describe('a draft\'s template', () => {
  it('is written with the save when it is sent, as null for none, and left alone when it is not', async () => {
    state.responses.schemas = { data: [{ id: 'draft' }], error: null }
    await api.put('/api/v1/schemas/draft', { description: 'd', template_id: 'https://example.com/T' })
    await api.put('/api/v1/schemas/draft', { description: 'd', template_id: null })
    await api.put('/api/v1/schemas/draft', { description: 'd' })
    expect(state.calls.map(c => c.update)).toEqual([
      { description: 'd', template_id: 'https://example.com/T' },
      { description: 'd', template_id: null },
      { description: 'd' }
    ])
  })
})
