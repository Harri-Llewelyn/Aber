import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { personUrl } from '../routes'
import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { api } from '../api'

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: {
    listPeople: vi.fn(),
    personSessionSummary: vi.fn(),
    // The rest of the page's reads, answered empty: this suite is about arriving on People.
    listGatewayCredentials: vi.fn(),
    listBrokerInventory: vi.fn(),
    listServicePrincipals: vi.fn(),
    listServiceTokens: vi.fn(),
    listRevokedServiceTokens: vi.fn(),
    listRevokedServicePrincipals: vi.fn(),
  }
}))

// jsdom has no clipboard; copying is not what this suite is about.
vi.mock('../components/common/CopyableId', () => ({ __esModule: true, default: () => null }))

/**
 * A link to one person opens People with their drawer, whoever wrote it. A page that names a person
 * from a record, such as the Approvals drawer, cannot know whether their access has since been
 * removed, so People shows the removed by itself when the link names a removed person, as the Site
 * Map draws an archived area a link names.
 */

const ME = 'a0000000-0000-4000-8000-000000000011'
const OPERATOR = 'a0000000-0000-4000-8000-000000000013'
const REMOVED = 'a0000000-0000-4000-8000-000000000015'
const HALF_REMOVED = 'a0000000-0000-4000-8000-000000000016'

const person = (user_id, email, role, status, extra = {}) => ({
  user_id, email, role, status, sign_in_blocked: false, role_on_restore: null,
  invited_at: null, last_sign_in_at: '2026-10-01T09:00:00Z', created_at: '2026-09-01T09:00:00Z', ...extra,
})

const PEOPLE = [
  person(ME, 'me@site.test', 'Administrator', 'active'),
  person(OPERATOR, 'operator@site.test', 'Operator', 'active'),
  person(REMOVED, 'removed@site.test', null, 'removed', { sign_in_blocked: true, role_on_restore: 'Operator' }),
  person(HALF_REMOVED, 'half@site.test', null, 'removed', { sign_in_blocked: false, role_on_restore: 'Operator' }),
]

beforeEach(() => {
  vi.clearAllMocks()
  api.listPeople.mockResolvedValue(PEOPLE)
  api.personSessionSummary.mockResolvedValue({ open_sessions: 0, last_active_at: null })
  api.listGatewayCredentials.mockResolvedValue([])
  api.listBrokerInventory.mockResolvedValue({ clients: [], roles: [] })
  api.listServicePrincipals.mockResolvedValue([])
  api.listServiceTokens.mockResolvedValue(new Map())
  api.listRevokedServiceTokens.mockResolvedValue(new Set())
  api.listRevokedServicePrincipals.mockResolvedValue(new Map())
})

const arriveAt = (url) => {
  window.history.replaceState(null, '', url)
  render(<AccessControlTab showToast={vi.fn()} userRole="Administrator" currentUserId={ME} />)
}

/** The People table, apart from any table an open drawer holds. */
const peopleTable = async () => (await screen.findAllByRole('table')).find(t => !t.closest('.context-panel'))
const showRemovedToggle = () => screen.findByRole('button', { name: /^Show removed/ })
const params = () => new URLSearchParams(window.location.search)

describe('arriving on People from a link that names one person', () => {
  it('shows the removed when the link names a removed person, though it did not say so', async () => {
    arriveAt(personUrl(REMOVED))
    expect(await screen.findByRole('complementary', { name: 'removed@site.test person' })).toBeInTheDocument()
    await waitFor(() => expect(params().get('removed')).toBe('1'))
    expect(await showRemovedToggle()).toHaveAttribute('aria-pressed', 'true')
    const row = (await within(await peopleTable()).findByText('removed@site.test')).closest('tr')
    expect(row.className).toContain('row-selected')
    expect(params().get('person')).toBe(REMOVED)
  })

  it('leaves the removed hidden for a person in service', async () => {
    arriveAt(personUrl(OPERATOR))
    expect(await screen.findByRole('complementary', { name: 'operator@site.test person' })).toBeInTheDocument()
    expect(await showRemovedToggle()).toHaveAttribute('aria-pressed', 'false')
    expect(within(await peopleTable()).queryByText('removed@site.test')).toBeNull()
    expect(params().get('removed')).toBeNull()
  })

  it('leaves them hidden for a removal not yet finished, which is listed anyway', async () => {
    arriveAt(personUrl(HALF_REMOVED))
    expect(await screen.findByRole('complementary', { name: 'half@site.test person' })).toBeInTheDocument()
    expect(await within(await peopleTable()).findByText('half@site.test')).toBeInTheDocument()
    expect(await showRemovedToggle()).toHaveAttribute('aria-pressed', 'false')
  })

  it('finds a removed person by a link from before that carried their address', async () => {
    arriveAt('/access-control/people?person=Removed%40Site.TEST')
    expect(await screen.findByRole('complementary', { name: 'removed@site.test person' })).toBeInTheDocument()
    await waitFor(() => expect(params().get('person')).toBe(REMOVED))
    expect(params().get('removed')).toBe('1')
  })

  it('does not turn Show removed back on once it is turned off with the drawer open', async () => {
    arriveAt(personUrl(REMOVED))
    const toggle = await showRemovedToggle()
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.click(toggle)
    await waitFor(async () => expect(within(await peopleTable()).queryByText('removed@site.test')).toBeNull())
    expect(await showRemovedToggle()).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('complementary', { name: 'removed@site.test person' })).toBeInTheDocument()
  })
})
