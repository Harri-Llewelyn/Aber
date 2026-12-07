import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ApprovalsTab, ActorLabel } from '../components/tabs/ApprovalsTab'
import { api } from '../api'
import { machineIdentityUrl, personUrl, trailUrl } from '../routes'
import { tabLink } from '../test/tabBar'

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: { get: vi.fn(), post: vi.fn(), getAuditTrailRow: vi.fn(), displayNamesFor: vi.fn(), listUserAccounts: vi.fn() }
}))

/**
 * The Approvals drawer names who filed a proposal and who decided it: a person by name with the
 * address their token carried, a machine identity by the name an Administrator gave it. For a viewer
 * the rail shows Access Control to, each is a chip that opens them there; for anyone else, text. Its
 * Audit Trail row copies, and View in Audit Trail opens that row.
 */

const OPERATOR_ID = 'aaaaaaaa-0000-4000-8000-000000000101'
const MANAGER_ID = 'aaaaaaaa-0000-4000-8000-000000000102'
const ADMIN_ID = 'aaaaaaaa-0000-4000-8000-000000000103'
const MACHINE_ID = 'bbbbbbbb-0000-4000-8000-000000000109'

const proposal = (over = {}) => ({
  id: 'p-1',
  entity_type: 'devices',
  entity_id: 'dev-1',
  patch: { name: 'Cell 4 Lathe' },
  rationale: 'the label on the machine says so',
  status: 'rejected',
  proposed_by: OPERATOR_ID,
  proposed_by_email: 'ops.person@aber.test',
  proposed_at: '2026-09-04T00:00:00Z',
  decided_by: MANAGER_ID,
  decided_by_email: 'manager.then@aber.test',
  decided_at: '2026-09-05T00:00:00Z',
  decision_reason: 'not this quarter',
  applied_trail_id: null,
  target_label: 'Lathe_01',
  target_missing: false,
  current: { name: 'Lathe_01' },
  ...over
})

const NAMES = new Map([[OPERATOR_ID, 'Owain Operator'], [MANAGER_ID, 'Mair Manager'], [ADMIN_ID, 'Ada Admin']])

function mockLoad(rows) {
  api.get.mockImplementation((path) => Promise.resolve(path === '/api/v1/proposals' ? rows : []))
}

/** The decided queue with its one row's drawer open. */
async function openDecided(props) {
  render(<ApprovalsTab showToast={vi.fn()} hasPermission={() => true} {...props} />)
  fireEvent.click(tabLink('Decided'))
  fireEvent.click(await screen.findByTestId('proposal-row'))
}

/** A drawer field's value, by its label. */
const field = (label) => screen.getByText(label).nextElementSibling

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/approvals')
  api.getAuditTrailRow.mockResolvedValue(null)
  api.displayNamesFor.mockResolvedValue(NAMES)
  api.listUserAccounts.mockResolvedValue([])
})

describe('ActorLabel, linked', () => {
  it('draws a person as a chip to their row on People, the stamped address beside it', () => {
    render(<ActorLabel id={OPERATOR_ID} email="ops.person@aber.test" name="Owain Operator" currentUserId={ADMIN_ID} linked />)
    const chip = screen.getByRole('link', { name: /Owain Operator/ })
    expect(chip).toHaveAttribute('href', personUrl(OPERATOR_ID))
    expect(chip).not.toHaveTextContent('ops.person@aber.test')
    expect(screen.getByText('ops.person@aber.test')).toHaveClass('person-name-email')
  })

  it('names a person with no display name by the address, on the chip itself', () => {
    render(<ActorLabel id={OPERATOR_ID} email="ops.person@aber.test" currentUserId={ADMIN_ID} linked />)
    expect(screen.getByRole('link', { name: /ops\.person@aber\.test/ })).toHaveAttribute('href', personUrl(OPERATOR_ID))
    expect(screen.getAllByText('ops.person@aber.test')).toHaveLength(1)
  })

  it('draws a machine identity as a chip to its drawer, still marked as a machine', () => {
    render(<ActorLabel id={MACHINE_ID} machineName="Line 3 scheduler" currentUserId={ADMIN_ID} linked />)
    const chip = screen.getByRole('link', { name: /Line 3 scheduler/ })
    expect(chip).toHaveAttribute('href', machineIdentityUrl(MACHINE_ID))
    expect(within(chip).getByText('machine')).toBeInTheDocument()
  })

  it('links "you" to your own row', () => {
    render(<ActorLabel id={ADMIN_ID} email="admin@aber.test" currentUserId={ADMIN_ID} linked />)
    expect(screen.getByRole('link', { name: /you/ })).toHaveAttribute('href', personUrl(ADMIN_ID))
  })

  it('leaves a bare id as text, since nothing says which list holds it', () => {
    render(<ActorLabel id={MACHINE_ID} currentUserId={ADMIN_ID} linked />)
    expect(screen.getByText(MACHINE_ID.slice(0, 8))).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('links nothing for a viewer who may not open Access Control', () => {
    render(
      <>
        <ActorLabel id={OPERATOR_ID} email="ops.person@aber.test" name="Owain Operator" currentUserId={MANAGER_ID} />
        <ActorLabel id={MACHINE_ID} machineName="Line 3 scheduler" currentUserId={MANAGER_ID} />
        <ActorLabel id={MANAGER_ID} currentUserId={MANAGER_ID} />
      </>
    )
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('Owain Operator').closest('.person-name')).toHaveTextContent('Owain Operator ops.person@aber.test')
    expect(screen.getByText('you')).toBeInTheDocument()
  })

  it('draws a person known by name alone by the name, not a fragment of their id', () => {
    render(<ActorLabel id={MANAGER_ID} name="Mair Manager" currentUserId={OPERATOR_ID} />)
    expect(screen.getByText('Mair Manager')).toBeInTheDocument()
    expect(screen.queryByText(MANAGER_ID.slice(0, 8))).toBeNull()
  })
})

describe('the drawer names who proposed and who decided', () => {
  it('links both to Access Control for an Administrator, each by name with the address their token carried', async () => {
    mockLoad([proposal()])
    await openDecided({ userRole: 'Administrator', currentUserId: ADMIN_ID })

    const proposer = await within(field('Proposed by')).findByRole('link', { name: /Owain Operator/ })
    expect(proposer).toHaveAttribute('href', personUrl(OPERATOR_ID))
    expect(field('Proposed by')).toHaveTextContent('ops.person@aber.test')

    const decider = within(field('rejected by')).getByRole('link', { name: /Mair Manager/ })
    expect(decider).toHaveAttribute('href', personUrl(MANAGER_ID))
    expect(field('rejected by')).toHaveTextContent('manager.then@aber.test')
    expect(api.displayNamesFor).toHaveBeenCalledWith(expect.arrayContaining([OPERATOR_ID, MANAGER_ID]))
  })

  it('draws both as text for a Shopfloor Manager, whom the rail does not offer Access Control', async () => {
    mockLoad([proposal()])
    await openDecided({ userRole: 'Shopfloor_Manager', currentUserId: ADMIN_ID })
    await waitFor(() => expect(field('rejected by')).toHaveTextContent('Mair Manager manager.then@aber.test'))
    expect(field('Proposed by')).toHaveTextContent('Owain Operator ops.person@aber.test')
    expect(within(field('Proposed by')).queryByRole('link')).toBeNull()
    expect(within(field('rejected by')).queryByRole('link')).toBeNull()
  })

  it('names a decider from before the address was kept by name, for a role that may not read the accounts', async () => {
    mockLoad([proposal({ decided_by_email: null })])
    await openDecided({ userRole: 'Shopfloor_Manager', currentUserId: ADMIN_ID })
    await waitFor(() => expect(field('rejected by')).toHaveTextContent('Mair Manager'))
    expect(field('rejected by')).not.toHaveTextContent(MANAGER_ID.slice(0, 8))
    expect(api.listUserAccounts).not.toHaveBeenCalled()
  })

  it('links a machine proposer to its drawer on Machine identities, and its own withdrawal too', async () => {
    mockLoad([proposal({
      status: 'withdrawn', proposed_by: MACHINE_ID, proposed_by_email: null, proposed_by_machine_name: 'Line 3 scheduler',
      decided_by: MACHINE_ID, decided_by_email: null, decision_reason: null
    })])
    await openDecided({ userRole: 'Administrator', currentUserId: ADMIN_ID })
    for (const label of ['Proposed by', 'withdrawn by']) {
      const chip = within(field(label)).getByRole('link', { name: /Line 3 scheduler/ })
      expect(chip, label).toHaveAttribute('href', machineIdentityUrl(MACHINE_ID))
      expect(within(chip).getByText('machine')).toBeInTheDocument()
    }
  })

  it('links "you" to your own row when you decided it', async () => {
    mockLoad([proposal({ decided_by: ADMIN_ID, decided_by_email: 'admin@aber.test' })])
    await openDecided({ userRole: 'Administrator', currentUserId: ADMIN_ID })
    expect(within(field('rejected by')).getByRole('link', { name: /you/ })).toHaveAttribute('href', personUrl(ADMIN_ID))
  })

  it('still names nobody for an expiry', async () => {
    mockLoad([proposal({ status: 'expired', decided_by: null, decided_by_email: null, decision_reason: null })])
    await openDecided({ userRole: 'Administrator', currentUserId: ADMIN_ID })
    expect(field('Expired')).toHaveTextContent('the expiry timer, which is not a person')
    expect(within(field('Expired')).queryByRole('link')).toBeNull()
  })
})

describe('the Audit Trail row', () => {
  const applied = () => proposal({ status: 'applied', decision_reason: null, applied_trail_id: 4321 })

  it('copies, as the Proposal UUID does', async () => {
    mockLoad([applied()])
    await openDecided({ userRole: 'Shopfloor_Manager', currentUserId: ADMIN_ID, onViewTrail: vi.fn() })
    expect(within(field('Audit Trail row')).getByRole('button', { name: 'Copy audit trail row 4321' })).toBeInTheDocument()
  })

  it('is what View in Audit Trail opens, beside the subject\'s search', async () => {
    const onViewTrail = vi.fn()
    mockLoad([applied()])
    await openDecided({ userRole: 'Shopfloor_Manager', currentUserId: ADMIN_ID, onViewTrail })
    const link = screen.getByRole('link', { name: /view in audit trail/i })
    expect(link).toHaveAttribute('href', '/audit-trail?search=dev-1&event=4321')
    fireEvent.click(link)
    expect(onViewTrail).toHaveBeenCalledWith({ id: 'dev-1', type: 'DEVICE', purged: false, event: 4321 })
  })

  it('is addressed after the kind and the deleted rows a subject needs', () => {
    expect(trailUrl('cell-gone', 'cells', true, 4321)).toBe('/audit-trail?search=cell-gone&type=CELL&deleted=1&event=4321')
    expect(trailUrl('dev-1', 'DEVICE')).toBe('/audit-trail?search=dev-1')
  })
})
