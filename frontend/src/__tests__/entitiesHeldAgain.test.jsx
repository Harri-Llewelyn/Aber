import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '../api'
import { supabase } from '../lib/supabaseClient'
import { EntitiesTab } from '../components/tabs/EntitiesTab'
import { entityWarnings, variantBadge } from '../utils/entities'
import { DEFAULT_ROLE_PERMISSIONS_MAP } from '../hooks/usePermissions'

/**
 * The Entities page tells a quarantined device registered and held again apart from one nobody
 * registered, in the Devices panel's words for each. entity_directory (0321) carries no
 * `requarantined_at`, so the page's reads take it from the device's own row, which every role reads;
 * where that read fails, the words fit both. A device archived while held says what Restore does,
 * whichever it is.
 */
vi.mock('../lib/supabaseClient', () => ({ supabase: { from: vi.fn(), rpc: vi.fn(), functions: { invoke: vi.fn() } } }))

const uuid = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const row = (id, name, extra = {}) => ({
  kind: 'devices', id, name, description: null, state: 'active', variant: 'quarantined', second_ids: [],
  area_id: null, cell_id: null, gateway_id: null, device_id: null, page_id: id, ...extra,
})
const AGAIN = row(uuid(1), 'CNC_01')
const NEW = row(uuid(2), 'Unknown_Robot')
const LATHE = row(uuid(3), 'Lathe 10', { variant: null })
const HELD_AT = '2026-11-24T09:00:00Z'

// The Devices panel's words for each (DevicesTab.jsx's selectedWarnings).
const REGISTERED = 'In quarantine: this device is registered, and is held again.'
const UNKNOWN = 'In quarantine: Aber could not match it to a registered device.'

/** supabase-js's query builder for one table, answering `answer` however it is narrowed. */
const table = (answer) => {
  const q = { select: () => q, eq: () => q, in: vi.fn(() => q), then: (resolve, reject) => Promise.resolve(answer).then(resolve, reject) }
  return q
}

beforeEach(() => vi.restoreAllMocks())

describe('a quarantined device\'s badge and warning', () => {
  it('say it is registered and held again, in the Devices panel\'s words', () => {
    const held = { ...AGAIN, requarantined_at: HELD_AT }
    expect(variantBadge(held)).toMatchObject({ label: 'Quarantined', title: 'Registered, and held again. Its readings are dropped until it is approved' })
    expect(entityWarnings(held)[0].text).toBe(
      `${REGISTERED} The Devices page's Quarantine tab says why. Its readings are dropped until it is approved there.`)
  })

  it('say nobody registered one new to Aber, which may be rejected', () => {
    const fresh = { ...NEW, requarantined_at: null }
    expect(variantBadge(fresh).title).toBe('Aber could not match it to a registered device. Its readings are dropped until it is approved')
    expect(entityWarnings(fresh)[0].text).toBe(
      `${UNKNOWN} Its readings are dropped until it is approved on the Devices page's Quarantine tab. It may be rejected there instead.`)
  })

  it('fit both kinds where the row does not say which, and for one archived while held', () => {
    expect(variantBadge(AGAIN).title).toBe('Its readings are dropped until somebody approves it')
    expect(entityWarnings(AGAIN)[0].text).toBe(
      "In quarantine: its readings are dropped until somebody approves it on the Devices page's Quarantine tab. One new to Aber may be rejected there instead.")
    const archived = { ...AGAIN, state: 'archived', requarantined_at: HELD_AT }
    expect(entityWarnings(archived)[0].text).toBe('Held in quarantine when it was archived. Restore returns it to the Quarantine tab on the Devices page.')
    expect(variantBadge(archived).title).toBe('Its readings are dropped until somebody approves it')
  })
})

describe('the Entities page\'s reads', () => {
  it('give each quarantined device in service its requarantined_at, and read no device for a page of none', async () => {
    const devices = table({ data: [{ id: AGAIN.id, requarantined_at: HELD_AT }, { id: NEW.id, requarantined_at: null }], error: null })
    supabase.from.mockImplementation((name) => (name === 'devices' ? devices : table({ data: [AGAIN, NEW, LATHE], error: null })))
    const rows = await api.get('/api/v1/entities')
    expect(rows.map(r => r.requarantined_at)).toEqual([HELD_AT, null, undefined])
    expect(devices.in).toHaveBeenCalledWith('id', [AGAIN.id, NEW.id])

    supabase.from.mockClear()
    supabase.from.mockImplementation(() => table({ data: [LATHE], error: null }))
    await api.get('/api/v1/entities')
    expect(supabase.from).not.toHaveBeenCalledWith('devices')
  })

  it('give a found device the same, and leave the rows as they were if the device read fails', async () => {
    supabase.rpc.mockResolvedValue({ data: [AGAIN], error: null })
    supabase.from.mockImplementation(() => table({ data: [{ id: AGAIN.id, requarantined_at: HELD_AT }], error: null }))
    expect((await api.findEntities('CNC'))[0].requarantined_at).toBe(HELD_AT)

    supabase.from.mockImplementation(() => table({ data: null, error: { message: 'permission denied' } }))
    expect(await api.findEntities('CNC')).toEqual([AGAIN])
  })
})

describe('the Entities page', () => {
  it('words a held device\'s drawer for its kind', async () => {
    window.history.replaceState(null, '', '/entities')
    vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/entities') ? [{ ...AGAIN, requarantined_at: HELD_AT }, { ...NEW, requarantined_at: null }] : []))
    vi.spyOn(api, 'findEntities').mockResolvedValue([])
    vi.spyOn(api, 'listPeople').mockResolvedValue([])
    vi.spyOn(api, 'listUserAccounts').mockResolvedValue([])
    vi.spyOn(api, 'automationsForEntity').mockResolvedValue([])
    vi.spyOn(api, 'displayNamesFor').mockResolvedValue(new Map())
    const role = 'Operator'
    render(<EntitiesTab showToast={vi.fn()} userRole={role} hasPermission={(p) => (DEFAULT_ROLE_PERMISSIONS_MAP[role] || []).includes(p)} />)

    const open = async (name) => {
      const expand = await screen.findByRole('button', { name: /^(Expand|Collapse) all$/ })
      if (expand.textContent === 'Expand all') fireEvent.click(expand)
      fireEvent.click((await screen.findAllByText(name)).find(el => el.closest('tbody')).closest('tr'))
      return waitFor(() => {
        const panel = document.querySelector('.context-panel-open')
        expect(panel).not.toBeNull()
        return within(panel).getByRole('list', { name: 'Warnings' })
      })
    }
    expect(await open('CNC_01')).toHaveTextContent(REGISTERED)
    expect(await open('Unknown_Robot')).toHaveTextContent(UNKNOWN)
  })
})
