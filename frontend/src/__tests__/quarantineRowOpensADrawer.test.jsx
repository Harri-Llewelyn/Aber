import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { api } from '../api'
import { PERMISSION_UUIDS } from '../constants'
import { HELD_AGAIN_ROW } from '../utils/quarantineHold'
import { deviceUrl, gatewayUrl, metricUrl } from '../routes'
import { tabLink } from '../test/tabBar'
import { tooltipOf } from '../test/tooltips'

/**
 * Each Quarantine row opens a drawer, as every list's rows do, so a column a narrow card hides is still
 * in view: the drawer has every field the row has, each metric the birth declared, the suggested match,
 * and the row's acts. The row keeps Approve & Onboard; Reject and Archive Device are the drawer's, and
 * open the dialogs the row's did.
 */
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), automationsForEntity: vi.fn() } }
})
vi.mock('../lib/supabaseClient', () => ({ supabase: { functions: { invoke: vi.fn() } } }))

const NEW = 'cccccccc-0000-4000-8000-000000001720'
const HELD = 'dddddddd-0000-4000-8000-000000001720'
const CANDIDATE = 'eeeeeeee-0000-4000-8000-000000001720'

const GATEWAYS = [{ gateway_id: 'gw-1', gateway_name: 'Line_A_Gateway', cell_id: null, location_scope: 'site_wide', status: 'ONLINE', is_archived: false, devices: [] }]
const SCHEMA = {
  schema_uuid: 'sch-1', schema_name: 'Robot_Arm_Schema', version: 1, status: 'active',
  schema_definition: { type: 'object', required: ['Axes/X/POSITION'], properties: { 'Axes/X/POSITION': { type: 'number' } } }
}
const CATALOG = [{ metric_uuid: 'm1', name: 'Axes/X/POSITION', datatype: 10, deprecated: false, further_semantic_ids: [] }]

const queued = (over = {}) => ({
  asset_id: NEW, quarantine_id: NEW, asset_name: 'Unknown_Robot', is_quarantined: true, is_archived: false, status: 'ONLINE',
  reported_identity: 'robot-7', quarantine_reason: 'UNKNOWN_DEVICE', gateway_id: 'gw-1', gateway_name: 'Line_A_Gateway',
  discovered_at: '2026-11-20T09:00:00Z', requarantined_at: null, description: null,
  reported_metrics: ['Axes/X/POSITION', 'Device Control/Rebirth'], birth_payload: '[]', ...over
})
// A device registered and awaiting its first birth, which the new one may be.
const candidate = {
  asset_id: CANDIDATE, asset_name: 'Unknown_Robot_01', is_quarantined: false, is_archived: false, status: 'OFFLINE',
  first_dbirth_at: null, created_at: '2026-11-19T09:00:00Z', submodel_schema_ids: ['sch-1'], location_scope: 'gateway'
}
const asDevice = (q) => ({ ...q, active_gateway_id: q.gateway_id, location_scope: 'gateway' })

async function openQueue(rows, hasPermission = () => true) {
  api.get.mockImplementation((path) => Promise.resolve(
    path.startsWith('/api/v1/quarantine') ? rows
      : path.startsWith('/api/v1/devices') ? [candidate, ...rows.map(asDevice)]
        : path.startsWith('/api/v1/gateways') ? GATEWAYS
          : path.startsWith('/api/v1/schemas') ? [SCHEMA]
            : path.startsWith('/api/v1/metric-catalog') ? CATALOG : []))
  render(<DevicesTab showToast={vi.fn()} onSelectDevice={vi.fn()} hasPermission={hasPermission} />)
  fireEvent.click(tabLink(/^Quarantine/))
  await screen.findAllByRole('button', { name: /Approve & Onboard/ })
  // The catalog is read apart from the page's lists.
  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/v1/metric-catalog'))
}

const rowOf = (name) => [...document.querySelectorAll('tbody tr')].find(tr => tr.querySelector('strong')?.textContent === name)
const openPanel = () => document.querySelector('.context-panel-open')
const drawer = async () => within(await waitFor(() => openPanel() || Promise.reject(new Error('no drawer open'))))
/** The drawer's fields, label to the text of its value. */
const fieldsOf = () => Object.fromEntries([...openPanel().querySelectorAll('.context-field')]
  .map(f => [f.querySelector('dt').textContent.trim(), f.querySelector('dd').textContent.trim()]))
const actsOf = () => within(openPanel().querySelector('.context-panel-actions')).getAllByRole('button').map(b => b.textContent.trim())
const query = (key) => new URLSearchParams(window.location.search).get(key)

beforeEach(() => {
  vi.clearAllMocks()
  api.automationsForEntity.mockResolvedValue([])
  window.history.replaceState(null, '', '/devices')
})

describe('a Quarantine row', () => {
  it('is a selectable row with a chevron, and opens its drawer by ?device= on the Quarantine tab', async () => {
    await openQueue([queued()])
    const row = rowOf('Unknown_Robot')
    expect(row).toHaveClass('row-selectable')
    expect(row).toHaveAttribute('tabindex', '0')
    fireEvent.click(row.querySelector('td'))
    await drawer()
    expect(window.location.pathname).toBe('/devices/quarantine')
    expect(query('device')).toBe(NEW)
    expect(rowOf('Unknown_Robot')).toHaveClass('row-selected')
    expect(openPanel()).toHaveAccessibleName('Unknown_Robot device details')

    // A second click on the row closes it, and the address with it.
    fireEvent.click(rowOf('Unknown_Robot').querySelector('td'))
    await waitFor(() => expect(openPanel()).toBeNull())
    expect(query('device')).toBeNull()
  })

  it('opens its drawer from the keyboard, and not from its own buttons', async () => {
    await openQueue([queued()])
    fireEvent.click(within(rowOf('Unknown_Robot')).getByRole('button', { name: /Approve & Onboard/ }))
    expect(await screen.findByRole('dialog', { name: /^Approve & Onboard — / })).toBeInTheDocument()
    expect(openPanel()).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    fireEvent.keyDown(rowOf('Unknown_Robot'), { key: 'Enter' })
    await drawer()
    expect(query('device')).toBe(NEW)
  })

  it('keeps Approve & Onboard alone, in a column the narrowest card hides', async () => {
    await openQueue([queued()])
    const cell = rowOf('Unknown_Robot').querySelector('td.row-actions')
    expect(cell).toHaveClass('fit-520')
    expect(within(cell).getAllByRole('button').map(b => b.textContent)).toEqual(['Approve & Onboard'])
  })
})

describe('its drawer', () => {
  it('has every field the row has, the reason at the top, and each metric the birth declared', async () => {
    await openQueue([queued()])
    fireEvent.click(rowOf('Unknown_Robot'))
    const panel = await drawer()

    expect(panel.getByRole('list', { name: 'Warnings' })).toHaveTextContent('UNKNOWN_DEVICE')
    const fields = fieldsOf()
    expect(Object.keys(fields)).toEqual(['Device UUID', 'Description', 'Published ID', 'Gateway', 'Discovered At', 'Payload'])
    expect(fields['Device UUID']).toBe(NEW)
    expect(fields['Published ID']).toBe('robot-7')
    expect(panel.getByRole('link', { name: /Line_A_Gateway/ })).toHaveAttribute('href', gatewayUrl('gw-1'))

    // A name the catalog has opens its entry; a control metric has none, and is a name only.
    expect(panel.getByRole('link', { name: /Axes\/X\/POSITION/ })).toHaveAttribute('href', metricUrl('m1'))
    expect(panel.queryByRole('link', { name: /Device Control\/Rebirth/ })).toBeNull()
    expect(fields.Payload).toContain('Device Control/Rebirth')
  })

  it('says a device that declared nothing reported no metrics, as its row does', async () => {
    await openQueue([queued({ reported_metrics: [] })])
    fireEvent.click(rowOf('Unknown_Robot'))
    await drawer()
    expect(fieldsOf().Payload).toBe('No metrics reported')
  })

  it('names the possible match the row shows, as a link to that device', async () => {
    await openQueue([queued({ reported_metrics: ['Axes/X/POSITION'] })])
    expect(within(rowOf('Unknown_Robot')).getByText(/Possible match: Unknown_Robot_01/)).toBeInTheDocument()
    fireEvent.click(rowOf('Unknown_Robot'))
    const warnings = (await drawer()).getByRole('list', { name: 'Warnings' })
    expect(warnings).toHaveTextContent(/Possible match: Unknown_Robot_01, a provisioned device awaiting its first birth \(1\/1 modelled metrics present/)
    expect(within(warnings).getByRole('link', { name: 'Unknown_Robot_01' })).toHaveAttribute('href', deviceUrl(CANDIDATE))
  })

  it('pins Approve & Onboard and Reject for a device nobody registered, each opening the dialog the row\'s did', async () => {
    await openQueue([queued()])
    fireEvent.click(rowOf('Unknown_Robot'))
    const panel = await drawer()
    expect(actsOf()).toEqual(['Approve & Onboard', 'Reject'])

    fireEvent.click(panel.getByRole('button', { name: /Approve & Onboard/ }))
    expect(await screen.findByRole('dialog', { name: /^Approve & Onboard — Unknown_Robot/ })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    fireEvent.click(panel.getByRole('button', { name: /Reject/ }))
    expect(await screen.findByRole('dialog', { name: /^Reject Device — Unknown_Robot/ })).toBeInTheDocument()
  })

  it('pins Archive Device for Reject on a registered device held again, and says when and why', async () => {
    await openQueue([queued({ asset_id: HELD, quarantine_id: HELD, asset_name: 'CNC_01', requarantined_at: '2026-11-24T09:00:00Z' })])
    fireEvent.click(rowOf('CNC_01'))
    const panel = await drawer()
    expect(actsOf()).toEqual(['Approve & Onboard', 'Archive Device'])
    expect(Object.keys(fieldsOf())).toContain('Held Again')
    fireEvent.focus(panel.getByRole('button', { name: 'What Held Again means' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent(HELD_AGAIN_ROW)

    fireEvent.click(panel.getByRole('button', { name: /Archive Device/ }))
    expect(await screen.findByRole('dialog', { name: /Archive Device/ })).toHaveTextContent('CNC_01')
  })

  it('greys out an act the role may not take, naming the roles that may', async () => {
    await openQueue([queued()], (id) => id !== PERMISSION_UUIDS.QUARANTINE_REJECT)
    fireEvent.click(rowOf('Unknown_Robot'))
    const reject = (await drawer()).getByRole('button', { name: /Reject/ })
    expect(reject).toHaveAttribute('aria-disabled', 'true')
    expect(tooltipOf(reject)).toMatch(/Administrator|Manager/)
  })

  it('closes once its device has left the queue, and the address with it', async () => {
    await openQueue([queued()])
    fireEvent.click(rowOf('Unknown_Robot'))
    const panel = await drawer()
    // Rejected: the lists are read again, and the queue is empty.
    api.post.mockResolvedValue({})
    api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/devices') ? [candidate] : []))
    fireEvent.click(panel.getByRole('button', { name: /Reject/ }))
    const dialog = await screen.findByRole('dialog', { name: /^Reject Device — / })
    fireEvent.change(within(dialog).getByLabelText('Type the device name to confirm'), { target: { value: 'Unknown_Robot' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject Device' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/api/v1/quarantine/${NEW}/reject`, {}))
    await waitFor(() => expect(openPanel()).toBeNull())
    await waitFor(() => expect(query('device')).toBeNull())
  })
})
