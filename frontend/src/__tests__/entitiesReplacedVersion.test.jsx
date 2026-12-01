import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EntitiesTab } from '../components/tabs/EntitiesTab'
import { DEFAULT_ROLE_PERMISSIONS_MAP } from '../hooks/usePermissions'
import { REPLACED_VERSION_WORDS, archivedRow, isReplacedVersion, variantBadge } from '../utils/entities'
import { api } from '../api'

/**
 * A schema version a newer one replaced is archived (0356): the Entities page lists it on the Archived tab,
 * under Schema Versions, and not under Active with a badge. The publish archived it, not Archive, so its
 * drawer says why and has none of the archive's acts: no Restore, no Permanent Delete, no auto-purge.
 * A disabled automation is listed without a badge: whether it is on is the Automations page's to say.
 */

const { from } = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    realGet: actual.api.get,
    api: {
      get: vi.fn(), post: vi.fn(), delete: vi.fn(), findEntities: vi.fn(), listPeople: vi.fn(), listUserAccounts: vi.fn(),
      automationsForEntity: vi.fn(), displayNamesFor: vi.fn(), assetExportDownloadUrl: vi.fn(),
    },
  }
})
vi.mock('../lib/supabaseClient', () => ({
  SUPABASE_URL: 'http://stack.test', SUPABASE_GATEWAY_KEY: 'not-a-real-key',
  supabase: { from, rpc: vi.fn(), functions: { invoke: vi.fn() }, auth: { getSession: vi.fn() } },
}))

const uuid = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const directoryRow = (kind, n, name, extra = {}) => ({
  kind, id: uuid(n), name, description: null, state: 'active', variant: null, second_ids: [],
  area_id: null, cell_id: null, gateway_id: null, device_id: null, page_id: uuid(n), ...extra,
})
const OLD_VERSION = directoryRow('schemas', 6, 'Lathe_Schema', {
  state: 'archived', variant: 'archived', second_ids: ['https://example.org/lathe'], description: 'Version 1',
})
const DRAFT = directoryRow('schemas', 7, 'Lathe_Schema', { variant: 'draft' })
const OFF = directoryRow('automations', 9, 'Coolant is low', { second_ids: ['coolant-low'], page_id: 'coolant-low', variant: 'disabled' })
/** A replaced version as `/api/v1/archives` answers it. */
const ARCHIVED_VERSION = { entity_id: OLD_VERSION.id, name: OLD_VERSION.name, entity_type: 'schema', archived_at: null, auto_delete_at: null, directory: OLD_VERSION }
const ARCHIVED_CELL = {
  entity_id: uuid(30), name: 'Old bay', entity_type: 'cell', archived_at: '2026-10-01T10:00:00Z', auto_delete_at: null,
  directory: directoryRow('cells', 30, 'Old bay', { state: 'archived' }),
}

const holds = (role) => (permission) => (DEFAULT_ROLE_PERMISSIONS_MAP[role] || []).includes(permission)
const address = () => window.location.pathname + window.location.search
const panel = () => document.querySelector('.context-panel')
const drawer = () => within(panel())
const labels = () => [...panel().querySelectorAll('.context-panel-fields dt')].map(dt => dt.textContent.trim())
const fieldValue = (label) => [...panel().querySelectorAll('.context-panel-fields .context-field')]
  .find(f => f.querySelector('dt').textContent.trim() === label)?.querySelector('dd').textContent.trim()
const acts = () => [...panel().querySelectorAll('.context-panel-actions .context-action')]
const headings = () => [...document.querySelectorAll('.group-heading-label')].map(el => el.textContent)
const names = () => [...document.querySelectorAll('tbody tr.row-selectable')].map(tr => tr.querySelector('strong').textContent)
const rowOf = (name) => [...document.querySelectorAll('tbody tr.row-selectable')].find(tr => tr.querySelector('strong').textContent === name)

const show = async (url, { role = 'Shopfloor_Manager', entities = [DRAFT, OFF], archives = [ARCHIVED_CELL, ARCHIVED_VERSION] } = {}) => {
  window.history.replaceState(null, '', url)
  api.get.mockImplementation((path) => {
    if (path.startsWith('/api/v1/entities')) return Promise.resolve(entities)
    if (path.startsWith('/api/v1/archives/retired')) return Promise.resolve([])
    if (path.startsWith('/api/v1/archives/exports')) return Promise.resolve([])
    if (path.startsWith('/api/v1/archives')) return Promise.resolve(archives)
    return Promise.resolve([])
  })
  render(<main><EntitiesTab showToast={vi.fn()} userRole={role} hasPermission={holds(role)} /></main>)
}
const expandAll = async () => {
  const button = await screen.findByRole('button', { name: /^(Expand|Collapse) all$/ })
  if (button.textContent === 'Expand all') fireEvent.click(button)
}
const open = async (name) => {
  await waitFor(() => expect(rowOf(name)).toBeTruthy())
  fireEvent.click(rowOf(name))
  await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
}

beforeEach(() => {
  vi.clearAllMocks()
  api.findEntities.mockResolvedValue([])
  api.listPeople.mockResolvedValue([])
  api.listUserAccounts.mockResolvedValue([])
  api.automationsForEntity.mockResolvedValue([])
  api.displayNamesFor.mockResolvedValue(new Map())
})

describe('what sets a row apart', () => {
  it('badges a draft, and neither a replaced version, which its tab names, nor a disabled automation', () => {
    expect(variantBadge(DRAFT)?.label).toBe('Draft')
    expect(variantBadge(OLD_VERSION)).toBeNull()
    expect(variantBadge(OFF)).toBeNull()
  })

  it('knows a replaced version by its kind and its state, and nothing else archived as one', () => {
    expect(isReplacedVersion(archivedRow(ARCHIVED_VERSION))).toBe(true)
    expect(isReplacedVersion(DRAFT)).toBe(false)
    expect(isReplacedVersion(archivedRow(ARCHIVED_CELL))).toBe(false)
  })
})

describe('the Active tab', () => {
  it('lists a draft with its badge and a disabled automation with none', async () => {
    await show('/entities')
    await expandAll()
    expect(headings()).toEqual(['Schema Versions', 'Automations'])
    expect(rowOf('Lathe_Schema').cells[0]).toHaveTextContent('Draft')
    expect(rowOf('Coolant is low').cells[0].querySelector('.badge')).toBeNull()
  })
})

describe('the Archived tab', () => {
  it('lists a replaced version under Schema Versions, beside what was archived', async () => {
    await show('/entities/archived')
    await expandAll()
    expect(headings()).toEqual(['Cells', 'Schema Versions'])
    expect(names()).toEqual(['Old bay', 'Lathe_Schema'])
    // No badge: the tab says it is archived.
    expect(rowOf('Lathe_Schema').cells[0].querySelector('.badge')).toBeNull()
  })

  it('opens its drawer, which says why it is archived and offers its page first, and none of the archive\'s acts', async () => {
    await show('/entities/archived', { role: 'Administrator' })
    await expandAll()
    await open('Lathe_Schema')
    expect(fieldValue('Why Archived')).toBe(REPLACED_VERSION_WORDS)
    expect(labels()).not.toContain('Archived At')
    expect(labels()).not.toContain('Auto-Purge')
    expect(fieldValue('Semantic ID')).toBe('https://example.org/lathe')
    const said = acts().map(a => a.textContent.trim())
    expect(said[0]).toBe('View in Schemas')
    expect(acts()[0]).toHaveClass('btn-primary')
    expect(acts()[0]).toHaveAttribute('href', `/schemas?search=${OLD_VERSION.id}`)
    for (const act of ['Restore', 'Permanent Delete', 'Export Bundle…']) expect(said).not.toContain(act)
    expect(said).toContain('View in Audit Trail')
    expect(drawer().queryByText('Archived version')).toBeNull()
  })

  it('leaves an archived cell its Restore and its Permanent Delete', async () => {
    await show('/entities/archived', { role: 'Administrator' })
    await expandAll()
    await open('Old bay')
    const said = acts().map(a => a.textContent.trim())
    expect(said[0]).toBe('Restore')
    expect(said).toContain('Permanent Delete')
    expect(labels()).toContain('Archived At')
  })

  it('opens it, on this tab, for its whole id', async () => {
    api.findEntities.mockResolvedValue([OLD_VERSION])
    await show(`/entities?find=${OLD_VERSION.id}`)
    await waitFor(() => expect(address()).toBe(`/entities/archived?find=${OLD_VERSION.id}&entity=${OLD_VERSION.id}`))
    await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
    expect(fieldValue('Why Archived')).toBe(REPLACED_VERSION_WORDS)
  })
})

describe('the read of the archived rows', () => {
  afterEach(() => { from.mockReset() })
  const tables = (answers) => from.mockImplementation((table) => {
    const builder = {
      select: () => builder,
      eq: (column, value) => Promise.resolve(answers[table]?.(column, value) ?? { data: [], error: null }),
      in: () => Promise.resolve({ data: [], error: null }),
    }
    return builder
  })

  it('takes each replaced version from the directory, with no date and no timer', async () => {
    const { realGet } = await import('../api')
    tables({ entity_directory: (column, value) => ({ data: column === 'state' && value === 'archived' ? [OLD_VERSION] : [], error: null }) })
    expect(await realGet('/api/v1/archives')).toEqual([{
      entity_id: OLD_VERSION.id, name: 'Lathe_Schema', entity_type: 'schema', archived_at: null, auto_delete_at: null, directory: OLD_VERSION,
    }])
  })

  it('lists none without the directory, and the rest as before', async () => {
    const { realGet } = await import('../api')
    tables({
      cells: () => ({ data: [{ id: ARCHIVED_CELL.entity_id, name: 'Old bay', archived_at: '2026-10-01T10:00:00Z', auto_delete_at: null }], error: null }),
      entity_directory: () => ({ data: null, error: { message: 'timed out' } }),
    })
    expect((await realGet('/api/v1/archives')).map(r => [r.name, r.entity_type])).toEqual([['Old bay', 'cell']])
  })
})
