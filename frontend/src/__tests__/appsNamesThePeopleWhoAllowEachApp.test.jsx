/**
 * Access Control › Apps names the people who allow each app (0366): the People column is one line
 * of chips, newest approval first, each opening the person on People, then "and N more" to the
 * app's drawer, which lists everyone. One read gives the whole table its names (list_app_people(),
 * beside list_apps()), so no row reads its own. The drawer has no count of them: its list names
 * them.
 */
import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabaseClient', () => ({
  SUPABASE_URL: 'https://api.site.test',
  SUPABASE_GATEWAY_KEY: 'sb_publishable_test',
  supabase: {
    auth: { getSession: vi.fn(() => new Promise(() => {})) },
    rpc: vi.fn(),
  },
}))

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: {
    listApps: vi.fn(),
    appApprovals: vi.fn(),
    listPeople: vi.fn(),
    personSessionSummary: vi.fn(),
    listGatewayCredentials: vi.fn(),
    listBrokerInventory: vi.fn(),
    listServicePrincipals: vi.fn(),
    listServiceTokens: vi.fn(),
    listRevokedServiceTokens: vi.fn(),
    listRevokedServicePrincipals: vi.fn(),
  },
}))

vi.mock('../components/common/CopyableId', () => ({ __esModule: true, default: () => null }))
vi.mock('../utils/copyText', () => ({ copyText: vi.fn().mockResolvedValue(true) }))

import { supabase } from '../lib/supabaseClient'
import { APP_PEOPLE_SHOWN, api } from '../api'
import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { appUrl, personUrl } from '../routes'

const ME = 'a0000000-0000-4000-8000-000000000001'
const REPORTS = 'a0d36600-0000-4000-8000-0000000366c1'
const DASHBOARD = 'a0d36600-0000-4000-8000-0000000366c2'
const UNUSED = 'a0d36600-0000-4000-8000-0000000366c3'
const person = (n, name = null) => ({
  user_id: `a0d36600-0000-4000-8000-0000000366b${n}`, email: `person${n}@site.test`, display_name: name,
})
const SHOWN = [person(1, 'Ffion Evans'), person(2), person(3, 'Gareth Jones'), person(4), person(5), person(6)]

const app = (id, client_name, extra = {}) => ({
  id, client_name, registration_type: 'manual', part_of_stack: false, client_type: 'confidential',
  redirect_uris: ['https://app.test/cb'], client_uri: null, created_at: '2026-09-01T09:00:00Z',
  people_allowing: 0, people_shown: [], ...extra,
})
const APPS = [
  app(REPORTS, 'Shift Reports', { people_allowing: 9, people_shown: SHOWN }),
  app(DASHBOARD, 'Line Dashboard', { people_allowing: 1, people_shown: [person(7, 'Owain Operator')] }),
  app(UNUSED, 'Unused Tool'),
]

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/access-control/apps')
  api.listApps.mockResolvedValue(APPS)
  api.appApprovals.mockResolvedValue([])
  api.listPeople.mockResolvedValue([])
  api.listGatewayCredentials.mockResolvedValue([])
  api.listBrokerInventory.mockResolvedValue({ clients: [], roles: [] })
  api.listServicePrincipals.mockResolvedValue([])
  api.listServiceTokens.mockResolvedValue(new Map())
  api.listRevokedServiceTokens.mockResolvedValue(new Set())
  api.listRevokedServicePrincipals.mockResolvedValue(new Map())
})

const renderApps = () => render(<AccessControlTab showToast={vi.fn()} userRole="Administrator" currentUserId={ME} />)
const appsTable = async () => (await screen.findAllByRole('table')).find(t => !t.closest('.context-panel'))
const row = async (name) => (await within(await appsTable()).findByText(name)).closest('tr')
const peopleCell = (tr) => tr.lastElementChild

describe('the People column', () => {
  it('names the first who allow it as chips to them on People, newest first, then "and N more" to its drawer', async () => {
    renderApps()
    const cell = peopleCell(await row('Shift Reports'))
    // jsdom lays nothing out, so the line shows the three it asks room for.
    const chips = [...cell.querySelectorAll('.tag-list-shown > a.chip')]
    expect(chips.map(c => c.textContent)).toEqual(['Ffion Evans', 'person2@site.test', 'Gareth Jones'])
    expect(chips[0]).toHaveAttribute('href', personUrl(SHOWN[0].user_id))
    expect(chips[1]).toHaveAttribute('href', personUrl(SHOWN[1].user_id))
    // Nine allow it: three named, the six others behind the link, though only three more were read.
    const more = within(cell).getByRole('link', { name: 'and 6 more people' })
    expect(more).toHaveAttribute('href', appUrl(REPORTS))
    expect(cell.querySelector('.tag-list-line')).toBeTruthy()
    // No row reads its own list: only an open drawer asks app_approvals().
    expect(api.appApprovals).not.toHaveBeenCalled()

    fireEvent.click(more)
    await waitFor(() => expect(screen.getByRole('complementary', { name: / app$/ })).toBeInTheDocument())
    expect(new URLSearchParams(window.location.search).get('app')).toBe(REPORTS)
    expect(api.appApprovals).toHaveBeenCalledWith(REPORTS)
  })

  it('names one person with no link after them, and has a dash for an app nobody allows', async () => {
    renderApps()
    const one = peopleCell(await row('Line Dashboard'))
    expect(within(one).getByRole('link', { name: /Owain Operator/ })).toHaveAttribute('href', personUrl(person(7).user_id))
    expect(within(one).queryByRole('link', { name: /more/ })).toBeNull()
    const none = peopleCell(await row('Unused Tool'))
    expect(none).toHaveTextContent(/^—$/)
    expect(within(none).queryByRole('link')).toBeNull()
  })

  it('is the count alone, a link to the drawer, when the names could not be read', async () => {
    api.listApps.mockResolvedValue([app(REPORTS, 'Shift Reports', { people_allowing: 9, people_shown: undefined })])
    renderApps()
    const cell = peopleCell(await row('Shift Reports'))
    expect(within(cell).getByRole('link', { name: '9 people' })).toHaveAttribute('href', appUrl(REPORTS))
  })
})

describe("an app's drawer", () => {
  it('has no count of the people: the list in it names them', async () => {
    renderApps()
    fireEvent.click(await row('Shift Reports'))
    const drawer = within(await screen.findByRole('complementary', { name: / app$/ }))
    expect(drawer.queryByText('People allowing')).toBeNull()
    expect(drawer.getByText('People who allow it')).toBeInTheDocument()
  })
})

describe('api.listApps', () => {
  it('reads the apps and the first people of each in one go, and gives each app its own', async () => {
    const { api: real } = await vi.importActual('../api')
    supabase.rpc.mockImplementation(async (fn) => (fn === 'list_apps'
      ? { data: [{ id: REPORTS, people_allowing: 2 }, { id: UNUSED, people_allowing: 0 }], error: null }
      : { data: [
        { client_id: REPORTS, user_id: 'u1', email: 'a@site.test', display_name: 'A' },
        { client_id: REPORTS, user_id: 'u2', email: 'b@site.test', display_name: null },
      ], error: null }))
    const apps = await real.listApps()
    expect(supabase.rpc).toHaveBeenCalledWith('list_apps')
    expect(supabase.rpc).toHaveBeenCalledWith('list_app_people', { p_most: APP_PEOPLE_SHOWN })
    expect(APP_PEOPLE_SHOWN).toBe(6)
    expect(apps[0].people_shown).toEqual([
      { user_id: 'u1', email: 'a@site.test', display_name: 'A' },
      { user_id: 'u2', email: 'b@site.test', display_name: null },
    ])
    expect(apps[1].people_shown).toEqual([])
  })

  it('leaves the names out when they cannot be read, and fails only when the apps cannot', async () => {
    const { api: real } = await vi.importActual('../api')
    supabase.rpc.mockImplementation(async (fn) => (fn === 'list_apps'
      ? { data: [{ id: REPORTS, people_allowing: 2 }], error: null }
      : { data: null, error: { message: 'Could not find the function public.list_app_people' } }))
    expect((await real.listApps())[0].people_shown).toBeUndefined()

    supabase.rpc.mockImplementation(async (fn) => (fn === 'list_apps'
      ? { data: null, error: { message: 'insufficient privileges to list the apps that sign people in' } }
      : { data: [], error: null }))
    await expect(real.listApps()).rejects.toThrow('insufficient privileges')
  })
})
