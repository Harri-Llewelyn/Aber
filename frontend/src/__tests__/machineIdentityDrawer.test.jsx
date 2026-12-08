/**
 * A machine identity's row on Access Control › Machine identities opens its drawer, as a person's
 * row on People does: a click or Enter opens it, a second click or Escape closes it, and its address
 * (`?identity=`, machineIdentityUrl) opens it again. The drawer reads top to bottom as every drawer
 * does: the facts, the tokens, then the actions.
 */
import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { api } from '../api'
import { changesByUrl, machineIdentityUrl } from '../routes'
import { PERMISSION_UUIDS } from '../constants'
import { findTabLink, tabLink } from '../test/tabBar'

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: {
    listGatewayCredentials: vi.fn(),
    listBrokerInventory: vi.fn(),
    listServicePrincipals: vi.fn(),
    listServiceTokens: vi.fn(),
    listRevokedServiceTokens: vi.fn(),
    listRevokedServicePrincipals: vi.fn(),
    revokeServiceToken: vi.fn(),
  }
}))

vi.mock('../components/modals/ServiceTokenModal', () => ({
  ServiceTokenModal: ({ principalName }) => <div data-testid="token-modal">{principalName}</div>
}))

const READER = 'b0000000-0000-4000-8000-000000000001'
const REPORT = 'c0000000-0000-4000-8000-000000000009'
const PRINCIPALS = [
  { principal_id: READER, permissions: ['telemetry:read'], created_at: null, can_sign_in: false },
  {
    principal_id: REPORT, permissions: ['telemetry:read', 'proposal:create'], created_at: null, can_sign_in: false,
    name: 'Line 4 OEE report', purpose: 'Reads the hourly rollup.',
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/access-control')
  api.listGatewayCredentials.mockResolvedValue([])
  api.listBrokerInventory.mockResolvedValue({ clients: [], roles: [], read_at: '2026-09-12T00:00:00Z' })
  api.listServicePrincipals.mockResolvedValue(PRINCIPALS)
  api.listServiceTokens.mockResolvedValue(new Map([[READER, [
    { jti: 'a', issued_at: '2026-09-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z' },
  ]]]))
  api.listRevokedServiceTokens.mockResolvedValue(new Set())
  api.listRevokedServicePrincipals.mockResolvedValue(new Map([[REPORT, { principal_id: REPORT, revoked_at: '2026-09-03T12:00:00Z', reason: 'retired' }]]))
})

const renderIdentities = async () => {
  render(<AccessControlTab showToast={vi.fn()} />)
  fireEvent.click(await findTabLink('Machine identities'))
}
const row = async (name) => (await screen.findByText(name, { selector: 'td strong' })).closest('tr')
const drawerOf = (name) => screen.queryByRole('complementary', { name: `${name} machine identity` })
const findDrawer = async (name) => within(await screen.findByRole('complementary', { name: `${name} machine identity` }))

describe("a machine identity's drawer", () => {
  it('opens on a click on the row, and closes on a second click', async () => {
    await renderIdentities()
    fireEvent.click(await row('Read-only API client'))
    await findDrawer('Read-only API client')
    expect((await row('Read-only API client')).className).toContain('row-selected')
    expect(window.location.search).toBe(`?identity=${READER}`)

    fireEvent.click(await row('Read-only API client'))
    await waitFor(() => expect(drawerOf('Read-only API client')).toBeNull())
    expect(window.location.search).toBe('')
  })

  it('opens with Enter on the row, and closes with Escape', async () => {
    await renderIdentities()
    const focused = await row('Read-only API client')
    expect(focused).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(focused, { key: 'Enter' })
    await findDrawer('Read-only API client')

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(drawerOf('Read-only API client')).toBeNull())
    expect(window.location.search).toBe('')
  })

  it('leaves a click on the principal id to copy it', async () => {
    await renderIdentities()
    fireEvent.click(within(await row('Read-only API client')).getByRole('button', { name: `Copy principal id ${READER}` }))
    expect(drawerOf('Read-only API client')).toBeNull()
  })

  it('reads the facts, then the tokens, then the actions', async () => {
    await renderIdentities()
    fireEvent.click(await row('Read-only API client'))
    const drawer = await findDrawer('Read-only API client')
    const labels = [...document.querySelectorAll('.context-panel-open dt')].map(dt => dt.textContent.trim())
    expect(labels).toEqual(['Principal ID', 'Purpose', 'Holds', 'Reaches'])
    // The principal id is the record's id: first, monospace, copied on a click.
    expect(drawer.getAllByRole('button', { name: `Copy principal id ${READER}` })).toHaveLength(1)
    expect(drawer.getByRole('region', { name: 'Read-only API client\'s tokens' })).toBeTruthy()
    const body = document.querySelector('.context-panel-open .context-panel-body')
    expect([...body.children].map(el => el.className.split(' ')[0]))
      .toEqual(['context-panel-fields', 'context-panel-facts', 'context-panel-actions'])
    expect([...body.querySelectorAll('.context-panel-actions .context-action')].map(b => b.textContent.trim()))
      .toEqual(['Issue Token', 'Copy Command', 'Withdraw'])
  })

  it('opens from the address machineIdentityUrl() writes, a withdrawn one with the withdrawn shown', async () => {
    expect(machineIdentityUrl(READER)).toBe(`/access-control/identities?identity=${READER}`)
    expect(machineIdentityUrl(REPORT, true)).toBe(`/access-control/identities?withdrawn=1&identity=${REPORT}`)
    window.history.replaceState(null, '', machineIdentityUrl(REPORT, true))
    render(<AccessControlTab showToast={vi.fn()} />)

    const drawer = await findDrawer('Line 4 OEE report')
    expect(drawer.getByText('WITHDRAWN')).toBeTruthy()
    expect(drawer.getByText('retired')).toBeTruthy()
    expect(drawer.getByRole('button', { name: 'Reinstate' })).toBeTruthy()
    expect(drawer.getByRole('button', { name: 'Edit Details' })).toBeTruthy()
    expect(drawer.queryByRole('button', { name: 'Withdraw' })).toBeNull()
    // Its row is listed, with the withdrawn.
    expect(await row('Line 4 OEE report')).toHaveClass('row-selected')
  })

  it('shows the withdrawn, once, when the address names a withdrawn one and does not say so', async () => {
    // The Audit Trail and the Approvals drawer link by machineIdentityUrl(id) alone: they cannot know.
    window.history.replaceState(null, '', machineIdentityUrl(REPORT))
    render(<AccessControlTab showToast={vi.fn()} />)
    await findDrawer('Line 4 OEE report')
    const toggle = await screen.findByRole('button', { name: /Show withdrawn \(1\)/ })
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'))
    expect(await row('Line 4 OEE report')).toHaveClass('row-selected')
    expect(new URLSearchParams(window.location.search).get('withdrawn')).toBe('1')

    // Once: turned off again, it stays off, and the drawer stays open.
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'false'))
    await waitFor(() => expect(screen.queryByText('Line 4 OEE report', { selector: 'td strong' })).toBeNull())
    expect(drawerOf('Line 4 OEE report')).not.toBeNull()
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })

  it('leaves Show withdrawn off for an identity that is not withdrawn', async () => {
    window.history.replaceState(null, '', machineIdentityUrl(READER))
    render(<AccessControlTab showToast={vi.fn()} />)
    await findDrawer('Read-only API client')
    // The withdrawn are read by now: the toggle counts them.
    const toggle = await screen.findByRole('button', { name: /Show withdrawn \(1\)/ })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(new URLSearchParams(window.location.search).get('withdrawn')).toBeNull()
  })

  it('tidies away an address for no identity on the list', async () => {
    window.history.replaceState(null, '', '/access-control/identities?identity=nobody')
    render(<AccessControlTab showToast={vi.fn()} />)
    await row('Read-only API client')
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(document.querySelector('.context-panel-open')).toBeNull()
  })

  it('closes when Machine identities is left', async () => {
    await renderIdentities()
    fireEvent.click(await row('Read-only API client'))
    await findDrawer('Read-only API client')
    fireEvent.click(tabLink('Broker roles'))
    await waitFor(() => expect(drawerOf('Read-only API client')).toBeNull())
    expect(window.location.search).toBe('')
  })

  it('opens the token dialog from Issue Token, for the identity it shows', async () => {
    await renderIdentities()
    fireEvent.click(await row('Read-only API client'))
    fireEvent.click((await findDrawer('Read-only API client')).getByRole('button', { name: 'Issue Token' }))
    expect((await screen.findByTestId('token-modal')).textContent).toBe('Read-only API client')
  })

  /**
   * What the identity changed, as a person's drawer links to what they changed: the Audit Trail with
   * Changed by set to its principal id, among the actions before the danger one. Withheld from a
   * reader who may not open the Audit Trail.
   */
  it('links to the changes it made, for a reader of the Audit Trail', async () => {
    const reads = (permission) => permission === PERMISSION_UUIDS.AUDIT_TRAIL_READ
    render(<AccessControlTab showToast={vi.fn()} hasPermission={reads} />)
    fireEvent.click(await findTabLink('Machine identities'))
    fireEvent.click(await row('Read-only API client'))
    const drawer = await findDrawer('Read-only API client')

    const trail = drawer.getByRole('link', { name: 'View in Audit Trail' })
    expect(trail).toHaveAttribute('href', changesByUrl(READER))
    expect(changesByUrl(READER)).toBe(`/audit-trail?changed_by=${READER}`)
    expect(trail).toHaveClass('context-action')
    expect([...document.querySelectorAll('.context-panel-open .context-panel-actions .context-action')].map(b => b.textContent.trim()))
      .toEqual(['Issue Token', 'Copy Command', 'View in Audit Trail', 'Withdraw'])
  })

  it('offers no View in Audit Trail to a reader who may not open it', async () => {
    render(<AccessControlTab showToast={vi.fn()} hasPermission={() => false} />)
    fireEvent.click(await findTabLink('Machine identities'))
    fireEvent.click(await row('Read-only API client'))
    expect((await findDrawer('Read-only API client')).queryByRole('link', { name: 'View in Audit Trail' })).toBeNull()
  })

  /**
   * The token list runs edge to edge across the drawer: its header band and row rules reach the
   * drawer's sides over the body's padding, and its outer cells take that padding back, so their text
   * lines up with the fields above. The rule is a drawer table's (`table-bleed`), not this table's.
   * jsdom lays nothing out, so the rules are read from the stylesheet; the layout is measured in a browser.
   */
  it('runs its token list edge to edge, its outer text on the drawer\'s inset', async () => {
    await renderIdentities()
    fireEvent.click(await row('Read-only API client'))
    await findDrawer('Read-only API client')
    expect(document.querySelector('.context-panel-open .identity-tokens-table')).toHaveClass('table-wrap', 'table-bleed')

    const css = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
    const ruleOf = (selector) => {
      const at = css.indexOf(`\n${selector} {`)
      expect(at, selector).toBeGreaterThanOrEqual(0)
      return css.slice(at, css.indexOf('}', at))
    }
    expect(ruleOf('.context-panel-body')).toContain('padding: 10px var(--inset-tight) 12px;')
    expect(ruleOf('.context-panel-body .table-bleed')).toContain('margin-inline: calc(-1 * var(--inset-tight));')
    expect(ruleOf('.context-panel-body .table-bleed :is(th, td):first-child')).toContain('padding-left: var(--inset-tight);')
    expect(ruleOf('.context-panel-body .table-bleed :is(th, td):last-child')).toContain('padding-right: var(--inset-tight);')
  })
})
