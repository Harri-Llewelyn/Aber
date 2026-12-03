import React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cellUrl } from '../routes'
import { EntitiesTab } from '../components/tabs/EntitiesTab'
import { purgeIsSoon } from '../utils/entities'
import { formatDateTime } from '../utils/format'
import { api } from '../api'
import { expectCardHeading } from '../test/cardHeading'
import { tabLink } from '../test/tabBar'

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    assetExportDownloadUrl: vi.fn(),
    displayNamesFor: vi.fn()
  }
}))

// The page opens on Active; these tests are about its other two tabs (entitiesActive.test.jsx has that one,
// and entitiesGroups.test.jsx the groups the rows are in).
beforeEach(() => window.history.replaceState(null, '', '/entities/archived'))

// The bundle is a ZIP handed to an anchor; jsdom has no object URLs, and the file is not the fact
// under test.
vi.mock('../utils/downloadBlob', () => ({ downloadBlob: vi.fn() }))

const ARCHIVED_CELL = {
  entity_id: 'Cell_1', name: 'Assembly Line 1', entity_type: 'cell',
  archived_at: '2026-07-25T10:00:00Z', auto_delete_at: null
}

/** Opens every group: a tab that has one starts with it open. */
const expandAll = async () => {
  const button = await screen.findByRole('button', { name: /^(Expand|Collapse) all$/ })
  if (button.textContent === 'Expand all') fireEvent.click(button)
}
/** The rows of the groups that are open. */
const dataRows = () => [...document.querySelectorAll('tbody tr:not(.table-group-row)')]

const panel = () => document.querySelector('.context-panel')
const drawer = () => within(panel())
/** Opens the drawer of the row of that name, whose acts and links are in it. */
const openRow = async (name) => {
  const find = () => dataRows().find(tr => tr.querySelector('strong').textContent === name)
  await waitFor(() => expect(find()).toBeTruthy())
  fireEvent.click(find())
  await waitFor(() => expect(panel()).toHaveClass('context-panel-open'))
}

/** The Archived tab, with the drawer of its first row open. */
const showArchives = async (hasPermission = () => true, rows = [ARCHIVED_CELL]) => {
  api.get.mockResolvedValue(rows)
  const showToast = vi.fn()
  render(<EntitiesTab showToast={showToast} hasPermission={hasPermission} />)
  await openRow(rows[0].name)
  return { showToast }
}

const purgeButton = () => screen.getByRole('button', { name: /Permanent Delete/i })

describe('EntitiesTab Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('opens an archived row\'s drawer, with Restore for who may', async () => {
    const mockArchives = [
      { entity_id: 'Cell_1', name: 'Assembly Line 1', entity_type: 'cell', archived_at: '2026-07-25T10:00:00Z', auto_delete_at: null }
    ]
    api.get.mockResolvedValue(mockArchives)

    const hasPermission = vi.fn().mockReturnValue(true) // Authorized
    const showToast = vi.fn()

    render(<EntitiesTab showToast={showToast} hasPermission={hasPermission} />)

    await openRow('Assembly Line 1')

    const restoreBtn = screen.getByRole('button', { name: /Restore/i })
    expect(restoreBtn).not.toBeDisabled()
  })

  it('disables restore button when user lacks archive management permission', async () => {
    const mockArchives = [
      { entity_id: 'Cell_1', name: 'Assembly Line 1', entity_type: 'cell', archived_at: '2026-07-25T10:00:00Z', auto_delete_at: null }
    ]
    api.get.mockResolvedValue(mockArchives)

    const hasPermission = vi.fn().mockReturnValue(false) // Unauthorized
    const showToast = vi.fn()

    render(<EntitiesTab showToast={showToast} hasPermission={hasPermission} />)

    await openRow('Assembly Line 1')

    const restoreBtn = screen.getByRole('button', { name: /Restore/i })
    expect(restoreBtn).toHaveAttribute('aria-disabled', 'true')
  })
})

/**
 * Permanent Delete: the manual half of the retention policy. The row is really deleted; only the
 * audit trail survives, because audit rows are immutable and independent of the entity.
 */
/**
 * Open the dialog and satisfy its typed-name gate, so the tests about what happens after a
 * confirmed delete do not restate the setup. The gate itself is asserted in its own describe.
 */
const confirmPurge = async (name = 'Assembly Line 1') => {
  fireEvent.click(purgeButton())
  const field = await screen.findByLabelText(/Type the .* to confirm/i)
  fireEvent.change(field, { target: { value: name } })
  fireEvent.click(await screen.findByRole('button', { name: /^Permanently Delete / }))
}

describe('EntitiesTab permanent delete', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('never deletes on the first click', async () => {
    await showArchives()

    fireEvent.click(purgeButton())

    expect(api.delete).not.toHaveBeenCalled()
    expect(await screen.findByText(/cannot be restored/i)).toBeInTheDocument()
  })

  // The archives table is a mixed list of areas, cells, gateways and devices and the rows look
  // alike, so the prompt names the one about to go rather than saying "this entity".
  it('names the entity and its type in the confirmation', async () => {
    await showArchives()
    fireEvent.click(purgeButton())

    const prompt = await screen.findByText(/cannot be restored/i)
    expect(prompt.textContent).toContain("'Assembly Line 1'")
    expect(prompt.textContent).toContain('cell')
  })

  it('cancelling deletes nothing', async () => {
    await showArchives()
    fireEvent.click(purgeButton())
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel$/ }))

    await waitFor(() => expect(screen.queryByText(/cannot be restored/i)).not.toBeInTheDocument())
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('deletes through the entity-type endpoint once confirmed', async () => {
    api.delete.mockResolvedValue(true)
    const { showToast } = await showArchives()

    await confirmPurge()

    // Pluralised to the collection route, the same shape restore uses -- entity_type is
    // singular on the row ('cell') and the API is not ('/cells/').
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/api/v1/cells/Cell_1'))
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('permanently deleted'), 'success')
  })

  it('reloads the list after a delete, so the row does not linger', async () => {
    api.delete.mockResolvedValue(true)
    await showArchives()
    const before = api.get.mock.calls.length

    await confirmPurge()

    await waitFor(() => expect(api.get.mock.calls.length).toBeGreaterThan(before))
    expect(panel()).not.toHaveClass('context-panel-open')
  })

  it('reports a failure rather than pretending the row is gone', async () => {
    api.delete.mockRejectedValue(new Error('foreign key violation'))
    const { showToast } = await showArchives()

    await confirmPurge()

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('foreign key violation')
    expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error')
  })

  it('is gated on the same permission as restore', async () => {
    await showArchives(() => false)

    expect(purgeButton()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(purgeButton())
    expect(screen.queryByText(/cannot be restored/i)).not.toBeInTheDocument()
  })

  /**
   * Restore is the drawer's one primary, at the top of its actions, and Permanent Delete is last and takes
   * its danger colour only when pointed at: two filled buttons side by side invite the wrong click.
   */
  it('does not dress the two actions as equals', async () => {
    await showArchives()

    const acts = [...panel().querySelectorAll('.context-action')]
    expect(acts[0]).toHaveTextContent('Restore')
    expect(acts[0]).toHaveClass('btn-primary')
    expect(acts.at(-1)).toBe(purgeButton())
    expect(purgeButton()).toHaveClass('context-action-danger', 'btn-ghost')
    expect(panel().querySelectorAll('.btn-primary')).toHaveLength(1)
  })
})

/** The typed-name gate on permanent delete. It is opt-in on ConfirmModal, and these tests pin it. */
describe('permanent delete asks for the name back', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('disables the confirming button until the name is typed', async () => {
    await showArchives()
    fireEvent.click(purgeButton())

    const confirm = await screen.findByRole('button', { name: /^Permanently Delete / })
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
  })

  it('stays disabled for a near miss', async () => {
    // The whole value of the gate is that it fails on the WRONG name -- the archives table is a
    // mixed list of look-alike rows, which is how the wrong one gets hit in the first place.
    await showArchives()
    fireEvent.click(purgeButton())
    fireEvent.change(await screen.findByLabelText(/Type the .* to confirm/i),
      { target: { value: 'Assembly Line 2' } })

    expect(await screen.findByRole('button', { name: /^Permanently Delete / })).toHaveAttribute('aria-disabled', 'true')
  })

  it('stays disabled for the right name in the wrong case', async () => {
    // Exact, case included: a different case means they typed a different name.
    await showArchives()
    fireEvent.click(purgeButton())
    fireEvent.change(await screen.findByLabelText(/Type the .* to confirm/i),
      { target: { value: 'assembly line 1' } })

    expect(await screen.findByRole('button', { name: /^Permanently Delete / })).toHaveAttribute('aria-disabled', 'true')
  })

  it('accepts the name with stray whitespace, which is what a copy-paste brings', async () => {
    // Trailing space off the table beside it teaches nothing, so it is trimmed rather than
    // refused. The characters themselves still have to match.
    api.delete.mockResolvedValue(true)
    await showArchives()
    await confirmPurge('  Assembly Line 1  ')

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/api/v1/cells/Cell_1'))
  })

  it('shows the name it wants, rather than making it a memory test', async () => {
    // The point is to make the operator look at WHICH asset is about to go. A dialog that made
    // them recall it would just send them back to the table with the dialog still open.
    await showArchives()
    fireEvent.click(purgeButton())

    const field = await screen.findByLabelText(/Type the .* to confirm/i)
    expect(field.getAttribute('placeholder')).toBe('Assembly Line 1')
  })

  it('leaves every other confirmation ungated', async () => {
    /* The opt-in, asserted: archiving shares the dialog, and this is what notices if `requireTyped`
       becomes the default. */
    const { ConfirmModal } = await import('../components/modals/ConfirmModal')
    const { container } = render(
      <ConfirmModal message="Archive it?" onConfirm={vi.fn()} onCancel={vi.fn()} />
    )

    expect(container.querySelector('input')).toBeNull()
    expect(screen.getByRole('button', { name: /^Confirm$/ })).not.toBeDisabled()
  })
})

/**
 * Restore asks before it acts but is not gated on typing the name, since it is recoverable. The
 * wording names what does not come back: the timer is cleared rather than paused, a gateway's
 * broker credential and deploy key stay withdrawn, and a device's replay lanes return with it.
 */
const ARCHIVED_GATEWAY = {
  entity_id: 'gwy-1', name: 'Line_A_Gateway', entity_type: 'gateway',
  archived_at: '2026-07-25T10:00:00Z', auto_delete_at: '2026-08-25T10:00:00Z',
  credential_revoked_at: '2026-07-25T10:00:01Z'
}

const restoreButton = () => drawer().getByRole('button', { name: /Restore/i })
/** The confirming button inside the dialog, which repeats the action with the entity's type. */
const confirmRestoreButton = async () =>
  within(await screen.findByRole('dialog', { name: /^Restore / }))
    .getByRole('button', { name: /^Restore (Area|Cell|Gateway|Device)$/ })

describe('EntitiesTab restore asks first', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('never restores on the first click', async () => {
    await showArchives()

    fireEvent.click(restoreButton())

    expect(api.post).not.toHaveBeenCalled()
    expect(await screen.findByText(/Restore the cell/i)).toBeInTheDocument()
  })

  it('names the entity and its type, since the rows look alike', async () => {
    await showArchives()
    fireEvent.click(restoreButton())

    const prompt = await screen.findByText(/Restore the cell/i)
    expect(prompt.textContent).toContain("'Assembly Line 1'")
  })

  /** The same dialog as the drawers' Restore, whose confirming button names the type too. */
  it('confirms with a button that repeats the action and the type', async () => {
    await showArchives(() => true, [ARCHIVED_GATEWAY])
    fireEvent.click(restoreButton())

    const dialog = await screen.findByRole('dialog', { name: /^Restore Gateway — / })
    expect(within(dialog).getByRole('button', { name: 'Restore Gateway' })).toBeInTheDocument()
  })

  it('cancelling restores nothing', async () => {
    await showArchives()
    fireEvent.click(restoreButton())
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel$/ }))

    await waitFor(() => expect(screen.queryByText(/Restore the cell/i)).not.toBeInTheDocument())
    expect(api.post).not.toHaveBeenCalled()
  })

  it('restores through the entity-type endpoint once confirmed', async () => {
    api.post.mockResolvedValue(true)
    const { showToast } = await showArchives()

    fireEvent.click(restoreButton())
    fireEvent.click(await confirmRestoreButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/cells/Cell_1/restore', {}))
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('restored'), 'success', { to: cellUrl('Cell_1') })
  })

  it('reloads the list after a restore, so the row does not linger', async () => {
    api.post.mockResolvedValue(true)
    await showArchives()
    const before = api.get.mock.calls.length

    fireEvent.click(restoreButton())
    fireEvent.click(await confirmRestoreButton())

    await waitFor(() => expect(api.get.mock.calls.length).toBeGreaterThan(before))
  })

  it('reports a failure rather than pretending the row came back', async () => {
    api.post.mockRejectedValue(new Error('row level security'))
    const { showToast } = await showArchives()

    fireEvent.click(restoreButton())
    fireEvent.click(await confirmRestoreButton())

    // In the dialog, which stays open to try again or cancel; the row is still there.
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('row level security')
    expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error')
    expect(dataRows()[0]).toHaveTextContent('Assembly Line 1')
    expect(panel()).toHaveClass('context-panel-open')
  })

  it('is gated on the same permission as delete', async () => {
    await showArchives(() => false)

    expect(restoreButton()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(restoreButton())
    expect(screen.queryByText(/Restore the cell/i)).not.toBeInTheDocument()
  })

  it('says the retention timer is cleared rather than resumed', async () => {
    // The sentence that stops this reading as ceremony. An entity one day from auto-purge,
    // restored by accident and archived again, is now a full window away from it.
    await showArchives()
    fireEvent.click(restoreButton())

    expect((await screen.findByText(/Restore the cell/i)).textContent)
      .toMatch(/fresh retention window/i)
  })

  it('warns that a restored gateway does not get its broker credential back', async () => {
    // Archiving rotated the credential; restore flips is_archived and nothing else, so the failure
    // would land at the broker, not on this page.
    await showArchives(() => true, [ARCHIVED_GATEWAY])
    fireEvent.click(restoreButton())

    const prompt = await screen.findByText(/Restore the gateway/i)
    expect(prompt.textContent).toMatch(/broker credential was revoked/i)
    expect(prompt.textContent).toMatch(/Generate Broker Credential/)
    expect(prompt.textContent).toMatch(/Set Up Gateway/)
  })

  it('says the repository comes back out of the forge and the deploy key does not', async () => {
    // Archiving reached the forge too (#197): the repository is read-only until a sweep restores
    // it, and the appliance's deploy key was deleted. Restoring reverses the first and cannot
    // reverse the second, which is the same shape of fact as the broker credential above.
    await showArchives(() => true, [{ ...ARCHIVED_GATEWAY, forge_archived_at: '2026-07-25T10:00:02Z' }])
    fireEvent.click(restoreButton())

    const prompt = await screen.findByText(/Restore the gateway/i)
    expect(prompt.textContent).toMatch(/out of the forge’s archive/i)
    expect(prompt.textContent).toMatch(/re-enrol the appliance/i)
  })

  it('says nothing about the forge for a gateway whose repository was never archived', async () => {
    // `forge_archived_at` is the sweep's answer, not an assumption from `is_archived`: a stack
    // with no forge, or a gateway with no repository, has nothing to bring back.
    await showArchives(() => true, [ARCHIVED_GATEWAY])
    fireEvent.click(restoreButton())

    expect((await screen.findByText(/Restore the gateway/i)).textContent).not.toMatch(/forge/i)
  })

  it('does not raise the credential warning for a gateway that never held one', async () => {
    // `credential_revoked_at` is the fact, not the entity type: a gateway archived before it was
    // given an account has no credential to issue again.
    await showArchives(() => true, [{ ...ARCHIVED_GATEWAY, credential_revoked_at: null }])
    fireEvent.click(restoreButton())

    expect((await screen.findByText(/Restore the gateway/i)).textContent)
      .not.toMatch(/broker credential/i)
  })

  it('does not paint the confirming button as destructive', async () => {
    // A red button on a dialog guarding a constructive act tells the operator they are about to
    // destroy something. The colour is part of what a confirmation asks them to read.
    await showArchives()
    fireEvent.click(restoreButton())

    const confirm = await confirmRestoreButton()
    expect(confirm.className).not.toMatch(/btn-danger/)
    expect(confirm.className).toMatch(/btn-primary/)
  })

  it('says a deleted cell un-files what was in it rather than deleting it', async () => {
    // Every child is SET NULL in the database; this is the sentence that says so where it is decided.
    await showArchives()
    fireEvent.click(purgeButton())

    const prompt = await screen.findByText(/Permanently delete the cell/i)
    expect(prompt.textContent).toMatch(/un-filed rather than deleted/i)
    expect(prompt.textContent).toMatch(/Unassigned/i)
  })

  it('does not claim a deleted gateway un-files anything', async () => {
    // A gateway holds no assets of its own on this page's terms, and a sentence that applied to
    // every type would be read as boilerplate by the time it mattered.
    await showArchives(() => true, [ARCHIVED_GATEWAY])
    fireEvent.click(purgeButton())

    expect((await screen.findByText(/Permanently delete the gateway/i)).textContent)
      .not.toMatch(/un-filed/i)
  })

  it('still asks for the name back on delete, which stays the rare one', async () => {
    // THE GUARD ON THIS WHOLE CHANGE. Adding a second dialog to this page is exactly how the typed
    // gate gets diluted into ceremony -- so this pins that restore did NOT acquire one.
    await showArchives()
    fireEvent.click(restoreButton())
    expect(screen.queryByLabelText(/Type the .* to confirm/i)).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: /^Cancel$/ }))
    fireEvent.click(purgeButton())
    expect(await screen.findByLabelText(/Type the .* to confirm/i)).toBeInTheDocument()
  })
})

/**
 * The lifecycle's other rows: an area archives like everything else, a device can be taken away
 * before it is taken out, and what has been deleted leaves a tombstone on the Retired tab. The page
 * reads three lists, so these route the mock by path rather than answering every GET alike.
 */
import { downloadBlob } from '../utils/downloadBlob'
import { tooltipOf } from '../test/tooltips'

const ARCHIVED_AREA = {
  entity_id: 'area-1', name: 'North Hall', entity_type: 'area',
  archived_at: '2026-09-01T10:00:00Z', auto_delete_at: null, plan_path: 'area-1/plan.svg'
}
const ARCHIVED_DEVICE = {
  entity_id: 'dev-1', name: 'CNC_01', entity_type: 'device',
  archived_at: '2026-09-01T10:00:00Z', auto_delete_at: null
}
const EXPORT_ROW = {
  id: 'exp-1', entity_type: 'devices', entity_id: 'dev-1', name: 'CNC_01', sparkplug_id: 'abc123',
  object_bucket: 'asset-exports', object_key: 'assets/abc123/2026-09-01T10-00-00Z.aasx',
  taken_at: '2026-09-01T10:00:00Z', taken_by_email: 'ops@example.test'
}
const RETIRED_DEVICE = {
  entity_type: 'device', entity_id: 'dev-1', name: 'CNC_01', sparkplug_id: 'abc123',
  archived_at: '2026-09-01T10:00:00Z', retired_at: '2026-10-01T10:00:00Z',
  retired_by: null, retired_by_email: null, trail_id: 42, old_data: {}, exports: [EXPORT_ROW]
}
const RETIRED_GATEWAY = {
  entity_type: 'gateway', entity_id: 'gw-1', name: 'Line_A_Gateway', sparkplug_id: 'def456',
  archived_at: '2026-09-01T10:00:00Z', retired_at: '2026-10-02T10:00:00Z',
  retired_by: 'user-1', retired_by_email: 'admin@example.test', trail_id: 43,
  old_data: { forge_repository_at: '2026-08-01T00:00:00Z' }, exports: []
}

const routed = ({ archives = [], retired = [], exports = [] } = {}) => (path) => {
  if (path.startsWith('/api/v1/archives/retired')) return Promise.resolve(retired)
  if (path.startsWith('/api/v1/archives/exports')) return Promise.resolve(exports)
  if (path.startsWith('/api/v1/archives')) return Promise.resolve(archives)
  // Nothing in service: the Active tab is entitiesActive.test.jsx's.
  return Promise.resolve([])
}

const showLifecycle = async (lists, props = {}) => {
  api.get.mockImplementation(routed(lists))
  const showToast = vi.fn()
  render(<EntitiesTab showToast={showToast} hasPermission={() => true} {...props} />)
  await expandAll()
  const first = lists.archives?.[0] || lists.retired?.[0]
  await waitFor(() => expect(screen.getAllByText(first.name).length).toBeGreaterThan(0))
  return { showToast }
}

/** The page with its Retired tab chosen, once the first tombstone (or the empty line) is drawn. */
const showRetired = async (lists) => {
  api.get.mockImplementation(routed(lists))
  render(<EntitiesTab showToast={vi.fn()} hasPermission={() => true} />)
  fireEvent.click(tabLink('Retired'))
  if (lists.retired) await expandAll()
  await screen.findByText(lists.retired?.[0]?.name || /Nothing has been retired/)
}

describe('EntitiesTab lists archived areas', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('lists an area beside the cells, gateways and devices, with the same two actions', async () => {
    await showLifecycle({ archives: [ARCHIVED_AREA] })
    expect(screen.getByRole('button', { name: 'Areas, 1 area' })).toBeInTheDocument()
    await openRow('North Hall')
    expect(screen.getByRole('button', { name: /Restore/i })).not.toBeDisabled()
    expect(purgeButton()).not.toBeDisabled()
    // The export is a device's: an area has no shell and no readings of its own.
    expect(screen.queryByRole('button', { name: /Export Bundle/i })).toBeNull()
  })

  it('says a deleted area un-files its cells and loses its plan, and nothing refuses it', async () => {
    /* The consequences decided elsewhere: cells.area_id is SET NULL and the plan goes with the
       row. An archived area holds no Area-Wide asset (0199), so the delete meets no refusal and
       the prompt promises none. */
    await showLifecycle({ archives: [ARCHIVED_AREA] })
    await openRow('North Hall')
    fireEvent.click(purgeButton())

    const prompt = await screen.findByText(/Permanently delete the area/i)
    expect(prompt.textContent).toMatch(/cells are kept and become unfiled/i)
    expect(prompt.textContent).toMatch(/area plan is deleted/i)
    expect(prompt.textContent).not.toMatch(/refused/i)
    expect(prompt.textContent).toMatch(/tombstone/i)
  })

  it('does not mention a plan the area never carried', async () => {
    await showLifecycle({ archives: [{ ...ARCHIVED_AREA, plan_path: null }] })
    await openRow('North Hall')
    fireEvent.click(purgeButton())

    expect((await screen.findByText(/Permanently delete the area/i)).textContent).not.toMatch(/area plan/i)
  })
})

describe('EntitiesTab exports a device before it goes', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('offers Export Bundle on a device through the export dialog, and posts the device id to the bundle route', async () => {
    api.post.mockResolvedValue({
      blob: new Blob(['zip']), filename: 'CNC_01-bundle.aasx', format: 'bundle',
      stats: { bundle: { stored: true, raw_rows: 10, hourly_rows: 2, trail_rows: 3, cold_objects: 1 } }
    })
    const { showToast } = await showLifecycle({ archives: [ARCHIVED_DEVICE] })

    await openRow('CNC_01')
    fireEvent.click(screen.getByRole('button', { name: /Export Bundle/i }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Export$/ }))

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/devices/asset-export', { device_id: 'dev-1' }))
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'CNC_01-bundle.aasx'))
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/10 raw and 2 hourly readings.*1 cold object named/), 'success')
  })

  it('says so, loudly, when the bundle was downloaded but not kept on the platform', async () => {
    // The file still reaches the operator: a storage failure must not cost them the export, but it
    // does cost the tombstone its download, and the toast has to say which.
    api.post.mockResolvedValue({
      blob: new Blob(['zip']), filename: 'CNC_01-bundle.aasx', format: 'bundle',
      stats: { bundle: { stored: false, reason: 'bucket missing' } }
    })
    const { showToast } = await showLifecycle({ archives: [ARCHIVED_DEVICE] })

    await openRow('CNC_01')
    fireEvent.click(screen.getByRole('button', { name: /Export Bundle/i }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Export$/ }))

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/NOT stored.*bucket missing/), 'warning'))
    expect(downloadBlob).toHaveBeenCalled()
  })

  it('leads the unmapped-metrics warning of an AAS export to the Metrics page, when the page is given a way there', async () => {
    api.post.mockResolvedValue({
      blob: new Blob(['PK']), format: 'aasx', stats: { submodels: 1, telemetry_metrics: 2, unmapped_semantic_ids: 3 }
    })
    const { showToast } = await showLifecycle({ archives: [ARCHIVED_DEVICE] }, { unmappedMetricsTo: '/metrics?unmapped=1' })

    await openRow('CNC_01')
    fireEvent.click(screen.getByRole('button', { name: /Export Bundle/i }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.click(dialog.getByRole('radio', { name: /AASX package/ }))
    fireEvent.click(dialog.getByRole('button', { name: /^Export$/ }))

    await waitFor(() => expect(showToast).toHaveBeenCalled())
    const [message, type, options] = showToast.mock.calls[0]
    expect(message).toMatch(/3 metrics carried no semantic id\. Open them on the Metrics page/)
    expect(type).toBe('warning')
    expect(options).toEqual({ to: '/metrics?unmapped=1' })
  })

  it('notes the latest export beside the row, so a second one is a choice rather than a habit', async () => {
    await showLifecycle({ archives: [ARCHIVED_DEVICE], exports: [EXPORT_ROW] })
    expect(screen.getByText(/Exported/)).toBeInTheDocument()
    await openRow('CNC_01')
    expect(drawer().getByText('Last Bundle').closest('.context-field')).toHaveTextContent(formatDateTime(EXPORT_ROW.taken_at))
  })

  it('tells a device\'s delete dialog to export first', async () => {
    await showLifecycle({ archives: [ARCHIVED_DEVICE] })
    await openRow('CNC_01')
    fireEvent.click(purgeButton())

    const prompt = await screen.findByText(/Permanently delete the device/i)
    expect(prompt.textContent).toMatch(/replay lane .* deleted with it/i)
    expect(prompt.textContent).toMatch(/Export a bundle first/i)
  })

  it('withholds the export from a reader who cannot manage archives', async () => {
    api.get.mockImplementation(routed({ archives: [ARCHIVED_DEVICE] }))
    render(<EntitiesTab showToast={vi.fn()} hasPermission={() => false} />)
    await openRow('CNC_01')

    expect(screen.getByRole('button', { name: /Export Bundle/i })).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('EntitiesTab shows what has been retired', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('says when nothing has been retired, in a tab that is always there', async () => {
    await showRetired({ archives: [ARCHIVED_CELL] })
    expect(screen.getByText(/Nothing has been retired/)).toBeInTheDocument()
  })

  it('lists the tombstone with its name, who retired it and the historian id, under its kind', async () => {
    await showRetired({ retired: [RETIRED_DEVICE, RETIRED_GATEWAY] })
    const [gateway, device, ...rest] = dataRows()
    expect(rest).toHaveLength(0)
    expect(device.textContent).toContain('CNC_01')
    // Nobody: the retention timer deleted it.
    expect(device.textContent).toContain('retention timer')
    expect(device.textContent).toContain('abc123')
    expect(gateway.textContent).toContain('admin@example.test')
    expect(screen.getAllByRole('button', { expanded: true }).map(b => b.querySelector('.group-heading-label').textContent))
      .toEqual(['Gateways', 'Devices'])
  })

  it("names who retired it by their display name, read live, with the stamped email on hover", async () => {
    api.displayNamesFor.mockResolvedValue(new Map([['user-1', 'Ada Admin']]))
    await showRetired({ retired: [RETIRED_DEVICE, RETIRED_GATEWAY] })
    const name = await screen.findByText('Ada Admin')
    expect(api.displayNamesFor).toHaveBeenCalledWith(['user-1'])
    // Read out with the email, which the tooltip shows.
    expect(name.closest('.person-name')).toHaveTextContent('Ada Admin (admin@example.test)')
  })

  it('opens the audit trail with deleted entities shown, since the row is gone', async () => {
    await showRetired({ retired: [RETIRED_DEVICE] })
    await openRow('CNC_01')
    const link = drawer().getByRole('link', { name: 'View in Audit Trail' })
    expect(link).toHaveAttribute('href', '/audit-trail?search=dev-1&deleted=1')
    fireEvent.click(link)
    expect(window.location.pathname + window.location.search).toBe('/audit-trail?search=dev-1&deleted=1')
  })

  it('links a gateway to its repository in the forge, which archiving kept', async () => {
    await showRetired({ retired: [RETIRED_DEVICE, RETIRED_GATEWAY] })
    await openRow('Line_A_Gateway')
    expect(drawer().getByRole('link', { name: 'Forge Repository' })).toHaveAttribute('href', expect.stringContaining('gateway-def456'))
    // Only the gateway, and only because the sweep recorded that it had a repository.
    await openRow('CNC_01')
    await waitFor(() => expect(drawer().queryByRole('link', { name: 'Forge Repository' })).toBeNull())
  })

  it('offers a bundle exported while the device was alive, from the cold tier\'s bucket', async () => {
    api.assetExportDownloadUrl.mockResolvedValue('https://stack.example.test/signed?apikey=x')
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    await showRetired({ retired: [RETIRED_DEVICE] })

    await openRow('CNC_01')
    fireEvent.click(screen.getByRole('button', { name: /^Bundle/i }))

    await waitFor(() => expect(api.assetExportDownloadUrl).toHaveBeenCalledWith(EXPORT_ROW))
    expect(open).toHaveBeenCalledWith('https://stack.example.test/signed?apikey=x', '_blank', 'noopener')
    open.mockRestore()
  })

  it('offers nothing to download for a device that was never exported', async () => {
    await showRetired({ retired: [{ ...RETIRED_DEVICE, exports: [] }] })
    await openRow('CNC_01')
    expect(screen.queryByRole('button', { name: /^Bundle/i })).toBeNull()
    expect(drawer().getByRole('link', { name: 'View in Audit Trail' })).toBeInTheDocument()
  })

  it('still shows the Archived tab when the tombstones cannot be read', async () => {
    // The tombstone policy admits archive:manage or audit_trail:read; a reader with neither
    // still has the Archived tab, and the page must not fail closed on the Retired one.
    api.get.mockImplementation((path) => path.startsWith('/api/v1/archives/retired') || path.startsWith('/api/v1/archives/exports')
      ? Promise.reject(new Error('permission denied'))
      : Promise.resolve([ARCHIVED_CELL]))
    render(<EntitiesTab showToast={vi.fn()} hasPermission={() => true} />)
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())
    fireEvent.click(tabLink('Retired'))
    expect(screen.getByText(/Nothing has been retired/)).toBeInTheDocument()
  })
})

describe('EntitiesTab layout', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('is one scrolling card named for the page, with a tab per stage and no counts on them', async () => {
    await showLifecycle({ archives: [ARCHIVED_CELL, ARCHIVED_AREA], retired: [RETIRED_DEVICE] })
    expect(document.querySelector('.page-layout.page-fill > .page-main')).not.toBeNull()
    expect(document.querySelector('.page-heading')).toBeNull()
    const cards = document.querySelectorAll('.card')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveClass('card-fill')
    expectCardHeading('Entities', /found by any ID or name/)

    const strip = cards[0].querySelector('.tab-strip')
    expect(strip.parentElement).toBe(cards[0])
    expect(within(strip).getAllByRole('link').map(t => t.textContent)).toEqual(['Active', 'Archived', 'Retired'])
    expect(document.querySelector('.section-count')).toBeNull()
    // Each stage explains itself in its tab's tooltip; the bar has no "?". The toolbar is one for the
    // three tabs, the search first, then Expand all over the groups, then the table.
    expect(tabLink('Active')).toHaveAccessibleDescription(/Every entity in service/)
    expect(tabLink('Archived')).toHaveAccessibleDescription(/Restore returns one intact/)
    expect(tabLink('Retired')).toHaveAccessibleDescription(/Only a tombstone remains/)
    expect(strip.querySelector('.help-tip')).toBeNull()
    const parts = () => {
      const after = []
      for (let el = strip.nextElementSibling; el; el = el.nextElementSibling) after.push(el.className)
      return after
    }
    expect(parts()).toEqual(['filter-bar', 'groups-header', 'table-wrap'])
    fireEvent.click(tabLink('Retired'))
    expect(strip.querySelector('.help-tip')).toBeNull()
    expect(parts()).toEqual(['filter-bar', 'groups-header', 'table-wrap'])
  })

  it('orders the shared columns alike in both tables', async () => {
    await showLifecycle({ archives: [ARCHIVED_DEVICE], retired: [RETIRED_DEVICE] })
    const heads = () => [...document.querySelectorAll('thead th')].slice(0, 2).map(th => th.textContent)

    expect(heads()).toEqual(['Name', 'UUID'])
    fireEvent.click(tabLink('Retired'))
    expect(heads()).toEqual(['Name', 'UUID'])
  })

  it('has no column of buttons on either tab, and names the timer Auto-Purge', async () => {
    await showLifecycle({ archives: [ARCHIVED_CELL], retired: [RETIRED_DEVICE] })
    const heads = () => [...document.querySelectorAll('thead th')].map(th => th.textContent)
    expect(heads()).toEqual(['Name', 'UUID', 'Archived At', 'Auto-Purge'])
    fireEvent.click(tabLink('Retired'))
    expect(heads()).toEqual(['Name', 'UUID', 'Retired At', 'By', 'Historian ID'])
    expect(document.querySelector('.row-actions')).toBeNull()
    // Every row ends in the chevron of a row that opens a panel.
    for (const tr of dataRows()) expect(tr).toHaveClass('row-selectable')
  })

  it('shows the auto-purge as a plain date, flagged with an icon as well as colour within a week', async () => {
    const inDays = (d) => new Date(Date.now() + d * 24 * 60 * 60 * 1000).toISOString()
    await showLifecycle({ archives: [
      { ...ARCHIVED_CELL, auto_delete_at: inDays(30) },
      { ...ARCHIVED_AREA, auto_delete_at: inDays(3) }
    ] })
    // The areas' group comes first.
    const [soon, later] = document.querySelectorAll('.cell-purge-date')

    expect(later).not.toHaveClass('mono')
    expect(later).not.toHaveClass('cell-purge-date-soon')
    expect(later.textContent).not.toMatch(/Purges/)
    expect(later.querySelector('svg')).toBeNull()

    expect(soon).toHaveClass('cell-purge-date-soon')
    expect(soon.querySelector('svg')).not.toBeNull()
    expect(soon).toHaveTextContent(/Within a week/)
  })

  it('counts a purge as soon from seven days out, overdue included', () => {
    const now = Date.parse('2026-10-03T00:00:00Z')
    expect(purgeIsSoon('2026-10-10T00:00:00Z', now)).toBe(true)
    expect(purgeIsSoon('2026-10-10T00:00:01Z', now)).toBe(false)
    expect(purgeIsSoon('2026-10-01T00:00:00Z', now)).toBe(true)
  })

  it('names the roles behind a disabled button', async () => {
    await showArchives(() => false)
    expect(tooltipOf(screen.getByRole('button', { name: /Restore/i }))).toMatch(/^Requires /)
    expect(tooltipOf(screen.getByRole('button', { name: /Restore/i }))).not.toMatch(/Admin permissions/)
  })
})

/**
 * Both stages sort by their columns (#801), the sort held in the address. The two tables live in
 * one component, so the one on the hidden tab must leave alone a sort meant for the one shown.
 */
describe('EntitiesTab: sorting by a column (#801)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  const at = (url) => window.history.replaceState(null, '', url)
  const address = () => window.location.pathname + window.location.search
  const names = () => dataRows().map(tr => tr.cells[0].textContent)
  const sortBy = (label) => fireEvent.click(screen.getByRole('button', { name: label }))

  const archived = (name, autoDeleteAt) => ({
    ...ARCHIVED_CELL, entity_id: `cell-${name}`, name, auto_delete_at: autoDeleteAt
  })
  // The Retired tab's tombstones, as the fixtures above, by whoever deleted them.
  const tombstone = (name, by, retiredAt = '2026-10-01T10:00:00Z') => ({
    ...RETIRED_DEVICE, entity_id: `dev-${name}`, name, retired_at: retiredAt, exports: [], ...by
  })

  it('sorts the Archived table by its auto-purge date, with "Never auto-purged" last either way', async () => {
    at('/entities/archived')
    await showLifecycle({ archives: [
      archived('Press 10', '2026-12-01T00:00:00Z'),
      archived('Press 9', null),
      archived('Press 2', '2026-11-15T00:00:00Z'),
      archived('Boiler', '2027-01-10T00:00:00Z')
    ] })

    sortBy('Auto-Purge')
    expect(names()).toEqual(['Press 2', 'Press 10', 'Boiler', 'Press 9'])
    expect(screen.getByRole('columnheader', { name: 'Auto-Purge' })).toHaveAttribute('aria-sort', 'ascending')
    expect(address()).toBe('/entities/archived?sort=auto_purge')

    sortBy('Auto-Purge')
    expect(names()).toEqual(['Boiler', 'Press 10', 'Press 2', 'Press 9'])
    expect(screen.getByRole('columnheader', { name: 'Auto-Purge' })).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/entities/archived?sort=-auto_purge')
  })

  it('sorts the Retired table by who retired it: the email, else the account uuid, else the retention timer', async () => {
    at('/entities/retired')
    await showLifecycle({ retired: [
      tombstone('By Zoe', { retired_by: 'user-9', retired_by_email: 'zoe@example.test' }),
      tombstone('By the timer', { retired_by: null, retired_by_email: null }),
      tombstone('By a machine', { retired_by: 'b0000000-0000-4000-8000-000000000001', retired_by_email: null }),
      tombstone('By the admin', { retired_by: 'user-1', retired_by_email: 'admin@example.test' })
    ] })

    sortBy('By')
    // The timer is a value, not an empty cell, so it sorts as its words do rather than last.
    expect(names()).toEqual(['By the admin', 'By a machine', 'By the timer', 'By Zoe'])
    expect(address()).toBe('/entities/retired?sort=by')
    sortBy('By')
    expect(names()).toEqual(['By Zoe', 'By the timer', 'By a machine', 'By the admin'])
  })

  it('keeps a sort meant for the Retired tab on arrival, which the hidden Archived table leaves alone', async () => {
    at('/entities/retired?sort=-retired_at')
    api.get.mockImplementation(routed({
      archives: [ARCHIVED_CELL],
      retired: [
        tombstone('Retired 1 Oct', {}, '2026-10-01T10:00:00Z'),
        tombstone('Retired 3 Oct', {}, '2026-10-03T10:00:00Z'),
        tombstone('Retired 2 Oct', {}, '2026-10-02T10:00:00Z')
      ]
    }))
    render(<EntitiesTab showToast={vi.fn()} hasPermission={() => true} />)
    await screen.findByText('Retired 1 Oct')
    expect(names()).toEqual(['Retired 3 Oct', 'Retired 2 Oct', 'Retired 1 Oct'])
    expect(screen.getByRole('columnheader', { name: 'Retired At' })).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/entities/retired?sort=-retired_at')
  })

  it('keeps a sort meant for the Archived tab on arrival, which the hidden Retired table leaves alone', async () => {
    at('/entities/archived?sort=-auto_purge')
    await showLifecycle({
      archives: [archived('Press 9', null), archived('Press 2', '2026-11-15T00:00:00Z'), archived('Boiler', '2027-01-10T00:00:00Z')],
      retired: [RETIRED_DEVICE]
    })
    expect(names()).toEqual(['Boiler', 'Press 2', 'Press 9'])
    expect(address()).toBe('/entities/archived?sort=-auto_purge')
  })
})

/**
 * The nightly purge skips a gateway a playback names (0193), and the record of a playback is kept
 * for good, so that gateway's Auto-purge date would never be kept. Its row says why instead.
 */
describe('EntitiesTab: a gateway a playback holds', () => {
  beforeEach(() => { vi.clearAllMocks() })

  const held = (playbacks) => ({ ...ARCHIVED_GATEWAY, playbacks })

  it('shows Held and the count in place of the date', async () => {
    await showLifecycle({ archives: [held(3)] })
    const note = document.querySelector('.cell-purge-held')
    expect(note).toHaveTextContent('Held: 3 playbacks name this gateway')
    expect(note.querySelector('svg')).not.toBeNull()
    expect(document.querySelector('.cell-purge-date-soon')).toBeNull()
    expect(tooltipOf(note)).toMatch(/neither the auto-purge nor Permanent Delete removes it/)
  })

  it('says one playback in the singular', async () => {
    await showLifecycle({ archives: [held(1)] })
    expect(document.querySelector('.cell-purge-held')).toHaveTextContent('Held: 1 playback names this gateway')
  })

  it('shows the date for a gateway no playback names, and Never for one with no timer', async () => {
    await showLifecycle({ archives: [held(0), { ...held(2), entity_id: 'gwy-2', name: 'Kept_Gateway', auto_delete_at: null }] })
    expect(document.querySelector('.cell-purge-held')).toBeNull()
    expect(document.querySelectorAll('.cell-purge-date')).toHaveLength(1)
    expect(screen.getByText('Never auto-purged')).toBeInTheDocument()
  })
})
