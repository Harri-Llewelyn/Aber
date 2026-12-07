import React from 'react'
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { EntitiesTab } from '../components/tabs/EntitiesTab'
import { api } from '../api'
import { supabase } from '../lib/supabaseClient'
import { PERMISSION_UUIDS } from '../constants'
import { HELD_AGAIN_ROW } from '../utils/quarantineHold'
import { deviceUrl } from '../routes'
import { tabLink } from '../test/tabBar'
import { tooltipOf } from '../test/tooltips'

/**
 * A registered device held again in Quarantine is archived from its row's drawer, with the dialog the
 * Registered drawer uses, and then deleted from Entities: the database refuses its delete until it is
 * archived (0337). Archived, it leaves the queue, whose births it no longer holds, and is listed with
 * the archived devices. A device nobody registered keeps Reject and is offered no archive.
 */

vi.mock('../lib/supabaseClient', () => ({
  supabase: { from: vi.fn(), functions: { invoke: vi.fn() } }
}))

const HELD = 'cccccccc-0000-4000-8000-000000001687'

const queued = (over = {}) => ({
  asset_id: HELD, quarantine_id: HELD, asset_name: 'CNC_01', reported_identity: 'cnc-1', gateway_id: 'gw-1',
  gateway_name: 'Line_A_Gateway', quarantine_reason: 'GATEWAY_MISMATCH: published by another gateway',
  reported_metrics: [], birth_payload: '[]', is_quarantined: true, requarantined_at: null, ...over
})
const REGISTERED = { requarantined_at: '2026-11-24T09:00:00Z' }

beforeEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/devices')
})

async function openQueue(over, hasPermission = () => true) {
  vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(
    path.startsWith('/api/v1/quarantine') ? [queued(over)] : []))
  const showToast = vi.fn()
  render(<DevicesTab showToast={showToast} onSelectDevice={vi.fn()} hasPermission={hasPermission} />)
  fireEvent.click(tabLink('Quarantine'))
  const approve = await screen.findByRole('button', { name: /Approve & Onboard/ })
  return { row: approve.closest('tr'), showToast }
}

/** The row's drawer, opened by a click on the row: its pinned acts, by their labels. */
async function openDrawer(row) {
  fireEvent.click(row)
  const panel = await waitFor(() => {
    const open = document.querySelector('.context-panel-open')
    expect(open).not.toBeNull()
    return open
  })
  const acts = within(panel.querySelector('.context-panel-actions'))
  return { panel, acts, labels: acts.getAllByRole('button').map(b => b.textContent.trim()) }
}

describe('the Quarantine row of a registered device held again', () => {
  it('offers Archive Device beside Approve & Onboard in its drawer, in place of Reject', async () => {
    const { row } = await openQueue(REGISTERED)
    const actions = within(row.querySelector('td.row-actions')).getAllByRole('button').map(b => b.textContent)
    expect(actions).toEqual(['Approve & Onboard'])
    const { acts, labels } = await openDrawer(row)
    expect(labels).toEqual(['Approve & Onboard', 'Archive Device'])
    expect(acts.getByRole('button', { name: 'Archive Device' })).toBeEnabled()
  })

  it('archives it through the details panel\'s dialog, with its subject and its auto-purge', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const { row, showToast } = await openQueue(REGISTERED)
    fireEvent.click((await openDrawer(row)).acts.getByRole('button', { name: 'Archive Device' }))
    const dialog = await screen.findByRole('dialog', { name: /Archive Device/ })
    expect(dialog).toHaveTextContent('CNC_01')
    fireEvent.change(within(dialog).getByLabelText('Auto-Purge'), { target: { value: '90' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive Device' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/v1/devices/${HELD}/archive`, { auto_delete_days: 90 }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Archive Device/ })).toBeNull())
    expect(showToast).toHaveBeenCalledWith("Device 'CNC_01' archived", 'success', expect.objectContaining({ to: expect.stringContaining(HELD) }))
  })

  it('is disabled, naming the roles, for a role that may not archive', async () => {
    const { row } = await openQueue(REGISTERED, (id) => id !== PERMISSION_UUIDS.ARCHIVE_MANAGE)
    const archive = (await openDrawer(row)).acts.getByRole('button', { name: 'Archive Device' })
    expect(archive).toHaveAttribute('aria-disabled', 'true')
    expect(tooltipOf(archive)).toMatch(/Administrator|Manager/)
  })

  it('says in its row that archiving is the way to delete it', () => {
    expect(HELD_AGAIN_ROW).toMatch(/archive it, then delete it from Entities/)
  })
})

describe('the Quarantine row of a device nobody registered', () => {
  it('keeps Reject, in its drawer, and is offered no archive', async () => {
    const { row } = await openQueue()
    expect(within(row).queryByRole('button', { name: 'Reject' })).toBeNull()
    expect((await openDrawer(row)).labels).toEqual(['Approve & Onboard', 'Reject'])
  })
})

describe('an archived device held again', () => {
  const ARCHIVED_HELD = {
    asset_id: HELD, asset_name: 'CNC_01', is_quarantined: true, is_archived: true,
    requarantined_at: '2026-11-24T09:00:00Z', archived_at: '2026-11-26T09:00:00Z', status: 'OFFLINE', schema_ids: []
  }

  it('is not read into the queue', async () => {
    const rows = [
      { id: HELD, name: 'CNC_01', is_quarantined: true, is_archived: true, requarantined_at: '2026-11-24T09:00:00Z' },
      { id: 'dddddddd-0000-4000-8000-000000001687', name: 'Unknown_Robot', is_quarantined: true, is_archived: false }
    ]
    const devices = { select: () => devices, eq: () => Promise.resolve({ data: rows, error: null }) }
    const config = { select: () => config, in: () => Promise.resolve({ data: [], error: null }) }
    supabase.from.mockImplementation((table) => (table === 'devices' ? devices : config))
    const queue = await api.get('/api/v1/quarantine')
    expect(queue.map(q => q.asset_name)).toEqual(['Unknown_Robot'])
  })

  it('opens on Registered, listed with the archived, and its panel says Restore returns it to the queue', async () => {
    window.history.replaceState(null, '', `/devices?search=${HELD}`)
    vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/devices') ? [ARCHIVED_HELD] : []))
    render(<DevicesTab showToast={vi.fn()} onSelectDevice={vi.fn()} hasPermission={() => true} />)
    const panel = await waitFor(() => {
      const open = document.querySelector('.context-panel-open')
      expect(open).not.toBeNull()
      return open
    })
    expect(within(panel).getByRole('list', { name: 'Warnings' }))
      .toHaveTextContent('Held in quarantine when it was archived. Restore returns it to the Quarantine tab.')
    expect(within(panel).getByRole('button', { name: /Restore Device/ })).toBeInTheDocument()
    expect(tabLink('Registered')).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('tr.row-selected.row-archived')).toHaveTextContent('CNC_01')
  })

  it('is on the Entities page\'s Archived tab, and Permanent Delete deletes it', async () => {
    window.history.replaceState(null, '', '/entities/archived')
    const archived = {
      entity_id: HELD, name: 'CNC_01', entity_type: 'device', archived_at: '2026-11-26T09:00:00Z', auto_delete_at: null,
      directory: { kind: 'devices', id: HELD, name: 'CNC_01', state: 'archived', variant: 'quarantined', second_ids: [] }
    }
    vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/archives') && !path.includes('/retired') && !path.includes('/exports') ? [archived] : []))
    const remove = vi.spyOn(api, 'delete').mockResolvedValue(true)
    render(<EntitiesTab showToast={vi.fn()} hasPermission={() => true} />)
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll('tbody tr:not(.table-group-row)')]
        .find(tr => tr.querySelector('strong')?.textContent === 'CNC_01')
      expect(found).toBeTruthy()
      return found
    })
    fireEvent.click(row)
    const panel = await waitFor(() => {
      const open = document.querySelector('.context-panel-open')
      expect(open).not.toBeNull()
      return open
    })
    expect(within(panel).getByRole('list', { name: 'Warnings' }))
      .toHaveTextContent('Held in quarantine when it was archived. Restore returns it to the Quarantine tab on the Devices page.')
    fireEvent.click(within(panel).getByRole('button', { name: /Permanent Delete/ }))
    fireEvent.change(await screen.findByLabelText(/Type the .* to confirm/i), { target: { value: 'CNC_01' } })
    fireEvent.click(await screen.findByRole('button', { name: /^Permanently Delete Device/ }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith(`/api/v1/devices/${HELD}`))
  })
})

describe('restoring a device archived while it was held', () => {
  const OTHER = 'eeeeeeee-0000-4000-8000-000000001687'
  const archivedDevice = (over = {}) => ({
    asset_id: HELD, asset_name: 'CNC_01', is_quarantined: true, is_archived: true,
    requarantined_at: '2026-11-24T09:00:00Z', archived_at: '2026-11-26T09:00:00Z', status: 'OFFLINE', schema_ids: [], ...over
  })
  const openPanel = () => waitFor(() => {
    const open = document.querySelector('.context-panel-open')
    expect(open).not.toBeNull()
    return open
  })

  /** The Devices drawer of an archived device, restored from it: the toast it leaves. */
  async function restoreOnDevices(device) {
    window.history.replaceState(null, '', `/devices?search=${device.asset_id}`)
    vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/devices') ? [device] : []))
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const showToast = vi.fn()
    render(<DevicesTab showToast={showToast} onSelectDevice={vi.fn()} hasPermission={() => true} />)
    fireEvent.click(within(await openPanel()).getByRole('button', { name: /Restore Device/ }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore Device' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/v1/devices/${device.asset_id}/restore`, {}))
    await waitFor(() => expect(showToast).toHaveBeenCalled())
    return showToast
  }

  /** The Entities drawer of an archived row, restored from it: the toast it leaves. */
  async function restoreOnEntities(entry) {
    window.history.replaceState(null, '', '/entities/archived')
    vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/archives') && !path.includes('/retired') && !path.includes('/exports') ? [entry] : []))
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const showToast = vi.fn()
    render(<EntitiesTab showToast={showToast} hasPermission={() => true} />)
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll('tbody tr:not(.table-group-row)')]
        .find(tr => tr.querySelector('strong')?.textContent === entry.name)
      expect(found).toBeTruthy()
      return found
    })
    fireEvent.click(row)
    fireEvent.click(within(await openPanel()).getByRole('button', { name: /^Restore/ }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore Device' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/v1/devices/${entry.entity_id}/restore`, {}))
    await waitFor(() => expect(showToast).toHaveBeenCalled())
    return showToast
  }
  const entityRow = (id, name, variant) => ({
    entity_id: id, name, entity_type: 'device', archived_at: '2026-11-26T09:00:00Z', auto_delete_at: null,
    directory: { kind: 'devices', id, name, state: 'archived', variant, second_ids: [] }
  })

  it('says on Devices that it went back to the Quarantine queue, and links to the device', async () => {
    const showToast = await restoreOnDevices(archivedDevice())
    expect(showToast).toHaveBeenCalledWith("Device 'CNC_01' restored to the Quarantine queue", 'success', { to: deviceUrl(HELD) })
  })

  it('says on Devices that any other device is restored to active service, as before', async () => {
    const showToast = await restoreOnDevices(archivedDevice({ asset_id: OTHER, asset_name: 'Lathe_01', is_quarantined: false, requarantined_at: null }))
    expect(showToast).toHaveBeenCalledWith("Device 'Lathe_01' restored to active service", 'success', { to: deviceUrl(OTHER) })
  })

  it('says on Entities that it went back to the Quarantine queue, and links to the device', async () => {
    const showToast = await restoreOnEntities(entityRow(HELD, 'CNC_01', 'quarantined'))
    expect(showToast).toHaveBeenCalledWith("Device 'CNC_01' restored to the Quarantine queue", 'success', { to: deviceUrl(HELD) })
  })

  it('says on Entities that any other entity is restored to active service, as before', async () => {
    const showToast = await restoreOnEntities(entityRow(OTHER, 'Lathe_01', null))
    expect(showToast).toHaveBeenCalledWith("Entity 'Lathe_01' restored to active service", 'success', { to: deviceUrl(OTHER) })
  })

  it('lands its link on the Quarantine tab, where the device waits', async () => {
    window.history.replaceState(null, '', deviceUrl(HELD))
    vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/devices') ? [archivedDevice({ is_archived: false, archived_at: null })]
        : path.startsWith('/api/v1/quarantine') ? [queued(REGISTERED)] : []))
    render(<DevicesTab showToast={vi.fn()} onSelectDevice={vi.fn()} hasPermission={() => true} />)
    await waitFor(() => expect(tabLink(/^Quarantine/)).toHaveAttribute('aria-current', 'page'))
    expect(await screen.findByRole('button', { name: 'Archive Device' })).toBeInTheDocument()
  })
})
