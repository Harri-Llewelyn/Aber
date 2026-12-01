import React from 'react'
import { render, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { api } from '../api'
import { devicesInGroupUrl } from '../routes'
import { decodeList } from '../hooks/useUrlState'
import { tooltipOf } from '../test/tooltips'

/**
 * A device's metric groups, in the Devices table's column and in its drawer, are each a link that sets the
 * Metric groups filter to that group alone, as a record's chip opens one record. From the table the list
 * narrows to the group; from the drawer the drawer closes onto that list. The address holds the group as
 * written, a space, a comma or a slash included.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() } }
}))

const schema = (id, names) => ({
  schema_uuid: id, schema_name: `Schema_${id}`, status: 'active',
  schema_definition: { properties: Object.fromEntries(names.map(name => [name, {}])) }
})
const SCHEMAS = [
  schema('ssssssss-0000-4000-8000-000000000001', ['MotionDevice/Speed', 'Energy/kWh']),
  schema('ssssssss-0000-4000-8000-000000000002', ['Lathe Head/Temperature', 'Energy/kWh']),
]
const device = (n, name, schemaId) => ({
  asset_id: `aaaaaaaa-0000-4000-8000-00000000000${n}`, asset_name: name, sparkplug_id: `devaaaaaaaa0000400080000${n}`,
  status: 'ONLINE', is_quarantined: false, is_archived: false, active_gateway_id: null, cell_id: null,
  location_scope: 'cell', effective_cell_id: null, location_source: 'unassigned',
  first_dbirth_at: '2026-07-27T12:00:00Z', created_at: '2026-07-20T12:00:00Z', submodel_schema_ids: [schemaId],
})
const PRESS = device(1, 'Press_01', SCHEMAS[0].schema_uuid)
const LATHE = device(2, 'Lathe_02', SCHEMAS[1].schema_uuid)

const show = async (address) => {
  window.history.replaceState({}, '', address)
  api.get.mockImplementation((p) => {
    if (p.startsWith('/api/v1/schemas')) return Promise.resolve(SCHEMAS)
    if (p.startsWith('/api/v1/devices')) return Promise.resolve([PRESS, LATHE])
    return Promise.resolve([])
  })
  render(<DevicesTab showToast={vi.fn()} onSelectDevice={vi.fn()} hasPermission={() => true} />)
  await waitFor(() => expect(document.querySelectorAll('.page-main tbody tr').length).toBeGreaterThan(0))
}
const listed = () => [...document.querySelectorAll('.page-main tbody tr td strong')].map(el => el.textContent)
const rowOf = (name) => [...document.querySelectorAll('.page-main tbody tr')].find(tr => tr.querySelector('td strong')?.textContent === name)
const groups = () => decodeList(new URLSearchParams(window.location.search).get('group'))
const drawer = () => document.querySelector('.context-panel-open')

beforeEach(() => vi.clearAllMocks())

describe('a metric group in the Devices table', () => {
  it('is a link to the devices in that group, with a short tooltip', async () => {
    await show('/devices')
    const link = within(rowOf('Press_01')).getByRole('link', { name: 'MotionDevice' })
    expect(link).toHaveAttribute('href', devicesInGroupUrl('MotionDevice'))
    expect(link).toHaveClass('chip')
    expect(tooltipOf(link)).toBe('Show the devices in MotionDevice')
  })

  it('sets the Metric groups filter to that group alone, and the list narrows to it', async () => {
    await show('/devices?group=Energy')
    await waitFor(() => expect(listed().sort()).toEqual(['Lathe_02', 'Press_01']))
    fireEvent.click(within(rowOf('Press_01')).getByRole('link', { name: 'MotionDevice' }))
    await waitFor(() => expect(listed()).toEqual(['Press_01']))
    expect(groups()).toEqual(['MotionDevice'])
    // The click filtered the list; it did not open the row's drawer.
    expect(drawer()).toBeNull()
  })

  it('keeps a group with a space as written, through the address', async () => {
    await show('/devices')
    fireEvent.click(within(rowOf('Lathe_02')).getByRole('link', { name: 'Lathe Head' }))
    await waitFor(() => expect(listed()).toEqual(['Lathe_02']))
    expect(groups()).toEqual(['Lathe Head'])
  })
})

describe('a metric group in the device\'s drawer', () => {
  it('closes the drawer onto the list filtered to that group', async () => {
    await show(`/devices?device=${LATHE.asset_id}`)
    await waitFor(() => expect(drawer()).toBeTruthy())
    fireEvent.click(within(drawer()).getByRole('link', { name: 'Lathe Head' }))
    await waitFor(() => expect(drawer()).toBeNull())
    expect(groups()).toEqual(['Lathe Head'])
    expect(new URLSearchParams(window.location.search).get('device')).toBeNull()
    expect(listed()).toEqual(['Lathe_02'])
  })
})

describe('devicesInGroupUrl', () => {
  it('holds a group with a space, a comma or a slash as written', () => {
    for (const group of ['Lathe Head', 'A, B', 'Odd/Name', '100%']) {
      const url = new URL(devicesInGroupUrl(group), 'http://aber.local')
      expect(url.pathname).toBe('/devices')
      expect(decodeList(url.searchParams.get('group'))).toEqual([group])
    }
  })
})
