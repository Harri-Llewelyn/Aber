import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import { Callout } from '../common/Callout'
import CopyableId from '../common/CopyableId'
import { BrokerSubscriberModal } from '../modals/BrokerSubscriberModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { GatewayBundleModal } from '../modals/GatewayBundleModal'
import { GatewayCredentialModal } from '../modals/GatewayCredentialModal'
import { ServiceTokenModal } from '../modals/ServiceTokenModal'
import { ServiceTokenInventoryModal } from '../modals/ServiceTokenInventoryModal'
import { ServicePrincipalRevocationModal } from '../modals/ServicePrincipalRevocationModal'
import { ServicePrincipalCreateModal } from '../modals/ServicePrincipalCreateModal'
import { ServicePrincipalDescribeModal } from '../modals/ServicePrincipalDescribeModal'
import { PeopleSection } from './PeopleSection'
import { AppsSection } from './AppsSection'
import {
  IconArchive, IconBot, IconDownload, IconLock, IconPencil, IconPlus, IconRadio,
  IconShieldCheck, IconTrash,
} from '../common/Icons'
import { Badge, ArchivedBadge } from '../common/Badge'
import { CardHeading } from '../common/CardHeading'
import { ClearFilters } from '../common/ClearFilters'
import { EmptyState } from '../common/EmptyState'
import { HelpLink } from '../common/HelpLink'
import { LoadingState } from '../common/LoadingState'
import { SearchInput } from '../common/SearchInput'
import { TabStrip } from '../common/TabStrip'
import { useUrlList, useUrlState, useUrlTab } from '../../hooks/useUrlState'
import { FilterDropdown } from '../common/FilterChecklist'
import { applyFacets } from '../../utils/listFilters'
import { ACCESS_CONTROL_APPS_TAB, ACCESS_CONTROL_PEOPLE_TAB, ACCESS_CONTROL_TABS } from '../../navigation'
import { PERMISSION_UUIDS } from '../../constants'
import { useSortableRows } from '../../hooks/useTableSort'
import { severityRank } from '../../utils/tableSort'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { RecordChip } from '../common/RecordChip'
import { RouteLink } from '../common/RouteLink'
import { brokerCredentialUrl, tabUrl } from '../../routes'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { formatDateTime } from '../../utils/format'
import {
  CREDENTIAL_STATES,
  brokerConnectionExplanation,
  brokerConnectionLabel,
  brokerConnectionTone,
  brokerConnections,
  brokerState,
  brokerStateExplanation,
  brokerStateLabel,
  brokerStateTone,
  credentialAction,
  credentialState,
  credentialStateExplanation,
  credentialStateLabel,
  credentialStateTone,
} from '../../utils/credentialState'
import {
  BROKER_PRINCIPALS,
  GATEWAY_ROLE,
  describeBrokerAccount,
  describePrincipal,
  isMintableFromPage,
  isSubscriberAccount,
  permissionReach,
  tokenStatus,
  tokenStatusDetail,
} from '../../utils/serviceIdentities'
import { gatewayType, gatewayTypeLabel, gatewayTypeTone } from '../../utils/gatewayType'
import { classifyRefreshError, FAILURE_SESSION } from '../../lib/connectionState'

/** The plugin's ACL types, as the verbs the page prints beside a topic. */
const ACL_VERB = {
  publishClientSend: 'publish',
  publishClientReceive: 'receive',
  subscribePattern: 'subscribe',
  subscribeLiteral: 'subscribe',
  unsubscribePattern: 'unsubscribe',
  unsubscribeLiteral: 'unsubscribe',
}

/** The accounts a role's Held by draws as chips before one link to the rest. */
const HELD_BY_SHOWN = 6

/** Usernames shaped like a gateway id, which is what an orphaned account looks like. */
const GATEWAY_USERNAME = /^gwy[0-9a-f]{21}$/

/** What the Broker accounts table says an account is for, after any name it was declared with. */
const accountPurpose = (c) => (c.noGateway
  ? 'Shaped like a gateway’s account, but no gateway claims it and nothing declares it.'
  : c.purpose || 'Holds no platform role; nothing in the repository declares it.')

/** The Broker accounts table's sortable columns. Purpose sorts on the words the cell shows. */
const ACCOUNT_SORT = {
  username: { type: 'text', value: c => c.username },
  roles: { type: 'text', value: c => (c.roles || []).join(', ') },
  purpose: { type: 'text', value: c => [c.name, accountPurpose(c)].filter(Boolean).join('. ') },
  broker: { type: 'rank', value: c => severityRank(brokerStateTone(brokerState(c, true))) }
}

/**
 * The declared broker roles in policy order, each annotated with the live rules the broker reports.
 * The gateway row stands for every gateway: one role, whose %u rules confine each account to the
 * edge node its username names.
 */
const ROLE_ENTRIES = [
  ...BROKER_PRINCIPALS.map(bp => ({ rolename: bp.role, purpose: bp.purpose, writes: bp.writes })),
  {
    rolename: GATEWAY_ROLE.role,
    purpose: GATEWAY_ROLE.purpose,
    writes: true,
    usernameRule: GATEWAY_ROLE.usernameRule,
  },
]

/** People comes first, and only for an Administrator; see AccessControlTab. Both lists are navigation.jsx's. */
export const PEOPLE_SECTION = ACCESS_CONTROL_PEOPLE_TAB

/** Apps comes after People, and only for an Administrator too. */
export const APPS_SECTION = ACCESS_CONTROL_APPS_TAB

/** The page's other tabs, in order. The id is the tab's path segment; the description is its tooltip. */
export const SECTIONS = ACCESS_CONTROL_TABS

/** No list filter chosen. */
const NO_STATES = Object.freeze([])

/**
 * Access Control: people, broker credentials and machine identities, as tabs of one card.
 *
 * People is the people who sign in, for an Administrator to add, re-role and remove (PeopleSection).
 * It is offered only when `userRole` is Administrator, and the page opens on it; the functions behind
 * it check the role again. `currentUserId` is the signed-in account, whose own controls are disabled.
 * `hasPermission` decides whether a person's or an app's drawer links to the Audit Trail.
 *
 * Apps is the apps that sign those people in, such as Grafana, and who has allowed each
 * (AppsSection). Administrator only, as People is.
 *
 * Broker credentials is the per-gateway list, with two sources side by side: what the platform
 * issued and recorded (the database), and what the broker holds right now (its Dynamic Security
 * plugin, read through broker-inventory). A credential issued outside a dashboard session reads `No
 * platform record` and `Active`, which is the honest pair. The other three tabs are the non-human
 * identities on both planes. Administrator only, gated on the role as Settings is; the page is
 * narrower than the RPCs behind it, which also admit Shopfloor_Manager. The card scrolls.
 *
 * The tab is the path (`/access-control/credentials`), so a reload or Back returns to it.
 */
export function AccessControlTab({ showToast, userRole = null, currentUserId = null, hasPermission = null }) {
  const showPeople = userRole === 'Administrator'
  const sections = useMemo(() => (showPeople ? [PEOPLE_SECTION, APPS_SECTION, ...SECTIONS] : SECTIONS), [showPeople])
  const [section, setSection, sectionHref] = useUrlTab('access-control', sections.map(s => s.id), showPeople ? 'people' : 'credentials')
  // The role whose rules the drawer shows, by name, in the address as `?broker-role=`.
  const [openRole, setOpenRole] = useUrlState('broker-role', '', { allowed: ROLE_ENTRIES.map(e => e.rolename) })
  // Where People draws a person's drawer, and Apps an app's: beside the card, as the role drawer is.
  const [personDrawerHost, setPersonDrawerHost] = useState(null)
  const [rows, setRows] = useState([])
  // One flag per read a card waits on, so a card that is still loading says so instead of reading
  // as empty.
  const [loading, setLoading] = useState(true)
  const [inventoryLoading, setInventoryLoading] = useState(true)
  const [principalsLoading, setPrincipalsLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  // The broker's own account list, or null when it could not be read. Its own error, because a
  // stack whose credential service is down should still show what the platform recorded.
  const [inventory, setInventory] = useState(null)
  const [inventoryError, setInventoryError] = useState(null)
  // True when the read failed because the session has ended: the strip under the top bar says so
  // and offers Sign In Again, and the callout must not blame a role or the credential service.
  const [inventorySessionEnded, setInventorySessionEnded] = useState(false)
  // The search of the tab on show (Broker credentials, Machine identities); a tab change drops it.
  const [search, setSearch] = useUrlState('search')
  // Archived gateways are left off Broker credentials until this is on, as removed people and
  // withdrawn identities are on their tabs.
  const [showArchived, setShowArchived] = useUrlState('archived', false)
  // Credential states, and the archive while archived gateways are shown; none is any state.
  const [credentialFilter, setCredentialFilter] = useUrlList('state', NO_STATES, {
    allowed: [...Object.values(CREDENTIAL_STATES), ...(showArchived ? ['archived'] : [])]
  })
  const [showWithdrawn, setShowWithdrawn] = useUrlState('withdrawn', false)
  const [bundleForGw, setBundleForGw] = useState(null)
  const [credentialForGw, setCredentialForGw] = useState(null)
  const [principals, setPrincipals] = useState([])
  const [tokens, setTokens] = useState(() => new Map())
  // { principal, name } while the mint dialog is open. The name is carried rather than re-derived,
  // so an undocumented principal is labelled once.
  const [mintFor, setMintFor] = useState(null)
  // { principal, name, status } while the inventory dialog is open. The status is passed, so the
  // dialog lists exactly what the badge counted.
  const [tokensFor, setTokensFor] = useState(null)
  // The jtis auth_pre_request() is refusing. Its own state because it is its own read with its own
  // authority: an Auditor can see the denylist, a Shopfloor_Manager cannot, and tokenStatus()
  // degrades on an empty set rather than claiming everything is live.
  const [revokedJtis, setRevokedJtis] = useState(() => new Set())
  // Principal id -> its `revoked_service_principals` row. A MAP, not a Set: the row carries when and
  // why, and both are shown.
  const [revokedPrincipals, setRevokedPrincipals] = useState(() => new Map())
  // { principal, name, revocation, activeTokens } while the withdraw/reinstate dialog is open.
  const [revokeIdentity, setRevokeIdentity] = useState(null)
  // True while the create dialog is open. On success the token dialog opens for the new identity,
  // so the first token is shown once the way every other is.
  const [creating, setCreating] = useState(false)
  // The principal row whose name and purpose are being edited, or null.
  const [describing, setDescribing] = useState(null)
  // Its own error: gateway credentials accept Shopfloor_Manager, machine identities are
  // Administrator-only, and one error state would blame the whole page for a refusal that applies
  // to one section.
  const [principalError, setPrincipalError] = useState(null)
  // True while New Read-Only Account is open; the read-only account being deleted, or null.
  const [creatingSubscriber, setCreatingSubscriber] = useState(false)
  const [deletingSubscriber, setDeletingSubscriber] = useState(null)

  const load = useCallback((isInitial = false) => {
    if (isInitial) {
      setLoading(true)
      setInventoryLoading(true)
      setPrincipalsLoading(true)
    }
    api.listGatewayCredentials()
      .then(d => { setRows(d); setLoadError(null); setLoading(false) })
      .catch(e => { setLoadError(e?.message || 'Could not read gateway credentials.'); setLoading(false) })

    // The broker, live. Not allowed to fail the page: the Broker column reads Not read and the
    // reason is shown once, above the table.
    api.listBrokerInventory()
      .then(d => { setInventory(d); setInventoryError(null); setInventoryLoading(false) })
      .catch(e => {
        setInventory(null)
        setInventoryError(e?.message || 'Could not read the broker.')
        setInventorySessionEnded(classifyRefreshError(e) === FAILURE_SESSION)
        setInventoryLoading(false)
      })

    // Not awaited with the others and not allowed to fail the page: everyone else still gets the
    // credential inventory.
    api.listServicePrincipals()
      .then(d => { setPrincipals(d); setPrincipalError(null); setPrincipalsLoading(false) })
      .catch(e => {
        setPrincipals([])
        setPrincipalError(e?.message || 'Could not list machine identities.')
        setPrincipalsLoading(false)
      })

    // Its own failure, swallowed to an empty map: the token history is the Audit Trail's security
    // lane, which only an Administrator or Auditor may read. A caller without it still sees the
    // identities, each reading No token on record.
    api.listServiceTokens()
      .then(setTokens)
      .catch(() => setTokens(new Map()))

    // Keeps the count honest: without it a badge reads 5 active tokens after four were revoked.
    // api.listRevokedServiceTokens() already resolves to an empty Set on a refusal, so the .catch
    // is for transport failure.
    api.listRevokedServiceTokens()
      .then(setRevokedJtis)
      .catch(() => setRevokedJtis(new Set()))

    // Its own read, for the same reason: different table, different authority, and an identity
    // list that renders beats one blanked by a refusal.
    api.listRevokedServicePrincipals()
      .then(setRevokedPrincipals)
      .catch(() => setRevokedPrincipals(new Map()))
  }, [])

  useEffect(() => { load(true) }, [load])

  // The drawer belongs to Broker roles; a tab change drops it from the address with the filters.
  const selectSection = useCallback((id) => setSection(id), [setSection])

  // How many gateways are archived, over the whole list, for Show archived. Archived rows count only
  // there: archiving rotated their credential to a password nobody holds, so their state is not one
  // of the four.
  const filterCounts = useMemo(() => ({ archived: rows.filter(r => r.is_archived).length }), [rows])

  const query = search.trim().toLowerCase()
  // State is any of its values; an archived gateway's is Archived, and it is listed only while
  // archived gateways are shown. Each value's count is over what the search lets through.
  const { rows: visible, counts: stateCounts } = useMemo(() => applyFacets(rows, [
    { key: 'state', chosen: credentialFilter, values: r => [r.is_archived ? 'archived' : credentialState(r, r.issued_at)] },
  ], r => (!r.is_archived || showArchived)
    // The two columns a gateway is known by: its name and the username it connects as.
    && (!query || [r.name, r.sparkplug_id].some(v => String(v || '').toLowerCase().includes(query)))),
  [rows, credentialFilter, showArchived, query])

  // The toggle shows only while a gateway is archived, so an address that turns it on with none
  // archived is tidied once the list is in.
  useEffect(() => {
    if (!loading && !loadError && showArchived && filterCounts.archived === 0) setShowArchived(false)
  }, [loading, loadError, showArchived, filterCounts.archived, setShowArchived])

  // Withdrawn identities are left off until Show withdrawn is on. Searched by the name the page shows,
  // or by the whole principal id, which an alert's link carries.
  const withdrawnCount = useMemo(
    () => principals.filter(p => revokedPrincipals.has(p.principal_id)).length,
    [principals, revokedPrincipals]
  )
  const visiblePrincipals = useMemo(() => principals.filter(p =>
    (showWithdrawn || !revokedPrincipals.has(p.principal_id)) &&
    (!query || describePrincipal(p.principal_id, p).name.toLowerCase().includes(query)
      || String(p.principal_id).toLowerCase() === query)
  ), [principals, revokedPrincipals, showWithdrawn, query])

  const clientsByUsername = useMemo(
    () => new Map((inventory?.clients || []).map(c => [c.username, c])),
    [inventory]
  )
  // The gateway each gateway account belongs to, by its MQTT username, for a role's Held by.
  const rowsByUsername = useMemo(() => new Map(rows.map(r => [r.sparkplug_id, r])), [rows])
  const rolesByName = useMemo(
    () => new Map((inventory?.roles || []).map(r => [r.rolename, r])),
    [inventory]
  )

  // Broker accounts shaped like a gateway id that no gateway row claims and nothing declares: a
  // credential whose row was deleted straight from the broker, or one issued on the host for a
  // gateway that never had a row. A declared fixture is a platform account and is listed with
  // those. Only when the inventory was actually read -- an unread inventory is not evidence of
  // absence.
  const orphanAccounts = useMemo(() => {
    if (!inventory) return []
    const known = new Set(rows.map(r => r.sparkplug_id))
    return (inventory.clients || [])
      .filter(c => GATEWAY_USERNAME.test(c.username) && !known.has(c.username) && !describeBrokerAccount(c.username))
      .sort((a, b) => a.username.localeCompare(b.username))
  }, [inventory, rows])

  // The broker's own accounts: everything that is not a gateway, plus any declared fixture. Each
  // with the purpose of the platform role it holds, or its own declaration; a read-only account
  // with the name and description it was created with, which the broker holds. In policy order, so
  // the list reads the same way as Broker roles.
  const platformAccounts = useMemo(() => {
    if (!inventory) return []
    const order = new Map(ROLE_ENTRIES.map((e, i) => [e.rolename, i]))
    const purposeOf = c => {
      const declared = describeBrokerAccount(c.username)
      if (declared) return { name: declared.name, purpose: declared.purpose }
      if (isSubscriberAccount(c.username) && (c.textname || c.textdescription)) {
        return { name: c.textname || null, purpose: c.textdescription || null }
      }
      const role = (c.roles || []).find(r => order.has(r) && r !== GATEWAY_ROLE.role)
      return role ? { name: null, purpose: ROLE_ENTRIES[order.get(role)].purpose } : { name: null, purpose: null }
    }
    const rank = c => Math.min(...(c.roles || []).map(r => order.has(r) ? order.get(r) : order.size), order.size)
    return (inventory.clients || [])
      .filter(c => !GATEWAY_USERNAME.test(c.username) || describeBrokerAccount(c.username))
      .map(c => ({ ...c, ...purposeOf(c) }))
      .sort((a, b) => rank(a) - rank(b) || a.username.localeCompare(b.username))
  }, [inventory])

  // Broker accounts lists both: the platform's own in policy order, then any no gateway claims.
  const brokerAccounts = useMemo(
    () => [...platformAccounts, ...orphanAccounts.map(c => ({ ...c, noGateway: true }))],
    [platformAccounts, orphanAccounts]
  )

  // What a new read-only account may read: the subscriber role's subscribe rules as the broker
  // reported them, the UNS root included. Null when the broker did not report the role.
  const subscriberTopics = useMemo(() => {
    const role = rolesByName.get('subscriber')
    return role ? role.acls.filter(a => a.allow && a.acltype === 'subscribePattern').map(a => a.topic) : null
  }, [rolesByName])

  // Delete, after the dialog names the account. A refusal stays in the dialog. The list is read again
  // either way, so a row that is gone, or still there, shows which happened.
  const deleteSubscriber = useCallback(async () => {
    const account = deletingSubscriber
    try {
      const result = await api.deleteBrokerSubscriber(account.username)
      setDeletingSubscriber(null)
      if (result?.audit_recorded === false) {
        showToast?.('Account deleted, but the Audit Trail entry could not be written. Note this.', 'error')
      } else {
        showToast?.(`Read-only account “${account.textname || account.username}” deleted`, 'success')
      }
    } finally {
      load()
    }
  }, [deletingSubscriber, showToast, load])

  const afterAction = useCallback(() => {
    setCredentialForGw(null)
    setBundleForGw(null)
    load()
  }, [load])

  // Each tab's table sorts on what its cells show; a state sorts by its badge's colour. A dash
  // (no tokens recorded, a role the broker did not report) goes last.
  const credentialSortColumns = useMemo(() => ({
    gateway: { type: 'text', value: g => g.name },
    type: { type: 'text', value: g => gatewayTypeLabel(gatewayType(g)) },
    username: { type: 'text', value: g => g.sparkplug_id },
    credential: { type: 'rank', value: g => severityRank(credentialStateTone(credentialState(g, g.issued_at))) },
    broker: { type: 'rank', value: g => severityRank(brokerStateTone(brokerState(clientsByUsername.get(g.sparkplug_id), !!inventory))) }
  }), [clientsByUsername, inventory])
  const identitySortColumns = useMemo(() => {
    const outstanding = (p) => {
      const status = tokenStatus(tokens.get(p.principal_id), Date.now(), revokedJtis)
      return status.rows.length > 0 ? status.outstanding : null
    }
    return {
      identity: { type: 'text', value: p => describePrincipal(p.principal_id, p).name },
      principal_id: { type: 'text', value: p => p.principal_id },
      holds: { type: 'text', value: p => (p.permissions || []).join(', ') },
      reaches: { type: 'text', value: p => permissionReach(p.permissions) },
      tokens: { type: 'number', value: outstanding }
    }
  }, [tokens, revokedJtis])
  const roleSortColumns = useMemo(() => {
    const allowed = (entry) => (rolesByName.get(entry.rolename)?.acls || []).filter(a => a.allow)
    const writes = (entry) => (rolesByName.has(entry.rolename)
      ? allowed(entry).some(a => a.acltype === 'publishClientSend')
      : entry.writes)
    return {
      role: { type: 'text', value: e => e.rolename },
      access: { type: 'rank', value: e => severityRank(writes(e) ? 'pending' : 'success') },
      rules: { type: 'number', value: e => (rolesByName.has(e.rolename) ? allowed(e).length : null) },
      purpose: { type: 'text', value: e => e.purpose }
    }
  }, [rolesByName])
  const [credentialRows, credentialSort] = useSortableRows(visible, credentialSortColumns, { active: section === 'credentials' })
  const [identityRows, identitySort] = useSortableRows(visiblePrincipals, identitySortColumns, { active: section === 'identities' })
  const [accountRows, accountSort] = useSortableRows(brokerAccounts, ACCOUNT_SORT, { active: section === 'accounts' })
  const [roleRows, roleSort] = useSortableRows(ROLE_ENTRIES, roleSortColumns, { active: section === 'roles' })

  // The account's state, then whether anything is connected as it, from the same read. Nothing
  // about connection when brokerConnections() does not know.
  const brokerBadge = (bs, sessions = null) => (<span className="badge-pair">
    <Badge size="sm" tone={brokerStateTone(bs)} title={brokerStateExplanation(bs)}>
      {brokerStateLabel(bs)}
    </Badge>
    {sessions !== null && (
      <Badge
        size="sm"
        dot
        tone={brokerConnectionTone(sessions)}
        title={brokerConnectionExplanation(sessions)}
      >
        {brokerConnectionLabel(sessions)}
      </Badge>
    )}
  </span>)

  // What each tab's Clear filters counts and resets.
  const filterCount = (credentialFilter.length ? 1 : 0) + (query ? 1 : 0) + (showArchived ? 1 : 0)
  const clearCredentialFilters = () => { setCredentialFilter(NO_STATES); setSearch(''); setShowArchived(false) }
  const identityFilterCount = (query ? 1 : 0) + (showWithdrawn ? 1 : 0)
  const clearIdentityFilters = () => { setSearch(''); setShowWithdrawn(false) }

  return (
    <div className="page-layout page-fill">
      <div className="page-main">
        <div className="card card-fill">
          <CardHeading
            icon={<IconLock size={15} />}
            title="Access Control"
            description="Who may reach Aber: the people who sign in, and the credentials that let gateways and the stack's own processes reach the broker and the database."
          />

          <TabStrip
            ariaLabel="Access Control"
            value={section}
            onChange={selectSection}
            hrefFor={sectionHref}
            tabs={sections}
          />

          {section === 'people' && showPeople && (
            <PeopleSection
              showToast={showToast}
              currentUserId={currentUserId}
              drawerHost={personDrawerHost}
              canReadTrail={!!hasPermission?.(PERMISSION_UUIDS.AUDIT_TRAIL_READ)}
            />
          )}

          {section === 'apps' && showPeople && (
            <AppsSection
              showToast={showToast}
              drawerHost={personDrawerHost}
              canReadTrail={!!hasPermission?.(PERMISSION_UUIDS.AUDIT_TRAIL_READ)}
            />
          )}

          {section === 'credentials' && (<>
          <div className="filter-bar">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Search gateway or MQTT username…"
              ariaLabel="Search credentials by gateway name or MQTT username"
            />
            <FilterDropdown
              label="State"
              noun="state"
              plural="states"
              options={[
                { value: CREDENTIAL_STATES.ISSUED, label: 'Issued' },
                { value: CREDENTIAL_STATES.AWAITING_ENROLMENT, label: 'Setup outstanding' },
                { value: CREDENTIAL_STATES.REVOKED, label: 'Revoked' },
                { value: CREDENTIAL_STATES.UNRECORDED, label: 'No platform record' },
                // Offered only while archived gateways are shown.
                ...(showArchived ? [{ value: 'archived', label: 'Archived' }] : []),
              ]}
              value={credentialFilter}
              onChange={setCredentialFilter}
              counts={stateCounts.state}
              width="lg"
              tip="Where each gateway's broker credential stands"
            />
            {/* Offered only while a gateway is archived; the count is what it would list. */}
            {filterCounts.archived > 0 && (
              <Tooltip text="Archived gateways are left off the list. Their credential was rotated to a password nobody holds until it is restored.">
                <button
                  type="button"
                  className={`btn btn-sm ${showArchived ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setShowArchived(v => !v)}
                  aria-pressed={showArchived}
                >
                  <IconArchive size={13} /> Show archived ({filterCounts.archived})
                </button>
              </Tooltip>
            )}
            {/* Clear sits in the actions group: two auto margins in one bar would split the row. */}
            <div className="filter-bar-actions">
              <ClearFilters count={filterCount} onClear={clearCredentialFilters} />
            </div>
          </div>

          {(inventoryError || loadError) && (
          <div className="card-body">
            {/* Shown only when the broker could not be read: the Broker column then reads Not read
                for every row, and this says why once rather than on each. When it WAS read, the
                column is the statement and no callout is needed. */}
            {inventoryError && inventorySessionEnded && (
              <Callout tone="warning">
                <strong>The broker was not read.</strong> Your session has ended, so the Broker
                column reads <em>Not read</em> for every row. Sign in again to read it.
              </Callout>
            )}
            {inventoryError && !inventorySessionEnded && (
              <Callout tone="warning">
                <strong>The broker was not read.</strong> The Broker column reads <em>Not read</em>{' '}
                for every row. {inventoryError} Reading it requires an Administrator and a
                reachable credential service; the Credential column, from the database, is
                unaffected.
              </Callout>
            )}

            {loadError && (
              <Callout tone="danger">{loadError}</Callout>
            )}
          </div>
          )}

          {/* A failed read shows its callout alone: an empty state beside it would say nothing is
              registered when the page simply could not tell. */}
          {loading ? <LoadingState label="credentials" /> : loadError && rows.length === 0 ? null : visible.length === 0 ? (
            <EmptyState
              icon={<IconRadio size={36} />}
              filtered={rows.length > 0}
              message={<>
                No gateways registered. Create one on the Gateways page —{' '}
                <HelpLink to="guides/tutorial">the tutorial</HelpLink> walks through it.
              </>}
              filteredMessage="No gateway matches these filters."
            />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <SortHeader sort={credentialSort} column="gateway">Gateway</SortHeader>
                    <SortHeader sort={credentialSort} column="type" title={"Remote: an appliance on the plant network. Third-party: an edge node Aber does not manage. Host: inside this stack. Simulated: generated readings. Playback: republished captures."}>Type</SortHeader>
                    <SortHeader sort={credentialSort} column="username" title="The username the gateway authenticates to the broker as.">MQTT username</SortHeader>
                    <SortHeader sort={credentialSort} column="credential" title="What the platform issued and recorded, from the database">Credential</SortHeader>
                    <SortHeader sort={credentialSort} column="broker" title="What the broker holds right now, and whether anything is connected as it, read live from its Dynamic Security plugin">Broker</SortHeader>
                    <th className="row-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {credentialRows.map(g => {
                    const state = credentialState(g, g.issued_at)
                    const action = credentialAction(g)
                    return (
                      <tr key={g.id} className={g.is_archived ? 'row-archived' : undefined}>
                        <td>
                          <div>{g.name}</div>
                          {g.is_archived && <ArchivedBadge size="sm" />}
                        </td>
                        <td>
                          {/* The same four words as the Gateways and Capture pages, from the same
                              helper: a simulator and a playback gateway hold a credential for
                              different reasons. */}
                          <Badge size="sm" tone={gatewayTypeTone(gatewayType(g))}>
                            {gatewayTypeLabel(gatewayType(g))}
                          </Badge>
                        </td>
                        {/* The username is the wire identity, retyped into a broker node's
                            credential pair. Click-to-copy, because a transcription error is a
                            gateway whose every publish is silently dropped by the ACL. */}
                        <td>
                          <CopyableId value={g.sparkplug_id} label="MQTT username" onNotify={showToast} />
                        </td>
                        <td>
                          {/* The badge carries the explanation as its tooltip, so the meaning is
                              reachable from the row without the legend having to be on screen. */}
                          <Badge
                            size="sm"
                            tone={credentialStateTone(state)}
                            title={credentialStateExplanation(state, g)}
                          >
                            {credentialStateLabel(state)}
                          </Badge>
                          {(g.issued_at || g.enrolled_at) && state !== CREDENTIAL_STATES.REVOKED && (
                            <div className="cell-meta">{formatDateTime(g.issued_at || g.enrolled_at)}</div>
                          )}
                        </td>
                        {/* The live broker state beside the recorded one. The pair is the point: a
                            gateway can read No platform record and Active (issued on the host), or
                            Issued and Disabled (revoked at the broker since). */}
                        <td>{brokerBadge(
                          brokerState(clientsByUsername.get(g.sparkplug_id), !!inventory),
                          brokerConnections(clientsByUsername.get(g.sparkplug_id), !!inventory)
                        )}</td>
                        <td className="row-actions">
                          {action === 'mint' && (
                            <Tooltip text="Mint a broker credential and show it once">
                              <button
                                className="btn btn-ghost btn-sm"
                                onClick={() => setCredentialForGw({
                                  gateway_id: g.id, gateway_name: g.name, sparkplug_id: g.sparkplug_id,
                                  // Decides which .env pairing the dialog prints. Without it a
                                  // playback gateway is told to edit a Node-RED node it does not have.
                                  is_shadow: g.is_shadow,
                                  // A Third-party gateway's dialog gives every setting its node needs.
                                  deployment: g.deployment, sparkplug_group: g.sparkplug_group
                                })}
                              >
                                <IconLock size={13} /> Generate
                              </button>
                            </Tooltip>
                          )}
                          {action === 'bundle' && (
                            <Tooltip text="Generate the bootstrap bundle; the appliance mints its own credential">
                              <button
                                className="btn btn-ghost btn-sm"
                                onClick={() => setBundleForGw({
                                  ...g, gateway_id: g.id, gateway_name: g.name, confirmFirst: true
                                })}
                              >
                                <IconDownload size={13} /> Bundle
                              </button>
                            </Tooltip>
                          )}
                          {!action && <span className="cell-meta">Restore to issue</span>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          </>)}

          {/* Machine identities and the broker, as separate tabs: nothing holds an identity on both
              planes. The ingestion daemon connects to the broker as `aber_ingestion` and reaches the
              database as Service_Ingestor. */}
          {section === 'identities' && (<>
          {/* Offered only when the list could be read: a caller the RPC refused would be refused
              here too, and a button that opens a dialog to fail is worse than none. The row holds
              nothing else, so it goes with the button. */}
          {!principalError && (
            <div className="filter-bar">
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Search by name or principal ID…"
                ariaLabel="Search machine identities by name or principal ID"
              />
              {/* Offered only while an identity is withdrawn; the count is what it would list. */}
              {withdrawnCount > 0 && (
                <Tooltip text="Withdrawn identities are left off the list. The API refuses every token naming one; Reinstate lets it back.">
                  <button
                    type="button"
                    className={`btn btn-sm ${showWithdrawn ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setShowWithdrawn(v => !v)}
                    aria-pressed={showWithdrawn}
                  >
                    <IconArchive size={13} /> Show withdrawn ({withdrawnCount})
                  </button>
                </Tooltip>
              )}
              <div className="filter-bar-actions">
                <ClearFilters count={identityFilterCount} onClear={clearIdentityFilters} />
                <Tooltip text="For a process that uses this stack through the API. It reaches the database, never the broker, and holds no token until issued.">
                  <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
                    <IconPlus size={13} /> New Machine Identity
                  </button>
                </Tooltip>
              </div>
            </div>
          )}

          {principalError && (
            <div className="card-body">
              <Callout tone="danger">{principalError}</Callout>
            </div>
          )}
          {!principalError && (principalsLoading ? <LoadingState label="machine identities" /> :
            visiblePrincipals.length === 0 ? (
              <EmptyState
                icon={<IconBot size={36} />}
                filtered={principals.length > 0}
                message="No machine identities are registered. Every account on this stack belongs to a person."
                filteredMessage="No machine identity matches these filters."
              />
            ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <SortHeader sort={identitySort} column="identity">Identity</SortHeader>
                    {/* Its own column, as the Schemas page treats a UUID: it is the value a JWT's
                        `sub` claim has to equal. */}
                    <SortHeader sort={identitySort} column="principal_id" title="The subject a token for this identity must name.">Principal ID</SortHeader>
                    <SortHeader sort={identitySort} column="holds">Holds</SortHeader>
                    <SortHeader sort={identitySort} column="reaches">Reaches</SortHeader>
                    {/* What is outstanding, not when it was last minted (tokenStatus()): a re-mint
                        adds a live credential rather than replacing one. */}
                    <SortHeader sort={identitySort} column="tokens" title="Long-lived tokens signed for this identity that have not yet expired">
                      Tokens
                    </SortHeader>
                    <th className="row-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {identityRows.map(p => {
                    // The row carries `name` and `purpose` for an identity created from the page;
                    // the registry answers for the three a migration pinned.
                    const meta = describePrincipal(p.principal_id, p)
                    // The denylist is passed so a revoked token stops counting as active.
                    // `Date.now()` is spelled out because the third argument cannot be reached past
                    // a defaulted second.
                    const status = tokenStatus(tokens.get(p.principal_id), Date.now(), revokedJtis)
                    const revocation = revokedPrincipals.get(p.principal_id) || null
                    return (
                      <tr key={p.principal_id}>
                        {/* The purpose is a tooltip: three lines of background on a row whose other
                            columns are the answer. The dotted underline says there is something to
                            hover, and the name takes focus so a keyboard reaches it too. */}
                        <td>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            <Tooltip text={meta.purpose}>
                              <strong className="hint-underline" tabIndex={meta.purpose ? 0 : undefined}>{meta.name}</strong>
                            </Tooltip>
                            {/* Only a row with a name of its own can be renamed: the three pinned
                                identities are named in the registry, and the RPC refuses them. */}
                            {p.name && (
                              <Tooltip text={`Rename ${meta.name} or change its purpose`}>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon"
                                  onClick={() => setDescribing(p)}
                                  aria-label={`Describe ${meta.name}`}
                                >
                                  <IconPencil size={12} />
                                </button>
                              </Tooltip>
                            )}
                          </span>
                        </td>
                        <td>
                          <CopyableId value={p.principal_id} label="principal id" onNotify={showToast} />
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                            {(p.permissions || []).map(perm => (
                              <Badge key={perm} size="sm">{perm}</Badge>
                            ))}
                            {/* Stated, not assumed: `can_sign_in` is returned by the RPC rather
                                than inferred from the predicate it selected on. */}
                            {p.can_sign_in === false && <Badge size="sm" tone="success">CANNOT SIGN IN</Badge>}
                            {/* Beside the grants, because a withdrawal is a fact about the
                                identity and outranks its tokens. */}
                            {revocation && (
                              <Badge
                                size="sm"
                                tone="danger"
                                title={`Withdrawn ${formatDateTime(revocation.revoked_at)}`
                                  + (revocation.reason ? ` — ${revocation.reason}` : '')
                                  + '. Every token naming this identity is refused by the API, including any issued afterwards.'}
                              >
                                WITHDRAWN
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="cell-meta" style={{ maxWidth: '40ch' }}>
                          {permissionReach(p.permissions)}
                        </td>
                        {/* The count is the way in: an identity has N tokens and
                            `revoke_service_token()` takes a jti, so a row-level Revoke would have
                            to pick one. A dash when nothing is recorded to list. */}
                        <td>
                          {status.rows.length > 0 ? (
                            <Tooltip text={`${tokenStatusDetail(status)} Click to list them and revoke one.`}>
                              <button
                                type="button"
                                className="count-link"
                                onClick={() => setTokensFor({ principal: p, name: meta.name, status })}
                              >
                                {status.outstanding} active
                              </button>
                            </Tooltip>
                          ) : (
                            <Tooltip text={tokenStatusDetail(status)}><span>—</span></Tooltip>
                          )}
                        </td>
                        {/* A button where a token is actually read, and the command everywhere
                            else. `isMintableFromPage()` decides: the three environment-key identities
                            take their key from the environment at boot, so a minted token for them
                            would be a second privileged credential nothing reads. They keep the
                            rotate command. */}
                        <td className="row-actions">
                          {isMintableFromPage(meta) ? (
                            <>
                              {/* Minting is not offered for a withdrawn identity:
                                  record_service_token_issued() refuses it. Reinstating is the
                                  action available, so it is the one shown. */}
                              {revocation ? (
                                <Tooltip text="A withdrawn identity cannot be issued a token. Reinstate it first; its previous tokens stay revoked.">
                                  <button
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => setRevokeIdentity({
                                      principal: p, name: meta.name, revocation, activeTokens: status.outstanding,
                                    })}
                                  >
                                    Reinstate
                                  </button>
                                </Tooltip>
                              ) : (
                                <Tooltip text="Sign a token and show it once. It is recorded in the Audit Trail first, and can be revoked later.">
                                  <button
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => setMintFor({ principal: p, name: meta.name })}
                                  >
                                    <IconLock size={13} /> Issue Token
                                  </button>
                                </Tooltip>
                              )}
                              {/* Withdrawing is offered wherever minting is. */}
                              {!revocation && (
                                <Tooltip text="Refuse every token naming this identity, including any issued later, unlike revoking tokens one at a time.">
                                  <button
                                    className="btn btn-sm btn-danger btn-danger-reveal"
                                    onClick={() => setRevokeIdentity({
                                      principal: p, name: meta.name, revocation: null, activeTokens: status.outstanding,
                                    })}
                                  >
                                    Withdraw
                                  </button>
                                </Tooltip>
                              )}
                              {/* Kept beside it: `mint-api-token.mjs` survives as break-glass for a
                                  stack whose only Administrator cannot sign in. */}
                              <CopyableId
                                value={meta.mintCommand.replace('{id}', p.principal_id)}
                                label="mint command"
                                display="Copy Command"
                                variant="button"
                                className="btn-sm"
                                title="The break-glass path: it works when nobody can sign in to this page."
                                onNotify={showToast}
                              />
                            </>
                          ) : (
                            <CopyableId
                              value={meta.mintCommand.replace('{id}', p.principal_id)}
                              label="rotate command"
                              display="Copy Command"
                              variant="button"
                              className="btn-sm"
                              // The tooltip carries the distinction the label cannot: this is `npm
                              // run keys:rotate`, because the identity's key is in the release
                              // Secret and its Deployment reads it at start.
                              title={`The key is ${meta.secretKey || 'a key'} in the release Secret, read by ${meta.readBy || `the ${meta.deployment || 'worker'} Deployment at start`}. Rotating it, not minting a token, changes what the process presents.`}
                              onNotify={showToast}
                            />
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ))}
          </>)}

          {/* The broker's own accounts, live. Every account that is not a gateway's, and any gateway
              -shaped account the repository declares as a fixture: those are created by the boot
              reconcile from the MQTT_*_USER pairs, not issued against a row. Read-only accounts an
              Administrator made here are among them. Then any gateway-shaped account no gateway
              claims, marked No gateway. */}
          {section === 'accounts' && (<>
          {/* Offered only once the broker was read: only an Administrator can read it, and a button
              that opens a dialog to fail is worse than none. */}
          {inventory && (
            <div className="filter-bar">
              <div className="filter-bar-actions">
                <Tooltip text="For a consumer outside Aber that only reads, such as a SCADA system or a dashboard. It holds the subscriber role and publishes nothing.">
                  <button className="btn btn-primary btn-sm" onClick={() => setCreatingSubscriber(true)}>
                    <IconPlus size={13} /> New Read-Only Account
                  </button>
                </Tooltip>
              </div>
            </div>
          )}
          {inventoryLoading ? <LoadingState label="broker accounts" /> : !inventory ? (
            <EmptyState
              icon={<IconRadio size={36} />}
              message="The broker was not read, so its accounts cannot be listed."
            />
          ) : brokerAccounts.length === 0 ? (
            <EmptyState
              icon={<IconRadio size={36} />}
              message="The broker holds no platform account. Every account it has belongs to a gateway."
            />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <SortHeader sort={accountSort} column="username">MQTT username</SortHeader>
                    <SortHeader sort={accountSort} column="roles">Roles</SortHeader>
                    <SortHeader sort={accountSort} column="purpose">Purpose</SortHeader>
                    <SortHeader sort={accountSort} column="broker">Broker</SortHeader>
                    <th className="row-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {accountRows.map(c => (
                    <tr key={c.username}>
                      <td>
                        <CopyableId value={c.username} label="MQTT username" onNotify={showToast} />
                        {c.noGateway && (
                          <Badge
                            size="sm"
                            className="badge-follow"
                            title="No gateway claims this account and nothing declares it. scripts/revoke-orphaned-broker-accounts.mjs lists and disables such accounts; it never deletes one."
                          >
                            No gateway
                          </Badge>
                        )}
                      </td>
                      <td className="mono cell-meta">{(c.roles || []).join(', ') || '—'}</td>
                      <td className="cell-meta" style={{ maxWidth: '46ch' }}>
                        {c.name && <strong>{c.name}. </strong>}
                        {accountPurpose(c)}
                      </td>
                      <td>{brokerBadge(brokerState(c, true), brokerConnections(c, true))}</td>
                      {/* Delete only for a read-only account: a gateway's is revoked, and Aber's own
                          are the chart's. The credential service refuses any other name too. */}
                      <td className="row-actions">
                        {isSubscriberAccount(c.username) && (
                          <Tooltip text="Delete this read-only account. Anything connected as it is disconnected at once.">
                            <button
                              className="btn btn-sm btn-danger btn-danger-reveal"
                              onClick={() => setDeletingSubscriber(c)}
                              aria-label={`Delete ${c.name || c.username}`}
                            >
                              <IconTrash size={13} /> Delete
                            </button>
                          </Tooltip>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          </>)}

          {section === 'roles' && (<>
          {!inventoryLoading && !inventory && (
            <div className="card-body">
              <Callout tone="warning">
                <strong>The broker was not read,</strong> so the rules cannot be shown. Each role
                and its purpose are declared in mosquitto/dynsec-roles.json.
              </Callout>
            </div>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <SortHeader sort={roleSort} column="role">Role</SortHeader>
                  <SortHeader sort={roleSort} column="access">Access</SortHeader>
                  <SortHeader sort={roleSort} column="rules" title="How many rules the broker reports for the role; open the role to read them">Rules</SortHeader>
                  <SortHeader sort={roleSort} column="purpose">Purpose</SortHeader>
                </tr>
              </thead>
              <tbody>
                {roleRows.map(entry => {
                  const live = rolesByName.get(entry.rolename)
                  const allowed = (live?.acls || []).filter(a => a.allow)
                  const writes = live ? allowed.some(a => a.acltype === 'publishClientSend') : entry.writes
                  // A count in the table and the rules in the drawer: the ingestion role alone is
                  // nine lines, and the table is for comparing roles. Only a role the broker
                  // reported opens, since there is nothing else to show. Enter or Space on the row
                  // itself toggles it as a click does; keys on a control inside are ignored.
                  const toggle = () => setOpenRole(r => (r === entry.rolename ? null : entry.rolename))
                  const opens = live ? {
                    className: `row-selectable${openRole === entry.rolename ? ' row-selected' : ''}`,
                    onClick: rowSelectHandler(toggle),
                    onKeyDown: e => {
                      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                      e.preventDefault()
                      toggle()
                    },
                    tabIndex: 0,
                  } : {}
                  return (
                    <tr key={entry.rolename} {...opens}>
                      <td className="mono">{entry.rolename}</td>
                      <td>
                        <Badge size="sm" tone={writes ? 'pending' : 'success'}>
                          {writes ? 'CAN PUBLISH' : 'READ ONLY'}
                        </Badge>
                      </td>
                      <td>{live ? allowed.length : <span className="cell-meta">Not read</span>}</td>
                      <td className="cell-meta" style={{ maxWidth: '46ch' }}>{entry.purpose}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          </>)}
        </div>
      </div>

      {/* One role at a time, beside the table it came from. */}
      {(() => {
        const entry = ROLE_ENTRIES.find(e => e.rolename === openRole) || null
        const live = entry ? rolesByName.get(entry.rolename) : null
        const acls = live?.acls || []
        const allowed = acls.filter(a => a.allow)
        const denied = acls.filter(a => !a.allow)
        const writes = allowed.some(a => a.acltype === 'publishClientSend')
        // A gateway's account is named for its gateway and opens its row on Broker credentials; any
        // other is its username, on Broker accounts. In name order.
        const holderName = (c) => rowsByUsername.get(c.username)?.name ?? c.username
        const holders = entry
          ? (inventory?.clients || []).filter(c => (c.roles || []).includes(entry.rolename))
            .sort((a, b) => holderName(a).localeCompare(holderName(b)))
          : []
        const holderChip = (c) => {
          const gateway = rowsByUsername.get(c.username)
          return gateway
            ? <RecordChip key={c.username} kind="gateways" page="Access Control" to={brokerCredentialUrl(c.username, gateway.is_archived)} name={gateway.name} />
            : <RecordChip key={c.username} icon={<IconRadio size={11} />} page="Access Control" to={tabUrl('access-control', 'accounts')} name={c.username} />
        }
        const restOn = entry?.rolename === GATEWAY_ROLE.role
          ? { to: tabUrl('access-control', 'credentials'), title: "Open Broker credentials, which lists every gateway's account" }
          : { to: tabUrl('access-control', 'accounts'), title: "Open Broker accounts, which lists the broker's own accounts" }
        const rest = holders.length - HELD_BY_SHOWN
        return (
          <ContextPanel
            open={!!entry}
            onClose={() => setOpenRole(null)}
            subject="role"
            onCopy={showToast}
            title={entry?.rolename || ''}
            icon={<IconShieldCheck size={16} />}
            subtitle={entry && (
              <Badge size="sm" tone={writes ? 'pending' : 'success'}>
                {writes ? 'CAN PUBLISH' : 'READ ONLY'}
              </Badge>
            )}
            fields={entry ? [
              { label: 'Purpose', value: entry.purpose, full: true },
              {
                label: 'Held by',
                value: holders.length === 0 ? 'No account' : (
                  <div className="context-device-list">
                    {holders.slice(0, HELD_BY_SHOWN).map(holderChip)}
                    {rest > 0 && <RouteLink className="count-link" to={restOn.to} title={restOn.title}>and {rest} more</RouteLink>}
                  </div>
                ),
                full: holders.length > 0,
                help: 'Broker accounts holding this role at the moment of the read. Each opens on its tab.',
              },
              ...(entry.usernameRule ? [{
                label: 'Own edge node',
                value: entry.usernameRule,
                mono: true,
                full: true,
                help: 'The broker reads %u as each account’s own username, so one role confines every gateway to its own edge node',
              }] : []),
            ] : []}
          >
            {entry && (
              <div>
                <div className="context-panel-section-label">Rules</div>
                {/* The plugin's own rules, verb and topic. Not a paraphrase: someone comparing this
                    against the policy should read the same topics on both sides. */}
                {allowed.length === 0 ? (
                  <div className="cell-meta">The broker reports no rule for this role.</div>
                ) : (
                  <ul className="mono" style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '11px' }}>
                    {allowed.map((a, i) => (
                      <li key={i} style={{ padding: '3px 0', borderBottom: '1px solid var(--border)' }}>
                        <span style={{ color: 'var(--text-muted)', display: 'inline-block', minWidth: '9ch' }}>{ACL_VERB[a.acltype] || a.acltype}</span>
                        {a.topic}
                      </li>
                    ))}
                  </ul>
                )}
                {denied.length > 0 && (
                  <div className="cell-meta" style={{ fontSize: '11px', marginTop: '8px' }}>
                    {denied.length} explicit den{denied.length === 1 ? 'ial' : 'ials'} not listed; the policy denies by default.
                  </div>
                )}
              </div>
            )}
          </ContextPanel>
        )
      })()}

      {/* A box of its own would be a third column; `contents` makes the drawer a flex item of the row. */}
      <div ref={setPersonDrawerHost} style={{ display: 'contents' }} />

      {credentialForGw && (
        <GatewayCredentialModal
          gateway={credentialForGw}
          onClose={afterAction}
          showToast={showToast}
        />
      )}

      {bundleForGw && (
        <GatewayBundleModal
          gateway={bundleForGw}
          confirmFirst={bundleForGw.confirmFirst}
          onClose={afterAction}
          showToast={showToast}
        />
      )}

      {/* Not `afterAction`, which reloads the credential inventory; this reloads the token
          inventory so the mint appears in the badge. `load()` refreshes every read. */}
      {mintFor && (
        <ServiceTokenModal
          principal={mintFor.principal}
          principalName={mintFor.name}
          onClose={() => { setMintFor(null); load() }}
          showToast={showToast}
        />
      )}

      {/* `onChanged` rather than reloading on every close: the dialog is opened to look as often as
          to act. */}
      {tokensFor && (
        <ServiceTokenInventoryModal
          principalName={tokensFor.name}
          status={tokensFor.status}
          onClose={() => setTokensFor(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}

      {/* Create, then straight into the token dialog for the new row: the id comes from the RPC's
          return and the name from the dialog that sent it, rather than waiting for the reload.
          `load()` runs as well so the row is listed behind the dialog. */}
      {creating && (
        <ServicePrincipalCreateModal
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            load()
            setMintFor({
              principal: { principal_id: created.principal_id, permissions: created.permissions, can_sign_in: false },
              name: created.name,
            })
          }}
          showToast={showToast}
        />
      )}

      {describing && (
        <ServicePrincipalDescribeModal
          principal={describing}
          onClose={() => setDescribing(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}

      {/* `load()` on creation, so the new row is listed behind the dialog showing its password. */}
      {creatingSubscriber && (
        <BrokerSubscriberModal
          topics={subscriberTopics}
          onClose={() => setCreatingSubscriber(false)}
          onCreated={() => load()}
          showToast={showToast}
        />
      )}

      {deletingSubscriber && (
        <ConfirmModal
          title="Delete Account"
          subject={deletingSubscriber.textname || deletingSubscriber.username}
          icon={<IconTrash size={18} />}
          message={(
            <>
              The broker deletes <span className="mono">{deletingSubscriber.username}</span> at once.
              Anything connected as it is disconnected, and its password is refused from then on.
              {(deletingSubscriber.connections ?? 0) > 0 && (
                <> It is connected now, so whatever reads through it stops receiving.</>
              )}{' '}
              To give the consumer access again, create a new account. The Audit Trail records the
              deletion.
            </>
          )}
          confirmLabel="Delete Account"
          pendingLabel="Deleting…"
          onConfirm={deleteSubscriber}
          onCancel={() => setDeletingSubscriber(null)}
        />
      )}

      {revokeIdentity && (
        <ServicePrincipalRevocationModal
          principal={revokeIdentity.principal}
          principalName={revokeIdentity.name}
          revocation={revokeIdentity.revocation}
          activeTokens={revokeIdentity.activeTokens}
          onClose={() => setRevokeIdentity(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}
    </div>
  )
}
