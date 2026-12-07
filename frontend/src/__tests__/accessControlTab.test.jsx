import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { api } from '../api'
import { SESSION_REFUSED } from '../lib/connectionState'
import { findTabLink, tabLink, tabLinks } from '../test/tabBar'
import { dropdownButton, pick, valuesShown } from '../test/listFilters'
import { getAllByTooltip, tooltipOf } from '../test/tooltips'

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: {
    listGatewayCredentials: vi.fn(),
    listBrokerInventory: vi.fn(),
    listServicePrincipals: vi.fn(),
    listServiceTokens: vi.fn(),
    listRevokedServiceTokens: vi.fn(),
    revokeServiceToken: vi.fn(),
    listRevokedServicePrincipals: vi.fn(),
    revokeServicePrincipal: vi.fn(),
    reinstateServicePrincipal: vi.fn(),
    createServicePrincipal: vi.fn(),
    deleteBrokerSubscriber: vi.fn(),
  }
}))

// A stub that shows the topics it was given and can report a creation, as the tab's part is to
// pass the subscriber role's rules and read the list again.
vi.mock('../components/modals/BrokerSubscriberModal', () => ({
  BrokerSubscriberModal: ({ topics, onCreated, onClose }) => (
    <div data-testid="subscriber-modal">
      <span data-testid="subscriber-topics">{topics === null ? 'not read' : topics.join(' ')}</span>
      <button onClick={() => onCreated({ mqtt_username: 'sub0a1b2c3d4e5f60718293a' })}>stub-created</button>
      <button onClick={onClose}>stub-close</button>
    </div>
  )
}))

// The two modals reach for browser APIs this suite has no need to stub; the tab's job is to decide
// WHICH action a row offers, and that is asserted through the buttons rather than through a mount.
vi.mock('../components/modals/GatewayCredentialModal', () => ({
  GatewayCredentialModal: () => <div data-testid="credential-modal" />
}))
vi.mock('../components/modals/GatewayBundleModal', () => ({
  GatewayBundleModal: () => <div data-testid="bundle-modal" />
}))
vi.mock('../components/modals/ServiceTokenModal', () => ({
  ServiceTokenModal: ({ principalName }) => <div data-testid="token-modal">{principalName}</div>
}))
vi.mock('../components/modals/ServicePrincipalRevocationModal', () => ({
  ServicePrincipalRevocationModal: ({ principalName, revocation }) => (
    <div data-testid="identity-modal">{revocation ? 'reinstate' : 'withdraw'}:{principalName}</div>
  )
}))
// A stub that can be "submitted": the tab's job on creation is to open the token dialog for the
// row the RPC returned, and that is asserted by pressing the stub's button.
vi.mock('../components/modals/ServicePrincipalCreateModal', () => ({
  ServicePrincipalCreateModal: ({ onCreated, onClose }) => (
    <div data-testid="create-modal">
      <button onClick={() => {
        onCreated({ principal_id: 'c0000000-0000-4000-8000-000000000009', name: 'Line 4 OEE report', permissions: ['telemetry:read'] })
        onClose()
      }}>stub-create</button>
    </div>
  )
}))
vi.mock('../components/modals/ServicePrincipalDescribeModal', () => ({
  ServicePrincipalDescribeModal: ({ principal }) => <div data-testid="describe-modal">{principal.name}</div>
}))

const provisioned = {
  id: '12000000-0000-4000-8000-000000000001',
  name: 'Sim_Gateway_Cell1_Machining',
  sparkplug_id: 'gwy120000000000400080000',
  deployment: 'host', is_archived: false, status: 'ONLINE',
  enrolled_at: null, credential_revoked_at: null, issued_at: null
}

const enrolled = {
  id: '2a000000-0000-4000-8000-000000000001',
  name: 'Cell 4 Press Line',
  sparkplug_id: 'gwy2a0000000000400080000',
  deployment: 'remote', is_archived: false, status: 'ONLINE',
  enrolled_at: '2026-08-01T09:00:00Z', credential_revoked_at: null, issued_at: null
}

const READ_ONLY_PRINCIPAL = {
  principal_id: 'b0000000-0000-4000-8000-000000000001',
  permissions: ['telemetry:read'],
  created_at: null,
  can_sign_in: false
}

beforeEach(() => {
  vi.clearAllMocks()
  // Defaulted so every credential-inventory test renders the whole page. Individual tests override.
  // An empty-but-read inventory: the Broker column resolves to "No account" rather than "Not read".
  api.listBrokerInventory.mockResolvedValue({ clients: [], roles: [], read_at: '2026-09-12T00:00:00Z' })
  api.listServicePrincipals.mockResolvedValue([READ_ONLY_PRINCIPAL])
  api.listServiceTokens.mockResolvedValue(new Map())
  // Empty by default, which is both the common case and the reading a caller who cannot see the
  // denylist gets. Tests that care about a withdrawal override it.
  api.listRevokedServiceTokens.mockResolvedValue(new Set())
  api.listRevokedServicePrincipals.mockResolvedValue(new Map())
})

/** The page's one card. */
const card = () => document.querySelector('.page-main > .card')

/** The page opens on Broker credentials; the other three lists are a tab each. */
async function renderTab(label) {
  const result = render(<AccessControlTab showToast={vi.fn()} />)
  fireEvent.click(await findTabLink(label))
  return result
}

/** The open drawer: a machine identity's, once its row is clicked. */
const drawer = () => document.querySelector('.context-panel-open')

/** A field's value in a drawer, by its label. */
const fieldOf = (open, label) => [...open.querySelectorAll('.context-field')]
  .find(f => f.querySelector('dt').textContent.trim() === label)?.querySelector('dd') ?? null

/** An action at a drawer's foot, by its label, or null. */
const actionIn = (open, name) => within(open.querySelector('.context-panel-actions') || document.createElement('div'))
  .queryByRole('button', { name })

/** Clicks the machine identity's row, named as its Identity cell shows it, and returns its drawer. */
async function openIdentity(name) {
  fireEvent.click(await screen.findByText(name, { selector: 'td strong' }))
  return waitFor(() => {
    const open = drawer()
    if (!open) throw new Error(`no drawer opened for ${name}`)
    return open
  })
}

describe('AccessControlTab', () => {
  /**
   * The case the page is designed around: a demonstration stack has working credentials issued by
   * `scripts/mosquitto-provision-gateway.mjs` and no record of them. The page must say it has no record, not that
   * the gateway has no credential.
   */
  it('reports a script-provisioned gateway as having no platform record, not no credential', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getAllByText('No platform record').length).toBeGreaterThan(0))
    // The meaning lives on the badge's tooltip now rather than in three lines beside it.
    expect(getAllByTooltip(/Broker column says whether an account exists/i).length).toBe(1)
    expect(screen.queryByText(/^No credential$/i)).toBeNull()
  })

  /** The tab's tooltip names the two sources, so a reader knows the recorded state and the live one
   *  are different things before opening the tab. */
  it('states the two sources in the Broker credentials tab\'s tooltip', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    const tab = await findTabLink('Broker credentials')
    expect(tab).toHaveAccessibleDescription(/what Aber issued and recorded, beside what the broker holds now/i)
    // The tooltip replaced the paragraph, so the sentence is not also in the body.
    expect(document.querySelector('.card-body p')).toBeNull()
  })

  /** When the broker cannot be read the Broker column reads Not read, and the page says why once. */
  it('reports the broker as Not read when the inventory read fails', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockRejectedValue(new Error('the broker credential service is unreachable'))
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('The broker was not read.')).toBeTruthy())
    expect(screen.getAllByText('Not read').length).toBeGreaterThan(0)
    const callout = screen.getByText('The broker was not read.').closest('.callout')
    expect(callout).toHaveTextContent('the broker credential service is unreachable')
    expect(callout).toHaveTextContent('Reading it requires an Administrator and a reachable credential service')
  })

  /** An ended session is not a missing role: the strip offers Sign In Again, and the callout says why. */
  it('says the session has ended, not what reading needs, when that is why the broker was not read', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockRejectedValue(
      Object.assign(new Error('Session from session_id claim in JWT does not exist'), { code: SESSION_REFUSED })
    )
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('The broker was not read.')).toBeTruthy())
    const callout = screen.getByText('The broker was not read.').closest('.callout')
    expect(callout).toHaveTextContent('Your session has ended, so the Broker column reads Not read for every row. Sign in again to read it.')
    expect(callout).not.toHaveTextContent(/Administrator|credential service|session_id/)
    expect(screen.getAllByText('Not read').length).toBeGreaterThan(0)
  })

  /** The two states are shown side by side: recorded, and live. */
  it('shows a script-provisioned gateway as No platform record and its live broker state', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [{ username: provisioned.sparkplug_id, roles: ['gateway'], disabled: false }],
      roles: [],
    })
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getAllByText('No platform record').length).toBeGreaterThan(0))
    // The broker holds it and it is enabled: Active, from the live read.
    expect(screen.getByText('Active')).toBeTruthy()
  })

  /** A revoked gateway reads Disabled at the broker. */
  it('shows a disabled broker account as Disabled', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [{ username: provisioned.sparkplug_id, roles: ['gateway'], disabled: true }],
      roles: [],
    })
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('Disabled')).toBeTruthy())
  })

  /**
   * Whether anything is connected as the account, from the same live read, beside its state. Two
   * sessions on one account are counted, since one gateway should hold one. The broker sends each
   * session's address, and the page never receives it: the count is all there is to show.
   */
  it('shows whether a gateway\'s broker account is connected, counting more than one session', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned, enrolled])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: provisioned.sparkplug_id, roles: ['gateway'], disabled: false, connections: 1 },
        { username: enrolled.sparkplug_id, roles: ['gateway'], disabled: false, connections: 2 },
      ],
      roles: [],
    })
    render(<AccessControlTab showToast={vi.fn()} />)

    const row = async (name) => (await screen.findByText(name)).closest('tr')
    const one = await row(provisioned.name)
    expect(within(one).getByText('Active')).toBeTruthy()
    const connected = within(one).getByText('Connected')
    expect(connected.className).toContain('badge-success')
    expect(tooltipOf(connected)).toMatch(/a live session on this account/)
    expect(tooltipOf(connected)).toMatch(/one address for every client outside the cluster/)
    const two = within(await row(enrolled.name)).getByText('Connected (2)')
    expect(tooltipOf(two)).toMatch(/2 live sessions/)
  })

  /** A disabled account holds no session: its session was dropped with the disable. */
  it('shows a disabled account with no session as Not connected', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [{ username: provisioned.sparkplug_id, roles: ['gateway'], disabled: true, connections: 0 }],
      roles: [],
    })
    render(<AccessControlTab showToast={vi.fn()} />)

    const badge = await screen.findByText('Not connected')
    expect(badge.className).toContain('badge-neutral')
    expect(within(badge.closest('td')).getByText('Disabled')).toBeTruthy()
  })

  /**
   * Unknown is not Not connected. Nothing is said about connection when the broker was not read, for
   * a gateway the broker holds no account for, or when the broker reports no sessions at all.
   */
  it('says nothing about connection when it is not known', async () => {
    const CONNECTION_LABEL = /^(Not connected|Connected( \(\d+\))?)$/
    api.listGatewayCredentials.mockResolvedValue([provisioned, enrolled])
    api.listBrokerInventory.mockResolvedValue({
      clients: [{ username: provisioned.sparkplug_id, roles: ['gateway'], disabled: false }],
      roles: [],
    })
    const { unmount } = render(<AccessControlTab showToast={vi.fn()} />)
    await screen.findByText('Active')
    expect(screen.getByText('No account')).toBeTruthy()
    expect(screen.queryByText(CONNECTION_LABEL)).toBeNull()
    unmount()

    api.listBrokerInventory.mockRejectedValue(new Error('the broker credential service is unreachable'))
    render(<AccessControlTab showToast={vi.fn()} />)
    await screen.findByText('The broker was not read.')
    expect(screen.queryByText(CONNECTION_LABEL)).toBeNull()
  })

  /** The broker's own accounts carry the same count, beside the same state. */
  it('shows whether each platform account is connected on Broker accounts', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: 'aber_ingestion', roles: ['ingestion'], disabled: false, connections: 3 },
        { username: 'aber_i3x', roles: ['i3x'], disabled: false, connections: 0 },
        { username: 'gwy999999999999999999999', roles: ['gateway'], disabled: false, connections: 1 },
      ],
      roles: [],
    })
    await renderTab('Broker accounts')

    const rowOf = async (name) => (await screen.findByRole('button', { name: (n) => n.includes(name) })).closest('tr')
    expect(within(await rowOf('aber_ingestion')).getByText('Connected (3)')).toBeTruthy()
    expect(within(await rowOf('aber_i3x')).getByText('Not connected')).toBeTruthy()
    // An account no gateway claims, still in use, is the case the count is most worth having for.
    const stray = await rowOf('gwy999999999999999999999')
    expect(within(stray).getByText('No gateway')).toBeTruthy()
    expect(within(stray).getByText('Connected')).toBeTruthy()
  })

  /** An account the broker holds that no gateway row claims joins Broker accounts, marked in words. */
  it('lists a broker account with no gateway row among the broker accounts, marked No gateway', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: provisioned.sparkplug_id, roles: ['gateway'], disabled: false },
        { username: 'gwy999999999999999999999', roles: ['gateway'], disabled: false },
        { username: 'aber_ingestion', roles: ['ingestion'], disabled: false },
      ],
      roles: [],
    })
    await renderTab('Broker accounts')

    const stray = (await screen.findByRole('button', { name: /gwy999999999999999999999/ })).closest('tr')
    const badge = within(stray).getByText('No gateway')
    expect(badge.className).toContain('badge-neutral')
    expect(tooltipOf(badge)).toMatch(/revoke-orphaned-broker-accounts/)
    expect(within(stray).getByText(/no gateway claims it/)).toBeTruthy()
    // The platform account is listed beside it, first, and unmarked; a known gateway is not listed.
    const names = screen.getAllByRole('button', { name: /Copy MQTT username/ }).map(b => b.textContent)
    expect(names).toEqual(['aber_ingestion', 'gwy999999999999999999999'])
    expect(within(screen.getByRole('button', { name: /aber_ingestion/ }).closest('tr')).queryByText('No gateway')).toBeNull()
    // Its live state and its copy control are what every other account has.
    expect(within(stray).getByText('Active')).toBeTruthy()
  })

  /** The tab is there whether or not a stray exists, and marks none on a healthy stack. */
  it('marks no account No gateway when every broker account is a known gateway', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [{ username: provisioned.sparkplug_id, roles: ['gateway'], disabled: false }],
      roles: [],
    })
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getAllByText('No platform record').length).toBeGreaterThan(0))
    expect(tabLinks()).toHaveLength(4)
    fireEvent.click(tabLink('Broker accounts'))
    await waitFor(() => expect(screen.getByText(/The broker holds no platform account/)).toBeTruthy())
    expect(screen.queryByText('No gateway')).toBeNull()
  })

  it('offers a mint for a host-run gateway and a bundle for a Remote one', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned, enrolled])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByText(/Generate/, { ignore: '[role=tooltip]' })).toBeTruthy())
    expect(screen.getByRole('button', { name: /Bundle/ })).toBeTruthy()
    expect(screen.getAllByText('Issued', { selector: '.badge' }).length).toBe(1)
  })

  /**
   * The explanation is a property of the state, not the row, so it is a tooltip on the badge rather
   * than a paragraph repeated down the column.
   */
  it('carries the explanation as a tooltip rather than repeating it down the column', async () => {
    api.listGatewayCredentials.mockResolvedValue([
      provisioned,
      { ...provisioned, id: '13000000-0000-4000-8000-000000000001', name: 'Sim_Gateway_Cell2_Robotics' },
      { ...provisioned, id: '14000000-0000-4000-8000-000000000001', name: 'Sim_Gateway_Cell3_OEE' },
      { ...provisioned, id: '15000000-0000-4000-8000-000000000001', name: 'Sim_Gateway_Site_BMS' }
    ])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getAllByText('No platform record', { selector: '.badge' }).length).toBe(4))
    // FOUR BADGES, FOUR TOOLTIPS, AND NOT ONE LINE OF REPEATED BODY TEXT. The second assertion is
    // the one that matters: it fails the moment the sentence is put back into the column.
    expect(getAllByTooltip(/Broker column says whether an account exists/i).length).toBe(4)
    expect(screen.queryByText(/Broker column says whether an account exists/i, { ignore: '[role=tooltip]' })).toBeNull()
  })

  /** Archived gateways are hidden by default and offer no action when shown: archiving rotated the
   *  credential, so it can be issued a new one only after a restore. */
  it('hides archived gateways until asked, and offers them no action', async () => {
    api.listGatewayCredentials.mockResolvedValue([{ ...provisioned, is_archived: true }])
    render(<AccessControlTab showToast={vi.fn()} />)

    // Archived is a toggle, as removed people and withdrawn identities are on their tabs. The empty
    // message says the list is filtered, not that nothing is registered.
    await waitFor(() => expect(screen.getByText(/No gateway matches these filters/i)).toBeTruthy())
    expect(dropdownButton('State')).toHaveTextContent('Any state')
    expect(valuesShown('State').some(t => t.startsWith('Archived'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Show archived (1)' }))

    await waitFor(() => expect(screen.getByText(/Restore to issue/i)).toBeTruthy())
    expect(screen.queryByText(/Generate/)).toBeNull()
    // While they are shown, the state filter can narrow to them.
    expect(valuesShown('State')).toContain('Archived 1')
  })

  /** The filter's values are the Credential column's states, with a count on each. */
  it('filters gateways by credential state', async () => {
    api.listGatewayCredentials.mockResolvedValue([
      provisioned,
      { ...enrolled, id: '2b000000-0000-4000-8000-000000000001', name: 'Cell 5 Press Line', sparkplug_id: 'gwy2b0000000000400080000', enrolled_at: null, status: 'PENDING_ENROLLMENT' },
    ])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('Sim_Gateway_Cell1_Machining')).toBeTruthy())
    expect(screen.getByText('Cell 5 Press Line')).toBeTruthy()
    expect(dropdownButton('State')).toHaveTextContent('Any state')
    expect(valuesShown('State')).toEqual(expect.arrayContaining(['Setup outstanding 1', 'No platform record 1']))

    pick('State', 'awaiting-enrolment')
    await waitFor(() => expect(screen.queryByText('Sim_Gateway_Cell1_Machining')).toBeNull())
    expect(screen.getByText('Cell 5 Press Line')).toBeTruthy()
    // No summary pills under the table and no count on the heading: the filter carries the counts.
    expect(screen.queryByText(/no record$/)).toBeNull()
    expect(card().querySelector('.section-count')).toBeNull()
  })

  it('heads the credentials’ action column Actions, and gives machine identities none', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeTruthy())
    expect(screen.queryByRole('columnheader', { name: 'Issue' })).toBeNull()
    fireEvent.click(tabLink('Machine identities'))
    // An identity's actions are in its drawer.
    await screen.findByText('Read-only API client')
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Identity', 'Principal ID', 'Holds', 'Reaches', 'Tokens'])
  })

  /**
   * The two reads have different authority (credentials accept Shopfloor_Manager, principals are
   * Administrator-only), so a refusal on one must not blank the other.
   */
  it('still renders the credential inventory when the principal read is refused', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listServicePrincipals.mockRejectedValue(new Error('insufficient privileges to list service principals'))
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getAllByText('No platform record').length).toBeGreaterThan(0))
    // The refusal is reported where the list would have been, on the Machine identities tab.
    fireEvent.click(tabLink('Machine identities'))
    await waitFor(() => expect(screen.getByText(/insufficient privileges/i)).toBeTruthy())
  })

  it('opens on Broker credentials, with one list per tab in a fixed order', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('Sim_Gateway_Cell1_Machining')).toBeTruthy())
    // No counts on the tabs: each accessible name is the label alone.
    expect(tabLinks().map(t => t.textContent))
      .toEqual(['Broker credentials', 'Machine identities', 'Broker accounts', 'Broker roles'])
    expect(tabLink('Broker credentials').getAttribute('aria-current')).toBe('page')

    fireEvent.click(tabLink('Machine identities'))
    await waitFor(() => expect(screen.getByText('Read-only API client')).toBeTruthy())
    expect(screen.queryByText('Sim_Gateway_Cell1_Machining')).toBeNull()

    fireEvent.click(tabLink('Broker roles'))
    expect(screen.getByText('ingestion', { selector: 'td.fit-name .overflow-text-inner' })).toBeTruthy()
    expect(screen.queryByText('Read-only API client')).toBeNull()

    // The arrow keys move nothing: each tab is a link of its own, and `[` and `]` step between them.
    fireEvent.keyDown(tabLink('Broker roles'), { key: 'ArrowLeft' })
    expect(tabLink('Broker roles').getAttribute('aria-current')).toBe('page')
  })

  /** The tab is the path: a search-bar card links to it, and a reload or Back returns to it. */
  it('opens the tab the address names', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    window.history.replaceState(null, '', '/access-control/roles')
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(tabLink('Broker roles').getAttribute('aria-current')).toBe('page'))
  })

  it('opens the default tab for one it does not have, and tidies the address', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    window.history.replaceState(null, '', '/access-control/services')
    render(<AccessControlTab showToast={vi.fn()} />)

    expect(tabLink('Broker credentials').getAttribute('aria-current')).toBe('page')
    await waitFor(() => expect(window.location.pathname).toBe('/access-control'))
  })

  it('puts a chosen tab in the path, so Back returns to the one before', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    window.history.replaceState(null, '', '/access-control')
    render(<AccessControlTab showToast={vi.fn()} />)

    fireEvent.click(tabLink('Broker roles'))
    expect(window.location.pathname).toBe('/access-control/roles')
    act(() => {
      window.history.back()
    })
    await waitFor(() => expect(window.location.pathname).toBe('/access-control'))
    await waitFor(() => expect(tabLink('Broker credentials').getAttribute('aria-current')).toBe('page'))
  })

  /** A declared fixture is named rather than marked as a stray; anything undeclared is the stray. */
  it('names a declared fixture among the broker accounts and marks only the stray', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: 'gwy110000000000400080000', roles: ['gateway'], disabled: false },
        { username: 'gwy999999999999999999999', roles: ['gateway'], disabled: false },
      ],
      roles: [],
    })
    await renderTab('Broker accounts')

    const fixture = (await screen.findByRole('button', { name: /gwy110000000000400080000/ })).closest('tr')
    expect(within(fixture).getByText(/Validator test gateway/)).toBeTruthy()
    expect(within(fixture).queryByText('No gateway')).toBeNull()
    const stray = screen.getByRole('button', { name: /gwy999999999999999999999/ }).closest('tr')
    expect(within(stray).getByText('No gateway')).toBeTruthy()
  })

  /** The broker's own accounts are listed live, each with the purpose of the role it holds. */
  it('lists the platform accounts with the purpose of their role', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: provisioned.sparkplug_id, roles: ['gateway'], disabled: false },
        { username: 'aber_monitor', roles: ['monitor'], disabled: false },
        { username: 'dynsec-admin', roles: ['admin'], disabled: false },
        { username: 'aber_ingestion', roles: ['ingestion'], disabled: true },
      ],
      roles: [],
    })
    await renderTab('Broker accounts')

    await waitFor(() => expect(screen.getByRole('button', { name: /aber_monitor/ })).toBeTruthy())
    // Policy order, not alphabetical: ingestion, monitor, admin.
    const names = screen.getAllByRole('button', { name: /Copy MQTT username/ }).map(b => b.textContent)
    expect(names).toEqual(['aber_ingestion', 'aber_monitor', 'dynsec-admin'])
    // Scoped to the row: the same purpose is printed beside the role on Broker roles.
    const monitorRow = screen.getByRole('button', { name: /aber_monitor/ }).closest('tr')
    expect(within(monitorRow).getByText(/The broker health probes and the metrics exporter/)).toBeTruthy()
    expect(screen.getByText('Disabled')).toBeTruthy()
    expect(screen.queryByText('No gateway')).toBeNull()
  })

  /** An account an operator made for an outside consumer holds `subscriber`, and reads its purpose. */
  it('lists an account holding the subscriber role with that role’s purpose', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue({
      clients: [{ username: 'scada-reader', roles: ['subscriber'], disabled: false }],
      roles: [],
    })
    await renderTab('Broker accounts')

    const row = (await screen.findByRole('button', { name: /scada-reader/ })).closest('tr')
    expect(within(row).getByText(/A consumer outside Aber that only reads/)).toBeTruthy()
    expect(within(row).queryByText('No gateway')).toBeNull()
    // Made by hand, outside the scheme: the page offers no Delete for it.
    expect(within(row).queryByRole('button', { name: /Delete/ })).toBeNull()
  })

  describe('read-only accounts', () => {
    const SUB = 'sub0a1b2c3d4e5f60718293a'
    const readOnly = {
      username: SUB, roles: ['subscriber'], disabled: false, connections: 1,
      textname: 'Line 4 OEE board', textdescription: 'The contractor dashboard on line 4.',
    }
    const inventory = (clients) => ({
      clients,
      roles: [{
        rolename: 'subscriber',
        acls: [
          { acltype: 'subscribePattern', topic: 'spBv1.0/#', allow: true },
          { acltype: 'publishClientReceive', topic: 'spBv1.0/#', allow: true },
          { acltype: 'subscribePattern', topic: 'plant/uns/#', allow: true },
          { acltype: 'publishClientReceive', topic: 'plant/uns/#', allow: true },
        ],
      }],
    })

    it('offers New Read-Only Account once the broker is read, with the role’s subscribe rules', async () => {
      api.listGatewayCredentials.mockResolvedValue([])
      api.listBrokerInventory.mockResolvedValue(inventory([{ username: 'dynsec-admin', roles: ['admin'], disabled: false }]))
      await renderTab('Broker accounts')

      const create = await screen.findByRole('button', { name: /New Read-Only Account/ })
      expect(create.closest('.filter-bar-actions')).toBeTruthy()
      expect(create.className).toContain('btn-primary')
      fireEvent.click(create)
      expect(screen.getByTestId('subscriber-topics').textContent).toBe('spBv1.0/# plant/uns/#')

      // The new row is read behind the dialog, which stays open to show the password.
      const reads = api.listBrokerInventory.mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: 'stub-created' }))
      await waitFor(() => expect(api.listBrokerInventory.mock.calls.length).toBe(reads + 1))
      expect(screen.getByTestId('subscriber-modal')).toBeTruthy()
    })

    it('offers no New Read-Only Account when the broker was not read', async () => {
      api.listGatewayCredentials.mockResolvedValue([])
      api.listBrokerInventory.mockRejectedValue(new Error('Reading the broker\'s accounts requires Administrator.'))
      await renderTab('Broker accounts')

      await screen.findByText('The broker was not read, so its accounts cannot be listed.')
      expect(screen.queryByRole('button', { name: /New Read-Only Account/ })).toBeNull()
    })

    it('says the dialog could not list the topics when the broker reported no subscriber role', async () => {
      api.listGatewayCredentials.mockResolvedValue([])
      api.listBrokerInventory.mockResolvedValue({ clients: [{ username: 'dynsec-admin', roles: ['admin'] }], roles: [] })
      await renderTab('Broker accounts')

      fireEvent.click(await screen.findByRole('button', { name: /New Read-Only Account/ }))
      expect(screen.getByTestId('subscriber-topics').textContent).toBe('not read')
    })

    it('lists one with the name and description it was made with, and offers Delete for it alone', async () => {
      api.listGatewayCredentials.mockResolvedValue([])
      api.listBrokerInventory.mockResolvedValue(inventory([
        readOnly,
        { username: 'aber_ingestion', roles: ['ingestion'], disabled: false },
        { username: 'dynsec-admin', roles: ['admin'], disabled: false },
        { username: 'gwy999999999999999999999', roles: ['gateway'], disabled: false },
        { username: 'scada-reader', roles: ['subscriber'], disabled: false },
      ]))
      await renderTab('Broker accounts')

      const row = (await screen.findByRole('button', { name: new RegExp(SUB) })).closest('tr')
      expect(within(row).getByText(/Line 4 OEE board/)).toBeTruthy()
      expect(within(row).getByText(/The contractor dashboard on line 4\./)).toBeTruthy()
      expect(within(row).getByText('subscriber')).toBeTruthy()
      expect(within(row).getByText('Connected')).toBeTruthy()
      expect(within(row).getByRole('button', { name: 'Delete Line 4 OEE board' })).toBeTruthy()
      // Never a gateway's, a platform principal's or one made by hand.
      expect(screen.getAllByRole('button', { name: /^Delete / })).toHaveLength(1)
    })

    it('deletes one after a dialog that names it, whose button repeats the act', async () => {
      const showToast = vi.fn()
      api.listGatewayCredentials.mockResolvedValue([])
      api.listBrokerInventory.mockResolvedValue(inventory([readOnly]))
      api.deleteBrokerSubscriber.mockResolvedValue({ mqtt_username: SUB, deleted: true, audit_recorded: true })
      render(<AccessControlTab showToast={showToast} />)
      fireEvent.click(await findTabLink('Broker accounts'))

      fireEvent.click(await screen.findByRole('button', { name: 'Delete Line 4 OEE board' }))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByRole('heading')).toHaveTextContent('Delete Account — Line 4 OEE board')
      expect(within(dialog).getByText(SUB)).toBeTruthy()
      expect(within(dialog).getByText(/It is connected now/)).toBeTruthy()
      expect(api.deleteBrokerSubscriber).not.toHaveBeenCalled()

      const reads = api.listBrokerInventory.mock.calls.length
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Account' })) })
      expect(api.deleteBrokerSubscriber).toHaveBeenCalledWith(SUB)
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(showToast).toHaveBeenCalledWith('Read-only account “Line 4 OEE board” deleted', 'success')
      expect(api.listBrokerInventory.mock.calls.length).toBe(reads + 1)
    })

    it('reports a delete that failed, and reads the list again', async () => {
      const showToast = vi.fn()
      api.listGatewayCredentials.mockResolvedValue([])
      api.listBrokerInventory.mockResolvedValue(inventory([readOnly]))
      api.deleteBrokerSubscriber.mockRejectedValue(new Error('The broker credential service could not delete it. Retry.'))
      render(<AccessControlTab showToast={showToast} />)
      fireEvent.click(await findTabLink('Broker accounts'))

      fireEvent.click(await screen.findByRole('button', { name: 'Delete Line 4 OEE board' }))
      const reads = api.listBrokerInventory.mock.calls.length
      await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete Account' })) })
      expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('The broker credential service could not delete it. Retry.')
      expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error')
      expect(api.listBrokerInventory.mock.calls.length).toBe(reads + 1)
    })

    it('says so when the deletion was not recorded', async () => {
      const showToast = vi.fn()
      api.listGatewayCredentials.mockResolvedValue([])
      api.listBrokerInventory.mockResolvedValue(inventory([readOnly]))
      api.deleteBrokerSubscriber.mockResolvedValue({ mqtt_username: SUB, deleted: true, audit_recorded: false })
      render(<AccessControlTab showToast={showToast} />)
      fireEvent.click(await findTabLink('Broker accounts'))

      fireEvent.click(await screen.findByRole('button', { name: 'Delete Line 4 OEE board' }))
      await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete Account' })) })
      await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/Audit Trail entry could not be written/), 'error'))
    })
  })

  /** An unrecognised machine identity is more interesting than a recognised one, so it is listed. */
  it('lists a principal the dashboard has no description for, rather than hiding it', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServicePrincipals.mockResolvedValue([
      { principal_id: 'c0000000-0000-4000-8000-000000000009', permissions: [], created_at: null, can_sign_in: false }
    ])
    await renderTab('Machine identities')

    await waitFor(() => expect(screen.getByText(/Undocumented machine identity/i)).toBeTruthy())
    // No grant of its own, said in a column because it answers "what can this reach". The wording
    // must not claim every policy refuses it: the asset inventory reads are `TO authenticated USING
    // (true)`, so a signed token reaches them with no grant at all.
    expect(screen.getByText(/reaches only what is open to any authenticated caller/i)).toBeTruthy()
    // Both origins, which is the assertion rather than the exact sentence: an unknown principal may
    // come from a migration or from an RLS suite that seeded a fixture and did not clean up. Its
    // purpose is in its drawer.
    const open = await openIdentity('Undocumented machine identity')
    expect(fieldOf(open, 'Purpose')).toHaveTextContent(/by a migration, or by a test suite/i)
  })

  /**
   * The fallback is for principals nobody could have written down, not the ones that ship.
   * `check-docs-drift.mjs` stops a seeded principal going undocumented; this asserts the visible
   * half.
   */
  it('names the two principals npm run setup signs keys for', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServicePrincipals.mockResolvedValue([
      { principal_id: 'b0000000-0000-4000-8000-000000000002', permissions: ['telemetry:read'], created_at: null, can_sign_in: false },
      { principal_id: 'b0000000-0000-4000-8000-000000000003', permissions: ['telemetry:read'], created_at: null, can_sign_in: false }
    ])
    await renderTab('Machine identities')

    await waitFor(() => expect(screen.getByText('Service_Ingestor')).toBeTruthy())
    expect(screen.getByText('Service_Playback')).toBeTruthy()
    expect(screen.queryByText(/Undocumented machine identity/i)).toBeNull()
  })

  /**
   * Issue Token is offered where a token is read, and nowhere else: the two environment-keyed
   * daemons take their key from the environment, so a minted token for them fixes nothing. Asserted
   * per drawer rather than by counting buttons.
   */
  it('offers Issue Token for the Read-only API client and not for the two environment keys', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServicePrincipals.mockResolvedValue([
      READ_ONLY_PRINCIPAL,
      { principal_id: 'b0000000-0000-4000-8000-000000000002', permissions: ['telemetry:read'], created_at: null, can_sign_in: false },
      { principal_id: 'b0000000-0000-4000-8000-000000000003', permissions: ['telemetry:read'], created_at: null, can_sign_in: false }
    ])
    await renderTab('Machine identities')

    expect(actionIn(await openIdentity('Read-only API client'), 'Issue Token')).toBeTruthy()
    expect(actionIn(await openIdentity('Service_Ingestor'), 'Issue Token')).toBeNull()
    expect(actionIn(await openIdentity('Service_Playback'), 'Issue Token')).toBeNull()
    // The table holds no button for any of them.
    expect(card().querySelector('tbody button:not(.copyable-id)')).toBeNull()
  })

  /**
   * A principal `create_machine_principal()` made at runtime has no entry in KNOWN_PRINCIPALS and
   * must still be mintable, so the button follows describePrincipal()'s fallback rather than a
   * hardcoded list.
   */
  it('offers Issue Token for an undocumented principal, because the fallback mint command is the API one', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServicePrincipals.mockResolvedValue([
      { principal_id: 'c0000000-0000-4000-8000-000000000009', permissions: [], created_at: null, can_sign_in: false }
    ])
    await renderTab('Machine identities')

    expect(actionIn(await openIdentity('Undocumented machine identity'), 'Issue Token')).toBeTruthy()
  })

  /**
   * A principal created from the page carries its name and purpose on the row, and the page
   * lists it by them rather than as undocumented.
   */
  it('names a principal from its machine_principals row', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServicePrincipals.mockResolvedValue([
      {
        principal_id: 'c0000000-0000-4000-8000-000000000009', permissions: ['telemetry:read'],
        created_at: null, can_sign_in: false, name: 'Line 4 OEE report', purpose: 'Reads the hourly rollup.',
      }
    ])
    await renderTab('Machine identities')

    await waitFor(() => expect(screen.getByText('Line 4 OEE report')).toBeTruthy())
    expect(screen.queryByText(/Undocumented machine identity/i)).toBeNull()
    const open = await openIdentity('Line 4 OEE report')
    expect(fieldOf(open, 'Purpose')).toHaveTextContent('Reads the hourly rollup.')
    expect(actionIn(open, 'Issue Token')).toBeTruthy()
  })

  /**
   * Renaming is offered only where there is a row to rename: a pinned identity is named in
   * the registry and the RPC refuses it, so Edit Details in its drawer would open a dialog to fail.
   */
  it('offers Edit Details for a named principal and not for a pinned one', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServicePrincipals.mockResolvedValue([
      READ_ONLY_PRINCIPAL,
      {
        principal_id: 'c0000000-0000-4000-8000-000000000009', permissions: ['telemetry:read'],
        created_at: null, can_sign_in: false, name: 'Line 4 OEE report', purpose: null,
      }
    ])
    await renderTab('Machine identities')

    expect(actionIn(await openIdentity('Read-only API client'), 'Edit Details')).toBeNull()
    fireEvent.click(actionIn(await openIdentity('Line 4 OEE report'), 'Edit Details'))
    await waitFor(() => expect(screen.getByTestId('describe-modal').textContent).toBe('Line 4 OEE report'))
  })

  it('offers New Machine Identity on the Machine identities tab', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')
    await waitFor(() => expect(screen.getByRole('button', { name: /New Machine Identity/i })).toBeTruthy())
    // Which plane, on the button itself.
    expect(tooltipOf(screen.getByRole('button', { name: /New Machine Identity/i }))).toMatch(/never the broker/)
  })

  it('withholds New Machine Identity when the principal read was refused', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServicePrincipals.mockRejectedValue(new Error('insufficient privileges to list machine principals'))
    await renderTab('Machine identities')
    await waitFor(() => expect(screen.getByText(/insufficient privileges/)).toBeTruthy())
    expect(screen.queryByRole('button', { name: /New Machine Identity/i })).toBeNull()
    // The row held only that button, so it goes too; the tab still explains itself.
    expect(card().querySelector('.filter-bar')).toBeNull()
    expect(tabLink('Machine identities')).toHaveAccessibleDescription(/None can sign in/)
  })

  /**
   * Create, then straight into the token dialog for the new row, named from the RPC's own return
   * rather than waited for from the reload: the first token is shown once the way every other is.
   */
  it('opens the token dialog for a principal the moment it is created', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')
    await waitFor(() => expect(screen.getByRole('button', { name: /New Machine Identity/i })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /New Machine Identity/i }))
    await waitFor(() => expect(screen.getByTestId('create-modal')).toBeTruthy())
    fireEvent.click(screen.getByText('stub-create'))

    await waitFor(() => expect(screen.getByTestId('token-modal').textContent).toBe('Line 4 OEE report'))
    expect(screen.queryByTestId('create-modal')).toBeNull()
    // The list is reloaded so the row appears behind the dialog.
    expect(api.listServicePrincipals).toHaveBeenCalledTimes(2)
  })

  it('opens the token dialog for the identity whose drawer Issue Token was pressed in', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')

    fireEvent.click(actionIn(await openIdentity('Read-only API client'), 'Issue Token'))

    // The NAME is carried into the modal rather than looked up again there, so asserting it here
    // is asserting that the right drawer opened the dialog.
    await waitFor(() => expect(screen.getByTestId('token-modal').textContent).toBe('Read-only API client'))
  })

  /**
   * The count is what the table sorts by; the tokens are in the drawer, which the row opens. A
   * principal has N tokens and `revoke_service_token()` takes one jti, so each has its own Revoke.
   */
  it('counts the tokens in the row, and lists the rows it counted in the drawer', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServiceTokens.mockResolvedValue(new Map([[
      READ_ONLY_PRINCIPAL.principal_id,
      [
        { jti: 'a', issued_at: '2026-09-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' },
        { jti: 'b', issued_at: '2026-09-02T00:00:00Z', expires_at: '2099-02-01T00:00:00Z' }
      ]
    ]]))
    await renderTab('Machine identities')

    const count = (await screen.findByText('2 active')).closest('td')
    // No longer a way in of its own: the row is.
    expect(count.querySelector('button, a')).toBeNull()
    const open = await openIdentity('Read-only API client')
    const tokens = within(open).getByRole('region', { name: 'Read-only API client\'s tokens' })
    expect(tokens.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(within(tokens).getAllByRole('button', { name: /^Revoke the token/ })).toHaveLength(2)
  })

  /** The count must not include what has been revoked. */
  it('excludes a revoked token from the active count', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServiceTokens.mockResolvedValue(new Map([[
      READ_ONLY_PRINCIPAL.principal_id,
      [
        { jti: 'a', issued_at: '2026-09-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' },
        { jti: 'b', issued_at: '2026-09-02T00:00:00Z', expires_at: '2099-02-01T00:00:00Z' }
      ]
    ]]))
    api.listRevokedServiceTokens.mockResolvedValue(new Set(['a']))
    await renderTab('Machine identities')

    await waitFor(() => expect(screen.getByText('1 active')).toBeTruthy())
    expect(screen.queryByText('2 active')).toBeNull()
  })

  /** Nothing recorded: the one muted dash, and the drawer says why that is not the same as none. */
  it('shows a plain dash when no mint is recorded', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')

    await waitFor(() => expect(screen.getByText('Read-only API client')).toBeTruthy())
    const cell = screen.getByText('Read-only API client').closest('tr').cells[4]
    expect(cell.textContent).toBe('—')
    expect(cell).toHaveClass('cell-meta')
    const open = await openIdentity('Read-only API client')
    expect(open.querySelector('.identity-tokens-detail')).toHaveTextContent(/not the same as none existing/i)
    expect(open.querySelector('.identity-tokens-table')).toBeNull()
  })

  /**
   * Every token expired: 0 active, and the drawer says when the last lapsed, with the expired one
   * behind Show expired.
   */
  it('reads 0 active when every recorded token has lapsed', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServiceTokens.mockResolvedValue(new Map([[
      READ_ONLY_PRINCIPAL.principal_id,
      [{ jti: 'a', issued_at: '2026-01-01T00:00:00Z', expires_at: '2026-02-01T00:00:00Z' }],
    ]]))
    await renderTab('Machine identities')

    await screen.findByText('0 active')
    const open = await openIdentity('Read-only API client')
    expect(open.querySelector('.identity-tokens-detail')).toHaveTextContent(/The last token expired on/)
    expect(within(open).getByText('No token is active or revoked.')).toBeTruthy()
    fireEvent.click(within(open).getByRole('button', { name: 'Show expired (1)' }))
    expect(within(open).getByText('EXPIRED')).toBeTruthy()
  })

  /**
   * Withdraw sits with Issue Token, so the drawer that hands out credentials also has the control
   * that takes the identity back.
   */
  it('offers Withdraw beside Issue Token for a live identity', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')

    const open = await openIdentity('Read-only API client')
    expect(actionIn(open, 'Issue Token')).toBeTruthy()
    expect(actionIn(open, 'Withdraw')).toBeTruthy()
    expect(actionIn(open, 'Reinstate')).toBeNull()
  })

  /**
   * Minting is not offered for a withdrawn identity: record_service_token_issued() refuses one
   * outright, so Reinstate is the action available.
   */
  it('replaces Issue Token with Reinstate once the identity is withdrawn', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listRevokedServicePrincipals.mockResolvedValue(new Map([[
      READ_ONLY_PRINCIPAL.principal_id,
      { principal_id: READ_ONLY_PRINCIPAL.principal_id, revoked_at: '2026-09-03T12:00:00Z', reason: 'leaked' }
    ]]))
    await renderTab('Machine identities')

    // A withdrawn identity is left off the list until it is asked for.
    fireEvent.click(await screen.findByRole('button', { name: 'Show withdrawn (1)' }))
    await waitFor(() => expect(screen.getByText('WITHDRAWN')).toBeTruthy())
    expect(screen.queryByText('REVOKED')).toBeNull()
    const open = await openIdentity('Read-only API client')
    expect(actionIn(open, 'Issue Token')).toBeNull()
    expect(actionIn(open, 'Withdraw')).toBeNull()
    expect(actionIn(open, 'Reinstate')).toBeTruthy()
    // When, and why, as a field; WITHDRAWN under the name.
    expect(fieldOf(open, 'Withdrawn')).toHaveTextContent('leaked')
    expect(within(open.querySelector('.context-panel-subtitle')).getByText('WITHDRAWN')).toBeTruthy()
  })

  it('opens the dialog in the direction the identity needs', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')

    fireEvent.click(actionIn(await openIdentity('Read-only API client'), 'Withdraw'))
    await waitFor(() => expect(screen.getByTestId('identity-modal').textContent)
      .toBe('withdraw:Read-only API client'))
  })

  it('shows the broker roles and marks which ones can publish', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Broker roles')

    // Role names, not usernames: the page renders the policy's roles.
    await waitFor(() => expect(screen.getByText('ingestion', { selector: 'td.fit-name .overflow-text-inner' })).toBeTruthy())
    expect(screen.getByText('i3x', { selector: 'td.fit-name .overflow-text-inner' })).toBeTruthy()
    expect(screen.getByText('subscriber', { selector: 'td.fit-name .overflow-text-inner' })).toBeTruthy()
    expect(screen.getByText('monitor', { selector: 'td.fit-name .overflow-text-inner' })).toBeTruthy()
    expect(screen.getByText('admin', { selector: 'td.fit-name .overflow-text-inner' })).toBeTruthy()
    expect(screen.getByText('gateway', { selector: 'td.fit-name .overflow-text-inner' })).toBeTruthy()
    // With no live inventory the writes flag is the declared fallback: ingestion, admin and every
    // gateway, under its own edge node, publish.
    expect(screen.getAllByText('CAN PUBLISH').length).toBe(3)
    expect(screen.getAllByText('READ ONLY').length).toBe(3)
  })

  /** One role confines every gateway, so the drawer says what its %u is. */
  it('shows the gateway role’s %u rules and says whose username %u is', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: 'gwy120000000000400080000', roles: ['gateway'], disabled: false },
        { username: 'gwy130000000000400080000', roles: ['gateway'], disabled: false },
      ],
      roles: [{
        rolename: 'gateway',
        acls: [
          { acltype: 'subscribePattern', topic: 'spBv1.0/#', allow: true },
          { acltype: 'publishClientReceive', topic: 'spBv1.0/STATE/#', allow: true },
          { acltype: 'publishClientSend', topic: 'spBv1.0/+/+/%u/#', allow: true },
          { acltype: 'publishClientReceive', topic: 'spBv1.0/+/+/%u/#', allow: true },
        ],
      }],
    })
    await renderTab('Broker roles')

    await waitFor(() => expect(roleRow('gateway').className).toContain('row-selectable'))
    expect(within(roleRow('gateway')).getByText('CAN PUBLISH')).toBeTruthy()
    fireEvent.click(roleRow('gateway').firstElementChild)
    const panel = await screen.findByRole('complementary', { name: 'gateway role' })
    expect(within(panel).getAllByText('spBv1.0/+/+/%u/#').length).toBe(2)
    // Held by draws each account; with no gateway row to claim them, each opens on Broker accounts.
    expect(['gwy120000000000400080000', 'gwy130000000000400080000'].map(name => within(panel).getByRole('link', { name }).getAttribute('href')))
      .toEqual(['/access-control/accounts', '/access-control/accounts'])
    expect(within(panel).getByText(/%u is the account’s own username/)).toBeTruthy()
    expect(within(panel).queryByText(/gateway-</)).toBeNull()
  })

  const LIVE_ROLES = {
    clients: [
      { username: 'aber_monitor', roles: ['monitor'], disabled: false },
    ],
    roles: [
      { rolename: 'monitor', acls: [{ acltype: 'subscribePattern', topic: '$SYS/#', allow: true }] },
      {
        rolename: 'ingestion',
        acls: [
          { acltype: 'subscribePattern', topic: 'spBv1.0/#', allow: true },
          { acltype: 'publishClientReceive', topic: 'spBv1.0/#', allow: true },
          { acltype: 'publishClientSend', topic: 'spBv1.0/+/NCMD/+', allow: true },
        ],
      },
    ],
  }
  const roleRow = (name) => screen.getByText(name, { selector: 'td.fit-name .overflow-text-inner' }).closest('tr')
  const rolePanel = () => document.querySelector('.context-panel')

  /**
   * With a live inventory the rules come from the broker, verb and topic, not from a literal. The
   * table carries a plain count; the rules open in the drawer from anywhere on the row, since one
   * role is nine lines.
   */
  it('counts a role’s live rules in the table and opens them in the drawer from the row', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue(LIVE_ROLES)
    await renderTab('Broker roles')

    await waitFor(() => expect(roleRow('monitor').className).toContain('row-selectable'))
    // The count is plain text: the row is what opens.
    expect(within(roleRow('monitor')).queryByRole('button')).toBeNull()
    expect(roleRow('monitor').querySelector('.section-count')).toBeNull()
    expect(roleRow('ingestion').children[2].textContent).toBe('3')
    // Not in the table.
    expect(screen.queryByText('$SYS/#')).toBeNull()

    // Any cell opens it, the purpose included.
    fireEvent.click(roleRow('monitor').lastElementChild)
    const panel = await screen.findByRole('complementary', { name: 'monitor role' })
    expect(within(panel).getByText('$SYS/#')).toBeTruthy()
    expect(within(panel).getByText('subscribe')).toBeTruthy()
    expect(within(panel).getByRole('link', { name: 'aber_monitor' })).toHaveAttribute('href', '/access-control/accounts')
    expect(roleRow('monitor').className).toContain('row-selected')
    // The title carries the role's icon. A role is read-only here, so the panel offers no action
    // and therefore no primary.
    expect(panel.querySelector('.context-panel-title-row .context-panel-icon svg')).toBeTruthy()
    expect(panel.querySelector('.context-panel-actions')).toBeNull()

    // A second click on the same row closes it.
    fireEvent.click(roleRow('monitor').firstElementChild)
    await waitFor(() => expect(rolePanel().getAttribute('aria-hidden')).toBe('true'))
  })

  it('opens a role from the keyboard: the row is in the Tab order and Enter or Space toggles it', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue(LIVE_ROLES)
    await renderTab('Broker roles')

    await waitFor(() => expect(roleRow('ingestion').getAttribute('tabindex')).toBe('0'))
    roleRow('ingestion').focus()
    expect(document.activeElement).toBe(roleRow('ingestion'))
    fireEvent.keyDown(roleRow('ingestion'), { key: 'Enter' })
    expect(await screen.findByRole('complementary', { name: 'ingestion role' })).toBeTruthy()
    // Enter again closes it, as a second click does.
    fireEvent.keyDown(roleRow('ingestion'), { key: 'Enter' })
    await waitFor(() => expect(rolePanel().getAttribute('aria-hidden')).toBe('true'))
    // Space opens too, without scrolling the page: fireEvent returns false when the default is
    // prevented.
    expect(fireEvent.keyDown(roleRow('monitor'), { key: ' ' })).toBe(false)
    expect(await screen.findByRole('complementary', { name: 'monitor role' })).toBeTruthy()
    // Another key does nothing.
    fireEvent.keyDown(roleRow('ingestion'), { key: 'a' })
    expect(screen.queryByRole('complementary', { name: 'ingestion role' })).toBeNull()
  })

  it('closes the role drawer when Broker roles is left', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue(LIVE_ROLES)
    await renderTab('Broker roles')

    await waitFor(() => expect(roleRow('monitor').className).toContain('row-selectable'))
    fireEvent.click(roleRow('monitor'))
    await screen.findByRole('complementary', { name: 'monitor role' })
    fireEvent.click(tabLink('Broker accounts'))
    await waitFor(() => expect(rolePanel().getAttribute('aria-hidden')).toBe('true'))
    fireEvent.click(tabLink('Broker roles'))
    expect(roleRow('monitor').className).not.toContain('row-selected')
  })

  it('reports a role as Not read when the broker was not, and opens none', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockRejectedValue(new Error('credential service unreachable'))
    await renderTab('Broker roles')

    await waitFor(() => expect(screen.getAllByText('Not read').length).toBe(6))
    expect(document.querySelector('tr.row-selectable')).toBeNull()
    expect(document.querySelector('tr[tabindex]')).toBeNull()
  })

  /**
   * The wire identity and the principal id are the two values an operator retypes elsewhere, into a
   * broker credential pair and a token's `sub` claim.
   */
  it('makes both identifiers copyable rather than selectable text', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    // CopyableId renders a button, which is what makes it keyboard-reachable and announced as an
    // action -- a clickable span would be neither.
    await waitFor(() => expect(screen.getByRole('button', { name: /gwy120000000000400080000/ })).toBeTruthy())
    fireEvent.click(tabLink('Machine identities'))
    // CopyableId's accessible name is `Copy <label> <value>`, so naming the label makes this exact.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy principal id b0000000-0000-4000-8000-000000000001' })).toBeTruthy())
  })

  /**
   * The break-glass path stays a command to copy, with the principal already in it:
   * `mint-api-token.mjs` works when nobody can sign in to this page. It is a drawer action, a ghost
   * button as the others are, and copies the whole command.
   */
  describe('Copy Command', () => {
    let writeText
    beforeEach(() => {
      writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true })
    })
    afterEach(() => { delete navigator.clipboard })

    it('copies the mint command beside Issue Token', async () => {
      api.listGatewayCredentials.mockResolvedValue([])
      const showToast = vi.fn()
      render(<AccessControlTab showToast={showToast} />)
      fireEvent.click(await findTabLink('Machine identities'))

      const copy = actionIn(await openIdentity('Read-only API client'), 'Copy Command')
      expect(copy).toHaveClass('btn-ghost', 'context-action')
      expect(tooltipOf(copy)).toMatch(/break-glass path/)
      fireEvent.click(copy)
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(`node scripts/mint-api-token.mjs --principal ${READ_ONLY_PRINCIPAL.principal_id}`))
      expect(showToast).toHaveBeenCalledWith('Copied mint command to clipboard', 'success')
      expect(screen.queryByRole('button', { name: /^Mint token$/i })).toBeNull()
    })

    /**
     * Per principal: the two keys in the release Secret are rotated, never minted, because the
     * daemons read their key from the environment at start.
     */
    it('copies rotation, not a fresh mint, for the two keys in the release Secret', async () => {
      api.listGatewayCredentials.mockResolvedValue([])
      api.listServicePrincipals.mockResolvedValue([
        { principal_id: 'b0000000-0000-4000-8000-000000000002', permissions: ['telemetry:read'], created_at: null, can_sign_in: false },
        { principal_id: 'b0000000-0000-4000-8000-000000000001', permissions: ['telemetry:read'], created_at: null, can_sign_in: false }
      ])
      await renderTab('Machine identities')

      const rotate = actionIn(await openIdentity('Service_Ingestor'), 'Copy Command')
      // Said in the chart's terms: the Secret key the Deployment reads, and which Deployment.
      expect(tooltipOf(rotate)).toMatch(/SUPABASE_INGESTION_KEY in the release Secret/)
      expect(tooltipOf(rotate)).toMatch(/ingestion Deployment/)
      expect(tooltipOf(rotate)).not.toMatch(/\.env|containers/)
      fireEvent.click(rotate)
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('npm run keys:rotate'))

      // The Read-only API client is the one the mint command IS right for, so it keeps it.
      fireEvent.click(actionIn(await openIdentity('Read-only API client'), 'Copy Command'))
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/mint-api-token\.mjs --principal /)))
    })

    /** The release check's key is rotated too, and read by a CronJob at each run, which no rotation restarts. */
    it('names the release check identity, rotated and read by its CronJob, with no permission to show', async () => {
      api.listGatewayCredentials.mockResolvedValue([])
      api.listServicePrincipals.mockResolvedValue([
        { principal_id: 'b0000000-0000-4000-8000-000000000004', permissions: [], created_at: null, can_sign_in: false }
      ])
      await renderTab('Machine identities')

      const open = await openIdentity('Service_ReleaseCheck')
      const rotate = actionIn(open, 'Copy Command')
      expect(tooltipOf(rotate)).toMatch(/SUPABASE_RELEASE_CHECK_KEY in the release Secret/)
      expect(tooltipOf(rotate)).toMatch(/release-check CronJob at each run/)
      expect(tooltipOf(rotate)).not.toMatch(/Deployment/)
      expect(actionIn(open, 'Issue Token')).toBeNull()
      expect(fieldOf(open, 'Holds')).toHaveTextContent('CANNOT SIGN IN')
    })
  })

  /**
   * The count is of outstanding tokens, not the latest mint: a re-mint does not invalidate the
   * previous token, so two mints a week apart are two live credentials.
   */
  it('counts every unexpired token, not just the most recent', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    const inDays = (d) => new Date(Date.now() + d * 86400000).toISOString()
    api.listServiceTokens.mockResolvedValue(new Map([
      [READ_ONLY_PRINCIPAL.principal_id, [
        { expires_at: inDays(30), jti: 'a' },
        { expires_at: inDays(12), jti: 'b' },
        { expires_at: inDays(-3), jti: 'expired-and-not-counted' }
      ]]
    ]))
    await renderTab('Machine identities')

    await waitFor(() => expect(screen.getByText('2 active')).toBeTruthy())
    // The earliest expiry is the one reported: the next date on which something stops working. The
    // row carries the count and the drawer the detail.
    const open = await openIdentity('Read-only API client')
    expect(open.querySelector('.identity-tokens-detail')).toHaveTextContent(/in 12 days/i)
  })

  /**
   * The two environment keys are outstanding on every stack from `npm run setup`, before the
   * database exists, so an unlabelled empty list would read as none.
   */
  it('states the credentials it cannot see, so an empty list is not read as none', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')

    const detail = (await openIdentity('Read-only API client')).querySelector('.identity-tokens-detail')
    expect(detail).toHaveTextContent(/not the same as none existing/i)
    expect(detail).toHaveTextContent(/before this database exists/i)
  })

  /**
   * The token history is the Audit Trail's security lane, which only an Administrator or Auditor
   * may read; a caller without it must still see the identities.
   */
  it('still lists identities when the token history cannot be read', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServiceTokens.mockRejectedValue(new Error('permission denied for table audit_trail'))
    await renderTab('Machine identities')

    await waitFor(() => expect(screen.getByText(/Read-only API client/i)).toBeTruthy())
    expect(screen.getByText('Read-only API client').closest('tr').cells[4].textContent).toBe('—')
    expect((await openIdentity('Read-only API client')).querySelector('.identity-tokens-detail'))
      .toHaveTextContent(/No token recorded for this identity/)
  })

  it('surfaces a failed read rather than rendering an empty inventory', async () => {
    api.listGatewayCredentials.mockRejectedValue(new Error('permission denied for view gateway_status'))
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(screen.getByText(/permission denied/i)).toBeTruthy())
  })
})

/** The house card: one CardHeading, the tab bar under it, each tab's toolbar row, then its list. */
describe('AccessControlTab card composition', () => {
  it('is one card whose list scrolls, with the tab bar directly under the heading', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(card().querySelector('tbody tr')).toBeTruthy())
    expect(document.querySelectorAll('.page-main .card')).toHaveLength(1)
    expect(document.querySelector('.page-heading')).toBeNull()
    expect(document.querySelector('.page-layout').className).toContain('page-fill')
    expect(card().className).toContain('card-fill')
    // The heading carries the page's title and description; the bar follows it inside the card.
    const heading = card().firstElementChild
    expect(heading.className).toContain('card-heading')
    expect(within(heading).getByRole('heading', { name: 'Access Control' })).toBeTruthy()
    expect(heading.querySelector('.card-heading-description')).toBeTruthy()
    expect(heading.nextElementSibling).toHaveClass('tab-strip')
    // The list is the scroller: a table-wrap straight under the card, with no inline margin.
    const wrap = card().querySelector(':scope > .table-wrap')
    expect(wrap).toBeTruthy()
    expect(wrap.getAttribute('style')).toBeNull()
  })

  it('puts the tab’s search and filter on the left and Clear filters on the right of the toolbar', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(card().querySelector('tbody tr')).toBeTruthy())
    const bar = card().querySelector(':scope > .tab-strip + .filter-bar')
    expect(bar).toBeTruthy()
    expect(bar.querySelector('.help-tip')).toBeNull()
    expect(within(bar.firstElementChild).getByRole('searchbox')).toHaveAccessibleName('Search credentials by gateway name or MQTT username')
    expect(within(bar).getByRole('button', { name: /^State: / }).closest('.filter-bar-actions')).toBeNull()
    pick('State', 'issued')
    expect(within(bar).getByRole('button', { name: /Clear filters/ }).closest('.filter-bar-actions')).toBeTruthy()
    // No Refresh: every action reads the list again, and F5 now returns to this tab and filter.
    expect(within(bar).queryByRole('button', { name: /Refresh/ })).toBeNull()
    // The heading holds the title and description only.
    expect(card().querySelector('.card-header select')).toBeNull()
    expect(card().querySelector('.card-header .help-tip')).toBeNull()
  })

  it('offers Clear filters only while the credential filter is off its default', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(card().querySelector('tbody tr')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /Clear filters/ })).toBeNull()
    pick('State', 'issued')
    fireEvent.click(screen.getByRole('button', { name: /Clear filters \(1\)/ }))
    expect(dropdownButton('State')).toHaveTextContent('Any state')
  })

  it('puts no count on the heading or the tabs; the filter options keep theirs', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue({
      clients: [{ username: 'gwy999999999999999999999', roles: ['gateway'], disabled: false }],
      roles: [],
    })
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(card().querySelector('tbody tr')).toBeTruthy())
    for (const label of ['Broker credentials', 'Machine identities', 'Broker accounts', 'Broker roles']) {
      fireEvent.click(tabLink(label))
      expect(card().querySelector('.section-count')).toBeNull()
      expect(tabLink(label).textContent).toBe(label)
    }
    fireEvent.click(tabLink('Broker credentials'))
    expect(valuesShown('State')).toContain('No platform record 1')
  })

  it('explains each tab in a tooltip of its own, with no "?" in the bar and no paragraph', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(card().querySelector('tbody tr')).toBeTruthy())
    for (const [label, says] of [
      ['Broker credentials', /broker credential/],
      ['Machine identities', /database side/],
      ['Broker accounts', /no gateway claims/],
      ['Broker roles', /publish, receive and subscribe/],
    ]) {
      const tab = tabLink(label)
      // Readable before the tab is opened: that is when it helps.
      expect(tab).toHaveAccessibleDescription(says)
      expect(tab).not.toHaveAttribute('title')
      fireEvent.click(tab)
      expect(card().querySelector('.tab-strip .help-tip')).toBeNull()
    }
    expect(document.querySelector('.page-main .card p:not(.card-heading-description)')).toBeNull()
  })

  it('draws a toolbar row only on the tabs that have a filter or an action', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(card().querySelector('tbody tr')).toBeTruthy())
    for (const [label, hasRow] of [
      ['Broker credentials', true],
      ['Machine identities', true],
      // New Read-Only Account, once the broker was read.
      ['Broker accounts', true],
      ['Broker roles', false],
    ]) {
      fireEvent.click(tabLink(label))
      await waitFor(() => expect(Boolean(card().querySelector(':scope > .filter-bar'))).toBe(hasRow))
    }
  })
  it('puts New Machine Identity in the toolbar’s actions', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')

    const create = await screen.findByRole('button', { name: /New Machine Identity/i })
    expect(create.closest('.filter-bar-actions')).toBeTruthy()
    expect(create.className).toContain('btn-primary')
  })

  it('draws a token count as plain text, with no pill inside: the row is the way in', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listServiceTokens.mockResolvedValue(new Map([[
      READ_ONLY_PRINCIPAL.principal_id,
      [{ jti: 'a', issued_at: '2026-09-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' }],
    ]]))
    await renderTab('Machine identities')

    const cell = (await screen.findByText('1 active')).closest('td')
    expect(cell.querySelector('button, a, .badge, .section-count')).toBeNull()
    expect(cell.closest('tr')).toHaveClass('row-selectable')
  })

  it('puts a machine identity’s actions in its drawer, with Withdraw as the danger action, and the credentials’ in a right-aligned Actions column', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    await renderTab('Machine identities')

    const open = await openIdentity('Read-only API client')
    const withdraw = actionIn(open, 'Withdraw')
    expect(withdraw).toHaveClass('context-action', 'context-action-danger')
    // Issue Token and Copy Command share a row of the grid; Withdraw takes one of its own.
    expect([...open.querySelectorAll('.context-panel-actions .context-action')].map(b => b.textContent.trim()))
      .toEqual(['Issue Token', 'Copy Command', 'Withdraw'])

    fireEvent.click(tabLink('Broker credentials'))
    expect(within(card()).getByRole('columnheader', { name: 'Actions' }).className).toContain('row-actions')
    expect(within(card()).getByRole('button', { name: /Generate/ }).className).toContain('btn-sm')
  })

  it('says loading inside the card while the first read is out, then says none yet', async () => {
    let resolve
    api.listGatewayCredentials.mockReturnValue(new Promise(r => { resolve = r }))
    render(<AccessControlTab showToast={vi.fn()} />)

    // The heading and the card are there; only the list is loading.
    expect(card().textContent).toMatch(/Loading credentials/)
    resolve([])
    await waitFor(() => expect(screen.getByText(/No gateways registered\./)).toBeTruthy())
    expect(screen.getByText(/Gateways page/)).toBeTruthy()
    expect(screen.queryByText(/Gateways tab/)).toBeNull()
  })

  it('takes two states in the address, and opens a link written with one', async () => {
    api.listGatewayCredentials.mockResolvedValue([
      provisioned,
      { ...enrolled, id: '2b000000-0000-4000-8000-000000000001', name: 'Cell 5 Press Line', sparkplug_id: 'gwy2b0000000000400080000', enrolled_at: null, status: 'PENDING_ENROLLMENT' },
    ])
    window.history.replaceState(null, '', '/access-control/credentials?state=awaiting-enrolment')
    const first = render(<AccessControlTab showToast={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Cell 5 Press Line')).toBeTruthy())
    expect(screen.queryByText('Sim_Gateway_Cell1_Machining')).toBeNull()
    first.unmount()

    window.history.replaceState(null, '', '/access-control/credentials')
    render(<AccessControlTab showToast={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Cell 5 Press Line')).toBeTruthy())
    const states = valuesShown('State').map(t => t.replace(/ \d+$/, ''))
    pick('State', 'awaiting-enrolment', 'unrecorded')
    expect(screen.getByText('Cell 5 Press Line')).toBeTruthy()
    expect(screen.getByText('Sim_Gateway_Cell1_Machining')).toBeTruthy()
    expect(new URLSearchParams(window.location.search).get('state')).toBe('awaiting-enrolment,unrecorded')
    expect(states).toContain('No platform record')
  })

  it('tells none registered from none matching', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(card().querySelector('tbody tr')).toBeTruthy())
    pick('State', 'revoked')
    expect(screen.getByText('No gateway matches these filters.')).toBeTruthy()
    expect(screen.queryByText(/No gateways registered/)).toBeNull()
  })

  it('says the broker was not read as a state, and keeps the declared roles', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockRejectedValue(new Error('unreachable'))
    await renderTab('Broker accounts')

    await waitFor(() => expect(screen.getByText('The broker was not read, so its accounts cannot be listed.')).toBeTruthy())
    fireEvent.click(tabLink('Broker roles'))
    expect(card().querySelector('.callout-warning')).toBeTruthy()
    expect(card().querySelectorAll('tbody tr')).toHaveLength(6)
  })

  it('names the machine identity as the noun, never a principal or a service identity', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    await renderTab('Machine identities')
    await screen.findByText('Read-only API client')
    expect(document.body.textContent).not.toMatch(/Database principals|service principal|Service identit|machine principal/i)
  })
})

/**
 * Each tab's table sorts by what its column means (#801): a state by its badge's severity, a count
 * by the number, and a dash or Not read last whichever way. The sort is in the address.
 */
describe('Access Control: sorting by a column (#801)', () => {
  const at = (url) => window.history.replaceState(null, '', url)
  const address = () => window.location.pathname + window.location.search
  /** The first cell of each row of the shown tab's table, in the order shown. */
  const firstCells = () => [...card().querySelectorAll('tbody tr')].map(r => r.cells[0].textContent)
  const sortBy = (label) => fireEvent.click(screen.getByRole('button', { name: label }))
  const header = (label) => screen.getByRole('columnheader', { name: label })

  // With `enrolled` (Issued) and `provisioned` (No platform record), one gateway in each state.
  const revoked = {
    ...provisioned, id: '3a000000-0000-4000-8000-000000000001', name: 'Cell 9 Robot',
    sparkplug_id: 'gwy3a0000000000400080000', credential_revoked_at: '2026-09-01T00:00:00Z'
  }
  const awaiting = {
    ...enrolled, id: '2b000000-0000-4000-8000-000000000001', name: 'Cell 5 Press Line',
    sparkplug_id: 'gwy2b0000000000400080000', enrolled_at: null, status: 'PENDING_ENROLLMENT'
  }

  /**
   * The broker's live rules for three roles. Admin is declared as publishing, but the broker
   * reports no publish rule for it, so it reads READ ONLY; its denial is not a rule the Rules column
   * counts. i3x, subscriber and gateway are not reported: Not read.
   */
  const LIVE = {
    clients: [],
    roles: [
      { rolename: 'monitor', acls: [{ acltype: 'subscribePattern', topic: '$SYS/#', allow: true }] },
      {
        rolename: 'ingestion',
        acls: [
          { acltype: 'subscribePattern', topic: 'spBv1.0/#', allow: true },
          { acltype: 'publishClientReceive', topic: 'spBv1.0/#', allow: true },
          { acltype: 'publishClientSend', topic: 'spBv1.0/+/NCMD/+', allow: true },
        ],
      },
      {
        rolename: 'admin',
        acls: [
          { acltype: 'subscribePattern', topic: '$CONTROL/dynamic-security/#', allow: true },
          { acltype: 'publishClientReceive', topic: '$CONTROL/dynamic-security/#', allow: true },
          { acltype: 'subscribePattern', topic: 'spBv1.0/#', allow: false },
        ],
      },
    ],
  }

  it('sorts gateways by credential and broker state, the most in need of attention first', async () => {
    api.listGatewayCredentials.mockResolvedValue([enrolled, provisioned, revoked, awaiting])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: enrolled.sparkplug_id, roles: ['gateway'], disabled: false },
        { username: provisioned.sparkplug_id, roles: ['gateway'], disabled: false },
        { username: revoked.sparkplug_id, roles: ['gateway'], disabled: true },
      ],
      roles: [],
    })
    at('/access-control')
    render(<AccessControlTab showToast={vi.fn()} />)
    await screen.findByText('Disabled')

    // Revoked, Setup outstanding, No platform record, Issued: by severity, not by the words.
    sortBy('Credential')
    expect(firstCells()).toEqual(['Cell 9 Robot', 'Cell 5 Press Line', 'Sim_Gateway_Cell1_Machining', 'Cell 4 Press Line'])
    expect(header('Credential')).toHaveAttribute('aria-sort', 'ascending')
    expect(address()).toBe('/access-control?sort=credential')
    sortBy('Credential')
    expect(firstCells()).toEqual(['Cell 4 Press Line', 'Sim_Gateway_Cell1_Machining', 'Cell 5 Press Line', 'Cell 9 Robot'])
    expect(header('Credential')).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/access-control?sort=-credential')

    // Disabled, No account, then the two Active in the order they came, either way.
    sortBy('Broker')
    expect(firstCells()).toEqual(['Cell 9 Robot', 'Cell 5 Press Line', 'Cell 4 Press Line', 'Sim_Gateway_Cell1_Machining'])
    expect(header('Broker')).toHaveAttribute('aria-sort', 'ascending')
    expect(header('Credential')).not.toHaveAttribute('aria-sort')
    sortBy('Broker')
    expect(firstCells()).toEqual(['Cell 4 Press Line', 'Sim_Gateway_Cell1_Machining', 'Cell 5 Press Line', 'Cell 9 Robot'])
    expect(address()).toBe('/access-control?sort=-broker')
  })

  it('sorts machine identities by how many tokens are outstanding, with no token on record last', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    const ingestor = { ...READ_ONLY_PRINCIPAL, principal_id: 'b0000000-0000-4000-8000-000000000002' }
    const playback = { ...READ_ONLY_PRINCIPAL, principal_id: 'b0000000-0000-4000-8000-000000000003' }
    const report = { ...READ_ONLY_PRINCIPAL, principal_id: 'c0000000-0000-4000-8000-000000000009', name: 'Line 4 OEE report' }
    api.listServicePrincipals.mockResolvedValue([ingestor, READ_ONLY_PRINCIPAL, report, playback])
    const live = (jti) => ({ jti, issued_at: '2026-09-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' })
    const lapsed = (jti) => ({ jti, issued_at: '2026-01-01T00:00:00Z', expires_at: '2026-02-01T00:00:00Z' })
    api.listServiceTokens.mockResolvedValue(new Map([
      [READ_ONLY_PRINCIPAL.principal_id, [live('a'), live('b')]],
      // Three on record and none outstanding: 0 active, which is neither 3 nor a dash.
      [report.principal_id, [lapsed('c'), lapsed('d'), lapsed('e')]],
      [playback.principal_id, [live('f')]],
    ]))
    await renderTab('Machine identities')
    await screen.findByText('0 active')

    sortBy('Tokens')
    expect(firstCells()).toEqual(['Line 4 OEE report', 'Service_Playback', 'Read-only API client', 'Service_Ingestor'])
    expect(header('Tokens')).toHaveAttribute('aria-sort', 'ascending')
    expect(address()).toBe('/access-control/identities?sort=tokens')
    sortBy('Tokens')
    expect(firstCells()).toEqual(['Read-only API client', 'Service_Playback', 'Line 4 OEE report', 'Service_Ingestor'])
    expect(header('Tokens')).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/access-control/identities?sort=-tokens')
  })

  it('sorts broker accounts by the purpose the row shows, name first, and by broker state', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue({
      clients: [
        { username: 'aber_ingestion', roles: ['ingestion'], disabled: false },
        { username: 'aber_monitor', roles: ['monitor'], disabled: true },
        { username: 'dynsec-admin', roles: ['admin'], disabled: false },
        { username: 'gwy110000000000400080000', roles: ['gateway'], disabled: false },
        { username: 'gwy999999999999999999999', roles: ['gateway'], disabled: false },
      ],
      roles: [],
    })
    await renderTab('Broker accounts')
    await screen.findByRole('button', { name: /aber_monitor/ })
    const usernames = () => screen.getAllByRole('button', { name: /Copy MQTT username/ }).map(b => b.textContent)
    expect(usernames()).toEqual([
      'aber_ingestion', 'aber_monitor', 'dynsec-admin', 'gwy110000000000400080000', 'gwy999999999999999999999',
    ])

    // The validator fixture's purpose begins "ingestion/validate.py", but its row reads
    // "Validator test gateway." first, and sorts there. The stray reads "Shaped like…".
    sortBy('Purpose')
    expect(usernames()).toEqual([
      'gwy999999999999999999999', 'aber_monitor', 'dynsec-admin', 'aber_ingestion', 'gwy110000000000400080000',
    ])

    // Disabled first; the Active accounts keep the policy order between them, either way.
    sortBy('Broker')
    expect(usernames()).toEqual([
      'aber_monitor', 'aber_ingestion', 'dynsec-admin', 'gwy110000000000400080000', 'gwy999999999999999999999',
    ])
    sortBy('Broker')
    expect(usernames()).toEqual([
      'aber_ingestion', 'dynsec-admin', 'gwy110000000000400080000', 'gwy999999999999999999999', 'aber_monitor',
    ])
    expect(address()).toBe('/access-control/accounts?sort=-broker')
  })

  it('sorts broker roles by whether they publish, and by the broker’s rule count with Not read last', async () => {
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue(LIVE)
    await renderTab('Broker roles')
    await waitFor(() => expect(card().querySelectorAll('tbody tr.row-selectable')).toHaveLength(3))

    // CAN PUBLISH first: ingestion by its live rules, gateway by its declaration. Admin's live
    // rules hold no publish, so it reads READ ONLY whatever was declared.
    sortBy('Access')
    expect(firstCells()).toEqual(['ingestion', 'gateway', 'i3x', 'subscriber', 'monitor', 'admin'])
    sortBy('Access')
    expect(firstCells()).toEqual(['i3x', 'subscriber', 'monitor', 'admin', 'ingestion', 'gateway'])

    // 1, 2 and 3 allowed rules; the three the broker did not report go last either way.
    sortBy('Rules')
    expect(firstCells()).toEqual(['monitor', 'admin', 'ingestion', 'i3x', 'subscriber', 'gateway'])
    expect(header('Rules')).toHaveAttribute('aria-sort', 'ascending')
    expect(address()).toBe('/access-control/roles?sort=rules')
    sortBy('Rules')
    expect(firstCells()).toEqual(['ingestion', 'admin', 'monitor', 'i3x', 'subscriber', 'gateway'])
    expect(header('Rules')).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/access-control/roles?sort=-rules')
  })

  /**
   * The four tabs' tables live in one component, and only the shown tab's reads the sort. The
   * hidden tables offer no `rules` column, and must not tidy it out of the address.
   */
  it('arrives sorted from the address, and the hidden tabs leave the sort alone', async () => {
    api.listGatewayCredentials.mockResolvedValue([provisioned])
    api.listBrokerInventory.mockResolvedValue(LIVE)
    at('/access-control/roles?sort=-rules')
    render(<AccessControlTab showToast={vi.fn()} />)

    await waitFor(() => expect(firstCells()).toEqual(['ingestion', 'admin', 'monitor', 'i3x', 'subscriber', 'gateway']))
    expect(header('Rules')).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/access-control/roles?sort=-rules')
  })
})
