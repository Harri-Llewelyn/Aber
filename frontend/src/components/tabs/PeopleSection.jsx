import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { api } from '../../api'
import { studioEnabled } from '../../config'
import { AccountAvatar } from '../common/AccountAvatar'
import { Badge } from '../common/Badge'
import { Callout } from '../common/Callout'
import { ClearFilters } from '../common/ClearFilters'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { EmptyState } from '../common/EmptyState'
import {
  IconArchive, IconChevronDown, IconChevronUp, IconHistory, IconImage, IconInbox, IconLock, IconLogOut, IconPencil, IconPlus,
  IconRefreshCw, IconScan, IconShieldAlert, IconShieldCheck, IconTrash, IconUser,
} from '../common/Icons'
import { LoadingState } from '../common/LoadingState'
import { OverflowText } from '../common/OverflowText'
import { PersonName, PersonPicture } from '../common/PersonName'
import { RouteLink } from '../common/RouteLink'
import { SearchInput } from '../common/SearchInput'
import { SessionsTable } from '../common/SessionsTable'
import { useUrlList, useUrlState } from '../../hooks/useUrlState'
import { useArrivalSelection } from '../../hooks/useArrivalSelection'
import { forgetPersonPicture, usePersonPicture } from '../../hooks/usePersonPicture'
import { FilterDropdown } from '../common/FilterChecklist'
import { applyFacets } from '../../utils/listFilters'
import { useSortableRows } from '../../hooks/useTableSort'
import { rankIn, severityRank } from '../../utils/tableSort'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { AddPersonModal } from '../modals/AddPersonModal'
import { ChangeEmailModal } from '../modals/ChangeEmailModal'
import { ChangeRoleModal } from '../modals/ChangeRoleModal'
import { DisplayNameModal } from '../modals/DisplayNameModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { NewPasswordModal } from '../modals/NewPasswordModal'
import { formatDateTime } from '../../utils/format'
import { changesByUrl, personUrl, tabUrl } from '../../routes'
import { personLabel } from '../../utils/displayName'
import { endSessionQuestion, sessionLabel, sortSessions } from '../../utils/sessions'
import {
  NO_ROLE,
  PERSON_ROLES,
  PERSON_STATUSES,
  accessRemoved,
  emailChangeBlocked,
  passwordSetBlocked,
  personRoleLabel,
  personStatus,
  removalBlocked,
  roleChangeBlocked,
  sessionsEndBlocked,
} from '../../utils/people'

/**
 * The People table's sortable columns. Role runs in the order roles are listed everywhere,
 * Administrator first, and someone holding none goes last, as does someone who never signed in.
 */
const PEOPLE_SORT = {
  person: { type: 'text', value: p => p.display_name || p.email || p.user_id },
  role: { type: 'rank', value: p => rankIn(PERSON_ROLES.map(r => r.name), p.role) },
  status: { type: 'rank', value: p => severityRank(personStatus(p).tone) },
  last_sign_in: { type: 'time', value: p => p.last_sign_in_at }
}

/** What a person is found by in the address (`?person=`): their user id, which personUrl() writes. */
const personKey = (p) => p.user_id

/**
 * Whom a `?person=` value names: the person with that user id, or, for a link written with an
 * email address before links carried the id, whoever has that address now, in any case.
 */
const personFor = (people, value) => {
  if (!value) return null
  const address = value.toLowerCase()
  return people.find(p => p.user_id === value)
    || people.find(p => String(p.email || '').toLowerCase() === address)
    || null
}

/** A person in a few words, as the drawer's title names them: their name, else their email. */
const nameOf = (p) => p.display_name || p.email || p.user_id

/** The drawer's list of sessions, shut. */
const CLOSED_LIST = { userId: null, rows: undefined, error: null }

/** No list filter chosen. */
const NONE = Object.freeze([])

/**
 * Access Control's People tab: every person who can sign in, with their role, for an
 * Administrator to add, re-role, rename, re-address, sign out, remove or restore, to give a new
 * password, or to reset lost MFA (Reset MFA). A row is the person, their role, status and last sign-in; a click or Enter opens their
 * drawer (`?person=<user id>`), which holds every action. A person is drawn by their display name
 * with their email beside it, or by the email alone.
 *
 * Roles go through set_person_role(), names through set_display_name(), and ending sessions
 * through end_person_sessions() or, one at a time from the drawer's list of them,
 * end_person_session(); adding, removing, restoring, a new password, a new address and Reset MFA go
 * through manage-people, which holds GoTrue's secret key. The database refuses your own role, access,
 * password, address and sessions, and the last Administrator who can sign in; the controls are
 * disabled for those with the reason as their tooltip, and your own drawer points to Profile for
 * your sessions.
 *
 * The list is searched by name and email and filtered by role and status, in the browser:
 * list_people() returns every account, and a site has tens of them. A removed account is hidden until Show
 * removed is on; a removal that has not finished (Sign-in still open) is never hidden, because it
 * still needs Remove Access again. The filters are in the address.
 *
 * `drawerHost` is the element the drawer is drawn into, beside the page's card, where every page's
 * drawer sits; without one it is drawn in place. `canReadTrail` offers View in Audit Trail, the
 * Audit Trail filtered to what the person changed.
 */
export function PeopleSection({ showToast, currentUserId, drawerHost = null, canReadTrail = false }) {
  const [people, setPeople] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [adding, setAdding] = useState(false)
  // { act: 'remove' | 'restore' | 'password' | 'sessions' | 'mfa' | 'picture', person } while the confirmation
  // is open, or { act: 'session', person, session } for one session from the drawer's list.
  const [confirming, setConfirming] = useState(null)
  // { email, password } while a new password is on screen; gone when its dialog closes.
  const [newPassword, setNewPassword] = useState(null)
  // The person whose name, address or role the Change Name, Change Email or Change Role dialog is open for.
  const [naming, setNaming] = useState(null)
  const [readdressing, setReaddressing] = useState(null)
  const [reroling, setReroling] = useState(null)
  // The confirmations name Studio's sign-ins only where the chart runs Studio.
  const studio = studioEnabled()
  // The open drawer's session count, for the person it was read for.
  const [sessions, setSessions] = useState({ userId: null, summary: null, error: null })
  // The drawer's list of sessions while it is open: whose, the rows (undefined until the first read
  // answers) and why the last read failed. Read when opened, not with every drawer.
  const [sessionList, setSessionList] = useState(CLOSED_LIST)
  const sessionListId = useId()
  const [search, setSearch] = useUrlState('search')
  const [roleFilter, setRoleFilter] = useUrlList('role', NONE, { allowed: [...PERSON_ROLES.map(r => r.name), NO_ROLE] })
  const [showRemoved, setShowRemoved] = useUrlState('removed', false)
  // Access removed is offered only while removed accounts are shown.
  const [statusFilter, setStatusFilter] = useUrlList('status', NONE, {
    allowed: PERSON_STATUSES.map(st => st.key).filter(key => showRemoved || key !== 'removed')
  })
  // Whoever the list holds, filtered out or not: a link to a removed person opens their drawer.
  const [openPerson, setOpenPerson] = useUrlState('person', '', {
    allowed: loading ? null : (value) => !!personFor(people, value),
  })
  const selected = useMemo(() => personFor(people, openPerson), [people, openPerson])
  // The open person's picture, shown large in their drawer for Remove Picture; null with none.
  const selectedPicture = usePersonPicture(selected?.user_id || null)
  // A link by address is rewritten to the id once the list is in. The setter replaces the entry,
  // so Back does not return to the address.
  useEffect(() => {
    if (selected && openPerson !== personKey(selected)) setOpenPerson(personKey(selected))
  }, [selected, openPerson, setOpenPerson])
  // A link to a removed person shows the removed, so their row is in view beside the drawer, whether
  // or not the link said so. Once for each arrival: Show removed turned off afterwards stays off.
  useArrivalSelection(openPerson, people, (p, value) => personFor([p], value) === p, (p) => {
    if (accessRemoved(p)) setShowRemoved(true)
  })

  const load = useCallback(() => {
    api.listPeople()
      .then(d => { setPeople(d); setError(null); setLoading(false) })
      .catch(e => { setError(e?.message || 'Could not list people.'); setLoading(false) })
  }, [])

  useEffect(() => { load() }, [load])

  // Read when a drawer opens, and again after an act that ends sessions. The last count stays on
  // screen while a new one is read for the same person.
  const readSessions = useCallback((userId) => {
    if (!userId) return
    setSessions(s => (s.userId === userId ? s : { userId, summary: null, error: null }))
    api.personSessionSummary(userId)
      .then(summary => setSessions(s => (s.userId === userId ? { userId, summary, error: null } : s)))
      .catch(e => setSessions(s => (s.userId === userId
        ? { userId, summary: null, error: e?.message || 'Could not read their sessions.' }
        : s)))
  }, [])
  const selectedId = selected?.user_id || null
  useEffect(() => { readSessions(selectedId) }, [selectedId, readSessions])

  // The list, read when the Sessions row is opened and again after an act that ends a session. The
  // rows stay on screen while a new read runs for the same person.
  const readSessionList = useCallback((userId) => {
    api.personSessions(userId)
      .then(rows => setSessionList(l => (l.userId === userId ? { userId, rows: sortSessions(rows), error: null } : l)))
      .catch(e => setSessionList(l => (l.userId === userId
        ? { ...l, error: e?.message || 'Could not list their sessions.' }
        : l)))
  }, [])
  const listedFor = sessionList.userId
  const toggleSessionList = useCallback((userId) => {
    if (listedFor === userId) {
      setSessionList(CLOSED_LIST)
      return
    }
    setSessionList({ userId, rows: undefined, error: null })
    readSessionList(userId)
  }, [listedFor, readSessionList])
  // Another person's drawer starts with the list shut.
  useEffect(() => { setSessionList(l => (l.userId === selectedId ? l : CLOSED_LIST)) }, [selectedId])

  // Both reads, after an act that can end sessions: the list only while it is open for them.
  const rereadSessions = useCallback((userId) => {
    readSessions(userId)
    if (listedFor === userId) readSessionList(userId)
  }, [listedFor, readSessions, readSessionList])

  const removedCount = useMemo(() => people.filter(accessRemoved).length, [people])
  // What the role and status options count: everyone the removed toggle lets in.
  const listed = useMemo(() => people.filter(p => showRemoved || !accessRemoved(p)), [people, showRemoved])
  const query = search.trim().toLowerCase()
  // Role and status are each any of their values, combined with AND; each value's count is over
  // what the other filter and the search let through.
  const { rows: matching, counts: facetCounts } = useMemo(() => applyFacets(listed, [
    { key: 'role', chosen: roleFilter, values: p => [p.role || NO_ROLE] },
    { key: 'status', chosen: statusFilter, values: p => [personStatus(p).key] },
  ], p => !query || [p.display_name, p.email || p.user_id].some(v => String(v || '').toLowerCase().includes(query))),
  [listed, roleFilter, statusFilter, query])
  const [shown, sort] = useSortableRows(matching, PEOPLE_SORT)
  // Whether any row shown has a name with its email under it: then every row keeps that line.
  const named = shown.some(p => p.display_name && p.email)
  const filterCount =(search ? 1 : 0) + (roleFilter.length ? 1 : 0) + (statusFilter.length ? 1 : 0) + (showRemoved ? 1 : 0)
  const clearFilters = () => { setSearch(''); setRoleFilter(NONE); setStatusFilter(NONE); setShowRemoved(false) }

  // The toggle shows only while there is something to show, so an address that turns it on with
  // nothing removed is tidied once the list is in.
  useEffect(() => {
    if (!loading && !error && showRemoved && removedCount === 0) setShowRemoved(false)
  }, [loading, error, showRemoved, removedCount, setShowRemoved])

  // The drawer is keyed by the id, so it stays open. A search for the old address moves to the new
  // one, and the list takes the new address first, committed at once, so the row stays in view.
  const emailChanged = useCallback((person, result) => {
    flushSync(() => setPeople(ps => ps.map(p => (p.user_id === person.user_id ? { ...p, email: result.email } : p))))
    if (search.trim().toLowerCase() === String(person.email || '').toLowerCase()) setSearch(result.email)
    rereadSessions(person.user_id)
    load()
  }, [search, setSearch, rereadSessions, load])

  // Run from the act's dialog, which shows a refusal and stays open. Read again either way.
  const confirmAct = useCallback(async () => {
    const { act, person, session } = confirming
    try {
      if (act === 'remove') {
        await api.removePersonAccess(person.user_id)
        // Remove Access deletes their picture too.
        forgetPersonPicture(person.user_id)
        showToast?.(`${personLabel(person)} can no longer sign in`, 'success', { to: personUrl(person.user_id, true) })
      } else if (act === 'password') {
        const result = await api.managePeople({ action: 'set-password', user_id: person.user_id })
        setNewPassword({ email: person.email, password: result.password })
        showToast?.(`${personLabel(person)} has a new password`, 'success', { to: personUrl(person.user_id) })
      } else if (act === 'sessions') {
        const ended = await api.endPersonSessions(person.user_id)
        showToast?.(
          ended === 0
            ? `${personLabel(person)} had no session to end`
            : `${personLabel(person)} is signed out everywhere: ${ended} session${ended === 1 ? '' : 's'} ended`,
          'success',
          { to: personUrl(person.user_id, accessRemoved(person)) }
        )
      } else if (act === 'session') {
        await api.endPersonSession(person.user_id, session.id)
        showToast?.(
          `Session ended for ${personLabel(person)}: ${sessionLabel(session)}`,
          'success',
          { to: personUrl(person.user_id, accessRemoved(person)) }
        )
      } else if (act === 'picture') {
        await api.removePersonPicture(person.user_id)
        forgetPersonPicture(person.user_id)
        showToast?.(`${personLabel(person)}'s picture is removed`, 'success', { to: personUrl(person.user_id, accessRemoved(person)) })
      } else if (act === 'mfa') {
        const { factors_removed: removed } = await api.resetPersonMfa(person.user_id)
        showToast?.(
          removed === 0
            ? `${personLabel(person)} had no MFA to reset`
            : `${personLabel(person)}'s MFA is reset: their password alone signs them in`,
          'success',
          { to: personUrl(person.user_id, accessRemoved(person)) }
        )
      } else {
        const result = await api.restorePersonAccess(person.user_id)
        showToast?.(
          `${personLabel(person)} can sign in again${result?.role ? ` as ${personRoleLabel(result.role)}` : ''}`,
          'success',
          { to: personUrl(person.user_id) }
        )
      }
      setConfirming(null)
    } finally {
      // Each act can end sessions: a new password ends them all, and so does a removal's ban.
      rereadSessions(person.user_id)
      load()
    }
  }, [confirming, load, rereadSessions, showToast])

  const drawer = (() => {
    const p = selected
    const isSelf = p?.user_id === currentUserId
    const removed = p?.status === 'removed'
    const status = p ? personStatus(p) : null
    const read = p && sessions.userId === p.user_id ? sessions : null
    const sessionText = !read || (!read.summary && !read.error) ? 'Reading…'
      : read.error ? <Tooltip text={read.error}><span className="cell-meta hint-underline" tabIndex={0}>Not read</span></Tooltip>
        : read.summary.open_sessions === 0 ? 'None'
          : `${read.summary.open_sessions} open${read.summary.last_active_at
            ? `, last active ${formatDateTime(read.summary.last_active_at)}` : ''}`
    // Another person's sessions open as a list below the fields. Your own are on Profile, which
    // marks the one in use and ends one; this drawer cannot.
    const list = p && !isSelf && sessionList.userId === p.user_id ? sessionList : null
    const offerList = !!list || (!isSelf && read?.summary?.open_sessions > 0)
    const emailBlocked = p ? emailChangeBlocked(p, currentUserId) : null
    const roleBlocked = p ? roleChangeBlocked(p, people, currentUserId) : null
    const passwordBlocked = p ? passwordSetBlocked(p, currentUserId) : null
    const sessionsBlocked = p ? sessionsEndBlocked(p, currentUserId) : null
    const removeBlocked = p ? removalBlocked(p, people, currentUserId) : null
    return (
      <ContextPanel
        open={!!p}
        onClose={() => setOpenPerson('')}
        subject="person"
        onCopy={showToast}
        // A name is anyone's to type, so the email is always in the drawer beside it.
        title={p ? nameOf(p) : ''}
        icon={<IconUser size={16} />}
        subtitle={isSelf && <Badge size="sm" className="badge-follow" title="The account you are signed in with">YOU</Badge>}
        warnings={p ? [
          status.key === 'sign-in-open' && { id: 'sign-in-open', tone: 'warning', text: status.title },
          list?.error && { id: 'sessions', tone: 'danger', text: `Their sessions could not be read: ${list.error}` },
        ] : []}
        fields={p ? [
          // Large enough to judge, for Remove Picture; a person with none has no row.
          ...(selectedPicture ? [{
            label: 'Picture',
            value: <span className="person-drawer-picture"><AccountAvatar pictureUrl={selectedPicture} displayName={p.display_name} /></span>,
            help: 'Everyone who signs in to Aber sees it beside their name. They chose it on their Profile page.',
          }] : []),
          { label: 'Email', value: p.email, full: true },
          { label: 'Display name', value: p.display_name || '' },
          { label: 'Role', value: personRoleLabel(p.role) },
          {
            label: 'Status',
            value: (
              <>
                <Badge size="sm" tone={status.tone} title={status.title}>{status.label}</Badge>
                {removed && p.role_on_restore && (
                  <div className="cell-meta">{personRoleLabel(p.role_on_restore)} when restored</div>
                )}
              </>
            ),
          },
          { label: 'Last sign-in', value: p.last_sign_in_at ? formatDateTime(p.last_sign_in_at) : 'Never' },
          {
            label: 'Sessions',
            value: (
              <>
                {sessionText}
                {isSelf ? (
                  <div>
                    <RouteLink
                      className="count-link"
                      to={tabUrl('profile', 'sessions')}
                      title="Your own sessions are listed on your Profile page's Sessions tab, where you can end one."
                    >
                      Listed on Profile › Sessions
                    </RouteLink>
                  </div>
                ) : offerList && (
                  <div>
                    <button
                      type="button"
                      className="count-link"
                      aria-expanded={!!list}
                      aria-controls={sessionListId}
                      onClick={() => toggleSessionList(p.user_id)}
                    >
                      {list
                        ? <>Hide sessions <IconChevronUp size={11} /></>
                        : <>Show sessions <IconChevronDown size={11} /></>}
                    </button>
                  </div>
                )}
              </>
            ),
            help: 'Each sign-in, to the dashboard in one browser or to a service such as Grafana, is a session. How many they hold, and when one was last used. '
              + (isSelf ? 'Your Profile page lists yours.' : 'Show sessions lists them, to end one.'),
          },
        ] : []}
        beforeActions={list && (
          <section id={sessionListId} aria-label={`${nameOf(p)}'s sessions`}>
            {list.error ? (
              <div className="context-field-empty" role="status">Not read</div>
            ) : list.rows === undefined ? (
              <div className="context-field-empty" role="status">Reading their sessions…</div>
            ) : list.rows.length === 0 ? (
              <div className="context-field-empty">They have no open sessions.</div>
            ) : (
              <SessionsTable
                sessions={list.rows}
                theirs
                onEnd={session => setConfirming({ act: 'session', person: p, session })}
                className="person-sessions-table"
              />
            )}
          </section>
        )}
        actions={p ? [
          {
            label: 'Change Name', icon: <IconPencil size={13} />,
            onClick: () => setNaming(p),
            title: p.display_name
              ? 'Change or clear the name shown beside their email address. Their email address does not change.'
              : 'Give them a name, shown beside their email address. Their email address does not change.',
          },
          {
            label: 'Change Email', icon: <IconInbox size={13} />,
            onClick: () => setReaddressing(p),
            disabled: !!emailBlocked,
            title: emailBlocked || 'Give them a new address to sign in with. Their sessions end, so they sign in again.',
          },
          {
            label: 'Change Role', icon: <IconShieldCheck size={13} />,
            onClick: () => setReroling(p),
            disabled: !!roleBlocked,
            title: roleBlocked || 'Give them another role. You see what it lets them do before anything changes.',
          },
          // Your own password is changed on Profile, so your drawer links there instead.
          isSelf ? {
            label: 'View in Profile', icon: <IconUser size={13} />,
            to: tabUrl('profile'),
            title: 'Your own password, theme and sidebar layout are on your Profile page',
          } : {
            label: 'Set New Password', icon: <IconLock size={13} />,
            onClick: () => setConfirming({ act: 'password', person: p }),
            disabled: !!passwordBlocked,
            title: passwordBlocked || 'Make them a new password, shown to you once. Their current one stops working.',
          },
          {
            label: 'End Sessions', icon: <IconLogOut size={13} />,
            onClick: () => setConfirming({ act: 'sessions', person: p }),
            disabled: !!sessionsBlocked,
            title: sessionsBlocked || 'Sign them out of every browser and service. They keep their role, and can sign in again.',
          },
          // Your own authenticators are removed on Profile, as your own sessions are ended there.
          {
            label: 'Reset MFA', icon: <IconScan size={13} />,
            onClick: () => setConfirming({ act: 'mfa', person: p }),
            disabled: isSelf,
            title: isSelf
              ? "You cannot reset your own MFA here. Remove your authenticators on your Profile page's MFA tab."
              : 'Remove their MFA, for someone who has lost their authenticator. Their password alone signs them in until they set it up again.',
          },
          // Offered only while they have a picture. Your own is removed on Profile.
          selectedPicture && {
            label: 'Remove Picture', icon: <IconImage size={13} />,
            onClick: () => setConfirming({ act: 'picture', person: p }),
            disabled: isSelf,
            title: isSelf
              ? "You cannot remove your own picture here. Remove it on your Profile page's Account tab."
              : 'Delete the picture on their account, which everyone who signs in sees. They can upload another.',
          },
          // Withheld from a reader who may not open the Audit Trail, as every drawer's View in Audit Trail is.
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: changesByUrl(p.user_id),
            title: 'Open the Audit Trail filtered to the changes they made, under any address they had',
          },
          removed && {
            label: 'Restore Access', icon: <IconRefreshCw size={13} />,
            onClick: () => setConfirming({ act: 'restore', person: p }),
            disabled: isSelf,
            title: isSelf ? 'You cannot restore your own access. Ask another Administrator.' : 'Let them sign in again, with the role they had.',
          },
          // Offered again while sign-in is still open: removing again finishes the ban.
          (!removed || !p.sign_in_blocked) && {
            label: 'Remove Access', icon: <IconShieldAlert size={13} />,
            onClick: () => setConfirming({ act: 'remove', person: p }),
            disabled: !!removeBlocked,
            danger: true,
            title: removeBlocked || 'Block their sign-in and remove their role. Their account and its history stay.',
          },
        ].filter(Boolean) : []}
      />
    )
  })()

  return (
    <>
      {!error && (
        <div className="filter-bar">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search by name or email…"
            ariaLabel="Search people by name or email"
          />
          <FilterDropdown
            label="Role"
            noun="role"
            plural="roles"
            options={[
              ...PERSON_ROLES.map(r => ({ value: r.name, label: r.label })),
              { value: NO_ROLE, label: 'No role' },
            ]}
            value={roleFilter}
            onChange={setRoleFilter}
            counts={facetCounts.role}
            width="md"
          />
          <FilterDropdown
            label="Status"
            noun="status"
            plural="statuses"
            options={PERSON_STATUSES
              // Sign-in still open only while someone is in that state or it is chosen; Access
              // removed only while removed accounts are shown.
              .filter(st => (st.key === 'removed' ? showRemoved
                : st.key === 'sign-in-open' ? (facetCounts.status.get(st.key) || 0) > 0 || statusFilter.includes(st.key)
                  : true))
              .map(st => ({ value: st.key, label: st.label }))}
            value={statusFilter}
            onChange={setStatusFilter}
            counts={facetCounts.status}
            width="md"
          />
          {/* Offered only while an account is removed; the count is what it would list. */}
          {removedCount > 0 && (
            <Tooltip text="People whose access is removed are left off the list. Their accounts and history stay.">
              <button
                type="button"
                className={`btn btn-sm ${showRemoved ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setShowRemoved(v => !v)}
                aria-pressed={showRemoved}
              >
                <IconArchive size={13} /> Show removed ({removedCount})
              </button>
            </Tooltip>
          )}
          <div className="filter-bar-actions">
            <ClearFilters count={filterCount} onClear={clearFilters} />
            <Tooltip text="They get an invitation by email, or a password you give them.">
              <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}>
                <IconPlus size={13} /> Add Person
              </button>
            </Tooltip>
          </div>
        </div>
      )}

      {error && (
        <div className="card-body">
          <Callout tone="danger">{error}</Callout>
        </div>
      )}

      {!error && (loading ? <LoadingState label="people" /> : shown.length === 0 ? (
        <EmptyState
          icon={<IconUser size={36} />}
          filtered={people.length > 0}
          message="No person can sign in to this site yet."
          filteredMessage="No person matches these filters."
        />
      ) : (
        <div className="table-wrap">
          {/* Fits its card: Last signed in goes below 700px, and the drawer has it (App.css). */}
          <table className="table-fit">
            <thead>
              <tr>
                <SortHeader sort={sort} column="person" className="fit-name">Person</SortHeader>
                <SortHeader sort={sort} column="role" title="A change of role applies from the person's next request.">Role</SortHeader>
                <SortHeader sort={sort} column="status">Status</SortHeader>
                <SortHeader sort={sort} column="last_sign_in" className="fit-700">Last signed in</SortHeader>
              </tr>
            </thead>
            <tbody>
              {shown.map(p => {
                const status = personStatus(p)
                const removed = p.status === 'removed'
                const isSelf = p.user_id === currentUserId
                const key = personKey(p)
                // A click on the row, or Enter or Space on it, opens the drawer.
                const toggle = () => setOpenPerson(open => (open === key ? '' : key))
                return (
                  <tr
                    key={p.user_id}
                    className={`row-selectable${openPerson === key ? ' row-selected' : ''}`}
                    onClick={rowSelectHandler(toggle)}
                    onKeyDown={e => {
                      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                      e.preventDefault()
                      toggle()
                    }}
                    tabIndex={0}
                  >
                    <td className="fit-name fit-name-pictured">
                      {/* The name, then the email under it, each a line cut and sliding: two people
                          can share a name, so the email stays in view. With no name, the email is
                          the first line, and the second is kept empty while any row has one. Their
                          picture, or initials, sits before the name, outside the cut line. */}
                      <div className="fit-name-line">
                        <PersonPicture id={p.user_id} name={p.display_name} />
                        <OverflowText><PersonName name={p.display_name} email={p.display_name ? null : p.email} id={p.user_id} /></OverflowText>
                        {isSelf && <Badge size="sm" className="badge-follow" title="The account you are signed in with">YOU</Badge>}
                      </div>
                      {p.display_name && p.email
                        ? <OverflowText className="person-name-email">{p.email}</OverflowText>
                        : named && <div className="cell-meta">{'\u00a0'}</div>}
                    </td>
                    <td>
                      {/* Changed from the drawer, through Change Role, which asks first. */}
                      <div className="cut-line">
                        <OverflowText>
                          {personRoleLabel(p.role)}
                          {removed && p.role_on_restore && (
                            <span className="cell-meta"> · {personRoleLabel(p.role_on_restore)} when restored</span>
                          )}
                        </OverflowText>
                      </div>
                    </td>
                    <td>
                      <div className="badge-line"><Badge size="sm" tone={status.tone} title={status.title}>{status.label}</Badge></div>
                    </td>
                    <td className="cell-meta fit-700"><div className="cut-line"><OverflowText>{p.last_sign_in_at ? formatDateTime(p.last_sign_in_at) : 'Never'}</OverflowText></div></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}

      {drawerHost ? createPortal(drawer, drawerHost) : drawer}

      {adding && (
        <AddPersonModal
          onClose={() => setAdding(false)}
          onAdded={load}
          showToast={showToast}
        />
      )}

      {naming && (
        <DisplayNameModal
          person={naming}
          onClose={() => setNaming(null)}
          onSaved={load}
          showToast={showToast}
        />
      )}

      {readdressing && (
        <ChangeEmailModal
          person={readdressing}
          onClose={() => setReaddressing(null)}
          onChanged={result => emailChanged(readdressing, result)}
          showToast={showToast}
        />
      )}

      {reroling && (
        <ChangeRoleModal
          person={reroling}
          onClose={() => setReroling(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}

      {confirming?.act === 'remove' && (
        <ConfirmModal
          title="Remove Access"
          subject={personLabel(confirming.person)}
          icon={<IconTrash size={18} />}
          message={(
            <>
              They can no longer sign in, and their role
              {confirming.person.role ? ` (${personRoleLabel(confirming.person.role)})` : ''} is
              removed at once, so nothing that needs a role works for them here. Sessions they
              already have, here or in {studio ? 'Node-RED, Grafana and Studio' : 'Node-RED and Grafana'},
              end on their own rather than at once; the page help says when. Their account and its
              history stay, and Restore Access gives the role back.
            </>
          )}
          // The email address is unique, and a display name may not be. An account can have none.
          requireTyped={confirming.person.email || personLabel(confirming.person)}
          requireTypedLabel={confirming.person.email ? 'email address' : 'name'}
          confirmLabel="Remove Access"
          pendingLabel="Removing…"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}

      {confirming?.act === 'password' && (
        <ConfirmModal
          title="Set a New Password"
          subject={personLabel(confirming.person)}
          icon={<IconLock size={18} />}
          message={(
            <>
              Aber makes a new password and shows it to you once, for you to give them. Their
              current password stops working at once, and the dashboard signs them out within the
              hour. Their role, their account and its history stay as they are.
            </>
          )}
          confirmLabel="Set New Password"
          pendingLabel="Setting…"
          confirmClassName="btn btn-primary"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}

      {confirming?.act === 'sessions' && (
        <ConfirmModal
          title="End Every Session"
          subject={personLabel(confirming.person)}
          icon={<IconLogOut size={18} />}
          message={(
            <>
              Every sign-in they have ends: the dashboard in each browser, and {studio && 'Studio, '}the
              forge, Node-RED and Grafana. The API refuses their access at once, and {studio && 'Studio and '}the
              forge at their next request. Node-RED signs them out within a minute, and Grafana within
              the hour. They keep their role and can sign in again. To stop them signing in, use
              Remove Access.
            </>
          )}
          confirmLabel="End Sessions"
          pendingLabel="Ending…"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}

      {confirming?.act === 'picture' && (
        <ConfirmModal
          title="Remove Picture"
          subject={personLabel(confirming.person)}
          icon={<IconTrash size={18} />}
          message={(
            <>
              The picture on their account is deleted, and nobody sees it any more. They can upload
              another on their Profile page. The Audit Trail records that you removed it.
            </>
          )}
          confirmLabel="Remove Picture"
          pendingLabel="Removing…"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}

      {confirming?.act === 'mfa' && (
        <ConfirmModal
          title="Reset MFA"
          subject={personLabel(confirming.person)}
          icon={<IconScan size={18} />}
          message={(
            <>
              Every authenticator they have is removed, so signing in asks only for their password.
              Use it when they have lost their authenticator app. They can add a new one on their
              Profile page&apos;s MFA tab. Their sessions stay signed in: to sign them out, use
              End Sessions as well.
            </>
          )}
          confirmLabel="Reset MFA"
          pendingLabel="Resetting…"
          confirmClassName="btn btn-primary"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}

      {confirming?.act === 'session' && (
        <ConfirmModal
          title="End a Session"
          subject={personLabel(confirming.person)}
          icon={<IconLogOut size={18} />}
          message={endSessionQuestion(confirming.session, Date.now(), nameOf(confirming.person))}
          confirmLabel="End Session"
          pendingLabel="Ending…"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}

      {newPassword && (
        <NewPasswordModal
          email={newPassword.email}
          password={newPassword.password}
          onClose={() => setNewPassword(null)}
        />
      )}

      {confirming?.act === 'restore' && (
        <ConfirmModal
          title="Restore Access"
          subject={personLabel(confirming.person)}
          icon={<IconRefreshCw size={18} />}
          message={(confirming.person.role_on_restore || confirming.person.role)
            ? `They can sign in again, as ${personRoleLabel(confirming.person.role_on_restore || confirming.person.role)}.`
            : 'They can sign in again. They hold no role, so set one afterwards.'}
          confirmLabel="Restore Access"
          pendingLabel="Restoring…"
          confirmClassName="btn btn-primary"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  )
}
