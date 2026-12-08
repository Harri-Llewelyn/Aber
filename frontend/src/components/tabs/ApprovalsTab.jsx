import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { machineIdentityUrl, personUrl, proposalSubjectUrl, proposalUrl, trailUrl } from '../../routes'
import { api } from '../../api'
import { POLL_INTERVAL_MS, ENTITY_KIND_BY_TABLE } from '../../constants'
import { usePolling } from '../../hooks/usePolling'
import { useDisplayNames } from '../../hooks/useDisplayNames'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { IconPencil, IconCheck, IconX, IconArchive, IconHistory, IconInbox, IconMaximize2 } from '../common/Icons'
import { CardHeading } from '../common/CardHeading'
import { TabStrip } from '../common/TabStrip'
import { useUrlList, useUrlState, useUrlTab } from '../../hooks/useUrlState'
import { FilterDropdown } from '../common/FilterChecklist'
import { APPROVALS_TABS } from '../../navigation'
import { useAccessControl } from '../../hooks/useMayOpenPage'
import { useSortableRows } from '../../hooks/useTableSort'
import { severityRank } from '../../utils/tableSort'
import { Badge } from '../common/Badge'
import { OverflowText } from '../common/OverflowText'
import { SearchInput } from '../common/SearchInput'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { PersonName, PersonPicture } from '../common/PersonName'
import { RecordChip } from '../common/RecordChip'
import { ClearFilters } from '../common/ClearFilters'
import { LoadingState } from '../common/LoadingState'
import { EmptyState } from '../common/EmptyState'
import { Modal } from '../common/Modal'
import { ExpandButton } from '../common/ExpandButton'
import { ActionButton } from '../common/ActionButton'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { useFormCheck } from '../../hooks/useFormCheck'
import { RequiredMark } from '../common/RequiredMark'
import { formatDateTime, formatRelative, titleCase } from '../../utils/format'
import { canDecide } from '../../utils/proposalAuthority'
import { cellIconEntry } from '../../utils/cellIcon'
import { areaIconEntry } from '../../utils/areaIcon'

/**
 * The Approvals page: one inbox for every change somebody proposed but may not apply.
 *
 * It is not an authority: every control mirrors what the database would allow, the RPC re-checks
 * the caller's role, and RLS refuses an INSERT this page would send. Being wrong shows up as a
 * readable refusal.
 */

/**
 * The kinds of change the queue admits, mirroring the CHECK constraint and `proposable_columns()`.
 * `entity_type` holds the table name, the vocabulary `audit_trail` speaks; the label is
 * presentation only. There is no schema kind: creating a draft needs `schema:manage`, so whoever
 * could propose a publication could also perform it. A decided row left in a withdrawn kind still
 * renders through the `entity_type` fallback. The form for each kind is the entity's own Edit
 * Details dialog.
 */
export const KINDS = [
  { id: 'devices', label: 'Device details' },
  { id: 'device_nameplate', label: 'Device nameplate' },
  { id: 'areas', label: 'Area details' },
  { id: 'cells', label: 'Cell details' },
  { id: 'gateways', label: 'Gateway details' },
]

const KIND_BY_ID = new Map(KINDS.map(l => [l.id, l]))

/** The Kind filter's values. A link from before reads `kind=all` as no kind chosen. */
const KIND_OPTIONS = KINDS.map(l => ({ value: l.id, label: l.label }))
const NO_KINDS = Object.freeze([])
const KIND_ALIASES = Object.freeze({ all: NO_KINDS })

/**
 * A readable label for a proposable key. Presentation only, and it falls back rather than filters:
 * a key the database accepts and this map does not know renders as its raw column name.
 */
const KEY_LABELS = {
  name: 'Name',
  description: 'Description',
  connection_method: 'Connection method',
  cell_id: 'Cell',
  area_id: 'Area',
  plan_x: 'Place on the plan (x)',
  plan_y: 'Place on the plan (y)',
  location_scope: 'Location scope',
  model_3d_path: '3D model path',
  access_url: 'Access URL',
  icon: 'Icon',
  manufacturer_name: 'Manufacturer',
  manufacturer_product_designation: 'Product designation',
  manufacturer_product_type: 'Product type',
  serial_number: 'Serial number',
  year_of_construction: 'Year of construction',
  date_of_manufacture: 'Date of manufacture',
  hardware_version: 'Hardware version',
  firmware_version: 'Firmware version',
  software_version: 'Software version',
  country_of_origin: 'Country of origin',
  uri_of_the_product: 'Product URI',
  order_code_of_manufacturer: 'Order code',
  address_street: 'Manufacturer’s street',
  address_zipcode: 'Manufacturer’s postal code',
  address_city_town: 'Manufacturer’s town or city',
  address_state_county: 'Manufacturer’s state or county',
  address_national_code: 'Manufacturer’s country code',
  publish: 'Publish this draft'
}

export function keyLabel(key) {
  return KEY_LABELS[key] || key
}

/** `null` renders as an explicit word rather than as a blank a reader would take for "unchanged". */
function displayValue(v) {
  if (v === null || v === undefined || v === '') return '—'
  if (v === true) return 'yes'
  if (v === false) return 'no'
  return String(v)
}

/**
 * Every id a proposal can name, against the name a person would recognise. `cell_id` and
 * `area_id` are proposable columns, so the before/after table renders uuids unless something
 * resolves them, and "move this device to 6f2a…" does not say what the change would do.
 *
 * Built from both lists because neither is complete on its own: `/api/v1/areas` embeds an area's
 * cells, and a cell filed under no area appears only in `/api/v1/cells`.
 */
export function locationNameMap(cells, areas) {
  const names = new Map()
  const addCell = c => { if (c?.cell_id) names.set(c.cell_id, c.cell_name || c.name) }
  for (const c of cells || []) addCell(c)
  for (const a of areas || []) {
    if (a?.area_id) names.set(a.area_id, a.area_name || a.name)
    for (const c of a.cells || []) addCell(c)
  }
  return names
}

/**
 * The icon set a proposal's `icon` key is read against, by its kind: cells and areas share four
 * keys, and each CHECK admits its own eight. Undefined for any other key or kind.
 */
const ICON_ENTRY_BY_KIND = { cells: cellIconEntry, areas: areaIconEntry }

function iconLookup(proposal, key) {
  return key === 'icon' ? ICON_ENTRY_BY_KIND[proposal?.entity_type] : undefined
}

/**
 * The words the Location pickers use for a `location_scope`, so a proposal says Follow Gateway where
 * the database says `gateway`: the value is a scope, not the gateway that carries the data.
 */
const SCOPE_LABELS = new Map([
  ['gateway', 'Follow Gateway'], ['cell', 'In a cell'], ['area_wide', 'Area-Wide'], ['site_wide', 'Site-Wide']
])

/**
 * One before/after value. A resolved id shows its name and keeps the uuid in the tooltip; an icon
 * key `iconOf` knows shows its picture and label and keeps the key in the tooltip; a scope shows the
 * picker's words and keeps the value in the tooltip. Anything unresolved falls back to the raw value
 * rather than being hidden, which is the same rule the kind and key labels follow -- an archived or
 * deleted cell is a real state, and a reviewer seeing a raw uuid is better served than one seeing a
 * blank.
 */
function ValueCell({ value, names, iconOf, labelOf }) {
  const picture = iconOf?.(value)
  if (picture) {
    const { Icon, label } = picture
    return <Tooltip text={value}><span className="icon-value"><Icon size={14} aria-hidden="true" />{label}</span></Tooltip>
  }
  const labelled = typeof value === 'string' ? labelOf?.get(value) : undefined
  if (labelled) return <Tooltip text={value}><span>{labelled}</span></Tooltip>
  const named = typeof value === 'string' ? names?.get(value) : undefined
  if (named) return <Tooltip text={value}><span>{named}</span></Tooltip>
  return <>{displayValue(value)}</>
}

/**
 * What a proposal would change, as before / after pairs. A schema row's patch names an act
 * (`{publish: true}`), not a column, so it gets no diff.
 */
export function diffRows(proposal) {
  const patch = proposal?.patch || {}
  if (proposal?.entity_type === 'schemas') return []
  const current = proposal?.current || {}
  return Object.keys(patch).map(key => ({
    key,
    from: current[key],
    to: patch[key],
    // A key whose proposed value already matches is worth marking rather than hiding: it tells the
    // approver this part of the proposal is a no-op, which is a reason to ask about it.
    unchanged: JSON.stringify(current[key] ?? null) === JSON.stringify(patch[key] ?? null)
  }))
}

const STATUS_TONE = {
  open: 'pending',
  applied: 'success',
  rejected: 'danger',
  withdrawn: 'neutral',
  expired: 'warning'
}

/** A proposal's status through the shared Badge. An unknown status renders neutral. */
function ProposalStatus({ status }) {
  return <Badge tone={STATUS_TONE[status] || 'neutral'} size="sm" dot>{status}</Badge>
}

/**
 * Who filed or decided a proposal. `email` is stamped from the signed access token (`*_by_email`),
 * so it is evidence rather than a typed name, and it stays beside the person's display name (`name`,
 * read live through display_names_for()), since anyone can type any name. A machine identity has no
 * email; `machineName` is the name an Administrator gave it, from `list_proposer_names()`. The
 * uuid is the fallback for a principal with neither.
 *
 * `linked`, for a viewer who may open Access Control, draws a person, a machine identity and "you"
 * as a chip to their drawer there. The uuid stays text: nothing says which list holds it.
 *
 * A person has their picture beside their name (PersonPicture), in a chip in place of the kind's
 * icon. A machine identity has none.
 */
export function ActorLabel({ id, email, name, machineName, currentUserId, linked = false }) {
  if (!id) return <span className="context-field-empty">—</span>
  if (id === currentUserId) {
    return linked
      ? <RecordChip kind="user_roles" to={personUrl(id)} name="you" icon={<PersonPicture id={id} />}
                    title="Open your own row on Access Control › People" />
      : <span className="person-name"><PersonPicture id={id} /><strong>you</strong></span>
  }
  // A machine identity cannot hold a display name, so a name alone is a person's.
  if (email || (name && !machineName)) {
    if (!linked) return <Tooltip text={id}><span><PersonName name={name} email={email} id={id} picture /></span></Tooltip>
    return (
      <>
        <RecordChip kind="user_roles" to={personUrl(id)} name={name || email} icon={<PersonPicture id={id} name={name} />}
                    title={`Open ${name || email} on Access Control › People`} />
        {name && email && <div className="person-name-email">{email}</div>}
      </>
    )
  }
  if (machineName) {
    if (linked) {
      return (
        <RecordChip kind="service_principals" to={machineIdentityUrl(id)} name={machineName}
                    flag={{ text: 'machine', tone: 'muted' }}
                    title={`Open ${machineName} on Access Control › Machine identities`} />
      )
    }
    return (
      <Tooltip text={`A machine identity, ${id}`}>
        <span>{machineName} <span className="badge badge-neutral">machine</span></span>
      </Tooltip>
    )
  }
  return <Tooltip text={id}><span className="mono">{String(id).slice(0, 8)}</span></Tooltip>
}

/**
 * The drawer's diff heading, by status: what an open proposal would change, what an applied one
 * changed, and, for one that changed nothing, what was asked for.
 */
function diffHeading(status) {
  if (status === 'open') return 'What would change'
  if (status === 'applied') return 'What changed'
  return 'What was proposed'
}

/**
 * The diff, drawn in the drawer. Open: Now against Proposed, flagging a part that is already true.
 * Applied: Before against After, where Before is `replaced`, the values the approval's audit record
 * says it replaced, since the live row now holds After; `undefined` while that is read, null when
 * the viewer cannot read it. Otherwise: Proposed alone, because nothing was changed and Now may
 * have moved since.
 */
function DiffTable({ proposal, names, replaced }) {
  const rows = diffRows(proposal)
  if (proposal.entity_type === 'schemas') {
    return (
      <p className="form-hint">
        A request to publish a schema draft. That kind of proposal is withdrawn: it can no longer be
        approved here, and the draft is published on the Schemas page.
      </p>
    )
  }
  if (rows.length === 0) return <p className="form-hint">This proposal changes nothing.</p>

  const open = proposal.status === 'open'
  const applied = proposal.status === 'applied'
  if (applied && replaced === undefined) return <p className="form-hint">Reading the audit record…</p>
  const before = open ? 'Now' : applied && replaced ? 'Before' : null
  const after = applied ? 'After' : 'Proposed'
  return (
    <>
      {applied && !replaced && (
        <p className="form-hint">You cannot read the audit record this change wrote, so its old values are not shown.</p>
      )}
      <table className={`modal-table proposal-diff-table${before ? '' : ' proposal-diff-onesided'}`}>
        <thead>
          <tr><th>Field</th>{before && <th>{before}</th>}<th>{after}</th></tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.key}>
              <td>{keyLabel(r.key)}</td>
              {before && (
                <td className="cell-meta">
                  <ValueCell value={open ? r.from : replaced[r.key]} names={names} iconOf={iconLookup(proposal, r.key)} labelOf={r.key === 'location_scope' ? SCOPE_LABELS : undefined} />
                </td>
              )}
              <td>
                <strong><ValueCell value={r.to} names={names} iconOf={iconLookup(proposal, r.key)} labelOf={r.key === 'location_scope' ? SCOPE_LABELS : undefined} /></strong>
                {open && r.unchanged && <Badge size="sm" className="badge-follow">unchanged</Badge>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

/**
 * The diff's section in the drawer: its heading, then the table. While there is a table, Expand table
 * ends the heading's row and opens the same DiffTable in a `window` dialog, titled by the heading with
 * the proposal's subject after it.
 */
function ProposalDiff({ proposal, names, replaced }) {
  const [expanded, setExpanded] = useState(false)
  const heading = diffHeading(proposal.status)
  const drawsTable = diffRows(proposal).length > 0 && !(proposal.status === 'applied' && replaced === undefined)
  const table = <DiffTable proposal={proposal} names={names} replaced={replaced} />
  return (
    <div>
      <div className="expand-heading-row">
        <div className="context-panel-section-label">{heading}</div>
        {drawsTable && <ExpandButton tip="Expand table" name={heading} corner={false} onClick={() => setExpanded(true)} />}
      </div>
      {table}
      {expanded && (
        <Modal
          title={titleCase(heading)}
          subject={proposal.target_label}
          icon={<IconMaximize2 size={18} />}
          size="window"
          onClose={() => setExpanded(false)}
          dismiss="Close"
          closeOnOverlay
        >
          {table}
        </Modal>
      )}
    </div>
  )
}

/** Reject's reason, which the database requires; a refusal is shown here as it was worded. */
function RejectDialog({ onCancel, onConfirm, busy }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const check = useFormCheck({ reason: { id: 'reject-reason', missing: reason.trim() === '' && 'Say why it is rejected' } })
  const reject = async () => {
    setError(null)
    try {
      await onConfirm(reason.trim())
    } catch (err) {
      setError(err?.message || 'That was refused.')
    }
  }
  return (
    <Modal
      title="Reject This Proposal"
      icon={<IconX size={18} />}
      busy={busy}
      onClose={onCancel}
      lead="Rejects the proposed change, with the reason its proposer reads."
      problem={check.problem}
      error={error}
      dismiss="Cancel"
      footer={
        <ActionButton
          type="button"
          className="btn btn-danger"
          pending={busy}
          pendingLabel="Rejecting…"
          onClick={() => check.press(reject)}
        >
          Reject
        </ActionButton>
      }
    >
      {/* A CHECK constraint requires the reason: a rejected proposal frees its slot at once, so
          the reason is what makes a second attempt different from the first. */}
      <label className="form-label" htmlFor="reject-reason">Reason <RequiredMark /></label>
      <textarea
        id="reject-reason"
        className="form-control"
        rows={3}
        value={reason}
        onChange={e => setReason(e.target.value)}
        placeholder="That machine is being retired next month."
        aria-required="true"
        {...fieldErrorProps(check.errors.reason, 'reject-reason-error', 'reject-reason-hint')}
      />
      <div id="reject-reason-hint" className="form-hint">
        The proposer sees this, and it is the only thing they get other than “no”.
      </div>
      <FieldError id="reject-reason-error" error={check.errors.reason} />
    </Modal>
  )
}

/* There is no composer on this page. The form that writes a proposal is the entity's own Edit
   Details dialog, whose footer files a proposal for somebody who may not save it
   (utils/proposeFromForm.js). This page is a queue: what is waiting, what was decided, and the
   drawer that decides one. Editing your own open proposal hands over to the entity's page. */

/** The Field(s) changed column: the fields a proposal would change, by label. */
function changedFields(p) {
  if (p.entity_type === 'schemas') return 'Publish this draft'
  const diff = diffRows(p)
  return diff.length === 0 ? 'Nothing' : diff.map(d => keyLabel(d.key)).join(', ')
}

/** The columns both queues sort by. Status ranks by its colour, so a rejection comes first. */
const PROPOSAL_SORT = {
  subject: { type: 'text', value: p => p.target_label },
  change: { type: 'text', value: p => KIND_BY_ID.get(p.entity_type)?.label || p.entity_type },
  fields: { type: 'text', value: changedFields },
  status: { type: 'rank', value: p => severityRank(STATUS_TONE[p.status] || 'neutral') },
  when: { type: 'time', value: p => p.decided_at || p.proposed_at }
}

/**
 * One list of proposals, as a table. The row carries what you triage on; the drawer carries the
 * diff and every action. `loading` shows the first load in place of the rows.
 */
function ProposalTable({ rows, selectedId, onSelect, loading, filtered, emptyMessage, filteredMessage }) {
  const [sorted, sort] = useSortableRows(rows, PROPOSAL_SORT)
  if (loading) return <LoadingState label="proposals" />
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<IconInbox size={36} />}
        filtered={filtered}
        message={emptyMessage}
        filteredMessage={filteredMessage}
      />
    )
  }
  return (
    <div className="table-wrap">
      {/* Fits its card: Change goes first, then the fields, and the drawer has both (App.css). */}
      <table className="table-fit">
        <thead>
          {/* The drawer names the proposer. Status and time are two columns because they are two
              facts. */}
          <tr>
            <SortHeader sort={sort} column="subject" className="fit-name" title="The device, area, cell or gateway this proposal is about">Subject</SortHeader>
            <SortHeader sort={sort} column="change" className="fit-880">Change</SortHeader>
            <SortHeader sort={sort} column="fields" className="fit-700">Field(s) changed</SortHeader>
            <SortHeader sort={sort} column="status">Status</SortHeader>
            <SortHeader sort={sort} column="when" title="When it was decided, or when it was filed while it is still open">When</SortHeader>
          </tr>
        </thead>
        <tbody>
          {sorted.map(p => {
            const kind = KIND_BY_ID.get(p.entity_type)
            const summary = changedFields(p)
            return (
              <tr
                key={p.id}
                data-testid="proposal-row"
                className={`row-selectable${selectedId === p.id ? ' row-selected' : ''}`}
                onClick={rowSelectHandler(() => onSelect(p.id))}
                /* In the Tab order: Enter or Space on the row toggles the drawer, as a click does. */
                tabIndex={0}
                onKeyDown={e => {
                  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                  e.preventDefault()
                  onSelect(p.id)
                }}
              >
                <td className="fit-name">
                  <div className="fit-name-line">
                    <OverflowText><strong>{p.target_label}</strong></OverflowText>
                    {p.target_missing && (
                      <Badge tone="warning" size="sm" className="badge-follow"
                             title="The target of this proposal no longer exists, so approving it will fail rather than recreate anything.">
                        MISSING
                      </Badge>
                    )}
                  </div>
                </td>
                <td className="fit-880"><div className="badge-line"><Badge size="sm">{kind?.label || p.entity_type}</Badge></div></td>
                <td className="cell-meta fit-700"><div className="cut-line"><OverflowText>{summary}</OverflowText></div></td>
                <td><div className="badge-line"><ProposalStatus status={p.status} /></div></td>
                <Tooltip text={formatDateTime(p.decided_at || p.proposed_at)}>
                  <td className="cell-meta"><div className="cut-line"><OverflowText>{formatRelative(p.decided_at || p.proposed_at)}</OverflowText></div></td>
                </Tooltip>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/**
 * The filter both queues share. `kinds` is the kinds chosen, any of which a proposal may be; none,
 * or `'all'`, is every kind, and one kind may be passed alone. `entity_id` is searchable because a
 * route from elsewhere arrives pointed at one subject by uuid.
 */
export function filterProposals(rows, kinds, query, names = new Map()) {
  const needle = String(query || '').trim().toLowerCase()
  const chosen = Array.isArray(kinds) ? kinds : (kinds && kinds !== 'all' ? [kinds] : [])
  return rows.filter(p => {
    if (chosen.length > 0 && !chosen.includes(p.entity_type)) return false
    if (!needle) return true
    // The fields somebody remembers about a request: subject, reason, rationale, the proposer's
    // name, email or machine name, and the id.
    return [p.target_label, p.decision_reason, p.rationale, names.get(p.proposed_by),
      p.proposed_by_email, p.proposed_by_machine_name, p.entity_id]
      .some(v => String(v || '').toLowerCase().includes(needle))
  })
}

/**
 * The kind-and-text filter bar, identical over both queues because the queues are one shape.
 * `counts` is each kind's count among the proposals the search lets through.
 */
function ProposalFilters({ kind, onKind, counts, query, onQuery, placeholder, label }) {
  const activeFilterCount = (kind.length ? 1 : 0) + (query ? 1 : 0)
  return (
    <div className="filter-bar">
      <SearchInput
        width="lg"
        value={query}
        onChange={onQuery}
        placeholder={placeholder}
        ariaLabel={`Filter ${label} by what they are about`}
      />
      <FilterDropdown
        label="Kind"
        noun="kind"
        plural="kinds"
        options={KIND_OPTIONS}
        value={kind}
        onChange={onKind}
        counts={counts}
        width="md"
      />
      <div className="filter-bar-actions">
        <ClearFilters count={activeFilterCount} onClear={() => { onKind(NO_KINDS); onQuery('') }} />
      </div>
    </div>
  )
}

/** The two queues, in tab order (navigation.jsx). The description is the tab's tooltip; the help page has the rest. */
export const QUEUES = APPROVALS_TABS

export function ApprovalsTab({
  showToast, userRole, currentUserId, onViewTrail,
  // Hand back to the entity's page, where the form that edits a proposal lives.
  onOpenSubject
}) {
  const [proposals, setProposals] = useState([])
  // Ids the before/after table resolves to names. Empty is a working state: every value falls back
  // to its uuid, which is what the page did before.
  const [locationNames, setLocationNames] = useState(() => new Map())

  const [loading, setLoading] = useState(true)

  const [rejecting, setRejecting] = useState(null)
  const [busyId, setBusyId]       = useState(null)
  // In the address as `?proposal=`.
  const [selectedId, setSelectedId] = useUrlState('proposal', '', { allowed: loading ? null : proposals.map(p => p.id) })
  // The tab, in the path: `/approvals` (Awaiting a decision) or `/approvals/decided`.
  const [queue, setQueue, queueHref] = useUrlTab('approvals', QUEUES.map(q => q.id), 'open')
  // The queue on show filters by kinds and one search, in the address. A queue change drops them,
  // so each queue opens unfiltered. A device drawer's hand-over arrives as `?search=<id>`.
  const [kindFilter, setKindFilter] = useUrlList('kind', NO_KINDS, { allowed: KINDS.map(k => k.id), aliases: KIND_ALIASES })
  const [queryFilter, setQueryFilter] = useUrlState('search')
  const [decidedKind, setDecidedKind] = [kindFilter, setKindFilter]
  const [decidedQuery, setDecidedQuery] = [queryFilter, setQueryFilter]
  const [openKind, setOpenKind] = [kindFilter, setKindFilter]
  const [openQuery, setOpenQuery] = [queryFilter, setQueryFilter]

  const loadAll = useCallback(async (signal) => {
    try {
      const [rows, cellRows, areaRows] = await Promise.all([
        api.get('/api/v1/proposals', { signal }),
        // Names only, and tolerated failures: a reviewer who cannot read the cell list still gets
        // the queue, with ids where names would have been.
        api.get('/api/v1/cells', { signal }).catch(() => []),
        api.get('/api/v1/areas', { signal }).catch(() => [])
      ])
      setProposals(rows)
      // Archived cells included: a proposal filed before one was archived still names it, and the
      // reviewer deciding it needs to see which cell that was.
      setLocationNames(locationNameMap(cellRows, areaRows))
      setLoading(false)
    } catch (e) {
      if (e.name !== 'AbortError') setLoading(false)
      throw e
    }
  }, [])

  usePolling(loadAll, POLL_INTERVAL_MS)

  // The proposers' and deciders' display names, read live beside the email stamped at the time. Only
  // the people this viewer can already see here are answered; anyone else is drawn by email alone.
  const personNames = useDisplayNames(useMemo(() => proposals.flatMap(p => [p.proposed_by, p.decided_by]), [proposals]))

  // A decision made before 0222 kept no address, so the decider's current one stands in, for a role
  // that may read the accounts (list_user_accounts(): Administrator, Auditor). Read once, when one
  // is on the page; anyone else sees the id, as before.
  const mayReadAccounts = userRole === 'Administrator' || userRole === 'Auditor'
  // Whether the drawer's proposer and decider open on Access Control: whether the rail lets this
  // role open it.
  const canOpenAccessControl = useAccessControl(userRole).open
  const needsCurrentAddress = useMemo(() => proposals.some(p => p.decided_by && !p.decided_by_email), [proposals])
  const [currentAddresses, setCurrentAddresses] = useState(() => new Map())
  useEffect(() => {
    if (!mayReadAccounts || !needsCurrentAddress) return undefined
    let alive = true
    // A thunk, so a stub without the method reads as no addresses rather than throwing.
    Promise.resolve().then(() => api.listUserAccounts())
      .then(rows => {
        if (alive) setCurrentAddresses(new Map((rows || []).filter(r => r?.email).map(r => [r.user_id, r.email])))
      })
      .catch(() => {})
    return () => { alive = false }
  }, [mayReadAccounts, needsCurrentAddress])

  const refresh = useCallback(async () => {
    try { await loadAll() } catch { /* the poller reports a failing backend */ }
  }, [loadAll])

  // Oldest first in the queue, which is worked from the front; newest decision first in the
  // record, which is read from the most recent.
  const open = useMemo(
    () => proposals.filter(p => p.status === 'open')
      .sort((a, b) => new Date(a.proposed_at) - new Date(b.proposed_at)),
    [proposals]
  )

  const decided = useMemo(
    () => proposals.filter(p => p.status !== 'open')
      .sort((a, b) => new Date(b.decided_at || b.proposed_at) - new Date(a.decided_at || a.proposed_at)),
    [proposals]
  )

  const decidedFiltered = useMemo(
    () => filterProposals(decided, decidedKind, decidedQuery, personNames), [decided, decidedKind, decidedQuery, personNames])

  // The working queue filters too: the device drawer routes here with the device's id as the query.
  const openFiltered = useMemo(
    () => filterProposals(open, openKind, openQuery, personNames), [open, openKind, openQuery, personNames])

  /** Each kind's count in a queue, among the proposals its search lets through. */
  const kindCounts = (rows, query) => {
    const counts = new Map()
    for (const p of filterProposals(rows, NO_KINDS, query, personNames)) {
      counts.set(p.entity_type, (counts.get(p.entity_type) || 0) + 1)
    }
    return counts
  }

  /* What waits on this viewer, by the rule the sidebar's count uses: lanes they may decide, and not
     their own requests. */
  const waiting = useMemo(
    () => open.filter(p => p.proposed_by !== currentUserId && canDecide(p.entity_type, userRole)).length,
    [open, currentUserId, userRole]
  )

  // A row on the other tab is not on screen, so changing tab closes the drawer.
  const chooseQueue = (id) => { setQueue(id); setSelectedId(null) }
  // A row opens its proposal in the drawer, and the open row closes it.
  const toggleSelected = (id) => setSelectedId(cur => (cur === id ? null : id))

  // Resolved fresh every render, so a proposal that is decided out from under the drawer -- by the
  // poller, or by somebody else -- closes it rather than leaving a stale row on screen.
  const selected = proposals.find(p => p.id === selectedId) || null

  /* The values an applied proposal replaced, by audit row id: absent while being read, null where
     the viewer cannot read the row. Read once per row, because the trail is append-only. */
  const [replacedByTrail, setReplacedByTrail] = useState(() => new Map())
  const requestedTrails = useRef(new Set())
  const trailId = selected?.status === 'applied' && selected.entity_type !== 'schemas'
    ? selected.applied_trail_id ?? null
    : null
  React.useEffect(() => {
    if (trailId === null || requestedTrails.current.has(trailId)) return
    requestedTrails.current.add(trailId)
    api.getAuditTrailRow(trailId)
      .then(row => row?.replaced ?? null, () => null)
      .then(replaced => setReplacedByTrail(m => new Map(m).set(trailId, replaced)))
  }, [trailId])
  const replaced = trailId === null ? null : replacedByTrail.get(trailId)

  /**
   * Approve or reject. A refusal is the database's sentence: an approval can fail because the patch
   * violates a CHECK, and that sentence is the one the approver needs. Reject's dialog shows it; an
   * approval is a drawer button, so its refusal is a toast, which is in view there.
   */
  const decide = async (proposal, action, reason) => {
    setBusyId(proposal.id)
    try {
      await api.post(`/api/v1/proposals/${proposal.id}/${action}`, reason ? { reason } : {})
      // Named, and linked to the proposal where it now sits, since the notification list shows this
      // away from the queue.
      const about = `the change to '${proposal.target_label}'`
      showToast?.(action === 'approve' ? `Approved ${about}, and applied it.` : `Rejected ${about}.`, 'success',
        { to: proposalUrl(proposal.id, true) })
      setRejecting(null)
      await refresh()
    } catch (e) {
      if (action === 'reject') throw e
      showToast?.(e?.message || 'That was refused.', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const withdraw = async (proposal) => {
    setBusyId(proposal.id)
    try {
      await api.post(`/api/v1/proposals/${proposal.id}/withdraw`, {})
      showToast?.(`Withdrew your proposal for '${proposal.target_label}'.`, 'success', { to: proposalUrl(proposal.id, true) })
      await refresh()
    } catch (e) {
      showToast?.(e?.message || 'That was refused.', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const mine = selected && selected.proposed_by === currentUserId
  const decidable = selected && selected.status === 'open' && canDecide(selected.entity_type, userRole)

  const panelActions = !selected ? [] : [
    ...(decidable ? [
      {
        label: 'Approve', primary: true, icon: <IconCheck size={13} />,
        pending: busyId === selected.id,
        pendingLabel: 'Approving…',
        title: 'Apply this change now, as you',
        onClick: () => decide(selected, 'approve')
      },
      {
        label: 'Reject', danger: true, icon: <IconX size={13} />,
        title: 'Refuse it, with a reason the proposer will see',
        onClick: () => setRejecting(selected)
      }
    ] : []),
    // Only when there is a row to open: `applied_trail_id` is set by an approval and by nothing
    // else.
    ...(selected.applied_trail_id && onViewTrail ? [{
      label: 'View in Audit Trail', primary: true, icon: <IconHistory size={13} />,
      title: 'Open the audit row this approval wrote, naming both the proposer and the approver, among the subject\'s other changes',
      // Filtered to the subject's own kind: `audit_trail_page()` compares `entity_type` exactly,
      // and the approval row is filed under that kind's table. A deleted subject's rows are hidden
      // by default, so the trail is asked to show them. `event` opens the approval's row.
      to: trailUrl(selected.entity_id, ENTITY_KIND_BY_TABLE[selected.entity_type] || '', Boolean(selected.target_missing),
        selected.applied_trail_id),
      onClick: () => onViewTrail({
        id: selected.entity_id,
        type: ENTITY_KIND_BY_TABLE[selected.entity_type] || '',
        purged: Boolean(selected.target_missing),
        event: selected.applied_trail_id
      })
    }] : []),
    ...(mine && selected.status === 'open' ? [
      /* Edit is a hand-over, not a dialog: the entity's page opens with Propose a Change seeded
         from this proposal. One open proposal per entity per person, so a second field extends
         the request. */
      ...(onOpenSubject ? [{
        label: 'Add to this proposal', primary: true, icon: <IconPencil size={13} />,
        title: 'Open this entity, where the same dialog that edits it will extend your request',
        to: proposalSubjectUrl(selected),
        onClick: () => onOpenSubject(selected)
      }] : []),
      {
        label: 'Withdraw', icon: <IconArchive size={13} />,
        pending: busyId === selected.id,
        pendingLabel: 'Withdrawing…',
        title: 'Take your own proposal back',
        onClick: () => withdraw(selected)
      }
    ] : [])
  ]

  return (
    /* One card, the two queues as its tabs; the table scrolls inside it. */
    <div className="page-layout page-fill">
      <div className="page-main">
        {/* No Propose a Change control: the act starts on the entity's own page. */}
        <div className="card card-fill">
          <CardHeading
            icon={<IconInbox size={15} />}
            title="Approvals"
            description="Changes people have proposed but may not make themselves; nothing is written until someone who may make the change approves it."
          />
          <TabStrip
            ariaLabel="Approvals"
            value={queue}
            onChange={chooseQueue}
            hrefFor={queueHref}
            tabs={QUEUES.map(q => (q.id === 'open' ? { ...q, attention: waiting } : q))}
          />

          {queue === 'open' ? (
            <>
              <ProposalFilters
                kind={openKind} onKind={setOpenKind} counts={kindCounts(open, openQuery)}
                query={openQuery} onQuery={setOpenQuery}
                label="open proposals"
                placeholder="Search subject, proposer or rationale…"
              />
              <ProposalTable
                rows={openFiltered}
                selectedId={selectedId}
                onSelect={toggleSelected}
                loading={loading}
                filtered={openKind.length > 0 || Boolean(openQuery)}
                emptyMessage="Nothing is waiting. A proposal appears here when somebody asks for a change they cannot make themselves."
                filteredMessage="Nothing open matches these filters."
              />
            </>
          ) : (
            <>
              <ProposalFilters
                kind={decidedKind} onKind={setDecidedKind} counts={kindCounts(decided, decidedQuery)}
                query={decidedQuery} onQuery={setDecidedQuery}
                label="decided proposals"
                placeholder="Search subject, proposer or reason…"
              />
              <ProposalTable
                rows={decidedFiltered}
                selectedId={selectedId}
                onSelect={toggleSelected}
                loading={loading}
                filtered={decidedKind.length > 0 || Boolean(decidedQuery)}
                emptyMessage="Nothing has been decided yet."
                filteredMessage="No decided proposal matches these filters."
              />
            </>
          )}
        </div>
      </div>

      <ContextPanel
        open={!!selected}
        onClose={() => setSelectedId(null)}
        type="PROPOSAL"
        subject="proposal"
        icon={<IconInbox size={15} />}
        onCopy={showToast}
        title={selected?.target_label || ''}
        subtitle={selected && (
          <>
            <Badge size="sm">
              {KIND_BY_ID.get(selected.entity_type)?.label || selected.entity_type}
            </Badge>
            <ProposalStatus status={selected.status} />
          </>
        )}
        warnings={selected?.target_missing && selected.status === 'open' ? [{
          id: 'missing',
          tone: 'warning',
          text: 'The target of this proposal no longer exists, so approving it will fail rather than recreate anything.'
        }] : []}
        recordId={selected && { label: 'Proposal UUID', value: selected.id }}
        fields={selected ? [
          {
            label: 'Proposed by',
            value: <ActorLabel id={selected.proposed_by} email={selected.proposed_by_email}
                               name={personNames.get(selected.proposed_by)}
                               machineName={selected.proposed_by_machine_name}
                               currentUserId={currentUserId} linked={canOpenAccessControl} />,
            help: selected.proposed_by_email || !selected.proposed_by_machine_name
              ? 'Taken from the signed access token when the proposal was filed, not from a form.'
              : 'The name an Administrator gave this machine identity on the Access Control page.'
          },
          {
            // Both readings, the relative one in brackets: "31m ago" cannot be quoted in a ticket.
            label: 'Proposed at',
            value: `${formatDateTime(selected.proposed_at)} (${formatRelative(selected.proposed_at)})`
          },
          ...(selected.decided_at ? [{
            label: selected.status === 'expired' ? 'Expired' : `${selected.status} by`,
            // An expired proposal names nobody: the timer has no session and is not a person. A
            // withdrawal's decider is the proposer, who may be a machine identity.
            value: selected.decided_by
              ? <ActorLabel id={selected.decided_by}
                            email={selected.decided_by_email || currentAddresses.get(selected.decided_by)}
                            name={personNames.get(selected.decided_by)}
                            machineName={selected.decided_by === selected.proposed_by
                              ? selected.proposed_by_machine_name : null}
                            currentUserId={currentUserId} linked={canOpenAccessControl} />
              : 'the expiry timer, which is not a person',
            help: !selected.decided_by ? undefined
              : selected.decided_by_email
                ? 'Taken from the signed access token when the proposal was decided, not from a form.'
                : currentAddresses.has(selected.decided_by)
                  ? 'The address their account has now. A decision made before Aber 1.8.0 did not keep the address the decider had then.'
                  : undefined
          }, {
            label: 'Decided at',
            value: `${formatDateTime(selected.decided_at)} (${formatRelative(selected.decided_at)})`
          }] : []),
          ...(selected.decision_reason
            ? [{ label: 'Reason', value: selected.decision_reason, full: true }]
            : []),
          ...(selected.rationale
            ? [{ label: 'Why it was asked for', value: selected.rationale, full: true }]
            : []),
          ...(selected.applied_trail_id ? [{
            label: 'Audit Trail row',
            value: String(selected.applied_trail_id),
            mono: true,
            copyable: true,
            help: 'The audit row this approval wrote, naming both the proposer and the approver. View in Audit Trail opens it.'
          }] : [])
        ] : []}
        beforeActions={selected && <ProposalDiff proposal={selected} names={locationNames} replaced={replaced} />}
        actions={panelActions}
      />

      {rejecting && (
        <RejectDialog
          busy={busyId === rejecting.id}
          onCancel={() => setRejecting(null)}
          onConfirm={reason => decide(rejecting, 'reject', reason)}
        />
      )}
    </div>
  )
}
