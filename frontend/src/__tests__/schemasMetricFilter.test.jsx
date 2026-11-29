/**
 * The Schemas page's Metric filter: the versions that model a metric, or name a derived one. The
 * Metrics drawer's "and N more" arrives on it with every status listed, so the page shows just the
 * versions the drawer counted. It is under Filters, and the line under the toolbar names it.
 */
import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SchemasTab } from '../components/tabs/SchemasTab'
import { api } from '../api'
import { schemasUsingMetricUrl } from '../routes'
import { filterList, openFiltersPanel, toggleInList } from '../test/listFilters'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const version = (v, status, over = {}) => ({
  schema_uuid: `s-press-${v}`, schema_name: v === 1 ? 'Press' : `Press_v${v}`, lineage_name: 'Press', version: v, status,
  created_at: `2026-11-0${v}T09:00:00Z`, parent_schema_id: v > 1 ? `s-press-${v - 1}` : null,
  schema_definition: { type: 'object', properties: { 'Controller/PART_COUNT': {} } }, derived_metrics: [], ...over,
})
const SCHEMAS = [
  version(1, 'archived'),
  version(2, 'active', { derived_metrics: ['Controller/PARTS_PER_HOUR'] }),
  { schema_uuid: 's-lathe', schema_name: 'Lathe', lineage_name: 'Lathe', version: 1, status: 'active', created_at: '2026-11-01T09:00:00Z', schema_definition: { type: 'object', properties: { 'Spindle/LOAD': {} } }, derived_metrics: [] },
]

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/schemas') ? SCHEMAS : []))
})

afterEach(() => window.history.replaceState(null, '', '/'))

const names = () => [...document.querySelectorAll('.table-wrap tbody td strong')].map(s => s.textContent)
const show = async (url) => {
  window.history.replaceState(null, '', url)
  render(<SchemasTab showToast={vi.fn()} hasPermission={() => true} onSelectSchema={vi.fn()} />)
  await waitFor(() => expect(names().length).toBeGreaterThan(0))
}

describe("the Schemas page's Metric filter", () => {
  it("arrives from the Metrics drawer's link on every version that models the metric, superseded ones too", async () => {
    expect(schemasUsingMetricUrl('Controller/PART_COUNT')).toBe('/schemas?metric=Controller%2FPART_COUNT&status=all')
    await show(schemasUsingMetricUrl('Controller/PART_COUNT'))
    expect(names()).toEqual(['Press', 'Press_v2'])
    expect(screen.getByText(/Showing the versions that use the metric/)).toHaveTextContent('Showing the versions that use the metric Controller/PART_COUNT.')
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeInTheDocument()
  })

  it('finds the versions that name a derived metric, and tags it in the list', async () => {
    await show(schemasUsingMetricUrl('Controller/PARTS_PER_HOUR'))
    expect(names()).toEqual(['Press_v2'])
    const option = within(filterList('Metric')).getByRole('checkbox', { name: /Controller\/PARTS_PER_HOUR/ }).closest('label')
    expect(option).toHaveTextContent('Derived')
  })

  it('offers every metric a version uses, counted, and Clear in the panel resets it', async () => {
    // Current, the page's default, hides the superseded Press; the order is the registry's.
    await show('/schemas')
    expect(names()).toEqual(['Press_v2', 'Lathe'])
    const list = filterList('Metric')
    expect(within(list).getAllByRole('checkbox').map(b => b.closest('label').textContent.replace(/Derived/, ' ').replace(/\s+/g, ' ').trim()))
      .toEqual(['Controller/PART_COUNT 1', 'Controller/PARTS_PER_HOUR 1', 'Spindle/LOAD 1'])
    toggleInList('Metric', 'Spindle/LOAD')
    await waitFor(() => expect(names()).toEqual(['Lathe']))
    expect(window.location.search).toBe('?metric=Spindle%2FLOAD')
    fireEvent.click(within(openFiltersPanel()).getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(names()).toEqual(['Press_v2', 'Lathe']))
    expect(screen.queryByText(/Showing the versions that use/)).toBeNull()
  })
})
