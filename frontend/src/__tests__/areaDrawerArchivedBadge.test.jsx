/**
 * The Areas drawer's subtitle says what is the exception, as the Cells drawer's and the Site Map panel's
 * do: Archived on an archived area, and nothing on one in service. The counts are the tree's.
 */
import React from 'react'
import { render, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AreasTab } from '../components/tabs/AreasTab'
import { api } from '../api'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    loadAreaPlanUrl: vi.fn().mockResolvedValue('blob:plan-1'),
    api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), uploadAreaPlan: vi.fn(), removeAreaPlan: vi.fn() }
  }
})

const area = (id, name, extra = {}) => ({ area_id: id, area_name: name, description: null, icon: 'Factory', plan_path: null, plan_aspect: null, is_archived: false, ...extra })
const AREAS = [area('area-a', 'North Shop'), area('area-old', 'Old Hall', { is_archived: true })]

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/areas') ? AREAS : []))
})

const panel = () => document.querySelector('.context-panel-open')
const openArea = async (address) => {
  window.history.replaceState(null, '', address)
  render(<AreasTab showToast={vi.fn()} hasPermission={() => true} />)
  await waitFor(() => expect(panel()).toBeTruthy())
}

describe('the Areas drawer\'s subtitle', () => {
  it('is the Archived badge on an archived area', async () => {
    await openArea('/areas?area=area-old&lifecycle=archived')
    const subtitle = panel().querySelector('.context-panel-subtitle')
    expect([...subtitle.querySelectorAll('.badge')].map(b => b.textContent)).toEqual(['ARCHIVED'])
  })

  it('is not drawn for an area in service', async () => {
    await openArea('/areas?area=area-a')
    expect(panel().querySelector('.context-panel-subtitle')).toBeNull()
  })
})
