import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EntitiesTab } from '../components/tabs/EntitiesTab'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { DEFAULT_ROLE_PERMISSIONS_MAP } from '../hooks/usePermissions'
import { deviceUrl, devicesForSchemaUrl } from '../routes'
import { api } from '../api'

/**
 * A replaced schema version on the Entities page's Archived tab: its Auto-Purge cell is the quiet dash,
 * as its Archived At cell is, since it has no purge at all; a held archived device keeps Never
 * auto-purged. Its drawer names the devices in service still on it, a chip each that opens the device,
 * and past six "and N more" to the Devices page filtered to the version, which that page keeps. With
 * none the field is left out.
 */

const { from } = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    realDeviceIdsOnSchema: actual.api.deviceIdsOnSchema,
    api: {
      get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), findEntities: vi.fn(), listPeople: vi.fn(), listUserAccounts: vi.fn(),
      automationsForEntity: vi.fn(), deviceIdsOnSchema: vi.fn(), displayNamesFor: vi.fn(), assetExportDownloadUrl: vi.fn(),
    },
  }
})
vi.mock('../lib/supabaseClient', () => ({
  SUPABASE_URL: 'http://stack.test', SUPABASE_GATEWAY_KEY: 'not-a-real-key',
  supabase: { from, rpc: vi.fn(), functions: { invoke: vi.fn() }, auth: { getSession: vi.fn() } },
}))

const uuid = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const directoryRow = (kind, n, name, extra = {}) => ({
  kind, id: uuid(n), name, description: null, state: 'active', variant: null, second_ids: [],
  area_id: null, cell_id: null, gateway_id: null, device_id: null, page_id: uuid(n), ...extra,
})
const OLD_VERSION = directoryRow('schemas', 6, 'Lathe_Schema', { state: 'archived', variant: 'archived' })
/** A replaced version as `/api/v1/archives` answers it. */
const ARCHIVED_VERSION = { entity_id: OLD_VERSION.id, name: OLD_VERSION.name, entity_type: 'schema', archived_at: null, auto_delete_at: null, directory: OLD_VERSION }
/** An archived device with no timer: Never auto-purged is its exception to say. */
const KEPT_DEVICE = {
  entity_id: uuid(40), name: 'Old_Press', entity_type: 'device', archived_at: '2026-10-01T10:00:00Z', auto_delete_at: null,
  directory: directoryRow('devices', 40, 'Old_Press', { state: 'archived' }),
}

/** Devices in service, a held one, and the archived one: only those in service and not held are named. */
const device = (n, name, extra = {}) => directoryRow('devices', n, name, extra)
const LATHE_2 = device(12, 'Lathe_02')
const LATHE_1 = device(11, 'Lathe_01')
const HELD = device(13, 'Lathe_Held', { variant: 'quarantined' })
const MANY = Array.from({ length: 9 }, (_, i) => device(20 + i, `Mill_0${i + 1}`))

const holds = (role) => (permission) => (DEFAULT_ROLE_PERMISSIONS_MAP[role] || []).includes(permission)
const panel = () => document.querySelector('.context-panel')
const labels = () => [...panel().querySelectorAll('.context-panel-fields dt')].map(dt => dt.textContent.trim())
const field = (label) => [...panel().querySelectorAll('.context-panel-fields .context-field')]
  .find(f => f.querySelector('dt').textContent.trim() === label)?.querySelector('dd')
const rowOf = (name) => [...document.querySelectorAll('tbody tr.row-selectable')].find(tr => tr.querySelector('strong').textContent === name)

const show = async ({ entities = [LATHE_2, LATHE_1, HELD], archives = [KEPT_DEVICE, ARCHIVED_VERSION] } = {}) => {
  window.history.replaceState(null, '', '/entities/archived')
  api.get.mockImplementation((path) => {
    if (path.startsWith('/api/v1/entities')) return Promise.resolve(entities)
    if (path.startsWith('/api/v1/archives/retired')) return Promise.resolve([])
    if (path.startsWith('/api/v1/archives/exports')) return Promise.resolve([])
    if (path.startsWith('/api/v1/archives')) return Promise.resolve(archives)
    return Promise.resolve([])
  })
  render(<main><EntitiesTab showToast={vi.fn()} userRole="Administrator" hasPermission={holds('Administrator')} /></main>)
  const button = await screen.findByRole('button', { name: /^(Expand|Collapse) all$/ })
  if (button.textContent === 'Expand all') fireEvent.click(button)
  await waitFor(() => expect(rowOf('Lathe_Schema')).toBeTruthy())
}
const openVersion = async () => {
  fireEvent.click(rowOf('Lathe_Schema'))
  await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
  await waitFor(() => expect(api.deviceIdsOnSchema).toHaveBeenCalledWith(OLD_VERSION.id))
}

beforeEach(() => {
  vi.clearAllMocks()
  api.findEntities.mockResolvedValue([])
  api.listPeople.mockResolvedValue([])
  api.listUserAccounts.mockResolvedValue([])
  api.automationsForEntity.mockResolvedValue([])
  api.displayNamesFor.mockResolvedValue(new Map())
  api.deviceIdsOnSchema.mockResolvedValue([])
})

describe('a replaced version\'s Auto-Purge cell', () => {
  it('is the quiet dash, as its Archived At is, while a held archived device keeps Never auto-purged', async () => {
    await show()
    const [, , archivedAt, autoPurge] = rowOf('Lathe_Schema').cells
    expect(archivedAt).toHaveTextContent(/^—$/)
    expect(autoPurge).toHaveTextContent(/^—$/)
    expect(autoPurge.querySelector('.cell-meta')).toBeTruthy()
    expect(autoPurge.querySelector('.badge')).toBeNull()
    expect(rowOf('Old_Press').cells[3]).toHaveTextContent('Never auto-purged')
  })
})

describe('a replaced version\'s drawer', () => {
  it('names the devices in service still on it, in name order, each a chip that opens the device', async () => {
    // The archived device and one the page does not hold are on it too, and the held one.
    api.deviceIdsOnSchema.mockResolvedValue([LATHE_2.id, HELD.id, KEPT_DEVICE.entity_id, uuid(99), LATHE_1.id])
    await show()
    await openVersion()
    await waitFor(() => expect(labels()).toContain('Devices'))
    const chips = [...field('Devices').querySelectorAll('a')]
    expect(chips.map(a => a.textContent.trim())).toEqual(['Lathe_01', 'Lathe_02'])
    expect(chips.map(a => a.getAttribute('href'))).toEqual([deviceUrl(LATHE_1.id), deviceUrl(LATHE_2.id)])
    expect(within(field('Devices')).queryByText(/more/)).toBeNull()
    // After why it is archived, and no number stands for them.
    expect(labels().indexOf('Devices')).toBe(labels().indexOf('Why Archived') + 1)
  })

  it('past six, links the rest to the Devices page filtered to the version', async () => {
    api.deviceIdsOnSchema.mockResolvedValue(MANY.map(d => d.id))
    await show({ entities: MANY })
    await openVersion()
    await waitFor(() => expect(labels()).toContain('Devices'))
    const links = [...field('Devices').querySelectorAll('a')]
    expect(links.slice(0, 6).map(a => a.textContent.trim())).toEqual(MANY.slice(0, 6).map(d => d.name))
    const more = links[6]
    expect(links).toHaveLength(7)
    expect(more).toHaveTextContent(/^and 3 more$/)
    expect(more).toHaveAttribute('href', devicesForSchemaUrl(OLD_VERSION.id))
    expect(more).toHaveAttribute('href', `/devices?schema=${OLD_VERSION.id}`)
  })

  it('leaves the field out when no device in service is on it', async () => {
    api.deviceIdsOnSchema.mockResolvedValue([HELD.id, KEPT_DEVICE.entity_id])
    await show()
    await openVersion()
    await waitFor(() => expect(labels()).toContain('Why Archived'))
    expect(labels()).not.toContain('Devices')
    expect(panel()).not.toHaveTextContent(/\b0 devices\b/)
  })

  it('says so when the devices could not be read', async () => {
    api.deviceIdsOnSchema.mockRejectedValue(new Error('timed out'))
    await show()
    await openVersion()
    await waitFor(() => expect(labels()).toContain('Devices'))
    expect(field('Devices')).toHaveTextContent('Could not be read.')
  })

  it('reads nothing for an archived device, which is no version', async () => {
    await show()
    fireEvent.click(rowOf('Old_Press'))
    await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
    expect(labels()).toContain('Auto-Purge')
    expect(labels()).not.toContain('Devices')
    expect(api.deviceIdsOnSchema).not.toHaveBeenCalled()
  })
})

describe('the read of the devices on a version', () => {
  afterEach(() => { from.mockReset() })

  it('asks the device_schemas view for the version, and gives each device once', async () => {
    const { realDeviceIdsOnSchema } = await import('../api')
    const asked = []
    from.mockImplementation((table) => {
      const builder = {
        select: (columns) => { asked.push(['select', table, columns]); return builder },
        eq: (column, value) => {
          asked.push(['eq', column, value])
          return Promise.resolve({ data: [{ device_id: LATHE_1.id }, { device_id: LATHE_2.id }, { device_id: LATHE_1.id }], error: null })
        },
      }
      return builder
    })
    expect(await realDeviceIdsOnSchema(OLD_VERSION.id)).toEqual([LATHE_1.id, LATHE_2.id])
    expect(asked).toEqual([['select', 'device_schemas', 'device_id'], ['eq', 'schema_id', OLD_VERSION.id]])
  })

  it('asks nothing for an id that is not one', async () => {
    const { realDeviceIdsOnSchema } = await import('../api')
    expect(await realDeviceIdsOnSchema('not-an-id')).toEqual([])
    expect(from).not.toHaveBeenCalled()
  })
})

describe('the Devices page, opened on a replaced version', () => {
  const NEW_VERSION = { schema_uuid: uuid(7), schema_name: 'Lathe_Schema', status: 'active', version: 2, schema_definition: {} }
  const OLD = { schema_uuid: OLD_VERSION.id, schema_name: 'Lathe_Schema', status: 'archived', version: 1, schema_definition: {} }
  const onDevice = (n, name, schemaId) => ({
    asset_id: uuid(n), asset_name: name, status: 'ONLINE', sparkplug_id: `dev-${n}`, is_archived: false, is_quarantined: false,
    first_dbirth_at: '2026-11-01T10:00:00Z', created_at: '2026-10-01T10:00:00Z', location_scope: 'site_wide', location_source: 'explicit',
    last_birth_metrics: [], submodel_schema_ids: [schemaId],
  })

  it('keeps the version in its Schema filter and lists the devices still on it', async () => {
    window.history.replaceState(null, '', devicesForSchemaUrl(OLD_VERSION.id))
    api.get.mockImplementation((path) => {
      if (path.startsWith('/api/v1/devices')) return Promise.resolve([onDevice(11, 'Lathe_01', OLD_VERSION.id), onDevice(12, 'Lathe_02', NEW_VERSION.schema_uuid)])
      if (path.startsWith('/api/v1/schemas')) return Promise.resolve([NEW_VERSION, OLD])
      return Promise.resolve([])
    })
    render(<DevicesTab showToast={vi.fn()} hasPermission={() => true} userRole="Administrator" activeAlerts={[]} />)
    await waitFor(() => expect(screen.getByText('Lathe_01')).toBeInTheDocument())
    expect(screen.queryByText('Lathe_02')).toBeNull()
    expect(new URLSearchParams(window.location.search).get('schema')).toBe(OLD_VERSION.id)
  })
})
