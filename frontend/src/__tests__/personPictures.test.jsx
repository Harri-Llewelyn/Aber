/**
 * Everyone who signs in sees a person's picture (0365): beside their name, never instead of it, on
 * People (the table and the drawer), Approvals (who proposed and who decided) and the Audit Trail
 * drawer's User ID. A page reads every picture it shows in one request and keeps each for the
 * session; a person with none shows their initials, and a machine identity has none. An
 * Administrator removes someone else's picture from their drawer on People, which asks first and
 * says what it did; their own is removed on Profile.
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabaseClient', () => {
  const bucket = { createSignedUrls: vi.fn() }
  return {
    SUPABASE_URL: 'https://api.site.test',
    SUPABASE_GATEWAY_KEY: 'sb_publishable_test',
    supabase: {
      auth: { getSession: vi.fn(() => new Promise(() => {})) },
      storage: { from: vi.fn(() => bucket) },
      __bucket: bucket,
    },
  }
})

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  api: {
    pictureUrls: vi.fn(),
    removePersonPicture: vi.fn(),
    // People
    listPeople: vi.fn(),
    personSessionSummary: vi.fn(),
    personSessions: vi.fn(),
    managePeople: vi.fn(),
    listGatewayCredentials: vi.fn(),
    listBrokerInventory: vi.fn(),
    listServicePrincipals: vi.fn(),
    listServiceTokens: vi.fn(),
    listRevokedServiceTokens: vi.fn(),
    listRevokedServicePrincipals: vi.fn(),
    // The Audit Trail
    listUserAccounts: vi.fn(),
    listMachinePrincipalNames: vi.fn(),
    get: vi.fn(),
  },
}))

vi.mock('../components/common/CopyableId', () => ({ __esModule: true, default: () => null }))
vi.mock('../utils/copyText', () => ({ copyText: vi.fn().mockResolvedValue(true) }))

import { supabase } from '../lib/supabaseClient'
import { api } from '../api'
import { PersonName, PersonPicture } from '../components/common/PersonName'
import { AccessControlTab } from '../components/tabs/AccessControlTab'
import { ActorLabel } from '../components/tabs/ApprovalsTab'
import { AuditTrailTab } from '../components/tabs/AuditTrailTab'
import { forgetEveryPicture, forgetPersonPicture } from '../hooks/usePersonPicture'
import { personUrl } from '../routes'

const ME = 'a0000000-0000-4000-8000-000000000001'
const ALICE = 'a0000000-0000-4000-8000-000000000002'
const BOB = 'a0000000-0000-4000-8000-000000000003'
const ROBOT = 'b2b2b2b2-0000-4000-8000-000000000004'

/** The pictures storage holds: Alice and I have one, Bob has none. */
const STORED = { [ME]: 'blob:me', [ALICE]: 'blob:alice' }
const answer = (ids) => Promise.resolve(new Map(ids.map(id => [id, STORED[id] ?? null])))

const mark = (root) => root.querySelector('.person-picture .user-avatar')

beforeEach(() => {
  vi.clearAllMocks()
  forgetEveryPicture()
  api.pictureUrls.mockImplementation(answer)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('api.pictureUrls', () => {
  const bucket = supabase.__bucket

  beforeEach(() => {
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(b => `blob:${b.size}`) }))
  })

  it('signs every picture in one request, fetches each with the gateway key, and answers none for a missing one', async () => {
    const { api: real } = await vi.importActual('../api')
    bucket.createSignedUrls.mockResolvedValue({
      data: [
        { path: `${ALICE}/avatar`, signedUrl: 'https://api.site.test/storage/v1/object/sign/avatars/a?token=t1' },
        { path: `${BOB}/avatar`, signedUrl: null, error: 'Object not found' },
      ],
      error: null,
    })
    const fetched = vi.fn(async () => ({ ok: true, blob: async () => ({ size: 3 }) }))
    vi.stubGlobal('fetch', fetched)

    const urls = await real.pictureUrls([ALICE, BOB, ALICE, null])
    expect(supabase.storage.from).toHaveBeenCalledWith('avatars')
    expect(bucket.createSignedUrls).toHaveBeenCalledTimes(1)
    expect(bucket.createSignedUrls).toHaveBeenCalledWith([`${ALICE}/avatar`, `${BOB}/avatar`], 60)
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(fetched).toHaveBeenCalledWith('https://api.site.test/storage/v1/object/sign/avatars/a?token=t1&apikey=sb_publishable_test')
    expect([...urls]).toEqual([[ALICE, 'blob:3'], [BOB, null]])
  })

  it('answers none for a picture it cannot fetch, and rejects only when the signing fails', async () => {
    const { api: real } = await vi.importActual('../api')
    bucket.createSignedUrls.mockResolvedValue({
      data: [{ path: `${ALICE}/avatar`, signedUrl: 'https://api.site.test/s?token=t1' }], error: null,
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
    expect([...await real.pictureUrls([ALICE])]).toEqual([[ALICE, null]])

    bucket.createSignedUrls.mockResolvedValue({ data: null, error: { message: 'Bucket not found' } })
    await expect(real.pictureUrls([ALICE])).rejects.toThrow('Bucket not found')
  })

  it('asks nothing when there is nobody to show', async () => {
    const { api: real } = await vi.importActual('../api')
    expect((await real.pictureUrls([])).size).toBe(0)
    expect(bucket.createSignedUrls).not.toHaveBeenCalled()
  })
})

describe('PersonPicture', () => {
  // A page's pictures are read a tick after it asks. The clock is faked so each test moves it on,
  // and runAllTimersAsync() returns once every read it started has settled.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })
  const readPictures = () => act(() => vi.runAllTimersAsync())

  it('reads every picture on the page in one request, and keeps each for the session', async () => {
    const { unmount } = render(
      <div>
        <PersonName name="Alice Jones" email="alice@site.test" id={ALICE} picture />
        <PersonName name="Bob Evans" email="bob@site.test" id={BOB} picture />
        <PersonPicture id={ALICE} name="Alice Jones" />
      </div>,
    )
    expect(api.pictureUrls).not.toHaveBeenCalled()
    await readPictures()
    expect(api.pictureUrls).toHaveBeenCalledTimes(1)
    expect([...api.pictureUrls.mock.calls[0][0]].sort()).toEqual([ALICE, BOB].sort())
    unmount()

    render(<PersonName name="Alice Jones" email="alice@site.test" id={ALICE} picture />)
    expect(mark(document.body)).toHaveAttribute('data-avatar', 'picture')
    // Nothing is asked again: no read is even waiting.
    expect(vi.getTimerCount()).toBe(0)
    await readPictures()
    expect(api.pictureUrls).toHaveBeenCalledTimes(1)
  })

  it('sits beside the name and email, never instead of them, and shows initials for a person with none', async () => {
    render(
      <ul>
        <li data-testid="alice"><PersonName name="Alice Jones" email="alice@site.test" id={ALICE} picture /></li>
        <li data-testid="bob"><PersonName name="Bob Evans" email="bob@site.test" id={BOB} picture /></li>
      </ul>,
    )
    await readPictures()
    const alice = screen.getByTestId('alice')
    expect(mark(alice)).toHaveAttribute('data-avatar', 'picture')
    expect(alice.querySelector('img')).toHaveAttribute('src', 'blob:alice')
    expect(alice).toHaveTextContent('Alice Jones alice@site.test')
    // Decorative: the name says who it is.
    expect(mark(alice)).toHaveAttribute('aria-hidden', 'true')
    expect(alice.querySelector('img')).toHaveAttribute('alt', '')

    const bob = screen.getByTestId('bob')
    expect(mark(bob)).toHaveAttribute('data-avatar', 'initials')
    expect(bob).toHaveTextContent('BEBob Evans bob@site.test')
  })

  it('shows initials when the pictures cannot be read, and reads again on the next page', async () => {
    api.pictureUrls.mockRejectedValueOnce(new Error('Bucket not found'))
    const { unmount } = render(<PersonPicture id={ALICE} name="Alice Jones" />)
    await readPictures()
    expect(api.pictureUrls).toHaveBeenCalledTimes(1)
    expect(mark(document.body)).toHaveAttribute('data-avatar', 'initials')
    unmount()

    render(<PersonPicture id={ALICE} name="Alice Jones" />)
    await readPictures()
    expect(api.pictureUrls).toHaveBeenCalledTimes(2)
    expect(mark(document.body)).toHaveAttribute('data-avatar', 'picture')
  })

  it('reads a picture again once it is forgotten, as after it changes', async () => {
    render(<PersonPicture id={ALICE} name="Alice Jones" />)
    await readPictures()
    expect(mark(document.body)).toHaveAttribute('data-avatar', 'picture')
    STORED[ALICE] = null
    try {
      act(() => forgetPersonPicture(ALICE))
      await readPictures()
      expect(api.pictureUrls).toHaveBeenCalledTimes(2)
      expect(mark(document.body)).toHaveAttribute('data-avatar', 'initials')
    } finally {
      STORED[ALICE] = 'blob:alice'
    }
  })

  it('asks nothing with no id, as for a machine identity', () => {
    render(<PersonPicture name="Line robot" />)
    expect(vi.getTimerCount()).toBe(0)
    expect(api.pictureUrls).not.toHaveBeenCalled()
  })
})

describe('on People', () => {
  const person = (user_id, email, display_name, role = 'Operator') => ({
    user_id, email, display_name, role, status: 'active', sign_in_blocked: false, role_on_restore: null,
    invited_at: null, last_sign_in_at: '2026-10-01T09:00:00Z', created_at: '2026-09-01T09:00:00Z',
  })

  beforeEach(() => {
    window.history.replaceState(null, '', '/access-control')
    api.listPeople.mockResolvedValue([
      person(ME, 'me@site.test', 'Megan Admin', 'Administrator'),
      person(ALICE, 'alice@site.test', 'Alice Jones'),
      person(BOB, 'bob@site.test', 'Bob Evans'),
    ])
    api.personSessionSummary.mockResolvedValue({ open_sessions: 0, last_active_at: null })
    api.personSessions.mockResolvedValue([])
    api.listGatewayCredentials.mockResolvedValue([])
    api.listBrokerInventory.mockResolvedValue({ clients: [], roles: [] })
    api.listServicePrincipals.mockResolvedValue([])
    api.listServiceTokens.mockResolvedValue(new Map())
    api.listRevokedServiceTokens.mockResolvedValue(new Set())
    api.listRevokedServicePrincipals.mockResolvedValue(new Map())
  })

  const renderPeople = (showToast = vi.fn()) => {
    render(<AccessControlTab showToast={showToast} userRole="Administrator" currentUserId={ME} />)
    return showToast
  }
  const table = async () => (await screen.findAllByRole('table')).find(t => !t.closest('.context-panel'))
  const rowOf = async (name) => (await within(await table()).findByText(name)).closest('tr')
  const openDrawer = async (name) => {
    fireEvent.click(await rowOf(name))
    return within(await screen.findByRole('complementary', { name: / person$/ }))
  }
  const drawerField = (drawer, label) => drawer.queryByText(label, { selector: 'dt' })?.closest('.context-field')

  it('puts each person\'s picture before their name, outside the line that is cut, all in one read', async () => {
    renderPeople()
    const alice = await rowOf('Alice Jones')
    await waitFor(() => expect(mark(alice)).toHaveAttribute('data-avatar', 'picture'))
    const line = alice.querySelector('.fit-name-line')
    expect(line.firstElementChild).toHaveClass('person-picture')
    expect(line.querySelector('.overflow-text .person-picture')).toBeNull()
    expect(mark(await rowOf('Bob Evans'))).toHaveAttribute('data-avatar', 'initials')
    expect(api.pictureUrls).toHaveBeenCalledTimes(1)
    expect([...api.pictureUrls.mock.calls[0][0]].sort()).toEqual([ME, ALICE, BOB].sort())
  })

  it('shows the picture in the drawer and offers Remove Picture, which asks first', async () => {
    renderPeople()
    const drawer = await openDrawer('Alice Jones')
    await waitFor(() => expect(drawerField(drawer, 'Picture')).toBeTruthy())
    expect(drawerField(drawer, 'Picture').querySelector('img')).toHaveAttribute('src', 'blob:alice')
    const remove = drawer.getByRole('button', { name: 'Remove Picture' })
    expect(remove).toBeEnabled()
    expect(remove).toHaveAccessibleDescription(expect.stringMatching(/everyone who signs in sees/))

    fireEvent.click(remove)
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Remove Picture')
    expect(dialog).toHaveTextContent('They can upload another on their Profile page.')
    expect(dialog).toHaveTextContent('The Audit Trail records that you removed it.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(api.removePersonPicture).not.toHaveBeenCalled()
  })

  it('removes it through manage-people, says so with a link to them, and shows their initials', async () => {
    api.removePersonPicture.mockImplementation(async (id) => {
      delete STORED[id]
      return { user_id: id, picture: null }
    })
    const toast = renderPeople()
    try {
      const drawer = await openDrawer('Alice Jones')
      fireEvent.click(await drawer.findByRole('button', { name: 'Remove Picture' }))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove Picture' }))
      await waitFor(() => expect(api.removePersonPicture).toHaveBeenCalledWith(ALICE))
      await waitFor(() => expect(toast).toHaveBeenCalledWith(
        "Alice Jones (alice@site.test)'s picture is removed", 'success', { to: personUrl(ALICE) }))
      const row = await rowOf('Alice Jones')
      await waitFor(() => expect(mark(row)).toHaveAttribute('data-avatar', 'initials'))
      // With no picture left, the drawer has neither the field nor the action.
      expect(drawerField(drawer, 'Picture')).toBeFalsy()
      expect(drawer.queryByRole('button', { name: 'Remove Picture' })).toBeNull()
    } finally {
      STORED[ALICE] = 'blob:alice'
    }
  })

  it('has no Picture field and no Remove Picture for a person with none', async () => {
    renderPeople()
    const drawer = await openDrawer('Bob Evans')
    // Everyone's pictures are read at once, so Alice's arriving means Bob's answer has too.
    const alice = await rowOf('Alice Jones')
    await waitFor(() => expect(mark(alice)).toHaveAttribute('data-avatar', 'picture'))
    expect(drawerField(drawer, 'Picture')).toBeFalsy()
    expect(drawer.queryByRole('button', { name: 'Remove Picture' })).toBeNull()
  })

  it('greys out Remove Picture on your own drawer, saying where yours is removed', async () => {
    renderPeople()
    const drawer = await openDrawer('Megan Admin')
    const remove = await drawer.findByRole('button', { name: 'Remove Picture' })
    expect(remove).toHaveAttribute('aria-disabled', 'true')
    expect(remove).toHaveAccessibleDescription(expect.stringMatching(/Profile page's Account tab/))
    fireEvent.click(remove)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('on Approvals', () => {
  it('puts the picture in a person\'s chip, in place of the kind\'s icon', async () => {
    render(<ActorLabel id={ALICE} email="alice@site.test" name="Alice Jones" currentUserId={ME} linked />)
    const chip = screen.getByRole('link', { name: /Alice Jones/ })
    await waitFor(() => expect(mark(chip)).toHaveAttribute('data-avatar', 'picture'))
  })

  it('puts it beside the name and email where nothing links', async () => {
    render(<ActorLabel id={ALICE} email="alice@site.test" name="Alice Jones" currentUserId={ME} />)
    await waitFor(() => expect(mark(document.body)).toHaveAttribute('data-avatar', 'picture'))
    expect(document.body).toHaveTextContent('Alice Jones alice@site.test')
  })

  it('puts yours beside "you"', async () => {
    render(<ActorLabel id={ME} email="me@site.test" currentUserId={ME} />)
    await waitFor(() => expect(mark(document.body)).toHaveAttribute('data-avatar', 'picture'))
    expect(screen.getByText('you')).toBeInTheDocument()
  })

  it('gives a machine identity none', async () => {
    render(<ActorLabel id={ROBOT} machineName="Line robot" currentUserId={ME} linked />)
    expect(screen.getByRole('link', { name: /Line robot/ })).toBeInTheDocument()
    expect(document.querySelector('.person-picture')).toBeNull()
  })
})

describe('in the Audit Trail drawer', () => {
  const event = (event_id, changed_by, actor_source) => ({
    event_id, entity_type: 'devices', entity_id: 'dev-1', event_type: 'UPDATE', timestamp: '2026-08-21T09:00:00Z',
    description: 'Action UPDATE on devices [dev-1]', changed_by, actor_source,
    old_data: { status: 'OFFLINE' }, new_data: { status: 'ONLINE' },
  })

  beforeEach(() => {
    api.listUserAccounts.mockResolvedValue([{ user_id: ALICE, email: 'alice@site.test', display_name: 'Alice Jones' }])
    api.listMachinePrincipalNames.mockResolvedValue(new Map([[ROBOT, { principal_id: ROBOT, name: 'Line robot' }]]))
    api.get.mockImplementation((path) => {
      if (path.startsWith('/api/v1/audit-trail')) return Promise.resolve([event(1, ALICE, 'user'), event(2, ROBOT, 'service')])
      if (path.startsWith('/api/v1/devices')) return Promise.resolve([{ asset_id: 'dev-1', asset_name: 'Press_01', last_birth_metrics: [] }])
      return Promise.resolve([])
    })
  })

  const openOn = async (id) => {
    window.history.replaceState({}, '', `/audit-trail?event=${id}`)
    render(<AuditTrailTab userRole="Administrator" showToast={vi.fn()} />)
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeTruthy())
    await waitFor(() => expect(api.listMachinePrincipalNames).toHaveBeenCalled())
  }
  const field = (label) => within(document.querySelector('.context-panel-fields'))
    .getByText(label, { selector: 'dt' }).closest('.context-field')

  it('puts the person\'s picture before their name on User ID', async () => {
    await openOn(1)
    const value = field('User ID').querySelector('.trail-actor-field')
    await waitFor(() => expect(mark(value)).toHaveAttribute('data-avatar', 'picture'))
    expect(value.firstElementChild).toHaveClass('person-picture')
    expect(within(value).getByRole('link', { name: 'Alice Jones (alice@site.test)' })).toBeInTheDocument()
  })

  it('gives a machine identity none', async () => {
    await openOn(2)
    await waitFor(() => expect(within(field('Machine identity')).getByRole('link', { name: 'Line robot' })).toBeInTheDocument())
    expect(field('Machine identity').querySelector('.person-picture')).toBeNull()
  })
})
