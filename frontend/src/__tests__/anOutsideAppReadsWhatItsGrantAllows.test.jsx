/**
 * Access Control > Apps: an outside app's drawer says what it may read as the person who signed in,
 * in words, and Change Grant lets an Administrator choose it from the reads Aber offers
 * (`set_app_grant()`, 0381). Aber's own apps are given no grant, so theirs offers none. The dialog
 * says when nothing has changed, keeps a refusal on screen, and once the grant is set toasts what
 * the app reads now with a link to it and reads the list again.
 */
import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { api } from '../api'
import { appUrl } from '../routes'
import { APP_READS, grantChangedText } from '../utils/apps'

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: {
    listApps: vi.fn(),
    appApprovals: vi.fn(),
    setAppGrant: vi.fn(),
    // The rest of the page's reads, answered empty: this suite is about the grant.
    listPeople: vi.fn(),
    personSessionSummary: vi.fn(),
    listGatewayCredentials: vi.fn(),
    listBrokerInventory: vi.fn(),
    listServicePrincipals: vi.fn(),
    listServiceTokens: vi.fn(),
    listRevokedServiceTokens: vi.fn(),
    listRevokedServicePrincipals: vi.fn(),
  }
}))

vi.mock('../components/common/CopyableId', () => ({
  __esModule: true,
  default: () => null,
}))
vi.mock('../utils/copyText', () => ({ copyText: vi.fn().mockResolvedValue(true) }))

const ME = 'a0000000-0000-4000-8000-000000000001'
const GRAFANA = 'c0ffee00-0000-4000-8000-000000000001'
const VIEWER = 'a0d17070-0000-4000-8000-0000000381e1'
const REPORTS = 'a0d17070-0000-4000-8000-0000000381e2'

const app = (id, client_name, extra = {}) => ({
  id, client_name, registration_type: 'manual', part_of_stack: false, client_type: 'confidential',
  redirect_uris: [`https://${id.slice(-4)}.test/cb`], client_uri: null,
  created_at: '2026-12-01T09:00:00Z', people_allowing: 0, people_shown: [], grant: [], ...extra,
})

const APPS = [
  app(GRAFANA, 'Aber Grafana', { part_of_stack: true }),
  app(VIEWER, 'Line AAS Viewer', { grant: ['telemetry:read', 'audit_trail:read'] }),
  app(REPORTS, 'Shift Reports'),
]

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/access-control/apps')
  api.listApps.mockResolvedValue(APPS)
  api.appApprovals.mockResolvedValue([])
  api.setAppGrant.mockResolvedValue(['telemetry:read'])
  api.listPeople.mockResolvedValue([])
  api.listGatewayCredentials.mockResolvedValue([])
  api.listBrokerInventory.mockResolvedValue({ clients: [], roles: [] })
  api.listServicePrincipals.mockResolvedValue([])
  api.listServiceTokens.mockResolvedValue(new Map())
  api.listRevokedServiceTokens.mockResolvedValue(new Set())
  api.listRevokedServicePrincipals.mockResolvedValue(new Map())
})

function renderApps(showToast = vi.fn()) {
  render(<AccessControlTab showToast={showToast} userRole="Administrator" currentUserId={ME} />)
  return showToast
}

const appsTable = async () => (await screen.findAllByRole('table')).find(t => !t.closest('.context-panel'))

async function openDrawer(name) {
  fireEvent.click((await within(await appsTable()).findByText(name)).closest('tr'))
  return within(await screen.findByRole('complementary', { name: / app$/ }))
}

/** The value beside a drawer field's label. */
const fieldValue = (drawer, label) => drawer.getByText(label).closest('.context-field')

describe("an outside app's drawer", () => {
  it('says Sign-in only for an app with no grant, and the reads in words for one with', async () => {
    renderApps()
    let drawer = await openDrawer('Shift Reports')
    expect(fieldValue(drawer, 'What it may reach')).toHaveTextContent('Sign-in only')
    fireEvent.click(drawer.getByRole('button', { name: 'Close app' }))
    drawer = await openDrawer('Line AAS Viewer')
    expect(fieldValue(drawer, 'What it may reach')).toHaveTextContent('Read AAS, Read Audit Trail')
  })

  it('says so when the grant could not be read', async () => {
    api.listApps.mockResolvedValue([app(REPORTS, 'Shift Reports', { grant: undefined })])
    renderApps()
    const drawer = await openDrawer('Shift Reports')
    expect(fieldValue(drawer, 'What it may reach')).toHaveTextContent('Not read')
  })

  it("offers Change Grant for an outside app and not for Aber's own", async () => {
    renderApps()
    let drawer = await openDrawer('Grafana')
    expect(drawer.queryByRole('button', { name: /Change Grant/ })).toBeNull()
    expect(drawer.queryByText('What it may reach')).toBeNull()
    fireEvent.click(drawer.getByRole('button', { name: 'Close app' }))
    drawer = await openDrawer('Shift Reports')
    expect(drawer.getByRole('button', { name: /Change Grant/ })).toBeInTheDocument()
  })
})

describe('Change Grant', () => {
  it('lists each read in words, ticked as the app holds it', async () => {
    renderApps()
    const drawer = await openDrawer('Line AAS Viewer')
    fireEvent.click(drawer.getByRole('button', { name: /Change Grant/ }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('heading', { name: /Change the Grant/ })).toBeInTheDocument()
    for (const read of APP_READS) {
      const box = dialog.getByRole('checkbox', { name: new RegExp(read.label) })
      expect(box).toBeChecked()
      expect(dialog.getByText(read.detail)).toBeInTheDocument()
    }
  })

  it('says nothing has changed, and sends nothing, until a read is chosen', async () => {
    renderApps()
    const drawer = await openDrawer('Shift Reports')
    fireEvent.click(drawer.getByRole('button', { name: /Change Grant/ }))
    const dialog = within(await screen.findByRole('dialog'))
    const press = dialog.getByRole('button', { name: 'Change Grant' })
    expect(press).not.toBeDisabled()
    fireEvent.click(press)
    expect(await dialog.findByText('Nothing has changed.')).toBeInTheDocument()
    expect(api.setAppGrant).not.toHaveBeenCalled()
  })

  it('sets the reads chosen, toasts what the app reads now, and reads the list again', async () => {
    const showToast = renderApps()
    const drawer = await openDrawer('Shift Reports')
    fireEvent.click(drawer.getByRole('button', { name: /Change Grant/ }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.click(dialog.getByRole('checkbox', { name: /Read AAS/ }))
    fireEvent.click(dialog.getByRole('button', { name: 'Change Grant' }))
    await waitFor(() => expect(api.setAppGrant).toHaveBeenCalledWith(REPORTS, ['telemetry:read']))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      grantChangedText('Shift Reports', ['telemetry:read']), 'success', { to: appUrl(REPORTS) },
    ))
    expect(grantChangedText('Shift Reports', ['telemetry:read'])).toBe(
      'Shift Reports now reads, as the person who signed in: Read AAS.')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.listApps).toHaveBeenCalledTimes(2)
  })

  it('takes every read away, which leaves the app sign-in only', async () => {
    api.setAppGrant.mockResolvedValue([])
    const showToast = renderApps()
    const drawer = await openDrawer('Line AAS Viewer')
    fireEvent.click(drawer.getByRole('button', { name: /Change Grant/ }))
    const dialog = within(await screen.findByRole('dialog'))
    for (const read of APP_READS) fireEvent.click(dialog.getByRole('checkbox', { name: new RegExp(read.label) }))
    fireEvent.click(dialog.getByRole('button', { name: 'Change Grant' }))
    await waitFor(() => expect(api.setAppGrant).toHaveBeenCalledWith(VIEWER, []))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'Line AAS Viewer is sign-in only: it reads nothing in Aber.', 'success', { to: appUrl(VIEWER) },
    ))
  })

  it('shows a refusal in the dialog, which stays open', async () => {
    api.setAppGrant.mockRejectedValue(new Error('insufficient privileges to change what an app may read'))
    const showToast = renderApps()
    const drawer = await openDrawer('Shift Reports')
    fireEvent.click(drawer.getByRole('button', { name: /Change Grant/ }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.click(dialog.getByRole('checkbox', { name: /Read Audit Trail/ }))
    fireEvent.click(dialog.getByRole('button', { name: 'Change Grant' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('insufficient privileges to change what an app may read')
    expect(showToast).not.toHaveBeenCalled()
  })
})
