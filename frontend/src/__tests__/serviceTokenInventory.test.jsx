import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

import { MachineIdentityDrawer } from '../components/tabs/MachineIdentityDrawer'
import { describePrincipal, tokenStatus, tokenStatusLabel, tokenStatusDetail, TOKEN_STATES } from '../utils/serviceIdentities'
import { NO_VALUE, formatDate, formatDateTime } from '../utils/format'
import { api } from '../api'
import { tooltipOf } from '../test/tooltips'

vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), api: { revokeServiceToken: vi.fn() } }))

const DAY = 86400000
const NOW = Date.parse('2026-09-03T12:00:00Z')
const CLIENT = 'b0000000-0000-4000-8000-000000000001'

const mint = (jti, daysAhead) => ({
  jti,
  issued_at: new Date(NOW - 5 * DAY).toISOString(),
  expires_at: new Date(NOW + daysAhead * DAY).toISOString(),
})

beforeEach(() => {
  vi.clearAllMocks()
  // Show expired is kept in the address, so each case starts with it off.
  window.history.replaceState(null, '', '/access-control/identities')
})

describe('tokenStatus with a denylist', () => {
  /**
   * The count is the point: a badge reading "5 active tokens" when four are revoked overstates
   * exposure, and an operator acting on it revokes things that are already dead.
   */
  it('stops counting a revoked token as active', () => {
    const mints = [mint('a', 10), mint('b', 20), mint('c', 30)]
    expect(tokenStatus(mints, NOW).outstanding).toBe(3)

    const status = tokenStatus(mints, NOW, new Set(['a', 'b']))
    expect(status.outstanding).toBe(1)
    expect(status.revoked).toBe(2)
    expect(tokenStatusLabel(status)).toBe('1 active token')
  })

  /**
   * Marked, not dropped: "there were three and two are revoked" is the useful sentence, and the
   * drawer lists them so an operator can confirm a revocation took.
   */
  it('still returns the revoked rows, flagged', () => {
    const status = tokenStatus([mint('a', 10), mint('b', 20)], NOW, new Set(['a']))
    expect(status.rows).toHaveLength(2)
    expect(status.rows.find(r => r.jti === 'a').revoked).toBe(true)
    expect(status.rows.find(r => r.jti === 'b').revoked).toBe(false)
  })

  it('reads as expired when every unexpired token has been revoked', () => {
    const status = tokenStatus([mint('a', 10)], NOW, new Set(['a']))
    expect(status.state).toBe(TOKEN_STATES.EXPIRED)
    // A FOURTH STATE WOULD NOT CHANGE WHAT ANYBODY DOES NEXT -- nothing here reaches the API
    // either way -- so the distinction lives in the detail line rather than in the badge.
    expect(tokenStatusDetail(status, NOW)).toMatch(/revoked/i)
    // And the scope is still stated, because a revoked token is not a dead one everywhere.
    expect(tokenStatusDetail(status, NOW)).toMatch(/refused by the API, i3X, the AAS API and the Factory\+ Directory, and still accepted by Storage and realtime/)
    expect(tokenStatusDetail(status, NOW)).not.toMatch(/edge functions|Studio/)
  })

  it('mentions revocations alongside a live count, so the smaller number is legible', () => {
    const status = tokenStatus([mint('a', 10), mint('b', 20)], NOW, new Set(['a']))
    expect(tokenStatusDetail(status, NOW)).toMatch(/1 further token has been revoked/i)
  })

  /**
   * A Shopfloor_Manager cannot read `revoked_service_tokens`, and RLS returns no rows rather than
   * an error, so with no denylist the default counts everything unexpired.
   */
  it('defaults to counting everything unexpired when no denylist is supplied', () => {
    expect(tokenStatus([mint('a', 10), mint('b', 20)], NOW).outstanding).toBe(2)
  })
})

/**
 * A machine identity's tokens, in its drawer (MachineIdentityDrawer). THE SAME CLOCK THE STATUS
 * WAS COMPUTED AT: every expiry here is relative to NOW, and a list that read the real clock would
 * read every row as expired once the real date passed it.
 */
const IDENTITY = { principal_id: CLIENT, permissions: ['telemetry:read'], can_sign_in: false }

function openWith(mints, revoked = new Set(), props = {}) {
  return render(
    <MachineIdentityDrawer
      identity={IDENTITY}
      meta={describePrincipal(CLIENT)}
      status={tokenStatus(mints, NOW, revoked)}
      revocation={null}
      now={NOW}
      onClose={vi.fn()}
      onChanged={vi.fn()}
      showToast={vi.fn()}
      {...props}
    />
  )
}

const rowFor = (jti) => document.querySelector(`.identity-tokens-table tr[data-jti="${jti}"]`)
const revokeOn = (jti) => within(rowFor(jti)).queryByRole('button', { name: /^Revoke the token/ })
const confirmation = () => screen.getByRole('dialog', { name: /^Revoke Token/ })
/** Revoke on the row, then Revoke Token in the dialog it opens. */
const revokeConfirmed = (jti) => {
  fireEvent.click(revokeOn(jti))
  fireEvent.click(within(confirmation()).getByRole('button', { name: 'Revoke Token' }))
}

describe("a machine identity's tokens, in its drawer", () => {
  it('offers Revoke on a live token and not on one already revoked', () => {
    openWith([mint('live-one', 10), mint('gone-one', 20)], new Set(['gone-one']))

    expect(revokeOn('live-one')).toBeTruthy()
    expect(revokeOn('gone-one')).toBeNull()
    expect(within(rowFor('gone-one')).getByText('REVOKED')).toBeTruthy()
  })

  /** Label the exception: an active token is one with Revoke, and no badge says ACTIVE. */
  it('labels a revoked or expired token, and not an active one', () => {
    openWith([mint('live-one', 10)])
    expect(within(rowFor('live-one')).queryByText('ACTIVE')).toBeNull()
    expect(rowFor('live-one').querySelector('.badge')).toBeNull()
  })

  /**
   * `revoke_service_token()` refuses an expired jti outright, so a button would exist only to
   * produce an error. EXPIRED is shown in preference to REVOKED because the signature check
   * refuses the token everywhere.
   */
  it('offers no Revoke on an expired token', () => {
    openWith([mint('old-one', -1)], new Set(['old-one']))
    fireEvent.click(screen.getByRole('button', { name: 'Show expired (1)' }))
    expect(revokeOn('old-one')).toBeNull()
    expect(within(rowFor('old-one')).getByText('EXPIRED')).toBeTruthy()
  })

  it('names each Revoke by the token it revokes', () => {
    openWith([mint('one', 10), mint('two', 20)])
    expect(revokeOn('one')).toHaveAccessibleName(`Revoke the token that expires ${formatDate(NOW + 10 * DAY)}`)
    expect(revokeOn('two')).toHaveAccessibleName(`Revoke the token that expires ${formatDate(NOW + 20 * DAY)}`)
  })

  it('revokes by jti, marks the row without waiting for a reload, and reads the page again', async () => {
    api.revokeServiceToken.mockResolvedValue(1)
    const onChanged = vi.fn()
    const onClose = vi.fn()
    openWith([mint('doomed', 10)], new Set(), { onChanged, onClose })

    revokeConfirmed('doomed')

    await waitFor(() => expect(within(rowFor('doomed')).getByText('REVOKED')).toBeTruthy())
    expect(api.revokeServiceToken).toHaveBeenCalledTimes(1)
    expect(api.revokeServiceToken).toHaveBeenCalledWith('doomed')
    expect(revokeOn('doomed')).toBeNull()
    expect(onChanged).toHaveBeenCalledTimes(1)
    // The confirmation closes; the drawer it was opened from stays.
    expect(screen.queryByRole('dialog', { name: /^Revoke Token/ })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  /** A refusal stays in the confirmation, as every ConfirmModal's does, and the row is as it was. */
  it('keeps the confirmation open with the refusal, and the token revocable', async () => {
    api.revokeServiceToken.mockRejectedValue(new Error('insufficient privileges'))
    const onChanged = vi.fn()
    openWith([mint('stubborn', 10)], new Set(), { onChanged })

    revokeConfirmed('stubborn')

    await within(confirmation()).findByText(/insufficient privileges/i)
    expect(revokeOn('stubborn')).toBeTruthy()
    expect(onChanged).not.toHaveBeenCalled()
  })

  /** Revoking cannot be undone, so it asks first, over the page, as Revoke Approval does. */
  describe('Revoke asks first', () => {
    const issued = formatDate(NOW - 5 * DAY)

    it('names the token, says what revoking reaches and that it cannot be undone', () => {
      openWith([mint('a1b2c3', 10)])
      fireEvent.click(revokeOn('a1b2c3'))

      const dialog = confirmation()
      const question = dialog.querySelector('.modal-lead').textContent.replace(/\s+/g, ' ')
      expect(question).toContain(`Revoke the token a1b2c3, issued ${issued}, for “Read-only API client”?`)
      // A revoked token is not a deleted one: the scope is stated where the act is confirmed.
      expect(question).toContain('The API, i3X, the AAS API and the Factory+ Directory refuse it from its next request.')
      expect(question).toContain(`Storage and realtime accept it until it expires on ${formatDate(NOW + 10 * DAY)}`)
      expect(question).not.toMatch(/edge functions|Studio/)
      expect(question).toMatch(/This cannot be undone\.$/)
      expect(within(dialog).getByRole('button', { name: 'Revoke Token' })).toHaveClass('btn-danger')
      expect(api.revokeServiceToken).not.toHaveBeenCalled()
    })

    it('leaves out the issue date when none is recorded', () => {
      openWith([{ ...mint('undated', 10), issued_at: null }])
      fireEvent.click(revokeOn('undated'))

      const question = confirmation().querySelector('.modal-lead').textContent
      expect(question.replace(/\s+/g, ' ')).toContain('Revoke the token undated for “Read-only API client”?')
      expect(rowFor('undated').cells[0].textContent).toBe(NO_VALUE)
    })

    it('revokes nothing on Cancel, and leaves the token revocable', () => {
      openWith([mint('kept', 10)])
      fireEvent.click(revokeOn('kept'))
      fireEvent.click(within(confirmation()).getByRole('button', { name: 'Cancel' }))

      expect(screen.queryByRole('dialog', { name: /^Revoke Token/ })).toBeNull()
      expect(api.revokeServiceToken).not.toHaveBeenCalled()
      expect(revokeOn('kept')).toBeTruthy()
    })

    it('closes only itself on Escape, not the drawer, handing focus back to the row', () => {
      const onClose = vi.fn()
      openWith([mint('kept', 10)], new Set(), { onClose })
      const button = revokeOn('kept')
      button.focus()
      fireEvent.click(button)
      expect(confirmation()).toHaveFocus()

      fireEvent.keyDown(document, { key: 'Escape' })

      expect(screen.queryByRole('dialog', { name: /^Revoke Token/ })).toBeNull()
      expect(onClose).not.toHaveBeenCalled()
      expect(button).toHaveFocus()
      expect(api.revokeServiceToken).not.toHaveBeenCalled()
    })
  })

  /** A row recorded without a jti cannot be addressed, so it says so instead of offering Revoke. */
  it('offers no Revoke on a token recorded without an id', () => {
    openWith([{ ...mint(null, 10) }])
    const row = document.querySelector('.identity-tokens-table tbody tr')
    expect(within(row).queryByRole('button', { name: /^Revoke/ })).toBeNull()
    expect(tooltipOf(within(row).getAllByText(NO_VALUE).at(-1))).toMatch(/no token ID/)
  })
})

/**
 * Expired tokens are left off the list until Show expired is on, as the tab's Show withdrawn leaves
 * withdrawn identities off: the same control, worded the same, with the count it would add, pressed
 * while on, and kept in the address. The section's sentence is about every token, shown or not.
 */
describe("a machine identity's tokens: Show expired", () => {
  const jtis = () => [...document.querySelectorAll('.identity-tokens-table tbody tr')].map(r => r.dataset.jti)
  const toggle = () => screen.queryByRole('button', { name: /^Show expired/ })
  const detail = () => document.querySelector('.identity-tokens-detail').textContent

  it('hides the expired by default, and counts them on the toggle', () => {
    const mints = [mint('live', 10), mint('pulled', 20), mint('lapsed', -1), mint('older', -30)]
    openWith(mints, new Set(['pulled']))
    expect(jtis()).toEqual(['pulled', 'live'])
    expect(toggle()).toHaveAccessibleName('Show expired (2)')
    expect(toggle()).toHaveAttribute('aria-pressed', 'false')
    expect(toggle()).toHaveClass('btn', 'btn-sm', 'btn-ghost', 'context-action')
    expect(toggle().closest('.context-buttons')).toBeTruthy()
    // About every token, the hidden two among them.
    expect(detail()).toBe(tokenStatusDetail(tokenStatus(mints, NOW, new Set(['pulled'])), NOW))
  })

  it('shows them when pressed, reads as pressed, and keeps the choice in the address', () => {
    openWith([mint('live', 10), mint('lapsed', -1)])
    fireEvent.click(toggle())
    expect(jtis()).toEqual(['live', 'lapsed'])
    expect(within(rowFor('lapsed')).getByText('EXPIRED')).toBeTruthy()
    expect(toggle()).toHaveAccessibleName('Show expired (1)')
    expect(toggle()).toHaveAttribute('aria-pressed', 'true')
    expect(toggle()).toHaveClass('btn-primary')
    expect(new URLSearchParams(window.location.search).get('expired')).toBe('1')

    fireEvent.click(toggle())
    expect(jtis()).toEqual(['live'])
    expect(window.location.search).toBe('')
  })

  it('offers no toggle when no token has expired', () => {
    openWith([mint('live', 10), mint('pulled', 20)], new Set(['pulled']))
    expect(toggle()).toBeNull()
    expect(jtis()).toEqual(['pulled', 'live'])
  })

  /** Every token expired: no empty table, but a sentence that says so, with the toggle beside it. */
  it('says no token is active or revoked when every one has expired, with the toggle', () => {
    const mints = [mint('lapsed', -1), mint('pulled-then-lapsed', -2)]
    openWith(mints, new Set(['pulled-then-lapsed']))
    expect(document.querySelector('.identity-tokens-table')).toBeNull()
    expect(screen.getByText('No token is active or revoked.')).toHaveClass('context-field-empty')
    expect(toggle()).toHaveAccessibleName('Show expired (2)')
    // The sentence still says what became of them: the last one lapsed.
    expect(detail()).toBe(tokenStatusDetail(tokenStatus(mints, NOW, new Set(['pulled-then-lapsed'])), NOW))
    expect(detail()).toMatch(/^The last token expired on /)

    fireEvent.click(toggle())
    expect(jtis()).toEqual(['lapsed', 'pulled-then-lapsed'])
    expect(screen.queryByText('No token is active or revoked.')).toBeNull()
  })
})

describe("a machine identity's tokens: sorting by a column (#801)", () => {
  /** Issued `issuedDaysAgo` days before NOW (null: no record of when), expiring `daysAhead` after. */
  const token = (jti, issuedDaysAgo, daysAhead) => ({
    jti,
    issued_at: issuedDaysAgo === null ? null : new Date(NOW - issuedDaysAgo * DAY).toISOString(),
    expires_at: new Date(NOW + daysAhead * DAY).toISOString(),
  })
  // Newest expiry first by default: undated, pulled (revoked), live, lapsed (expired).
  const MINTS = [token('live', 2, 10), token('lapsed', 40, -1), token('pulled', 20, 30), token('undated', null, 60)]

  /** With the expired shown, as a link with `?expired=1` opens it, so every state is in the list. */
  const open = (search = '?expired=1') => {
    window.history.replaceState(null, '', `/access-control/identities${search}`)
    return openWith(MINTS, new Set(['pulled']))
  }
  const jtis = () => [...document.querySelectorAll('.identity-tokens-table tbody tr')].map(r => r.dataset.jti)
  const sortBy = (label) => fireEvent.click(screen.getByRole('button', { name: label }))

  it('sorts by when each token was issued, with one of unknown issue last either way', () => {
    open()
    expect(jtis()).toEqual(['undated', 'pulled', 'live', 'lapsed'])

    sortBy('Issued')
    expect(jtis()).toEqual(['lapsed', 'pulled', 'live', 'undated'])
    expect(screen.getByRole('columnheader', { name: 'Issued' })).toHaveAttribute('aria-sort', 'ascending')
    sortBy('Issued')
    expect(jtis()).toEqual(['live', 'pulled', 'lapsed', 'undated'])
    expect(screen.getByRole('columnheader', { name: 'Issued' })).toHaveAttribute('aria-sort', 'descending')
  })

  /** Revoked, then expired, then active; a token revoked here moves up at once. */
  it('sorts by state, revoked first, and ranks a token revoked here with the revoked', async () => {
    api.revokeServiceToken.mockResolvedValue(1)
    open()

    sortBy('State')
    expect(jtis()).toEqual(['pulled', 'lapsed', 'undated', 'live'])
    revokeConfirmed('live')
    await waitFor(() => expect(jtis()).toEqual(['pulled', 'live', 'lapsed', 'undated']))
  })

  it('sorts by expiry, soonest first, and leaves the page address alone', () => {
    open('?sort=-tokens&expired=1')

    sortBy('Expires')
    expect(jtis()).toEqual(['lapsed', 'live', 'pulled', 'undated'])
    sortBy('Expires')
    expect(jtis()).toEqual(['undated', 'pulled', 'live', 'lapsed'])
    expect(window.location.pathname + window.location.search).toBe('/access-control/identities?sort=-tokens&expired=1')
  })

  /** Each identity's list starts in its own order: the drawer moving to another forgets the sort. */
  it('starts each identity on its default order', () => {
    const { rerender } = open()
    sortBy('Issued')
    expect(jtis()).toEqual(['lapsed', 'pulled', 'live', 'undated'])
    const other = { principal_id: 'c0000000-0000-4000-8000-000000000009', permissions: [], can_sign_in: false, name: 'Report' }
    rerender(
      <MachineIdentityDrawer identity={other} meta={describePrincipal(other.principal_id, other)}
        status={tokenStatus(MINTS, NOW, new Set(['pulled']))} revocation={null} now={NOW}
        onClose={vi.fn()} onChanged={vi.fn()} showToast={vi.fn()} />
    )
    expect(jtis()).toEqual(['undated', 'pulled', 'live', 'lapsed'])
  })
})

describe("a machine identity's tokens: Last Used (#1028)", () => {
  const HOUR = 3600000
  const INGESTOR = 'b0000000-0000-4000-8000-000000000002'
  /** A live token for `principal`, last used `hoursAgo` hours before NOW (null: never; undefined: unread). */
  const used = (jti, hoursAgo, principal = CLIENT) => ({
    ...mint(jti, 10),
    principal_id: principal,
    lastUsedAt: hoursAgo === undefined ? undefined
      : hoursAgo === null ? null : new Date(NOW - hoursAgo * HOUR).toISOString(),
  })
  const MINTS = [used('recent', 1), used('idle', null), used('daemon', null, INGESTOR),
    used('unread', undefined), used('old', 300)]

  const open = () => openWith(MINTS)
  const lastUsedCell = (jti) => {
    const column = screen.getAllByRole('columnheader').findIndex(h => /Last Used/.test(h.textContent))
    return rowFor(jti).cells[column]
  }
  const jtis = () => [...document.querySelectorAll('.identity-tokens-table tbody tr')].map(r => r.dataset.jti)

  /** How long ago, as a person's sessions say it, with the hour in the tooltip. */
  it('says how long ago a token was last used, with the hour in its tooltip, or Never', () => {
    open()
    expect(lastUsedCell('recent').textContent).toBe('1h ago')
    expect(tooltipOf(within(lastUsedCell('recent')).getByText('1h ago'))).toBe(formatDateTime(NOW - HOUR))
    expect(lastUsedCell('old').textContent).toBe('12d ago')
    expect(tooltipOf(within(lastUsedCell('old')).getByText('12d ago'))).toBe(formatDateTime(NOW - 300 * HOUR))
    expect(lastUsedCell('idle').textContent).toBe('Never')
  })

  /** Their daemons call the REST API directly, so Never would invite revoking a live key. */
  it('says Not recorded for an identity whose key the deployment holds', () => {
    open()
    expect(lastUsedCell('daemon').textContent).toBe('Not recorded')
  })

  it('does not say Never when the last use could not be read', () => {
    open()
    expect(lastUsedCell('unread').textContent).toBe(NO_VALUE)
  })

  /** Ascending brings the tokens nobody presents to the top; the cells with no answer go last. */
  it('sorts Never and the oldest use first, and the cells with no answer last either way', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Last Used' }))
    expect(jtis().slice(0, 3)).toEqual(['idle', 'old', 'recent'])
    expect(jtis().slice(3).sort()).toEqual(['daemon', 'unread'])
    fireEvent.click(screen.getByRole('button', { name: 'Last Used' }))
    expect(jtis().slice(0, 3)).toEqual(['recent', 'old', 'idle'])
    expect(jtis().slice(3).sort()).toEqual(['daemon', 'unread'])
  })

  it('says in its heading what is and is not recorded, in a few words', async () => {
    open()
    fireEvent.focus(screen.getByRole('button', { name: 'What Last Used means' }))
    const tip = (await screen.findByRole('tooltip')).textContent
    expect(tip).toMatch(/last presented this token to the i3X server, to the hour/i)
    expect(tip).toMatch(/Calls straight to the REST API are not recorded/i)
    expect(tip.split(/\s+/).length).toBeLessThanOrEqual(35)
  })
})
