import React from 'react'
import { render, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SystemTab } from '../components/tabs/SystemTab'
import { api } from '../api'
import { tabLink } from '../test/tabBar'

/**
 * Each of the System page's service rows opens a drawer, as every list's rows do, so a column a narrow
 * card hides (Service Type, Version, Reach) is still in view. The drawer has every field the row has, and
 * what the row's endpoint offers, pinned: Open Endpoint where this browser can open it, Copy Endpoint URL
 * where it cannot. The row keeps its chips, and a row's badges are one size.
 */
vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } }
})

const GRAFANA = {
  service_uuid: 'f1111111-0000-4000-8000-000000000006', service_name: 'Grafana Dashboards', service_type: 'MONITORING',
  endpoint_url: 'https://grafana.example.test/', exposure: 'NETWORK', image: 'grafana/grafana:13.2.0',
  image_fixable_critical: 0, image_fixable_high: 3, image_scanned_at: '2026-11-20T07:00:00Z', image_vulnerability_db_at: null,
  upstream_version: null, status: 'ACTIVE', last_heartbeat: '2026-11-27T10:00:00Z',
}
const MOSQUITTO = {
  service_uuid: 'f1111111-0000-4000-8000-000000000004', service_name: 'Mosquitto MQTT Broker', service_type: 'MQTT_BROKER',
  endpoint_url: 'mqtt://mosquitto:1883', exposure: 'UNKNOWN', image: null, upstream_version: null, status: 'UNKNOWN', last_heartbeat: null,
}

let originalClipboard
beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockResolvedValue([GRAFANA, MOSQUITTO])
  originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue() }, configurable: true, writable: true })
})
afterEach(() => {
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else delete navigator.clipboard
})

const openPanel = () => document.querySelector('.context-panel-open')
const drawer = () => within(openPanel())
/** The drawer's fields, label to the text of its value. */
const fieldsOf = () => Object.fromEntries([...openPanel().querySelectorAll('.context-field')]
  .map(f => [f.querySelector('dt').textContent.trim(), f.querySelector('dd').textContent.trim()]))
const query = (key) => new URLSearchParams(window.location.search).get(key)
const rowOf = (name) => within(document.querySelector('.card table')).getByText(name).closest('tr')

async function show(address = '/system') {
  window.history.replaceState(null, '', address)
  const showToast = vi.fn()
  render(<SystemTab showToast={showToast} userRole="Operator" />)
  await waitFor(() => expect(document.querySelector('.card tbody tr')).toBeTruthy())
  return { showToast }
}

describe('a System service row', () => {
  it('opens a drawer with every field the row has, the hidden columns among them, by its uuid in the address', async () => {
    await show()
    const row = rowOf('Grafana Dashboards')
    expect(row).toHaveClass('row-selectable')
    fireEvent.click(row)

    await waitFor(() => expect(openPanel()).not.toBeNull())
    expect(query('service')).toBe(GRAFANA.service_uuid)
    expect(row).toHaveClass('row-selected')
    expect(fieldsOf()).toMatchObject({
      'Service UUID': GRAFANA.service_uuid,
      'Service Type': 'Monitoring',
      Image: 'grafana/grafana:13.2.0',
      'Endpoint URL': 'https://grafana.example.test/',
      Reach: 'network',
      Liveness: 'ACTIVE',
    })
    expect(fieldsOf().Version).toMatch(/^13\.2\.0\s*3 CVEs$/)

    fireEvent.click(row)
    await waitFor(() => expect(openPanel()).toBeNull())
    expect(query('service')).toBeNull()
  })

  it('pins Open Endpoint where this browser can open the address, as the row\'s chip does', async () => {
    await show(`/system?service=${GRAFANA.service_uuid}`)
    await waitFor(() => expect(openPanel()).not.toBeNull())
    const open = drawer().getByRole('link', { name: /Open Endpoint/ })
    expect(open).toHaveAttribute('href', GRAFANA.endpoint_url)
    expect(open).toHaveAttribute('target', '_blank')
    expect(open).toHaveClass('btn-primary')
    expect(openPanel().querySelector('.context-panel-actions')).toContainElement(open)
    expect(drawer().queryByRole('button', { name: /Copy Endpoint URL/ })).toBeNull()
  })

  it('pins Copy Endpoint URL where it cannot, copies the address and says so', async () => {
    const { showToast } = await show(`/system/ingestion?service=${MOSQUITTO.service_uuid}`)
    await waitFor(() => expect(openPanel()).not.toBeNull())
    expect(fieldsOf()).toMatchObject({ Version: 'not recorded', Image: 'Not set', Reach: 'not recorded', Liveness: 'not observed' })
    expect(drawer().queryByRole('link', { name: /Open Endpoint/ })).toBeNull()
    fireEvent.click(drawer().getByRole('button', { name: /Copy Endpoint URL/ }))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Copied endpoint address to clipboard', 'success'))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(MOSQUITTO.endpoint_url)
  })

  it('opens from the keyboard, and closes with its X', async () => {
    await show()
    fireEvent.keyDown(rowOf('Grafana Dashboards'), { key: 'Enter' })
    await waitFor(() => expect(query('service')).toBe(GRAFANA.service_uuid))
    fireEvent.click(drawer().getByRole('button', { name: /Close/ }))
    await waitFor(() => expect(openPanel()).toBeNull())
    expect(query('service')).toBeNull()
  })

  it('opens nothing from its endpoint chip, which keeps its own act', async () => {
    await show('/system/ingestion')
    fireEvent.click(within(rowOf('Mosquitto MQTT Broker')).getByRole('button', { name: /endpoint address/ }))
    expect(openPanel()).toBeNull()
    expect(query('service')).toBeNull()
  })

  it('closes on a change of tab, which drops it from the address', async () => {
    await show(`/system?service=${GRAFANA.service_uuid}`)
    await waitFor(() => expect(openPanel()).not.toBeNull())
    fireEvent.click(tabLink('Ingestion & Messaging'))
    await waitFor(() => expect(openPanel()).toBeNull())
    expect(query('service')).toBeNull()
  })

  it('draws its badges at the table-cell size, so a row does not mix two', async () => {
    await show()
    for (const badge of rowOf('Grafana Dashboards').querySelectorAll('.badge')) expect(badge).toHaveClass('badge-sm')
  })
})
