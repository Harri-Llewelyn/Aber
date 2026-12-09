import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../../api'
import { AppApprovalsTable } from '../common/AppApprovalsTable'
import { Badge } from '../common/Badge'
import { Callout } from '../common/Callout'
import { ClearFilters } from '../common/ClearFilters'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { EmptyState } from '../common/EmptyState'
import { HelpTip } from '../common/HelpTip'
import { IconGlobe, IconHistory, IconPlus, IconShieldAlert, IconShieldCheck, IconTrash } from '../common/Icons'
import { LoadingState } from '../common/LoadingState'
import { OverflowText } from '../common/OverflowText'
import { PersonName } from '../common/PersonName'
import { RecordChip } from '../common/RecordChip'
import { SearchInput } from '../common/SearchInput'
import { ColumnHeader, SortHeader } from '../common/SortHeader'
import { TagList } from '../common/TagList'
import { Tooltip } from '../common/Tooltip'
import { AppGrantModal } from '../modals/AppGrantModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { RegisterAppModal } from '../modals/RegisterAppModal'
import { SUPABASE_URL } from '../../config'
import { useUrlState } from '../../hooks/useUrlState'
import { useSortableRows } from '../../hooks/useTableSort'
import { appUrl, personUrl, tabUrl, trailUrl } from '../../routes'
import { NO_VALUE, formatDateTime, plural } from '../../utils/format'
import {
  appLabel, appRegistration, clientTypeLabel, outsideAppReach, removeQuestion, revokeQuestion, siteDomainOf,
} from '../../utils/apps'

/** The Apps table's sortable columns. Aber's own sort before the rest under Registered. */
const APP_SORT = {
  app: { type: 'text', value: a => appLabel(a.client_name) },
  registered: { type: 'time', value: a => a.created_at },
  type: { type: 'text', value: a => clientTypeLabel(a.client_type).label },
  people: { type: 'number', value: a => a.people_allowing },
}

/** The drawer's list of people, shut. */
const NO_LIST = { appId: null, rows: undefined, error: null }

/** A person as the list names them: their display name, else their email. */
const personOf = (r) => r.display_name || r.email || r.user_id

/** The first people who allow an app (`people_shown`), each a chip that opens them on People. */
const peopleTags = (a) => (a.people_shown || []).map(p => ({
  key: p.user_id,
  label: personOf(p),
  chip: <RecordChip kind="user_roles" to={personUrl(p.user_id)} name={personOf(p)}
                    title={`Open ${personOf(p)} on Access Control › People`} />,
}))

/**
 * Access Control's Apps tab: every app that signs people in with Aber, for an Administrator
 * (`list_apps()`, 0217). Each row is the app, how and when it was registered, where it sends people
 * back to, its client type and the people who allow it: the first as chips to them on People
 * (`list_app_people()`, 0366), then "and N more" to its drawer. A click or Enter opens its drawer
 * (`?app=<id>`), which lists the people who allowed it (`app_approvals()`) with Revoke for each
 * (`revoke_app_approval()`), and offers Remove App (`remove_app()`). Aber's own apps are marked
 * and cannot be removed: they are registered again each time Aber starts. Register App adds an
 * outside app (`register_app()`, RegisterAppModal), which signs people in and reads nothing until
 * Change Grant, in its drawer, gives it reads (`set_app_grant()`, AppGrantModal, 0381).
 *
 * `drawerHost` is the element the drawer is drawn into, beside the page's card. `canReadTrail` offers
 * View in Audit Trail, the app's own lane.
 */
export function AppsSection({ showToast, drawerHost = null, canReadTrail = false }) {
  // True while the Register App dialog is open.
  const [registering, setRegistering] = useState(false)
  const [apps, setApps] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [search, setSearch] = useUrlState('search')
  const [openApp, setOpenApp] = useUrlState('app', '', { allowed: loading ? null : apps.map(a => a.id) })
  const selected = useMemo(() => apps.find(a => a.id === openApp) || null, [apps, openApp])
  const [people, setPeople] = useState(NO_LIST)
  // { act: 'revoke', app, person }, { act: 'remove', app } or { act: 'grant', app } while its dialog is open.
  const [confirming, setConfirming] = useState(null)

  const load = useCallback(() => {
    api.listApps()
      .then(d => { setApps(d); setError(null); setLoading(false) })
      .catch(e => { setError(e?.message || 'Could not list the apps.'); setLoading(false) })
  }, [])

  useEffect(() => { load() }, [load])

  // Who allows the open app, read when its drawer opens and again after a Revoke. The rows stay on
  // screen while a new read runs for the same app.
  const readPeople = useCallback((appId) => {
    if (!appId) return
    setPeople(l => (l.appId === appId ? l : { appId, rows: undefined, error: null }))
    api.appApprovals(appId)
      .then(rows => setPeople(l => (l.appId === appId ? { appId, rows, error: null } : l)))
      .catch(e => setPeople(l => (l.appId === appId
        ? { ...l, error: e?.message || 'Could not list who allows it.' }
        : l)))
  }, [])
  const selectedId = selected?.id || null
  useEffect(() => {
    if (selectedId) readPeople(selectedId)
    else setPeople(NO_LIST)
  }, [selectedId, readPeople])

  const query = search.trim().toLowerCase()
  const matching = useMemo(() => apps.filter(a => !query
    || [a.client_name, appLabel(a.client_name), ...(a.redirect_uris || [])]
      .some(v => String(v || '').toLowerCase().includes(query))), [apps, query])
  const [shown, sort] = useSortableRows(matching, APP_SORT)
  // Whether any row shown says the name it registered with under the one it goes by.
  const renamed = shown.some(a => a.client_name && appLabel(a.client_name) !== a.client_name)

  // Run from the act's dialog, which shows a refusal and stays open. Read again either way.
  const confirmAct = useCallback(async () => {
    const { act, app, person } = confirming
    const name = appLabel(app.client_name)
    try {
      if (act === 'revoke') {
        const ended = await api.revokeAppApproval(person.user_id, app.id)
        showToast?.(
          `${personOf(person)} no longer allows ${name}: ${plural(ended, 'session')} ended.`,
          'success',
          { to: appUrl(app.id) },
        )
      } else {
        const result = await api.removeApp(app.id)
        setOpenApp('')
        showToast?.(
          `${name} is removed: ${plural(result.approvals_ended, 'approval')} and ${plural(result.sessions_ended, 'session')} ended.`,
          'success',
          { to: tabUrl('access-control', 'apps') },
        )
      }
      setConfirming(null)
    } finally {
      if (act === 'revoke') readPeople(app.id)
      load()
    }
  }, [confirming, load, readPeople, setOpenApp, showToast])

  const drawer = (() => {
    const a = selected
    const registration = a ? appRegistration(a) : null
    const type = a ? clientTypeLabel(a.client_type) : null
    const list = a && people.appId === a.id ? people : null
    return (
      <ContextPanel
        open={!!a}
        onClose={() => setOpenApp('')}
        subject="app"
        onCopy={showToast}
        title={a ? appLabel(a.client_name) : ''}
        icon={<IconGlobe size={16} />}
        subtitle={a?.part_of_stack && <Badge size="sm" tone="info" title={registration.detail}>PART OF ABER</Badge>}
        warnings={list?.error ? [{ id: 'people', tone: 'danger', text: `Who allows it could not be read: ${list.error}` }] : []}
        recordId={a && { label: 'App ID', value: a.id }}
        fields={a ? [
          { label: 'Registered as', value: a.client_name || 'No name', full: true },
          {
            label: 'Registered',
            value: `${registration.label}, ${formatDateTime(a.created_at)}`,
            help: registration.detail,
            full: true,
          },
          { label: 'Client type', value: type.label, help: type.detail || undefined },
          ...(a.part_of_stack ? [] : [outsideAppReach(a.grant)]),
          ...(a.client_uri ? [{ label: 'Address', value: a.client_uri, mono: true, full: true }] : []),
          {
            label: 'Sends people back to',
            value: (a.redirect_uris || []).length
              ? a.redirect_uris.map(uri => <div key={uri}>{uri}</div>)
              : 'None',
            mono: true,
            full: true,
            help: 'The addresses the sign-in service may return a person to after they sign in. Any other is refused.',
          },
        ] : []}
        beforeActions={a && (
          <section aria-label={`People who allow ${appLabel(a.client_name)}`}>
            <div className="context-panel-section-label">People who allow it</div>
            {list?.error ? (
              <div className="context-field-empty" role="status">Not read</div>
            ) : !list || list.rows === undefined ? (
              <div className="context-field-empty" role="status">Reading who allows it…</div>
            ) : list.rows.length === 0 ? (
              <div className="context-field-empty">Nobody allows it at the moment.</div>
            ) : (
              <AppApprovalsTable
                rows={list.rows.map(r => ({
                  key: r.user_id,
                  // The name, then the email under it: two people can share a name.
                  label: <PersonName name={r.display_name} email={r.display_name ? null : r.email} id={r.user_id} />,
                  detail: r.display_name && r.email ? r.email : null,
                  description: personOf(r),
                  granted_at: r.granted_at,
                  scopes: r.scopes,
                  person: r,
                }))}
                first={{ title: 'Person', tip: 'Who allowed the app to sign them in.' }}
                onRevoke={r => setConfirming({ act: 'revoke', app: a, person: r.person })}
                className="app-approvals-table"
              />
            )}
          </section>
        )}
        actions={a ? [
          // Aber's own reach their own routes and are given no grant, so theirs is not offered.
          !a.part_of_stack && {
            label: 'Change Grant', icon: <IconShieldCheck size={13} />,
            onClick: () => setConfirming({ act: 'grant', app: a }),
            title: 'Choose what it may read as the person who signed in. It never changes anything.',
          },
          {
            label: 'Remove App', icon: <IconTrash size={13} />,
            onClick: () => setConfirming({ act: 'remove', app: a }),
            disabled: a.part_of_stack,
            danger: true,
            title: a.part_of_stack
              ? 'Aber registers this app each time it starts, so it cannot be removed.'
              : 'Stop it signing anyone in. Every approval of it, and every session it holds, ends.',
          },
          // Withheld from a reader who may not open the Audit Trail, as every drawer's View in Audit Trail is.
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: trailUrl(a.id, 'APP'),
            title: 'Open the Audit Trail filtered to this app: its registration, its grant and its removal. A person allowing it is in their own history.',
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
            placeholder="Search by name or address…"
            ariaLabel="Search apps by name or the address they send people back to"
          />
          <div className="filter-bar-actions">
            <ClearFilters count={query ? 1 : 0} onClear={() => setSearch('')} />
            <HelpTip
              label="About apps"
              text="An app signs people in with their Aber account, and each person allows it once. Aber's own are Grafana, Node-RED and the forge, and Studio where the site runs it. Register App adds another, which reads nothing until Change Grant in its drawer lets it read as the person. Revoke one person's approval in an app's drawer, or remove an app that is not Aber's own."
            />
            <Tooltip text="Add an app that signs people in with their Aber account. It reads nothing until you give it a grant.">
              <button className="btn btn-primary btn-sm" onClick={() => setRegistering(true)}>
                <IconPlus size={13} /> Register App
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

      {!error && (loading ? <LoadingState label="apps" /> : shown.length === 0 ? (
        <EmptyState
          icon={<IconGlobe size={36} />}
          filtered={apps.length > 0}
          message="No app can sign people in with Aber."
          filteredMessage="No app matches this search."
        />
      ) : (
        <div className="table-wrap">
          {/* Fits its card: the addresses go first, then Type, and the drawer has both (App.css). */}
          <table className="table-fit">
            <thead>
              <tr>
                <SortHeader sort={sort} column="app" className="fit-name">App</SortHeader>
                <SortHeader sort={sort} column="registered" title="How the app was registered, and when.">Registered</SortHeader>
                <ColumnHeader className="fit-880" title="Where the sign-in service may send a person back to after they sign in.">Sends people back to</ColumnHeader>
                <SortHeader sort={sort} column="type" className="fit-700" title="Confidential: it holds a secret, on a server. Public: it holds none.">Type</SortHeader>
                <SortHeader sort={sort} column="people" title="Who has allowed it to sign them in, newest first. It sorts by how many.">People</SortHeader>
              </tr>
            </thead>
            <tbody>
              {shown.map(a => {
                const registration = appRegistration(a)
                const type = clientTypeLabel(a.client_type)
                // A click on the row, or Enter or Space on it, opens the drawer.
                const toggle = () => setOpenApp(open => (open === a.id ? '' : a.id))
                return (
                  <tr
                    key={a.id}
                    className={`row-selectable${openApp === a.id ? ' row-selected' : ''}`}
                    onClick={rowSelectHandler(toggle)}
                    onKeyDown={e => {
                      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                      e.preventDefault()
                      toggle()
                    }}
                    tabIndex={0}
                  >
                    <td className="fit-name">
                      {/* The name it goes by, and under it the name it registered with where that
                          differs, a line each, cut and sliding; the second line is kept, empty, while
                          any row has one. */}
                      <div className="fit-name-line"><OverflowText>{appLabel(a.client_name)}</OverflowText></div>
                      {a.client_name && appLabel(a.client_name) !== a.client_name
                        ? <OverflowText className="cell-meta">{a.client_name}</OverflowText>
                        : renamed && <div className="cell-meta">{'\u00a0'}</div>}
                    </td>
                    <td>
                      {/* How, then when, on one line: the drawer has both whole. */}
                      <div className="badge-line">
                        <Badge size="sm" tone={a.part_of_stack ? 'info' : undefined} title={registration.detail}>
                          {registration.label}
                        </Badge>
                        <span className="cut-line cell-meta"><OverflowText>{formatDateTime(a.created_at)}</OverflowText></span>
                      </div>
                    </td>
                    {/* One line, the addresses in turn; the drawer lists each on a line of its own. */}
                    <td className="mono cell-meta fit-880">
                      <div className="cut-line"><OverflowText>{(a.redirect_uris || []).join(', ') || NO_VALUE}</OverflowText></div>
                    </td>
                    <td className="fit-700">
                      <div className="cut-line">
                        <Tooltip text={type.detail}><span><OverflowText>{type.label}</OverflowText></span></Tooltip>
                      </div>
                    </td>
                    <td>
                      {/* The first who allow it, each a chip to them on People, then "and N more" to the
                          app's drawer, which lists them all. A dash when nobody does. */}
                      <TagList
                        line
                        tags={peopleTags(a)}
                        count={a.people_allowing ?? 0}
                        more={{
                          to: appUrl(a.id),
                          title: `Open ${appLabel(a.client_name)}'s details, which list everyone who allows it`,
                          noun: 'people',
                          onNavigate: () => setOpenApp(a.id),
                        }}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}

      {drawerHost ? createPortal(drawer, drawerHost) : drawer}

      {registering && (
        <RegisterAppModal
          onClose={() => setRegistering(false)}
          onRegistered={load}
          showToast={showToast}
          siteDomain={siteDomainOf(SUPABASE_URL)}
          authUrl={`${SUPABASE_URL}/auth/v1`}
        />
      )}

      {confirming?.act === 'grant' && (
        <AppGrantModal
          app={confirming.app}
          onClose={() => setConfirming(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}

      {confirming?.act === 'revoke' && (
        <ConfirmModal
          title="Revoke Approval"
          subject={appLabel(confirming.app.client_name)}
          icon={<IconShieldAlert size={18} />}
          message={revokeQuestion(confirming.app.client_name, personOf(confirming.person))}
          confirmLabel="Revoke Approval"
          pendingLabel="Revoking…"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}

      {confirming?.act === 'remove' && (
        <ConfirmModal
          title="Remove App"
          subject={appLabel(confirming.app.client_name)}
          icon={<IconTrash size={18} />}
          message={removeQuestion(confirming.app)}
          confirmLabel="Remove App"
          pendingLabel="Removing…"
          onConfirm={confirmAct}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  )
}
