import React from 'react'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { SchemasTab } from '../components/tabs/SchemasTab'
import { api } from '../api'

/**
 * The Schemas table spends no column on the record's UUID, as the other list pages spend none: the
 * search still finds a schema by it, and the drawer shows it first, copyable.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const LATHE = {
  schema_uuid: '44440000-0000-4000-8000-000000000004', schema_name: 'Lathe_Profile', version: 1, status: 'active',
  change_description: 'Initial release', parent_schema_id: null, schema_definition: { properties: {} },
}
const PRESS = { ...LATHE, schema_uuid: '55550000-0000-4000-8000-000000000005', schema_name: 'Press_Profile' }

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/schemas') ? [LATHE, PRESS] : []))
})

const rows = () => [...document.querySelectorAll('table.table-fit tbody tr')]

describe('the Schemas table', () => {
  it('draws no UUID column, and no cell holds the UUID', async () => {
    render(<SchemasTab showToast={vi.fn()} hasPermission={() => true} />)
    await waitFor(() => expect(rows()).toHaveLength(2))
    const heads = [...document.querySelectorAll('table.table-fit thead th')].map(th => th.textContent.trim()).filter(Boolean)
    expect(heads).toEqual(['Schema Name', 'Version', 'Change Description', 'Devices'])
    expect(document.querySelector('table.table-fit').textContent).not.toContain(LATHE.schema_uuid)
  })

  it('still finds a schema by its UUID, and its drawer shows the UUID first, copyable', async () => {
    render(<SchemasTab showToast={vi.fn()} hasPermission={() => true} />)
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.change(screen.getByLabelText('Search the schema registry'), { target: { value: '55550000' } })
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0].textContent).toContain('Press_Profile')

    fireEvent.click(rows()[0].children[1])
    const panel = await waitFor(() => {
      const open = document.querySelector('.context-panel-open')
      expect(open).toBeTruthy()
      return open
    })
    const first = panel.querySelector('.context-field')
    expect(first.querySelector('.context-field-label').textContent).toBe('Schema UUID')
    expect(first.querySelector('.context-field-value').textContent).toContain(PRESS.schema_uuid)
  })
})
