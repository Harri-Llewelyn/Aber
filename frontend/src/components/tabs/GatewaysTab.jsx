import React, { useState, useEffect, useCallback } from 'react'
import { Callout } from '../common/Callout'
import { RecordChip } from '../common/RecordChip'
import { areaUrl, cellUrl, deviceUrl, devicesOnGatewayUrl, gatewayUrl, offlineGatewaysUrl, trailUrl } from '../../routes'
import { api } from '../../api'
import { PERMISSION_UUIDS, REALTIME_ENABLED, STALENESS_TICK_MS, refreshInterval } from '../../constants'
import { usePolling } from '../../hooks/usePolling'
import { requiresRolesTitle } from '../../hooks/usePermissions'
import { useRealtimeTable } from '../../hooks/useRealtimeTable'
import { useClockTick } from '../../hooks/useClockTick'
import { useGatewayArrivals } from '../../hooks/useGatewayArrivals'
import {
  gatewayDisplayStatus, isGatewayOnline, isGatewayPending, formatHeartbeat, formatUptime,
  formatCertExpiry, holdsOlderRoot, formatBytes, CERT_EXPIRY_WARN_DAYS,
  gatewayGroupMismatch
} from '../../utils/gatewayStatus'
import { gatewaySparkplugId, sparkplugGroupProblem } from '../../utils/sparkplugId'
import { NO_VALUE } from '../../utils/format'
import {
  GATEWAY_TYPES, SELECTABLE_TYPES, LISTED_TYPES, gatewayType, gatewayTypeFields,
  gatewayTypeLabel, gatewayTypeDescription, gatewayTypeTone, credentialIssuedHere,
  gatewayTypeChange, gatewayTypeChangeHint, gatewayShowsRow,
} from '../../utils/gatewayType'
import { enrolmentStands, hadEnrolled, setupRevokesCredential } from '../../utils/credentialState'
import { CONVERGE_JOURNAL, FLOW_SYNC_LOG, RESET_BUNDLE_EDITOR_PASSWORD, RESET_EDITOR_PASSWORD } from '../../utils/applianceCommands'
import { deviceChipNote, deviceChipProps, deviceDotStyle, deviceColumnTags } from '../../utils/deviceStatus'
import { inServiceDevices } from '../../utils/inService'
import { alertIndex, alertForDevice, alertForGateway, statusSortRank } from '../../utils/alertSubjects'
import { SCOPE_CELL, SCOPE_AREA_WIDE, SCOPE_SITE_WIDE, gatewayAcceptsCell } from '../../utils/cellResolution'
import { CellIcon } from '../../utils/cellIcon'
import { AreaIcon } from '../../utils/areaIcon'
import { isShadowGateway } from '../../utils/fleetCounts'
import { PLAYBACK_GATEWAY_LABEL, PLAYBACK_GATEWAY_PARAM, PLAYBACK_GATEWAY_TIP, playbackAlert, playbackProblem } from '../../utils/playbackGateway'
import { flowDriftState, flowDriftLabel, flowEditedOnAppliance, FLOW_DRIFT_GRACE_MS } from '../../utils/flowDrift'
import {
  applianceReportMissing, gatewayHealthProblems, healthWarnings, rowTone, foldHealthRows, TONE_DANGER, TONE_WARNING
} from '../../utils/gatewayHealth'
import {
  ARRIVAL_HELP, arrivalFigures, arrivalSummary, arrivalWarning, deviceLastReading, hasCount, lastReadings
} from '../../utils/gatewayArrivals'
import { formatCount, formatRate } from '../../utils/systemFigures'
import { LocationPicker, locationIncomplete } from '../common/LocationPicker'
import { NotObserved } from '../common/NotObserved'
import { TagList } from '../common/TagList'
import { StatusBadge, gatewayStatusTone } from '../common/StatusBadge'
import { AlertBadge } from '../common/AlertBadge'
import { Badge, ArchivedBadge } from '../common/Badge'
import { SearchInput } from '../common/SearchInput'
import { SortHeader } from '../common/SortHeader'
import { Tooltip } from '../common/Tooltip'
import { OverflowText } from '../common/OverflowText'
import { ClearFilters } from '../common/ClearFilters'
import { EmptyState } from '../common/EmptyState'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { HelpLink } from '../common/HelpLink'
import { HelpTip } from '../common/HelpTip'
import { LoadingState } from '../common/LoadingState'
import { Modal } from '../common/Modal'
import { RequiredMark } from '../common/RequiredMark'
import { StaticField } from '../common/StaticField'
import { ActionButton } from '../common/ActionButton'
import { sameForm, useFormCheck } from '../../hooks/useFormCheck'
import { ApplianceCommand, ApplianceCommandsHelp } from '../common/ApplianceCommand'
import { usePendingAction, usePendingKey } from '../../hooks/usePendingAction'
import { ContextPanel, FieldGroup, rowSelectHandler } from '../common/ContextPanel'
import { SuppressionWindows } from '../common/SuppressionWindows'
import { patchFromForm, formFromPatch, submitProposal, nonProposableFields, proposalNotice } from '../../utils/proposeFromForm'
import { ArchiveModal } from '../modals/ArchiveModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { RestoreEntityModal } from '../modals/RestoreEntityModal'
import { EntityLinksModal } from '../modals/EntityLinksModal'
import { GatewayBundleModal } from '../modals/GatewayBundleModal'
import { GatewayCredentialModal } from '../modals/GatewayCredentialModal'
import { ShowGatewayCredentialModal } from '../modals/ShowGatewayCredentialModal'
import { GatewayRepositoryPanel, WaitingBump, releaseWaits } from '../common/GatewayRepositoryPanel'
import {
  IconRadio,
  IconPlus,
  IconPencil,
  IconArchive,
  IconRefreshCw,
  IconHistory,
  IconBookOpen,
  IconExternalLink,
  IconShieldAlert,
  IconDownload,
  IconEye,
  IconGitBranch,
  IconLock,
  IconPlay
} from '../common/Icons'
import { CardHeading } from '../common/CardHeading'
import { useArrivalSelection } from '../../hooks/useArrivalSelection'
import { useUrlList, useUrlState } from '../../hooks/useUrlState'
import { FiltersPopover } from '../common/FiltersPopover'
import { FilterCheck, FilterDropdown, FilterList } from '../common/FilterChecklist'
import {
  LIFECYCLE_ALIASES, LIFECYCLE_DEFAULT, LIFECYCLE_OPTIONS, LIFECYCLE_VALUES, applyFacets, lifecycleChanged, lifecycleOf
} from '../../utils/listFilters'
import { useSortableRows } from '../../hooks/useTableSort'

/** No list filter chosen. */
const NONE = Object.freeze([])

/** The Status filter's values: the live status, from the heartbeat's age as well as the stored one. */
const STATUS_OPTIONS = [
  { value: 'ONLINE', label: 'Online' },
  { value: 'STALE', label: 'Stale' },
  { value: 'OFFLINE', label: 'Offline' },
]
const STATUS_VALUES = STATUS_OPTIONS.map(o => o.value)

/** The Status column's sort: a status's band, wider than any heartbeat in epoch milliseconds. */
const STATUS_BAND_MS = 1e13

/** The Release waiting toggle's one value: it is a facet, so it counts as the list filters do. */
const WAITING = 'waiting'

/**
 * The devices a gateway's counts count: all it serves but the archived ones. Replay lanes stay in,
 * because they are what the Playback gateway serves.
 */
const countedDevices = (devices) => inServiceDevices(devices, { replayLanes: true })

/**
 * The drawer's group of what arrives from the gateway, from arrivalFigures()'s answer: three rows
 * under one heading, closed when the drawer opens, whose summary names the rate and whether a gap
 * was counted. A figure with no value reads Not observed, never a zero.
 */
const arrivalGroup = (gatewayId, figures) => {
  const { text, tone } = arrivalSummary(figures)
  const row = (label, help, value, count) => ({
    label,
    value: value === null ? <NotObserved /> : count ? formatCount(value) : formatRate(value),
    warning: count && hasCount(value),
    help: value === null ? `${help} ${ARRIVAL_HELP.unobserved}` : help,
  })
  return {
    group: 'Arriving',
    id: `gateway-arrivals-${gatewayId}`,
    summary: text,
    tone,
    fields: [
      row('Messages Per Second (5m)', ARRIVAL_HELP.messages_per_second, figures.perSecond, false),
      row('Sequence Gaps (1h)', ARRIVAL_HELP.sequence_gaps_last_hour, figures.gaps, true),
      row('Messages Missed (1h)', ARRIVAL_HELP.messages_missed_last_hour, figures.missed, true),
    ],
  }
}

/** A row's value, with the command for its state under it while there is one. */
const withCommand = (text, command) => (command ? <>{text}{command}</> : text)

/** What the Platform row says of the last convergence, then the release that waits for approval, if any. */
const platformValue = (gateway, reported, canOpenForge) => (
  releaseWaits(gateway)
    ? <>{reported && `${reported} · `}<WaitingBump gateway={gateway} canOpenForge={canOpenForge} /></>
    : reported
)

/**
 * The drawer's group for an appliance that should have reported to its forge branch and never has: one
 * line until it is opened, then the command whose output says why.
 */
const missingReportGroup = (gatewayId, showToast) => ({
  group: 'Reported',
  id: `gateway-report-${gatewayId}`,
  summary: 'No report from the appliance yet',
  fields: [{
    label: 'On the appliance',
    value: (
      <ApplianceCommand drawer label={null} command={FLOW_SYNC_LOG} showToast={showToast}>
        The report is flow-sync&rsquo;s, and its log says what stops it. See <ApplianceCommandsHelp />.
      </ApplianceCommand>
    ),
  }],
})

/**
 * The drawer's group for a lost editor password, among its tools and closed until it is needed. Which
 * of the two set the appliance up is not recorded, so both are shown.
 */
const editorPasswordGroup = (gatewayId, showToast) => ({
  group: 'Editor Password',
  id: `gateway-editor-password-${gatewayId}`,
  summary: 'Reset it on the appliance',
  fields: [
    {
      label: 'Set up with the install command',
      value: <ApplianceCommand drawer label={null} command={RESET_EDITOR_PASSWORD} copyLabel="Copy Commands" showToast={showToast} />,
    },
    {
      label: 'Set up with a bundle, in its folder',
      value: (
        <ApplianceCommand drawer label={null} command={RESET_BUNDLE_EDITOR_PASSWORD} copyLabel="Copy Commands" showToast={showToast}>
          Either prints a new password for the Node-RED editor <strong>once</strong>. The enrolment and
          the flow are kept. See <ApplianceCommandsHelp />.
        </ApplianceCommand>
      ),
    },
  ],
})

export function GatewaysTab({ showToast, onViewTrail, onSelectCell, onSelectDevice, hasPermission, userRole, activeAlerts = [] }) {
  /** Devices Grafana currently has an alert firing on, for the drawer's device chips: see utils/alertSubjects.js. */
  const alerts = React.useMemo(() => alertIndex(activeAlerts), [activeAlerts])
  /** A device in the table's Devices column, as the drawer draws it, with its state in words too. */
  const deviceChip = (d) => <RecordChip {...deviceChipProps(d, alertForDevice(alerts, d))} onNavigate={() => onSelectDevice?.(d.asset_id)} />
  /**
   * The gateway's own alert, drawn on its row and at the top of its drawer as Devices draws a
   * device's. A suppressed one colours no row; only the drawer's banner, which says so, is handed one.
   * The Playback gateway's may be one on a playback, which only it publishes (playbackAlert()).
   */
  const gatewayAlerts = React.useMemo(() => alertIndex(activeAlerts, 'gateway'), [activeAlerts])
  const bannerAlerts = React.useMemo(() => alertIndex(activeAlerts, 'gateway', { suppressed: true }), [activeAlerts])
  const alertOf = React.useCallback((g, { banner = false } = {}) => (isShadowGateway(g)
    ? playbackAlert(g, activeAlerts, { suppressed: banner })
    : alertForGateway(banner ? bannerAlerts : gatewayAlerts, g)
  ), [activeAlerts, bannerAlerts, gatewayAlerts])
  const [gateways, setGateways] = useState([])
  const [assets, setAssets]     = useState([])
  const [cells, setCells]       = useState([])
  const [loading, setLoading]   = useState(true)
  const [showForm, setShowForm] = useState(false)
  // A refusal of the form's save, shown in the dialog as the database worded it.
  const [formError, setFormError] = useState(null)
  const [editing, setEditing]   = useState(null)
  // Whether the gateway being edited holds a broker credential, which a change of type would end.
  // Null until a Host, Simulated or Third-party gateway's answer arrives, or when the read failed.
  const [editingHoldsCredential, setEditingHoldsCredential] = useState(null)
  // Save's question before a change of type that ends a credential.
  const [confirmTypeChange, setConfirmTypeChange] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState(null)
  // The archived gateway whose Restore dialog is open.
  const [restoreTarget, setRestoreTarget] = useState(null)
  // The drawer holds an id, not the object: resolving it every render keeps it as live as the row.
  // In the address as `?gateway=`.
  const [selectedId, setSelectedId] = useUrlState('gateway', '', { allowed: loading ? null : gateways.map(g => g.gateway_id) })
  // `location_scope` defaults to 'cell'. `deployment` is where the connector runs, not where its
  // devices are; 'remote' is the default because it is the type that needs setup.
  const blank = { gateway_id: '', gateway_name: '', status: 'OFFLINE', deployment: 'remote', is_simulated: false, access_url: '', cell_id: '', area_id: '', location_scope: SCOPE_CELL }
  const [areas, setAreas]       = useState([])
  const [form, setForm]         = useState(blank)
  // What the form opened with.
  const [formOpened, setFormOpened] = useState(blank)
  // Derived: the form carries `deployment` and `is_simulated` (what the API takes); the select one word.
  const formType = gatewayType(form)
  // Derived off the two flags: a simulated gateway cannot hold a cell.
  const formAcceptsCell = gatewayAcceptsCell(form)
  const [docsForGw, setDocsForGw] = useState(null)
  // The gateway whose setup dialog is open, held as the object: the dialog stays open across a poll.
  const [bundleForGw, setBundleForGw] = useState(null)
  // The Host, Simulated and Third-party counterpart to bundleForGw: only this one puts a password on screen.
  const [credentialForGw, setCredentialForGw] = useState(null)
  const [shownCredentialForGw, setShownCredentialForGw] = useState(null)
  // Whether this deployment can enrol an appliance, from gateway-bundle's GET. null until answered
  // or when the probe failed: an unknown never blocks.
  const [enrolment, setEnrolment] = useState(null)
  // The filters are query parameters; a drill-down from another page arrives as `?search=<id>`.
  // Each list filter holds several values, any of which a gateway may match.
  const [lifecycle, setLifecycle] = useUrlList('lifecycle', LIFECYCLE_DEFAULT, { allowed: LIFECYCLE_VALUES, aliases: LIFECYCLE_ALIASES })
  const [searchQuery, setSearchQuery] = useUrlState('search')
  const [liveStatusFilter, setLiveStatusFilter] = useUrlList('status', NONE, { allowed: STATUS_VALUES })
  const [kindFilter, setKindFilter] = useUrlList('type', NONE, { allowed: LISTED_TYPES })
  const [quarantineOnly, setQuarantineOnly] = useUrlState('quarantined', false)
  const [releaseOnly, setReleaseOnly] = useUrlState('release', false)
  // Off by default, as Devices' replay lanes are; not a lifecycle, which is the archived axis.
  const [showPlayback, setShowPlayback] = useUrlState(PLAYBACK_GATEWAY_PARAM, false)

  const resetFilters = () => {
    setSearchQuery('')
    setLiveStatusFilter([])
    setKindFilter([])
    setQuarantineOnly(false)
    setReleaseOnly(false)
    setShowPlayback(false)
    setLifecycle(LIFECYCLE_DEFAULT)
  }

  // The Filters panel's own Clear: only the filters inside it.
  const clearPopoverFilters = () => {
    setLifecycle(LIFECYCLE_DEFAULT)
    setKindFilter([])
    setShowPlayback(false)
  }

  const load = useCallback(async (signal) => {
    try {
      // Each gateway arrives with its devices embedded; the flat device list surfaces the unassigned.
      const [g, a, c, ar] = await Promise.all([
        api.get('/api/v1/gateways', { signal }),
        api.get('/api/v1/devices', { signal }),
        api.get('/api/v1/cells', { signal }),
        // Tolerated: without it the picker simply offers no Area-Wide entries.
        api.get('/api/v1/areas', { signal }).catch(() => [])
      ])
      setGateways(g); setAssets(a); setCells(c); setAreas(ar)

      // This person's open proposals, so the edit dialog can seed from an open patch. Optional.
      try {
        const proposals = await api.get('/api/v1/proposals', { signal })
        setOpenProposals((proposals || []).filter(pr => pr.status === 'open'))
      } catch (pErr) {
        if (pErr.name !== 'AbortError') setOpenProposals([])
      }
      setLoading(false)
    } catch (e) {
      if (e.name !== 'AbortError') {
        setLoading(false)
      }
      throw e
    }
  }, [])

  // Realtime is debounced by the hook: `last_heartbeat` is stamped on every node message, so this
  // is the busiest subscription in the app.
  usePolling(load, refreshInterval())
  useRealtimeTable(['gateways', 'devices', 'cells'], load, { enabled: REALTIME_ENABLED })
  // Staleness is derived from the clock and a quiet gateway produces no event. Re-renders only.
  useClockTick(STALENESS_TICK_MS)

  // In-flight state for the form's Save. Restore's is its dialog's.
  const [saving, runSave] = usePendingAction()
  // Keyed: a bare boolean would spin the button of whichever gateway is selected when the request settles.
  const [rebirthingId, runRebirth] = usePendingKey()

  // Throws a refusal, so whichever dialog asked shows it: the form's error slot, or the question's.
  const saveEdit = async () => {
    // The group only when it was changed: it is half of the gateway's address, and sending the
    // copy the dialog opened with would undo a change made meanwhile.
    const { sparkplug_group: group, ...unchanged } = form
    const saved = await api.put(`/api/v1/gateways/${editing.gateway_id}`, group === editing.sparkplug_group ? unchanged : form)
    setConfirmTypeChange(false); setShowForm(false); load()
    // What ended, as the database answered: a revocation is stamped only once it was asked for.
    const ended = [
      typeChange?.setup && 'its unused setup command is cancelled',
      saved?.credential_revoked_at && saved.credential_revoked_at !== editing.credential_revoked_at
        && 'its broker credential is ended',
    ].filter(Boolean)
    const next = typeChange?.toRemote ? '. Set it up from its drawer to finish' : ''
    showToast(
      `Gateway '${form.gateway_name}' saved${ended.length ? ` — ${ended.join(' and ')}` : ''}${next}`,
      'success', { to: gatewayUrl(editing.gateway_id) }
    )
  }

  const save = async () => {
    setFormError(null)
    try {
      // Proposing changes an existing gateway only: registering one issues setup, which cannot be queued.
      if (proposeMode) {
        if (!editing) throw new Error(`${requiresRolesTitle(PERMISSION_UUIDS.GATEWAY_MANAGE)} to register a gateway.`)
        const patch = patchFromForm('gateway', editing, form)
        const filed = await submitProposal({
          kind: 'gateway', entityId: editing.gateway_id, patch,
          rationale: form.__rationale, proposalId: editingProposal?.id
        })
        setShowForm(false); setEditingProposal(null); load()
        const { msg, to } = proposalNotice(editing.gateway_name, filed?.id ?? editingProposal?.id, !!editingProposal)
        showToast(msg, 'success', { to })
        return
      }

      if (editing) {
        await saveEdit()
        return
      }

      const created = await api.post('/api/v1/gateways', form)
      setShowForm(false); load()
      const createdName = created.name || form.gateway_name
      const createdTo = gatewayUrl(created.id || created.gateway_id)

      // A Third-party edge node can publish only once it holds a credential, so the credential
      // dialog opens at once and issues without confirming: there is nothing yet to replace.
      if (form.deployment === 'third_party') {
        setCredentialForGw({
          gateway_id: created.id || created.gateway_id,
          gateway_name: created.name || form.gateway_name,
          sparkplug_id: created.sparkplug_id,
          sparkplug_group: created.sparkplug_group,
          deployment: 'third_party',
          confirmFirst: false
        })
      }

      // A Remote gateway needs setup on a machine before it can publish, so the setup dialog opens at
      // once and issues without confirming: the row is seconds old, so there is nothing to replace.
      if (form.deployment === 'remote') {
        setBundleForGw({
          gateway_id: created.id || created.gateway_id,
          gateway_name: createdName,
          sparkplug_id: created.sparkplug_id,
          confirmFirst: false
        })
        showToast(`Remote gateway '${createdName}' created — issue its install command, or a bundle, to finish setup`, 'success', { to: createdTo })
      } else {
        showToast(`Gateway '${createdName}' created`, 'success', { to: createdTo })
      }
    } catch (e) { setFormError(e.message) }
  }

  const closeForm = () => { setShowForm(false); setEditingProposal(null); setFormError(null); setConfirmTypeChange(false) }

  const archiveGateway = async (days) => {
    await api.post(`/api/v1/gateways/${archiveTarget.gateway_id}/archive`, { auto_delete_days: days })
    // Closes after the request, so ArchiveModal holds its pending state for the whole round trip,
    // and only once it succeeded: a refusal is shown in the dialog.
    setArchiveTarget(null); load()
    showToast(`Gateway '${archiveTarget.gateway_name}' archived`, 'success', { to: gatewayUrl(archiveTarget.gateway_id) })
  }

  // Run from the Restore dialog, which shows a refusal and stays open.
  const restoreGateway = async (gatewayId, name) => {
    await api.post(`/api/v1/gateways/${gatewayId}/restore`, {})
    setRestoreTarget(null); load()
    showToast(`Gateway '${name}' restored to active service`, 'success', { to: gatewayUrl(gatewayId) })
  }

  const canManage = hasPermission(PERMISSION_UUIDS.GATEWAY_MANAGE)
  const canArchive = hasPermission(PERMISSION_UUIDS.ARCHIVE_MANAGE)
  const canReadTrail = hasPermission(PERMISSION_UUIDS.AUDIT_TRAIL_READ)
  const canPropose = hasPermission(PERMISSION_UUIDS.PROPOSAL_CREATE)

  // One form, two endings (utils/proposeFromForm.js): derived, so it cannot disagree with the permission.
  const proposeMode = !canManage && canPropose

  // Asked by whoever could create a remote gateway, on mount and again each time the form opens,
  // so a deployment fixed and restarted is noticed without a reload.
  useEffect(() => {
    if (!canManage) return undefined
    let cancelled = false
    Promise.resolve()
      .then(() => api.enrolmentReadiness())
      .then(r => { if (!cancelled && r && typeof r.ready === 'boolean') setEnrolment(r) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [canManage, showForm])
  const enrolmentBlocked = enrolment !== null && !enrolment.ready
  const enrolmentProblems = enrolmentBlocked
    ? (enrolment.addresses || []).filter(a => a.problem).map(a => `${a.variable} is ${a.problem}`)
    : []
  // A gateway that would need setup this deployment cannot issue is not saved: a new Remote one, or an
  // existing gateway moved to Remote. Renaming a Remote gateway is not that.
  const remoteWithheld = !proposeMode && enrolmentBlocked && formType === GATEWAY_TYPES.REMOTE
    && (!editing || editing.deployment !== 'remote')

  // A Remote gateway holds the credential it enrolled for while no revocation came after it, as the
  // remote arm of gateway_has_broker_credential() reads it. The other types' answer reads the Audit
  // Trail, so it is asked for the one gateway whose dialog opens.
  const editingId = showForm && editing && !proposeMode ? editing.gateway_id : null
  const editingRemote = editing?.deployment === 'remote'
  useEffect(() => {
    setEditingHoldsCredential(null)
    if (!editingId || editingRemote) return undefined
    let cancelled = false
    Promise.resolve()
      .then(() => api.gatewayHoldsBrokerCredential(editingId))
      .then(held => { if (!cancelled) setEditingHoldsCredential(held) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [editingId, editingRemote])
  const holdsCredential = editingRemote ? enrolmentStands(editing) : editingHoldsCredential
  // What saving the chosen type ends, said in the Type hint and asked before Save where a
  // credential ends. Null when registering, proposing, or keeping the type.
  const typeChange = editingId ? gatewayTypeChange(editing, formType, holdsCredential) : null
  const typeChangeHint = gatewayTypeChangeHint(typeChange, holdsCredential)
  const [editingProposal, setEditingProposal] = useState(null)
  const [openProposals, setOpenProposals] = useState([])
  const withheldFields = nonProposableFields('gateway')

  // The Sparkplug group, offered in the Edit dialog only: a new gateway takes the site's. Checked as
  // gateways_sparkplug_group_format checks it, and the group the gateway was last seen publishing
  // under is offered when it differs from the row's.
  const groupEdited = !!editing && !proposeMode && form.sparkplug_group !== editing.sparkplug_group
  const groupProblem = groupEdited ? sparkplugGroupProblem(form.sparkplug_group) : null
  const editingMismatch = editing ? gatewayGroupMismatch(editing) : null
  const offeredGroup = editingMismatch && !proposeMode && form.sparkplug_group !== editingMismatch.observed
    ? editingMismatch.observed : null
  const groupChanged = groupEdited && !groupProblem
  // The database refuses Area-Wide with no area; it would take an empty name. A proposal of nothing is
  // refused too, so one not filed yet is held to what it would change.
  const formCheck = useFormCheck({
    name: { id: 'gateway-name', missing: !(form.gateway_name || '').trim() && 'Give the gateway a name' },
    type: { id: 'gateway-type', missing: remoteWithheld && 'This deployment cannot set up a Remote gateway yet' },
    location: { id: 'gateway-area', missing: locationIncomplete(form) && 'Choose which area the gateway serves' },
    group: { id: 'gateway-sparkplug-group', wrong: groupProblem },
  }, {
    unchanged: !!editing && (proposeMode && !editingProposal
      ? Object.keys(patchFromForm('gateway', editing, form)).length === 0
      : sameForm(formOpened, form)),
  })
  const openForm = (gateway, seed) => {
    setEditing(gateway); setForm(seed); setFormOpened(seed); formCheck.reset(); setShowForm(true)
  }
  const groupFollowsTheNode = groupChanged && form.sparkplug_group === editing.observed_sparkplug_group

  // Mirrors the `forge` listener in supabase/envoy.yaml, which admits these two roles.
  const canOpenForge = userRole === 'Administrator' || userRole === 'Shopfloor_Manager'

  const unassignedDevices = assets.filter(a => !a.is_archived && !a.active_gateway_id)
  // The gateways that should be reporting and are not: the rail's amber, by the rule of
  // gatewayFleetCounts(). Awaiting setup is not a fault, and the Playback gateway serves no machine.
  const offlineGateways = gateways.filter(g => !g.is_archived && !isShadowGateway(g) && !isGatewayPending(g) && !isGatewayOnline(g))

  // From the flat device list: ingestion records the arriving edge node on a quarantined device.
  const gatewaysWithQuarantine = new Set(
    assets.filter(a => a.is_quarantined && a.active_gateway_id).map(a => a.active_gateway_id)
  )

  // Each list filter is any of its values, and the filters combine with AND; each value's count is
  // over what the other filters let through. The Playback gateway is counted whether or not it shows.
  const { rows: facetRows, counts: facetCounts } = applyFacets(gateways, [
    { key: 'lifecycle', chosen: lifecycle, values: lifecycleOf },
    { key: 'status', chosen: liveStatusFilter, values: g => [gatewayDisplayStatus(g)] },
    // The derived type, not `deployment`: Simulated and Host share a deployment.
    { key: 'type', chosen: kindFilter, values: g => [gatewayType(g)] },
    { key: 'release', chosen: releaseOnly ? [WAITING] : NONE, values: g => (releaseWaits(g) ? [WAITING] : NONE) },
  ], (g) => {
    if (searchQuery) {
      // Matches the friendly name, the internal UUID and the Sparkplug edge node id.
      const q = searchQuery.toLowerCase()
      const haystack = [g.gateway_name, g.gateway_id, g.sparkplug_id || gatewaySparkplugId(g.gateway_id)]
        .filter(Boolean).join(' ').toLowerCase()
      if (!haystack.includes(q)) return false
    }
    if (quarantineOnly && !gatewaysWithQuarantine.has(g.gateway_id)) return false
    return true
  })
  const releasesWaiting = facetCounts.release.get(WAITING) || 0

  // The Playback gateway is left off the list until its check is on. Something wrong with it, or a
  // Type filter that names it, shows it whatever the check says.
  const playbackReason = (g) => playbackProblem(g, { activeAlerts, quarantined: gatewaysWithQuarantine })
    || (kindFilter.includes(GATEWAY_TYPES.PLAYBACK) ? 'the Type filter names it' : null)
  const matchingGateways = facetRows.filter(g => !isShadowGateway(g) || showPlayback || playbackReason(g))
  const onlyPlaybackMatches = matchingGateways.length === 0 && facetRows.length > 0
  const playbackGateways = gateways.filter(g => isShadowGateway(g) && !g.is_archived)
  const playbackReasons = playbackGateways.map(playbackReason).filter(Boolean)
  // Off, and showing all the same.
  const playbackShowing = !showPlayback && playbackReasons.length > 0

  // Each column sorts on what its cell shows. An archived gateway shows no status and no devices,
  // and a location that does not apply shows none, so those go last. Status sorts as Devices does:
  // a firing alert, then an acknowledged one, then the status (statusSortRank()); within a status,
  // the newest heartbeat first, and none after them. Location sorts by the name its chip shows.
  const sortColumns = React.useMemo(() => {
    const cellNames = new Map(cells.map(c => [c.cell_id, c.cell_name]))
    const areaNames = new Map(areas.map(a => [a.area_id, a.area_name]))
    const location = (g) => {
      if (!gatewayAcceptsCell(g)) return null
      if (g.location_scope === SCOPE_SITE_WIDE) return 'Site-Wide'
      if (g.location_scope === SCOPE_AREA_WIDE) return areaNames.get(g.area_id) || 'Area-Wide'
      return g.cell_id ? cellNames.get(g.cell_id) || g.cell_id : null
    }
    return {
      name: { type: 'text', value: g => g.gateway_name },
      type: { type: 'text', value: g => gatewayTypeLabel(gatewayType(g)) },
      location: { type: 'text', value: location },
      // The status's band less the heartbeat, so a newer one ranks first within its status.
      status: {
        type: 'rank',
        value: g => (g.is_archived ? null
          : statusSortRank(alertOf(g), gatewayStatusTone(gatewayDisplayStatus(g))) * STATUS_BAND_MS
            - (Date.parse(g.last_heartbeat) || 0))
      },
      devices: { type: 'number', value: g => (g.is_archived ? null : countedDevices(g.devices).length) }
    }
  }, [cells, areas, alertOf])
  const [filteredGateways, sort] = useSortableRows(matchingGateways, sortColumns)

  // The filters inside the Filters panel, which its button counts; the bar's Clear counts all.
  const popoverFilterCount =
    (kindFilter.length ? 1 : 0) + (showPlayback ? 1 : 0) + (lifecycleChanged(lifecycle) ? 1 : 0)
  const activeFilterCount =
    popoverFilterCount + (searchQuery ? 1 : 0) + (liveStatusFilter.length ? 1 : 0) +
    (quarantineOnly ? 1 : 0) + (releaseOnly ? 1 : 0)

  // Arriving from a cell's gateway chip or a device's Serving Gateway chip names ONE gateway: open it.
  useArrivalSelection(
    searchQuery,
    gateways,
    (g, term) => g.gateway_id === term || (g.sparkplug_id || gatewaySparkplugId(g.gateway_id)) === term,
    (g) => {
      // An archived gateway is off the default list, so the list shows it as well as the drawer.
      if (g.is_archived && lifecycle.length > 0 && !lifecycle.includes('archived')) setLifecycle(v => [...v, 'archived'])
      setSelectedId(g.gateway_id)
    }
  )
  // The Playback gateway's drawer, opened by that link or by `?gateway=`, turns its check on, so the
  // list shows it too. Once for each opening: the check can be turned off again beside the drawer.
  useArrivalSelection(selectedId, gateways, (g, id) => g.gateway_id === id && isShadowGateway(g), () => setShowPlayback(true))

  // Resolved fresh every render; a gateway that disappears resolves to null and the drawer closes.
  const selected = gateways.find(g => g.gateway_id === selectedId) || null
  const selectedDevices = selected?.devices || []
  const selectedCounted = countedDevices(selectedDevices)
  const selectedCell = selected ? cells.find(c => c.cell_id === selected.cell_id) : null
  const selectedArea = selected ? areas.find(a => a.area_id === selected.area_id) : null
  const selectedGroupMismatch = gatewayGroupMismatch(selected)
  // What the health rows say is wrong: each row's colour and the closed Health block's summary.
  const healthProblems = selected ? gatewayHealthProblems(selected, { rootNotAfter: enrolment?.ca?.not_after }) : []
  // What arrives from it, read while the drawer is open: not for an archived gateway, and not for the
  // Playback gateway, whose messages arrive under the gateways it replays as. The three figures and the
  // devices' last readings are two reads, so the historian failing leaves the figures standing.
  const arrivalsApply = !!selected && !selected.is_archived && !selected.is_shadow
  const arrivalsRead = useGatewayArrivals(selected?.gateway_id, arrivalsApply)
  const arrivals = arrivalsRead ? arrivalFigures(arrivalsRead.arrivals) : null
  const deviceReadings = arrivalsRead ? lastReadings(arrivalsRead.readings) : undefined
  // What is wrong with it, at the drawer's top. A row or a group it explains keeps its own short mark.
  const selectedWarnings = selected ? [
    // Ingestion accepts the traffic by sparkplug_id; this is where the difference shows.
    selectedGroupMismatch && {
      id: 'group-mismatch',
      tone: TONE_WARNING,
      text: (
        <>
          <strong>
            Publishes under group <span className="mono">{selectedGroupMismatch.observed}</span>;
            registered under <span className="mono">{selectedGroupMismatch.registered}</span>.
          </strong>{' '}
          Set the edge node to publish under {selectedGroupMismatch.registered}, or change
          this gateway&rsquo;s Sparkplug group to {selectedGroupMismatch.observed} in Edit Details.
        </>
      ),
    },
    ...(selected.health_reported_at ? healthWarnings(healthProblems, row => gatewayShowsRow(selected, row)) : []),
    flowEditedOnAppliance(selected) && gatewayShowsRow(selected, 'Reported') && {
      id: 'flow-edited',
      tone: TONE_DANGER,
      text: 'Edited on the appliance: its running flow differs from the one last deployed. The next approved deploy overwrites the edit.',
    },
    arrivals && arrivalsApply && arrivalWarning(arrivals),
  ] : []

  // "None yet" only when the stack holds no gateway of its own; anything else is a filter's doing.
  // The seeded Playback gateway does not count, so a new install still prompts under its row.
  const hasOwnGateway = gateways.some(g => !isShadowGateway(g))
  const isFiltered = hasOwnGateway || activeFilterCount > 0

  // The panel's one primary: setup while pending, else the console, else Restore when archived,
  // else Edit. The Playback gateway cannot be edited, so its credential takes Edit's place.
  const selectedPending = !!selected && isGatewayPending(selected)
  // Setup while it is unfinished, or while no enrolment stands, as for one just changed to Remote.
  // Re-issue for an enrolled appliance that is not online, as for a rebuilt one: it revokes the old
  // credential at once, so it is never the primary there, and never offered while the gateway is online.
  const awaitsSetup = !!selected && (selectedPending || !enrolmentStands(selected))
  const reissuesSetup = !!selected && setupRevokesCredential(selected)
  const offersSetup = !!selected && !selected.is_archived && selected.deployment === 'remote' && canManage
    && (selectedPending || !isGatewayOnline(selected))
  const offersCredential = !!selected && !selected.is_archived && credentialIssuedHere(selected) && canManage
  // Administrator only, as show_gateway_credential() is; never the Playback gateway, which keeps no copy.
  const offersShownCredential = offersCredential && !selected.is_shadow && userRole === 'Administrator'
  const primaryAction = !selected ? null
    : offersSetup && awaitsSetup ? 'setup'
    : offersCredential && selectedPending ? 'credential'
    : selected.access_url ? 'launch'
    : selected.is_archived ? 'restore'
    : !selected.is_shadow ? 'edit'
    : offersCredential ? 'credential'
    : null

  return (
    <div className="page-layout page-fill">
      <div className="page-main">

      {/* Each device or gateway named is a chip that opens it. No list holds the devices with no
          gateway, so past five they open in place; the offline gateways are the Status filter's. */}
      {unassignedDevices.length > 0 && (
        <Callout tone="warning" page>
          <strong>{unassignedDevices.length} device{unassignedDevices.length === 1 ? '' : 's'} not assigned to any gateway.</strong>{' '}
          Assign them from the Devices page.
          <TagList limit={5} tags={unassignedDevices.map(a => ({ key: a.asset_id, label: a.asset_name, chip: deviceChip(a) }))} />
        </Callout>
      )}

      {/* Says what the rail's colour means before the table is read. */}
      {offlineGateways.length > 0 && (
        <Callout tone="warning" page>
          <strong>{offlineGateways.length} gateway{offlineGateways.length === 1 ? '' : 's'} offline.</strong>{' '}
          Every device underneath is silent with it. Check the appliance, its network, and its broker credential.
          <TagList
            limit={5}
            tags={offlineGateways.map(g => ({
              key: g.gateway_id,
              label: g.gateway_name,
              chip: <RecordChip kind="gateways" to={gatewayUrl(g.gateway_id)} onNavigate={() => setSelectedId(g.gateway_id)} name={g.gateway_name} note={`Its status is ${gatewayDisplayStatus(g)}.`} />
            }))}
            more={{ to: offlineGatewaysUrl(), title: 'Show every offline or stale gateway, by the Status filter', noun: 'gateways offline' }}
          />
        </Callout>
      )}

      {/* Said before a Remote gateway is created, because the refusal otherwise arrives from the
          setup dialog after the row exists. Only for those who could create one. */}
      {enrolmentBlocked && canManage && (
        <Callout tone="warning" page>
          <strong>Remote gateways cannot be enrolled on this deployment:</strong>{' '}
          {enrolmentProblems.join('; ')}. An appliance dials these addresses, so they are set on
          the deployment rather than here: set <span className="mono">global.publicBaseDomain</span>{' '}
          in the chart&rsquo;s values and restart the functions service (the help page{' '}
          <HelpLink to="site/remote-gateways#the-two-addresses-that-must-be-right">Remote gateways</HelpLink>,
          <em>The two addresses that must be right</em>). Host and Simulated gateways are unaffected.
        </Callout>
      )}

      <div className="card card-fill">
        <CardHeading
          icon={<IconRadio size={15} />}
          title="Gateways"
          description="The edge nodes that publish to the broker, each with its own broker credential, and the status each last reported."
        />

      {/* The toolbar: search, status and the toggles in the row, the rest in the panel. */}
      <div className="filter-bar">
        <SearchInput
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search name, UUID or Sparkplug ID…"
          ariaLabel="Search gateways by name, UUID or Sparkplug ID"
        />

        {/* Derived from heartbeat age as well as the stored status: STALE is never stored. */}
        <FilterDropdown
          label="Status"
          noun="status"
          plural="statuses"
          options={STATUS_OPTIONS}
          value={liveStatusFilter}
          onChange={setLiveStatusFilter}
          counts={facetCounts.status}
          width="sm"
          tip="Stale is a gateway whose last heartbeat is older than 90 seconds."
        />

        <Tooltip text="Gateways reporting devices held in quarantine. Several failing at once points at a misconfigured edge node.">
          <button
            className={`btn btn-sm ${quarantineOnly ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setQuarantineOnly(v => !v)}
            aria-pressed={quarantineOnly}
          >
            <IconShieldAlert size={13} /> Has quarantined devices ({gatewaysWithQuarantine.size})
          </button>
        </Tooltip>

        {/* Offered only while a release waits, or while it is on; the count is what it would list. */}
        {(releasesWaiting > 0 || releaseOnly) && (
          <Tooltip text="Gateways with a platform release waiting for approval, as a pull request in the gateway's repository.">
            <button
              type="button"
              className={`btn btn-sm ${releaseOnly ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setReleaseOnly(v => !v)}
              aria-pressed={releaseOnly}
            >
              <IconGitBranch size={13} /> Release waiting ({releasesWaiting})
            </button>
          </Tooltip>
        )}

        <FiltersPopover activeCount={popoverFilterCount} onClear={clearPopoverFilters}>
          {/* Lifecycle is a filter like the rest, opening on Active; the counts are beside each value.
              At Active it is not a choice that opens its section first. */}
          <FilterList
            label="Lifecycle"
            plural="lifecycles"
            options={LIFECYCLE_OPTIONS}
            value={lifecycle}
            defaultValue={LIFECYCLE_DEFAULT}
            onChange={setLifecycle}
            counts={facetCounts.lifecycle}
          />

          {/* The same value the Type column prints, through the same helper. */}
          <FilterList
            label="Type"
            plural="types"
            options={LISTED_TYPES.map(t => ({ value: t, label: gatewayTypeLabel(t) }))}
            value={kindFilter}
            onChange={setKindFilter}
            counts={facetCounts.type}
            tip={kindFilter.length === 1 ? gatewayTypeDescription(kindFilter[0]) : null}
          />

          {/* Off with the row listed all the same, its count says so and its tip says why. */}
          {(playbackGateways.length > 0 || showPlayback) && (
            <FilterCheck
              label={PLAYBACK_GATEWAY_LABEL}
              checked={showPlayback}
              onChange={setShowPlayback}
              count={playbackShowing ? `${playbackReasons.length} showing` : playbackGateways.length}
              tip={playbackReasons.length > 0 ? `Shown because ${playbackReasons[0]}.` : PLAYBACK_GATEWAY_TIP}
            />
          )}
        </FiltersPopover>

        <div className="filter-bar-actions">
          <ClearFilters count={activeFilterCount} onClear={resetFilters} />
          <ActionButton
            className="btn btn-primary btn-sm"
            permitted={canManage}
            deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.GATEWAY_MANAGE)}
            onClick={() => openForm(null, blank)}
          >
            <IconPlus size={14} /> New Gateway
          </ActionButton>
        </div>
      </div>

        {loading ? <LoadingState label="gateways" /> :
         filteredGateways.length === 0 ? (
           <EmptyState
             icon={<IconRadio size={36} />}
             filtered={isFiltered}
             message="No gateways yet."
             filteredMessage={onlyPlaybackMatches ? 'Only the Playback gateway matches, and it is hidden.' : 'No gateways match these filters.'}
           >
             {isFiltered && onlyPlaybackMatches && (
               <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowPlayback(true)}>
                 <IconPlay size={13} /> {PLAYBACK_GATEWAY_LABEL}
               </button>
             )}
           </EmptyState>
         ) : (
           <>
           <div className="table-wrap">
             {/* Fits its card: a column the card has no room for goes, and the drawer has it (App.css). */}
             <table className="table-fit">
               <thead>
                 <tr>
                   <SortHeader sort={sort} column="name" className="fit-name">Gateway Name</SortHeader>
                   <SortHeader sort={sort} column="type" className="fit-880" title={"Remote: an appliance on the plant network. Third-party: an edge node Aber does not manage. Host: inside this stack. Simulated: generated readings. Playback: republished captures."}>Type</SortHeader>
                   <SortHeader sort={sort} column="location" className="fit-1100" title="The cell, area or site it serves; a dash for a simulated or playback one. Devices set to Follow Gateway take it.">Location</SortHeader>
                   <SortHeader sort={sort} column="status" title="What the gateway last reported, and under it how long since its last heartbeat: its edge node's last birth, data or death. Stale once that is over 90 seconds.">Status</SortHeader>
                   <SortHeader sort={sort} column="devices" className="fit-700" title="The devices this gateway serves, each with its state. It sorts by those in service; archived ones are listed, flagged.">Devices</SortHeader>
                 </tr>
               </thead>
               <tbody>
                 {filteredGateways.map(g => {
                   const gwAssets = g.devices || []
                   const gwCell = g.cell_id ? cells.find(c => c.cell_id === g.cell_id) : null
                   const gwArea = g.location_scope === SCOPE_AREA_WIDE ? areas.find(ar => ar.area_id === g.area_id) : null
                   const liveStatus = gatewayDisplayStatus(g)
                   const type = gatewayType(g)
                   const groupMismatch = gatewayGroupMismatch(g)

                   return (
                     <React.Fragment key={g.gateway_id}>
                       {/* The row selects and contains buttons, so the click is filtered by
                           rowSelectHandler. */}
                       <tr
                         className={`row-selectable${selectedId === g.gateway_id ? ' row-selected' : ''}${g.is_archived ? ' row-archived' : ''}`}
                         onClick={rowSelectHandler(() => setSelectedId(id => id === g.gateway_id ? null : g.gateway_id))}
                         // Focusable, and Enter or Space on the row itself does what a click does.
                         tabIndex={0}
                         onKeyDown={e => {
                           if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                           e.preventDefault()
                           setSelectedId(id => id === g.gateway_id ? null : g.gateway_id)
                         }}
                       >
                         <td className="fit-name">
                           {/* The name and a second line, each cut and sliding: the Status beside it is
                               two lines, so every row keeps the second line, empty unless the gateway
                               publishes under another group. A state, not a kind: any type can be archived. */}
                           <div className="fit-name-line">
                             <strong><OverflowText>{g.gateway_name}</OverflowText></strong>
                             {g.is_archived && (
                               <ArchivedBadge size="sm" className="gateway-name-badge" title="Archived: out of service. Restore it from its drawer." />
                             )}
                           </div>
                           {groupMismatch ? (
                             <Tooltip text="Subscribers to the registered group miss this gateway's messages. Open it for what to change.">
                               <div className="cell-meta gateway-cell-warning">
                                 <OverflowText>Publishes under group {groupMismatch.observed}; registered under {groupMismatch.registered}</OverflowText>
                               </div>
                             </Tooltip>
                           ) : <div className="cell-meta">{'\u00a0'}</div>}
                         </td>
                         <td className="fit-880">
                           <Badge tone={gatewayTypeTone(type)} size="sm">
                             {gatewayTypeLabel(type)}
                           </Badge>
                         </td>
                         <td className="fit-1100">
                           {/* Four answers, the first being that the question does not apply: a
                               simulated gateway cannot hold a cell, so its stored scope is inert and
                               not printed. Site-Wide is an answer for every other gateway and must
                               not read as the unanswered case. */}
                           {!gatewayAcceptsCell(g)
                             ? <span className="cell-meta">—</span>
                             : g.location_scope === SCOPE_SITE_WIDE
                               ? <Badge tone="neutral" size="sm">Site-Wide</Badge>
                               : g.location_scope === SCOPE_AREA_WIDE
                                 ? (
                                   // The area as a chip that opens it, then the lane, as the drawer draws it.
                                   <div className="device-location">
                                     {gwArea && <RecordChip kind="areas" to={areaUrl(gwArea.area_id)} icon={<AreaIcon area={gwArea} size={11} />} name={gwArea.area_name} />}
                                     <Badge tone="neutral" size="sm" title={`Serves the whole of ${gwArea?.area_name || 'its area'}`}>Area-Wide</Badge>
                                   </div>
                                 )
                               : g.cell_id
                                 ? (gwCell
                                   ? <RecordChip kind="cells" to={cellUrl(gwCell.cell_id)} onNavigate={() => onSelectCell?.(gwCell.cell_id)} icon={<CellIcon cell={gwCell} size={11} />} name={gwCell.cell_name} />
                                   : <span className="mono">{g.cell_id}</span>)
                                 : <span className="cell-meta gateway-cell-warning">No cell</span>}
                         </td>
                         <td>
                           {g.is_archived
                             ? (
                               // The dash, in the two lines every row's status takes.
                               <div className="badge-col">
                                 <div className="badge-line"><span className="cell-meta">{NO_VALUE}</span></div>
                                 <span className="cell-meta">{'\u00a0'}</span>
                               </div>
                             )
                             : (
                               // Under the status, its heartbeat's age, quiet unless it has gone
                               // stale: two lines in every row. The alert sits beside the status, not
                               // instead of it, as on Devices.
                               <div className="badge-col">
                                 <div className="badge-line">
                                   <StatusBadge status={liveStatus} size="sm" />
                                   <AlertBadge alert={alertOf(g)} />
                                 </div>
                                 <Tooltip text={g.last_heartbeat ? new Date(g.last_heartbeat).toLocaleString() : null}>
                                   <span className={`cell-meta${liveStatus === 'STALE' ? ' gateway-cell-warning' : ''}`}>
                                     {formatHeartbeat(g.last_heartbeat)}
                                   </span>
                                 </Tooltip>
                               </div>
                             )}
                         </td>
                         <td className="fit-700">
                           {g.is_archived ? (
                             <span className="cell-meta">—</span>
                           ) : gwAssets.length === 0 ? (
                             <span className="cell-meta">{NO_VALUE}</span>
                           ) : (
                             /* A chip each, whose dot says its state; past three, one link to the
                                Devices page on this gateway's devices. A quarantined device is
                                pinned, because it calls for action. */
                             <TagList
                               line
                               tags={deviceColumnTags(gwAssets, deviceChip)}
                               more={{
                                 to: devicesOnGatewayUrl(g.gateway_id, isShadowGateway(g)),
                                 title: `Show every device on ${g.gateway_name} on the Devices page`,
                                 noun: 'devices'
                               }}
                             />
                           )}
                         </td>
                       </tr>
                     </React.Fragment>
                   )
                 })}
               </tbody>
             </table>
           </div>
           {!hasOwnGateway && (
             <EmptyState icon={<IconRadio size={36} />} message="No gateways yet besides the Playback gateway." />
           )}
           </>
         )}
      </div>

      {showForm && (
        <Modal
          title={editing ? 'Edit Gateway' : 'Register Gateway'}
          subject={editing?.gateway_name}
          icon={editing ? <IconPencil size={18} /> : <IconPlus size={18} />}
          lead={proposeMode ? 'Files this as a proposal, for an approver to decide.' : editing ? 'Saves the changes to this gateway.' : 'Adds a gateway, the edge node its devices publish through.'}
          size="md"
          busy={saving}
          onClose={closeForm}
          problem={formCheck.problem}
          error={formError}
          dismiss="Cancel"
          footer={
            <ActionButton
              pending={saving}
              pendingLabel={proposeMode ? 'Proposing…' : editing ? 'Saving…' : 'Creating…'}
              // A credential is not ended without a question, as it is not replaced without one.
              onClick={() => formCheck.press(() => (typeChange?.credential ? setConfirmTypeChange(true) : runSave(save)))}
              title={proposeMode ? 'Ask for these changes — an approver applies them, or says why not' : undefined}
            >
              {proposeMode ? (editingProposal ? 'Update Your Proposal' : 'Propose a Change') : 'Save Gateway'}
            </ActionButton>
          }
        >
        <div className="form-group">
          <label className="form-label" htmlFor="gateway-name">Gateway Name <RequiredMark /></label>
          <input id="gateway-name" className="form-control" value={form.gateway_name} onChange={e => setForm(f => ({ ...f, gateway_name: e.target.value }))} placeholder="e.g. Sim_Gateway_Cell1_Machining" aria-required="true" {...fieldErrorProps(formCheck.errors.name, 'gateway-name-error', 'gateway-name-hint')} />
          <div id="gateway-name-hint" className="form-hint">
            A display label only — rename it freely. Heartbeats are matched on the Sparkplug ID, which is generated from the database key and never moves.
          </div>
          <FieldError id="gateway-name-error" error={formCheck.errors.name} />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="gateway-description">Description</label>
          <textarea
            id="gateway-description"
            className="form-control"
            rows={2}
            value={form.description || ''}
            onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
            placeholder="e.g. Panel-mounted IPC in the machining cell, north wall"
          />
          <div className="form-hint">
            Optional: a note for whoever comes to this next. Shown here, and served by i3X as the
            gateway's description; nothing acts on it.
          </div>
        </div>
        {/* One select over the legal states rather than two checkboxes, ahead of Location because
            it governs it. A proposal cannot change it, so a proposer reads it. */}
        {proposeMode ? (
          <StaticField label="Type" value={gatewayTypeLabel(formType)} reason={withheldFields.deployment} />
        ) : (
          <div className="form-group">
            <label className="form-label" htmlFor="gateway-type">Type</label>
            <select
              id="gateway-type"
              className="form-control"
              value={formType}
              onChange={e => setForm(f => ({
                ...f,
                ...gatewayTypeFields(e.target.value),
                // A simulated gateway cannot hold a cell, so it is cleared here, and its location is
                // shown as fixed.
                ...(e.target.value === GATEWAY_TYPES.SIMULATED
                  ? { cell_id: '', area_id: '', location_scope: SCOPE_CELL }
                  : {})
              }))}
              {...fieldErrorProps(formCheck.errors.type, 'gateway-type-error')}
            >
              {SELECTABLE_TYPES.map(t => (
                <option key={t} value={t}>{gatewayTypeLabel(t)}</option>
              ))}
            </select>
            {/* The consequence, said before it is chosen. */}
            <div className="form-hint">
              {gatewayTypeDescription(formType)}
              {remoteWithheld
                ? <> <strong className="gateway-withheld">This deployment cannot issue an install command or bundle yet:</strong> {enrolmentProblems.join('; ')}. A Remote gateway cannot be saved until it can. Host and Simulated gateways are unaffected.</>
                : !editing && formType === GATEWAY_TYPES.REMOTE
                  ? ' On save you will be given an install command, or a bundle, to run on that machine; it enrols itself and appears here as online.'
                  : !editing && formType === GATEWAY_TYPES.THIRD_PARTY
                  && ' On save you will be given its broker credential and every setting its edge node needs.'}
            </div>
            {/* What saving a new type ends, from the stored row, before Save is pressed. */}
            {typeChangeHint && (
              <div className={typeChange.setup || typeChange.credential ? 'form-hint hint-warning' : 'form-hint'}>
                {typeChangeHint}
              </div>
            )}
            <FieldError id="gateway-type-error" error={formCheck.errors.type} />
          </div>
        )}
        {/* One exclusive scope, then the cell or area it calls for. A simulated gateway's lane resolves
            ahead of any stored scope, so its place is fixed and drawn as it is in the drawer; the
            stored value is cleared only on the type change that would make it unsaveable. */}
        {!formAcceptsCell ? (
          <StaticField
            label="Location"
            value={`${gatewayTypeLabel(formType)} — no cell`}
            reason={`Decided by the gateway’s type. Its devices resolve to the ${gatewayTypeLabel(formType)} lane, which takes precedence over cell membership.`}
          />
        ) : (
          <div className="form-group">
            <label className="form-label">Location</label>
            <LocationPicker
              idPrefix="gateway"
              form={form}
              onChange={fields => setForm(f => ({ ...f, ...fields }))}
              cells={cells}
              areas={areas}
              cellEmptyLabel="— No cell assigned —"
              error={formCheck.errors.location}
            />

            <div className="form-hint">
              {form.location_scope === SCOPE_SITE_WIDE || form.location_scope === SCOPE_AREA_WIDE
                ? 'Devices set to Follow Gateway take this place with the gateway. A device with a place of its own keeps it, so a machine reached through a host-run connector can still be in a cell.'
                : form.cell_id
                  ? 'Devices served by this gateway that follow it appear under this cell. A device with a place of its own keeps it.'
                  : null}
            </div>
          </div>
        )}
        {editing && proposeMode && (
          <StaticField label="Sparkplug Group" value={form.sparkplug_group} mono copyable reason={withheldFields.sparkplug_group} />
        )}
        {editing && !proposeMode && (
          <div className="form-group">
            <label className="form-label" htmlFor="gateway-sparkplug-group">Sparkplug Group</label>
            <input
              id="gateway-sparkplug-group"
              className="form-control mono"
              value={form.sparkplug_group ?? ''}
              onChange={e => setForm(f => ({ ...f, sparkplug_group: e.target.value }))}
              {...fieldErrorProps(formCheck.errors.group, 'gateway-sparkplug-group-error')}
            />
            {offeredGroup && (
              <Tooltip text="The group this gateway was last seen publishing under">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm gateway-group-offer"
                  onClick={() => setForm(f => ({ ...f, sparkplug_group: offeredGroup }))}
                >
                  Use {offeredGroup}
                </button>
              </Tooltip>
            )}
            {/* What a change does, said before it is saved. The broker grants a gateway every group
                under its own node id, so only the edge node and the Directory are concerned. */}
            {groupFollowsTheNode ? (
              <div className="form-hint">
                The edge node already publishes under {form.sparkplug_group}, so saving makes the two
                agree and clears the warning. The gateway&rsquo;s Factory+ Directory address moves with it.
              </div>
            ) : groupChanged ? (
              <div className="form-hint hint-warning">
                Saving moves this gateway&rsquo;s Factory+ Directory address to {form.sparkplug_group},
                and the broker needs nothing. The edge node does not move with it:{' '}
                {editing.deployment === 'remote'
                  ? 'an enrolled Remote gateway keeps the group written into its flow until it is set up again or its flow is changed.'
                  : 'change the group on the edge node itself.'}{' '}
                Until it does, this page warns, and its Unified Namespace topics stay under the group it
                publishes under.
              </div>
            ) : (
              <div className="form-hint">
                The second level of every topic this gateway publishes, and half of its Factory+ Directory
                address.
              </div>
            )}
            <FieldError id="gateway-sparkplug-group-error" error={formCheck.errors.group} />
          </div>
        )}
        <div className="form-group">
          <label className="form-label" htmlFor="gateway-access-url">Gateway Access URL (Optional UI Console)</label>
          <input id="gateway-access-url" className="form-control" value={form.access_url || ''} onChange={e => setForm(f => ({ ...f, access_url: e.target.value }))} placeholder="e.g. http://localhost:1880" />
        </div>
        {proposeMode && (
          <div className="form-group">
            <label className="form-label" htmlFor="gw-propose-rationale">Why (optional)</label>
            <textarea
              id="gw-propose-rationale"
              className="form-control"
              rows={2}
              value={form.__rationale || ''}
              onChange={e => setForm(f => ({ ...f, __rationale: e.target.value }))}
              placeholder="e.g. this gateway moved to the finishing cell in March"
            />
          </div>
        )}
        </Modal>
      )}

      {/* Over the form, which stays open behind it, so Cancel goes back to the edit. */}
      {showForm && confirmTypeChange && typeChange && (
        <ConfirmModal
          title="Change Gateway Type"
          subject={editing.gateway_name}
          icon={<IconShieldAlert size={18} />}
          message={<>
            Saving <strong>{editing.gateway_name}</strong> as {gatewayTypeLabel(formType)} ends{' '}
            {holdsCredential === null ? 'any' : 'the'} broker credential{' '}
            {typeChange.toRemote ? 'it holds, and whatever uses it' : 'its appliance holds, and the appliance'} is
            cut off at once, as archiving would.
            {typeChange.setup && ' It also cancels the unused setup command.'}{' '}
            {typeChange.toRemote
              ? 'Once saved, set it up from its drawer: the appliance is issued a new credential when it enrols.'
              : 'Once saved, issue it a broker credential from its drawer.'}
          </>}
          confirmLabel="Change Type"
          pendingLabel="Saving…"
          onConfirm={saveEdit}
          onCancel={() => setConfirmTypeChange(false)}
        />
      )}

      {archiveTarget && (
        <ArchiveModal
          type="gateway" entityId={archiveTarget.gateway_id} displayName={archiveTarget.gateway_name}
          onArchive={archiveGateway} onCancel={() => setArchiveTarget(null)}
        />
      )}

      {restoreTarget && (
        <RestoreEntityModal
          type="gateway" name={restoreTarget.gateway_name}
          credentialRevoked={Boolean(restoreTarget.credential_revoked_at)}
          forgeArchived={Boolean(restoreTarget.forge_archived_at)}
          enrolled={hadEnrolled(restoreTarget)}
          onConfirm={() => restoreGateway(restoreTarget.gateway_id, restoreTarget.gateway_name)}
          onCancel={() => setRestoreTarget(null)}
        />
      )}

      {docsForGw && (
        <EntityLinksModal entityType="gateway" entityId={docsForGw.gateway_id} entityName={docsForGw.gateway_name} onClose={() => setDocsForGw(null)} showToast={showToast} hasPermission={hasPermission} />
      )}
      </div>

      <ContextPanel
        open={!!selected}
        onClose={() => setSelectedId(null)}
        type="GATEWAY"
        onCopy={showToast}
        alert={selected ? alertOf(selected, { banner: true }) : null}
        icon={<IconRadio size={16} />}
        title={selected?.gateway_name || ''}
        subtitle={selected && (
          <>
            <StatusBadge status={gatewayDisplayStatus(selected)} />
            <Badge tone={gatewayTypeTone(gatewayType(selected))} title={gatewayTypeDescription(gatewayType(selected))}>
              {gatewayTypeLabel(gatewayType(selected))}
            </Badge>
            {selected.is_archived && <ArchivedBadge title="Archived: out of service. Restore it below." />}
          </>
        )}
        warnings={selectedWarnings}
        recordId={selected && { label: 'Gateway UUID', value: selected.gateway_id }}
        description={selected && {
          value: selected.description,
          help: "Operator note. Shown here, and served by i3X as the gateway's description; nothing acts on it."
        }}
        fields={selected ? foldHealthRows([
          // The id it publishes under: what a Sparkplug trace or an MQTT subscription is keyed on.
          { label: 'Sparkplug Edge Node ID', value: selected.sparkplug_id || gatewaySparkplugId(selected.gateway_id), mono: true, copyable: true },
          (() => {
            // The group it last published under, else its own, as device_sparkplug_topics takes a
            // device's: ingestion accepts a node under any group, so the topic can be pasted into an
            // MQTT client. sparkplug_group is NOT NULL.
            const group = selected.observed_sparkplug_group || selected.sparkplug_group
            return {
              label: 'Sparkplug Topic Path',
              value: `spBv1.0/${group}/NDATA/${selected.sparkplug_id || gatewaySparkplugId(selected.gateway_id)}`,
              mono: true,
              copyable: true,
              help: group !== selected.sparkplug_group
                ? `The NDATA topic this edge node publishes on. It publishes under group ${group}; it is registered under ${selected.sparkplug_group}.`
                : 'The NDATA topic this edge node publishes on.'
            }
          })(),
          {
            label: 'Location',
            // A link when there is a cell or an area to open, the area as the Devices drawer draws
            // it. Site-Wide stays plain text. Same cases as the column, since a simulated gateway's
            // stored scope is inert.
            value: !gatewayAcceptsCell(selected)
              ? `${gatewayTypeLabel(gatewayType(selected))} — no cell`
              : selected.location_scope === SCOPE_SITE_WIDE
                ? 'Site-Wide'
                : selected.location_scope === SCOPE_AREA_WIDE
                  ? (
                    <div className="device-location">
                      <RecordChip
                        kind="areas"
                        to={areaUrl(selected.area_id)}
                        icon={<AreaIcon area={selectedArea} size={11} />}
                        name={selectedArea?.area_name || selected.area_id}
                      />
                      <span aria-hidden="true">›</span>
                      <span>Area-Wide</span>
                    </div>
                  )
                : selectedCell
                  ? (
                      <RecordChip
                        kind="cells"
                        to={cellUrl(selectedCell.cell_id)}
                        onNavigate={() => onSelectCell?.(selectedCell.cell_id)}
                        icon={<CellIcon cell={selectedCell} size={11} />}
                        name={selectedCell.cell_name}
                      />
                    )
                  : (selected.cell_id || null),
            help: !gatewayAcceptsCell(selected)
              ? `Its devices resolve to the ${gatewayTypeLabel(gatewayType(selected))} lane, which takes precedence over cell membership.`
              : selected.location_scope === SCOPE_SITE_WIDE
                ? 'A host-run or central connector serving the whole campus. Devices set to Follow Gateway are Site-Wide with it.'
                : selected.location_scope === SCOPE_AREA_WIDE
                  ? 'A connector serving one whole area. Devices set to Follow Gateway are Area-Wide in that area with it.'
                  : 'Devices served by this gateway resolve to this cell if they follow it, unless they have a place of their own.'
          },
          { label: 'Last Heartbeat', value: formatHeartbeat(selected.last_heartbeat), help: 'Age of the last NBIRTH/NDATA/NDEATH. STALE after 90 seconds of silence.' },
          // What the platform sees arriving from it, as against what it says about itself: absent
          // until the first read settles, then closed like the Health block.
          ...(arrivalsApply && arrivals ? [arrivalGroup(selected.gateway_id, arrivals)] : []),
          // What a Third-party gateway does not get, said rather than left as missing rows. No claim
          // about the root it holds: Aber cannot tell.
          ...(gatewayType(selected) === GATEWAY_TYPES.THIRD_PARTY ? [{
            label: 'Not Provided',
            value: 'No setup bundle, no forge repository, no flow drift check and no appliance health.',
            full: true,
            help: 'Aber does not manage the software on this edge node, so it sets nothing up there, '
              + 'keeps no flow for it and reads no health from it. The engineer who runs the node '
              + 'looks after those.'
          }] : []),
          // What enrolment and the forge write, so none waits for a health report: each shows
          // whenever it has a value.
          ...[
            {
              label: 'Bundle',
              value: selected.agent_version || null,
              help: 'The bundle version the appliance enrolled with, refreshed by every heartbeat '
                + 'that reports one, so an appliance upgraded in place shows its new version without '
                + 're-enrolling.'
            },
            // Where main is, as the forge reported it on the last push.
            {
              label: 'Committed',
              value: selected.forge_head_sha
                ? `${selected.forge_head_sha.slice(0, 12)} · ${formatHeartbeat(selected.forge_head_at)}`
                : null,
              help: 'The head of main in this gateway\'s repository, as the forge reported it on '
                + 'the last push'
                + (selected.forge_head_message ? `: "${selected.forge_head_message}"` : '')
                + (selected.forge_head_by ? ` by ${selected.forge_head_by}` : '')
                + '. The appliance deploys it on its next tick. Shown from the first push after '
                + 'the repository got its webhook.'
            },
            // What the appliance says it is running, from the head of its own branch. A digest that
            // differs from the heartbeat's is an edit made in the appliance's editor since the deploy.
            {
              label: 'Reported',
              value: selected.forge_appliance_sha
                ? [
                  `${selected.forge_appliance_sha.slice(0, 12)} · ${formatHeartbeat(selected.forge_appliance_at)}`,
                  flowEditedOnAppliance(selected) ? 'edited on the appliance' : null,
                ].filter(Boolean).join(' · ')
                : null,
              danger: flowEditedOnAppliance(selected) === true,
              help: 'The head of the appliance branch in this gateway\'s repository: the flow and '
                + 'the deploy record the appliance last pushed, which only its own key can do. '
                + '"edited on the appliance" means the running flow differs from the one the puller '
                + 'last deployed: somebody changed it in the appliance\'s editor, and the next '
                + 'approved deploy overwrites that. The repository panel links the forge\'s diff '
                + 'between the two branches. Shown once the appliance has pushed to its branch.'
            },
          ].filter(f => f.value !== null),
          // In place of the Reported row above, which holds nothing to show.
          ...(applianceReportMissing(selected) ? [missingReportGroup(selected.gateway_id, showToast)] : []),
          // What the appliance reports about itself, once `health_reported_at` is set: a gateway that
          // never reported would show a dozen rows of dashes. Current values only; the trend is in
          // Grafana's Gateway Fleet Health dashboard.
          ...(selected.health_reported_at ? [
            {
              label: 'Health Reported',
              value: formatHeartbeat(selected.health_reported_at),
              help: 'Age of the last heartbeat that carried appliance health. Separate from Last '
                + 'Heartbeat on purpose: a gateway can keep beating while its collector has stopped.'
            },
            {
              label: 'Runtime Uptime',
              value: formatUptime(selected.uptime_seconds),
              help: 'How long the appliance\'s Node-RED runtime has been up. PROCESS uptime, not '
                + 'host uptime: a restarted container resets it while the machine stays up.'
            },
            // The rows marked `health` fold into one closed Health block (foldHealthRows), whose
            // summary names the worst state; a row's colour and that summary come from the same
            // answer (gatewayHealthProblems).
            // The root this appliance holds, beside the one the platform publishes. Behind means it has
            // not converged since the root was re-issued.
            {
              label: 'CA Expires',
              health: true,
              value: [
                formatCertExpiry(selected.cert_expires_at),
                holdsOlderRoot(selected.cert_expires_at, enrolment?.ca?.not_after)
                  ? 'holds an older root' : null,
              ].filter(Boolean).join(' — ') || null,
              danger: rowTone(healthProblems, 'CA Expires') === TONE_DANGER,
              help: 'When the broker root THIS appliance trusts expires, as it reported. The '
                + 'platform publishes the current root to every appliance and each installs it at '
                + 'its next hourly convergence, so a gateway can be behind for an hour by design'
                + (enrolment?.ca?.not_after
                  ? `. The platform's root expires ${new Date(enrolment.ca.not_after).toISOString().slice(0, 10)}`
                  : '')
                + `. Grafana alerts at ${CERT_EXPIRY_WARN_DAYS} days.`
            },
            {
              label: 'Disk Free',
              health: true,
              value: formatBytes(selected.disk_free_bytes),
              danger: rowTone(healthProblems, 'Disk Free') === TONE_DANGER,
              warning: rowTone(healthProblems, 'Disk Free') === TONE_WARNING,
              help: 'Free space on the appliance\'s root filesystem, from node_exporter. An '
                + 'appliance that fills its disk stops publishing and reports nothing about why. '
                + 'Under 5 GiB reads amber and under 1 GiB red, as on Grafana\'s Gateway Fleet Health.'
            },
            {
              label: 'Memory Available',
              health: true,
              value: formatBytes(selected.mem_available_bytes),
              help: 'Host MemAvailable -- available rather than free, so it counts reclaimable '
                + 'cache. That is the number that predicts whether an allocation will succeed.'
            },
            {
              label: 'Load (1m)',
              health: true,
              value: selected.load_1m === null || selected.load_1m === undefined
                ? null
                : Number(selected.load_1m).toFixed(2),
              help: 'Host 1-minute load average. NOT normalised by core count -- compare this '
                + 'gateway against itself over time, not against another gateway.'
            },
            // The drift check: `flow_hash` (what the appliance last deployed) against
            // `forge_head_flow_sha256` (the head of main). Within the grace period of a push it is
            // the puller not having ticked yet; beyond that it is drift, and the appliance's
            // flow-sync log says why.
            {
              label: 'Flow',
              health: true,
              value: selected.flow_hash
                ? withCommand(
                  [selected.flow_hash.slice(0, 12), flowDriftLabel(flowDriftState(selected))].filter(Boolean).join(' · '),
                  rowTone(healthProblems, 'Flow') === TONE_DANGER && (
                    <ApplianceCommand drawer command={FLOW_SYNC_LOG} showToast={showToast}>
                      flow-sync&rsquo;s log says whether it refused the commit, and why. See <ApplianceCommandsHelp />.
                    </ApplianceCommand>
                  )
                )
                : null,
              danger: rowTone(healthProblems, 'Flow') === TONE_DANGER,
              help: 'First 12 characters of the SHA-256 of the flow this appliance last deployed, '
                + 'compared with the same digest at the head of main. "matches main" is '
                + 'convergence. "main moved, deploying" is a push younger than '
                + `${FLOW_DRIFT_GRACE_MS / 60000} minutes that the appliance has not pulled yet. `
                + '"differs from main" past that is drift: the appliance refused the commit or '
                + 'cannot reach the forge, and its flow-sync log says which. An edit made in the '
                + 'Node-RED editor is not reflected here; the next approved deploy overwrites it.'
            },
            // What the last hourly convergence did, from converged.json on the appliance branch: which
            // playbook version this appliance is on, so a fleet mid-rollout reads one gateway at a time.
            {
              label: 'Platform',
              health: true,
              // A refused run names no tag, so its outcome stands alone.
              value: withCommand(
                platformValue(
                  selected,
                  selected.forge_appliance_platform_tag || rowTone(healthProblems, 'Platform') === TONE_DANGER
                    ? [
                      selected.forge_appliance_platform_tag,
                      selected.forge_appliance_platform_outcome === 'converged'
                        ? `converged ${formatHeartbeat(selected.forge_appliance_converged_at)}`
                        : selected.forge_appliance_platform_outcome,
                    ].filter(Boolean).join(' · ')
                    : null,
                  canOpenForge
                ),
                rowTone(healthProblems, 'Platform') === TONE_DANGER && (
                  <ApplianceCommand drawer command={CONVERGE_JOURNAL} showToast={showToast}>
                    The last run&rsquo;s journal says why. See <ApplianceCommandsHelp />.
                  </ApplianceCommand>
                )
              ),
              danger: rowTone(healthProblems, 'Platform') === TONE_DANGER,
              help: 'The platform playbook tag this appliance last converged to, and how that run '
                + 'ended. It converges hourly and after boot. "failed" means ansible-pull did not '
                + 'complete and the timer will try again; the command under it, run on the '
                + 'appliance, says why. The tag is changed by a pull '
                + 'request on platform.yml in this gateway\'s repository, so a fleet mid-rollout '
                + 'shows different tags here. A release that "waits for approval" is one Aber has '
                + 'proposed there. Empty on an appliance that runs the bundle alone.'
            },
            // A bespoke adapter has no heartbeat of its own: a gateway whose adapter is crash-looping
            // still publishes and reads ONLINE, so this row is the only place it shows.
            {
              label: 'Custom',
              health: true,
              value: selected.forge_appliance_custom_outcome
                ? [
                  selected.forge_appliance_custom_outcome,
                  selected.forge_appliance_custom_revision
                    ? `at ${selected.forge_appliance_custom_revision.slice(0, 7)}`
                    : null,
                ].filter(Boolean).join(' ')
                : null,
              danger: rowTone(healthProblems, 'Custom') === TONE_DANGER,
              help: 'How this gateway\'s own custom.yml ended on the last convergence, and the '
                + 'commit it ran from. A gateway whose repository carries a playbook of its own -- '
                + 'a bespoke adapter for machinery no standard node reaches -- runs it after the '
                + 'platform playbook. "failed" is the adapter not running: the gateway keeps '
                + 'publishing everything else, so nothing else here turns amber. Empty when this '
                + 'repository carries no playbook of its own.'
            },
          ] : []),
          // A row this kind of gateway can never fill is not shown (NEVER_FILLED_ROWS): a Host
          // gateway has no appliance to report a disk, and a Third-party node reports no health.
        ].filter(f => gatewayShowsRow(selected, f.label)), healthProblems, `gateway-health-${selected.gateway_id}`) : []}
        actions={selected ? [
          // Ask the node to republish its birth certificate (`Node Control/Rebirth`): the only command
          // this dashboard sends. Not on an archived gateway, nor the Playback gateway, which hears an
          // NCMD only while a replay runs.
          !selected.is_archived && !selected.is_shadow && canManage && {
            label: 'Request Rebirth',
            icon: <IconRefreshCw size={13} />,
            // Withheld until the first birth: before it there is nothing to restate.
            disabled: selectedPending,
            title: selectedPending
              ? 'Available once this gateway has published: it has not sent a birth certificate yet, so there is none to restate.'
              : 'Ask this edge node to republish its birth certificate. Harmless — it restates '
              + 'the metric names and aliases it already publishes, and briefly appears in the live '
              + 'stream for every subscriber. The daemon sends it within a few seconds.',
            onClick: () => runRebirth(selected.gateway_id, async () => {
              try {
                await api.requestRebirth(selected.gateway_id)
                showToast(`Rebirth requested for '${selected.gateway_name}'. The daemon sends it within a few seconds.`, 'success', { to: gatewayUrl(selected.gateway_id) })
              } catch (err) {
                showToast(err.message, 'error')
              }
            }),
            pending: rebirthingId === selected.gateway_id,
            pendingLabel: 'Requesting…'
          },
          // Setup while it is unfinished, and Re-issue Setup for an appliance that enrolled and is not
          // online: one that never published, or one replaced or rebuilt. Absent once ONLINE, since
          // re-issuing revokes a working credential. Confirms first, unlike the dialog straight after
          // creation.
          offersSetup && {
            label: reissuesSetup ? 'Re-issue Setup' : 'Set Up Gateway',
            icon: <IconDownload size={13} />,
            primary: primaryAction === 'setup',
            // Withheld, not hidden, while the deployment cannot issue setup: the banner says why.
            disabled: enrolmentBlocked,
            onClick: () => setBundleForGw({ ...selected, confirmFirst: true }),
            title: enrolmentBlocked
              ? 'Remote gateways cannot be enrolled on this deployment yet'
              : reissuesSetup && selected.status === 'AWAITING_BIRTH'
                ? 'This appliance enrolled but has not published. Re-issuing revokes its broker credential at once.'
                : reissuesSetup
                  ? 'For an appliance that was replaced or rebuilt. Re-issuing revokes the broker credential the old one holds, at once.'
                  : 'Issue an install command, or a bundle, to set this gateway up on its appliance'
          },
          // Host, Simulated and Third-party gateways have no enrolment lifecycle. Not on an archived
          // gateway, since a credential issued then would resurrect the row. This is the only place a
          // password appears in the product.
          offersCredential && {
            label: 'Generate Broker Credential',
            icon: <IconLock size={13} />,
            primary: primaryAction === 'credential',
            onClick: () => setCredentialForGw({
              gateway_id: selected.gateway_id,
              gateway_name: selected.gateway_name,
              sparkplug_id: selected.sparkplug_id,
              sparkplug_group: selected.sparkplug_group,
              deployment: selected.deployment,
              is_shadow: selected.is_shadow
            }),
            title: gatewayType(selected) === GATEWAY_TYPES.THIRD_PARTY
              ? 'Issue this Third-party gateway a broker account, and show its password with every setting its edge node needs.'
              : 'Issue this Host or Simulated gateway a broker account and show its password. A Remote gateway enrols itself instead, and its credential never passes through a browser.'
          },
          offersShownCredential && {
            label: 'Show Broker Credential',
            icon: <IconEye size={13} />,
            onClick: () => setShownCredentialForGw({
              gateway_id: selected.gateway_id,
              gateway_name: selected.gateway_name,
              sparkplug_id: selected.sparkplug_id,
              sparkplug_group: selected.sparkplug_group,
              deployment: selected.deployment
            }),
            title: 'Show the password last issued to this gateway. Each showing is recorded in the Audit Trail.'
          },
          selected.access_url && {
            label: 'Launch UI', icon: <IconExternalLink size={13} />, href: selected.access_url, primary: primaryAction === 'launch',
            title: 'Open this gateway’s own console — Node-RED for a host-run connector, the appliance’s web UI for a Remote one'
          },
          // Restore replaces Edit on an archived gateway: editing one is refused anyway.
          selected.is_archived ? {
            label: 'Restore Gateway', icon: <IconRefreshCw size={13} />,
            onClick: () => setRestoreTarget(selected),
            disabled: !canArchive,
            primary: primaryAction === 'restore',
            title: !canArchive ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE) : 'Restore gateway back to active service'
          } : !selected.is_shadow && {
            // Not offered for the Playback gateway: three of the four Type options are refused on it.
            label: proposeMode ? 'Propose a Change' : 'Edit Details', icon: <IconPencil size={13} />,
            primary: primaryAction === 'edit',
            onClick: () => {
              const mine = proposeMode
                ? openProposals.find(pr => pr.entity_type === 'gateways' && pr.entity_id === selected.gateway_id)
                : null
              setEditingProposal(mine || null)
              // The picker wants '' for no area, not null.
              openForm(selected, { ...selected, area_id: selected.area_id || '', ...formFromPatch('gateway', mine?.patch) })
            },
            disabled: !canManage && !canPropose,
            title: proposeMode
              ? 'Ask for a change to this gateway — an approver applies it, or says why not'
              : !canManage && !canPropose
                ? requiresRolesTitle(PERMISSION_UUIDS.PROPOSAL_CREATE)
                : 'Edit gateway configuration'
          },
          // Withheld from a reader who may not open the Audit Trail page.
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: trailUrl(selected.gateway_id, 'GATEWAY'),
            onClick: () => onViewTrail?.(selected),
            title: 'Open the immutable audit trace for this gateway'
          },
          {
            label: 'Attached Links', icon: <IconBookOpen size={13} />,
            onClick: () => setDocsForGw(selected),
            title: 'Attach or edit links for this gateway — documents, an asset register, a file repository, any URL'
          },
          // Not offered for the Playback gateway, and the database refuses it too: playback would be
          // left with no edge node.
          !selected.is_archived && !selected.is_shadow && {
            label: 'Archive Gateway', icon: <IconArchive size={13} />,
            onClick: () => setArchiveTarget(selected),
            disabled: !canArchive,
            danger: true,
            title: !canArchive
              ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE)
              : 'Archive this gateway: its broker account is disabled and any unused setup token is burned'
          },
        ].filter(Boolean) : []}
        // With the metadata.
        beforeActions={selected && (
          <div>
            {/* The count leaves archived devices out, as the row's summary does; they are listed, flagged. */}
            <div className="context-panel-section-label">
              Devices ({selectedCounted.length})
              {arrivalsApply && arrivalsRead && selectedCounted.length > 0 && (
                <HelpTip text={ARRIVAL_HELP.last_reading} label="What the last reading beside each device means" size={11} />
              )}
            </div>
            {selectedDevices.length === 0
              ? <div className="context-field-empty" style={{ fontSize: '11px' }}>No devices assigned</div>
              : (
                /* Chips that navigate. The lifecycle state is a dot, since a status colour would
                   collide with `chip-link`'s hover. Once the readings are read, each chip has a row of
                   its own with the time of the device's last reading beside it. */
                <div className={`context-device-list${arrivalsRead ? ' context-device-list-readings' : ''}`}>
                  {selectedDevices.map(d => {
                    const alert = alertForDevice(alerts, d)
                    // The dot is a ring once the alert is acknowledged, filled while it is nobody's.
                    const chip = (
                      <RecordChip
                        key={d.asset_id}
                        kind="devices"
                        to={deviceUrl(d.asset_id)}
                        onNavigate={() => onSelectDevice?.(d.asset_id)}
                        name={d.asset_name}
                        note={deviceChipNote(d, alert)}
                        dot={deviceDotStyle(d, alert)}
                        flag={d.is_archived && 'ARCHIVED'}
                      />
                    )
                    if (!arrivalsApply || !arrivalsRead) return chip
                    const last = d.is_archived ? null : deviceLastReading(deviceReadings, d.asset_id)
                    return (
                      <div key={d.asset_id} className="context-device-row">
                        {chip}
                        {last && (
                          <Tooltip text={last.title}>
                            <span className={`context-device-last${last.kind === 'read' ? '' : ' context-field-empty'}`} tabIndex={0}>
                              {last.text}
                            </span>
                          </Tooltip>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

            {/* Withheld from an archived gateway; renders nothing for a role the forge would refuse. */}
            {!selected.is_archived && (
              <div style={{ marginTop: '14px' }}>
                <GatewayRepositoryPanel
                  gateway={selected}
                  canOpenForge={canOpenForge}
                />
              </div>
            )}

          </div>
        )}
      >
        {/* What Launch UI's editor asks for, closed. */}
        {hadEnrolled(selected) && (
          <FieldGroup key={selected.gateway_id} group={editorPasswordGroup(selected.gateway_id, showToast)} onCopy={showToast} />
        )}
        {/* The gateway's own alerts, not its devices'. */}
        {selected && (
          <SuppressionWindows
            kind="gateway"
            subjectId={selected.gateway_id}
            subjectName={selected.gateway_name}
            userRole={userRole}
            showToast={showToast}
            open={!!selected}
          />
        )}
      </ContextPanel>

      {shownCredentialForGw && (
        <ShowGatewayCredentialModal
          gateway={shownCredentialForGw}
          onClose={() => setShownCredentialForGw(null)}
          showToast={showToast}
        />
      )}

      {credentialForGw && (
        <GatewayCredentialModal
          gateway={credentialForGw}
          confirmFirst={credentialForGw.confirmFirst !== false}
          onClose={() => setCredentialForGw(null)}
          showToast={showToast}
        />
      )}

      {bundleForGw && (
        <GatewayBundleModal
          gateway={bundleForGw}
          confirmFirst={bundleForGw.confirmFirst}
          onClose={() => { setBundleForGw(null); load() }}
          showToast={showToast}
          // Whether this deployment can issue the install command. Null until asked: the bundle then.
          installer={enrolment?.installer || null}
        />
      )}
    </div>
  )
}
