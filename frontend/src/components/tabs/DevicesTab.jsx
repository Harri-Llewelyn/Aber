import { alertIndex, alertForDevice, alertState, statusSortRank } from '../../utils/alertSubjects'
import { AlertBadge } from '../common/AlertBadge'
import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { RouteLink } from '../common/RouteLink'
import { RecordChip } from '../common/RecordChip'
import { approvalsForUrl, areaUrl, automationsForEntityUrl, cellUrl, deviceHistoryUrl, deviceUrl, gatewayUrl, heldDeviceUrl, metricUrl, replayLaneUrl, schemaRejectionsUrl, schemaUrl, trailUrl } from '../../routes'
import { supabase } from '../../lib/supabaseClient'
import { api } from '../../api'
import { trackRequest } from '../../lib/apiActivity'
import { PERMISSION_UUIDS, REALTIME_ENABLED, refreshInterval } from '../../constants'
import { usePolling } from '../../hooks/usePolling'
import { requiresRolesTitle } from '../../hooks/usePermissions'
import { NO_VALUE, formatDateTime, formatRelative, plural } from '../../utils/format'
import { namesListed } from '../../utils/drawerWarnings'
import { useRealtimeTable } from '../../hooks/useRealtimeTable'
import { edgeFunctionErrorMessage } from '../../utils/edgeFunctionError'
import { describeAuthFailure } from '../../utils/sessionError'
import CopyableId from '../common/CopyableId'
import { deviceIds, deviceIdentifiers, sparkplugTopicField, sparkplugTopicIndex } from '../../utils/sparkplugId'
import { ActionButton } from '../common/ActionButton'
import { sameForm, useFormCheck } from '../../hooks/useFormCheck'
import { Badge, ArchivedBadge } from '../common/Badge'
import { ClearFilters } from '../common/ClearFilters'
import { EmptyState } from '../common/EmptyState'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { LoadingState } from '../common/LoadingState'
import { Modal } from '../common/Modal'
import { RequiredMark } from '../common/RequiredMark'
import { SchemaPicker } from '../common/SchemaPicker'
import { SearchInput } from '../common/SearchInput'
import { ColumnHeader, SortHeader } from '../common/SortHeader'
import { OverflowText } from '../common/OverflowText'
import { StaticField } from '../common/StaticField'
import { Tooltip } from '../common/Tooltip'
import { usePendingAction } from '../../hooks/usePendingAction'
import { TagList } from '../common/TagList'
import { gatewayDotStyle } from '../common/StatusBadge'
import { GATEWAY_STATUS_LABELS, gatewayDisplayStatus } from '../../utils/gatewayStatus'
import { Model3DUploader } from '../common/Model3DUploader'
import { QuarantinePayloadCell } from '../common/QuarantinePayloadCell'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { SuppressionWindows } from '../common/SuppressionWindows'
import { CardHeading } from '../common/CardHeading'
import { TabStrip } from '../common/TabStrip'
import { FiltersPopover } from '../common/FiltersPopover'
import { FilterDropdown, FilterList } from '../common/FilterChecklist'
import { devicesInGroupUrl } from '../../routes'
import { ApproveQuarantineModal } from '../modals/ApproveQuarantineModal'
import { ArchiveModal } from '../modals/ArchiveModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { RestoreEntityModal } from '../modals/RestoreEntityModal'
import { AssetConfigModal } from '../modals/AssetConfigModal'
import { DeviceExportModal } from '../modals/DeviceExportModal'
import { DeviceNameplateModal } from '../modals/DeviceNameplateModal'
import { EntityLinksModal } from '../modals/EntityLinksModal'
import { isProvisioningOverdue, isNeverSeen } from '../../utils/deviceProvisioning'
import {
  DEVICE_STATUS,
  deviceChipProps,
  deviceLifecycleStatus,
  deviceStatusBadge
} from '../../utils/deviceStatus'
import {
  SCOPE_GATEWAY, SCOPE_CELL, SCOPE_AREA_WIDE, SCOPE_SITE_WIDE, SOURCE_EXPLICIT, SOURCE_FOLLOWED_AREA, SOURCE_FOLLOWED_SITE,
  SOURCE_AREA_WIDE, SOURCE_SITE_WIDE, SOURCE_UNASSIGNED, NON_CELL_SOURCES,
  resolveDeviceLocation, needsCellAssignment, unassignedHint, followedPlaceFix, followedPlaceLine, isAreaWideSource, isFollowedSource, isSiteWideSource,
  normaliseScope, locationSourceLabel, gatewayAcceptsCell, noCellReason
} from '../../utils/cellResolution'
import { AreaIcon } from '../../utils/areaIcon'
import { CellIcon } from '../../utils/cellIcon'
import { unsBridgeOn, unsPathIndex } from '../../utils/unsPath'
import { unsTopicField, UnsRenameNote } from '../common/UnsPlace'
import { derivedValuesField } from '../common/DeviceDerivedValues'
import { LocationPicker, locationIncomplete } from '../common/LocationPicker'
import {
  schemaIdsForDevice, schemasForDevice, deviceTagList, deviceFindings, availableTags, UNMODELLED_TAG,
  outOfVocabularyMetrics, OUT_OF_VOCABULARY_TAG
} from '../../utils/deviceTags'
import { oldDevicesLinkChanges, STATUS_OUT_OF_VOCABULARY, STATUS_UNMODELLED } from '../../utils/devicesAddress'
import { assignableSchemas, isAssignableSchema } from '../../utils/schemaVersion'
import { HELD_AGAIN_ROW, isHeldAgain, isInQueue } from '../../utils/quarantineHold'
import { suggestMatches } from '../../utils/quarantineMatching'
import { patchFromForm, formFromPatch, submitProposal, nonProposableFields, proposalNotice } from '../../utils/proposeFromForm'
import { gatewayAcceptsDevices, noDeviceAssignmentReason } from '../../utils/gatewayType'
import {
  IconInbox,
  IconCpu,
  IconFileText,
  IconTag,
  IconPlus,
  IconPencil,
  IconArchive,
  IconRefreshCw,
  IconHistory,
  IconBookOpen,
  IconCube,
  IconAlertTriangle,
  IconCheck,
  IconPlay,
  IconDownload,
  IconTrash,
  IconChartLine,
  IconZap
} from '../common/Icons'
import { useArrivalSelection } from '../../hooks/useArrivalSelection'
import { navigate, queryOf, useUrl, useUrlList, useUrlState, useUrlTab, withQuery } from '../../hooks/useUrlState'
import {
  LIFECYCLE_ALIASES, LIFECYCLE_DEFAULT, LIFECYCLE_OPTIONS, LIFECYCLE_VALUES, applyFacets, lifecycleChanged, lifecycleOf
} from '../../utils/listFilters'
import { DEVICES_TABS } from '../../navigation'
import { useSortableRows } from '../../hooks/useTableSort'

// Sentinel values for the cell filter's two derived lanes. Prefixed so they can never collide
// with a cell UUID, and kept out of `cells` because neither lane is a row in that table.
const CELL_FILTER_UNASSIGNED = '__unassigned__'
const CELL_FILTER_SITE_WIDE = '__site_wide__'

/** No list filter chosen. */
const NONE = Object.freeze([])

/** The Status filter's values: a device can be several at once (offline and unmodelled). The last two are findings. */
const STATUS_OPTIONS = [
  { value: 'online', label: 'Online' },
  { value: 'offline', label: 'Offline / DDEATH' },
  { value: 'unborn', label: 'Awaiting first birth' },
  { value: 'overdue', label: 'Awaiting first birth (24h+)' },
  { value: STATUS_UNMODELLED, label: 'Publishing unmodelled metrics' },
  { value: STATUS_OUT_OF_VOCABULARY, label: 'Out of vocabulary' },
]
const STATUS_VALUES = STATUS_OPTIONS.map(o => o.value)

/** The Replay tab's Status values: a replay lane is never late with its first birth. */
const LANE_STATUS_OPTIONS = STATUS_OPTIONS.filter(o => o.value !== 'overdue')

/** Whether two lists of schema ids name the same schemas, in any order. */
const sameSchemaSet = (a, b) => a.length === b.length && a.every(id => b.includes(id))

/**
 * Whether a device matches the search, by everything an engineer might paste in: the friendly name,
 * the internal UUID (for log correlation), the issued Sparkplug id and the one it publishes under.
 */
const matchesSearch = (device, query) => !query || [device.asset_name, ...deviceIdentifiers(device)]
  .filter(Boolean).join(' ').toLowerCase().includes(query.toLowerCase())

/** The Schema Conformance choices, by the value stored, in the words the form shows. */
const CONFORMANCE_LABELS = {
  audit: 'Audit — record the violation, keep the reading',
  enforce: 'Enforce — record it and DROP the reading',
}

/** The three tabs, in order (navigation.jsx). The description is the tab's tooltip; the help page has the rest. */
export const VIEWS = DEVICES_TABS

/** The Quarantine table's sortable columns. A birth with no gateway name shows "—" and goes last. */
const QUARANTINE_SORT = {
  name: { type: 'text', value: q => q.asset_name },
  published_id: { type: 'text', value: q => q.reported_identity },
  gateway: { type: 'text', value: q => q.gateway_name },
  discovered_at: { type: 'time', value: q => q.discovered_at },
}

/**
 * A Quarantine row's drawer: every field the row has, each metric its birth declared, its suggested
 * match, and the row's acts. Approve & Onboard is in the row too while the card has room; Reject, or
 * Archive Device for a registered device held again, is here only. `item` is null while closed.
 */
function QuarantineDrawer({ item, suggestion, catalog, canApprove, canReject, canArchive, onApprove, onReject, onArchive, onSelectGateway, onClose, onCopy }) {
  const heldAgain = isHeldAgain(item)
  const declared = item?.reported_metrics || []
  const badge = item ? deviceStatusBadge(item) : null
  return (
    <ContextPanel
      open={!!item}
      onClose={onClose}
      type="DEVICE"
      onCopy={onCopy}
      icon={<IconCpu size={16} />}
      title={item?.asset_name || ''}
      subtitle={badge && <Badge tone={badge.tone} size="sm" title={badge.title}>{badge.label}</Badge>}
      warnings={item ? [
        item.quarantine_reason && { id: 'reason', tone: 'danger', text: item.quarantine_reason },
        suggestion && {
          id: 'match',
          tone: 'warning',
          text: (
            <>
              Possible match: <RouteLink to={deviceUrl(suggestion.candidateId)}>{suggestion.candidateName}</RouteLink>,
              a provisioned device awaiting its first birth ({suggestion.evidence}). Approve &amp; Onboard offers to merge the two.
            </>
          )
        },
      ] : []}
      recordId={item && { label: 'Device UUID', value: item.asset_id }}
      description={item && {
        value: item.description,
        help: "Operator note. Shown here, and served by i3X as the device's description; nothing acts on it."
      }}
      fields={item ? [
        { label: 'Published ID', value: item.reported_identity, mono: true, copyable: true, help: 'The Sparkplug B id the device published under.' },
        {
          label: 'Gateway',
          full: true,
          value: item.gateway_id ? (
            <RecordChip
              kind="gateways"
              to={gatewayUrl(item.gateway_id)}
              onNavigate={() => onSelectGateway?.(item.gateway_id)}
              name={item.gateway_name || item.gateway_id}
            />
          ) : null,
          help: heldAgain
            ? 'The gateway this registered device is on.'
            : 'The gateway its birth came through. Not set when that edge node is not registered.'
        },
        { label: 'Discovered At', value: formatDateTime(item.discovered_at), help: 'When the platform first heard from it.' },
        heldAgain && { label: 'Held Again', value: formatDateTime(item.requarantined_at), help: HELD_AGAIN_ROW },
        {
          // A name the catalog has is a link to its entry; any other is a name only.
          label: 'Payload',
          full: true,
          value: declared.length === 0 ? 'No metrics reported' : (
            <div className="context-device-list">
              {declared.map(name => {
                const metric = catalog.find(m => m.name === name)
                return metric ? (
                  <RecordChip key={name} kind="metric_catalog" to={metricUrl(metric.metric_uuid, metric.deprecated, !!metric.derivation)} name={name} />
                ) : (
                  <span key={name} className="chip"><OverflowText className="chip-name">{name}</OverflowText></span>
                )
              })}
            </div>
          ),
          help: 'The metrics the device declared in its Sparkplug B birth. One the catalog has opens on the Metrics page.'
        },
      ].filter(Boolean) : []}
      actions={item ? [
        {
          label: 'Approve & Onboard', icon: <IconCheck size={13} />,
          onClick: () => onApprove(item),
          primary: true,
          disabled: !canApprove,
          title: canApprove ? 'Name it, choose its gateway and location, and admit it' : requiresRolesTitle(PERMISSION_UUIDS.QUARANTINE_APPROVE)
        },
        // A registered device held again has Archive Device for Reject, which would take what is set on it.
        heldAgain ? {
          label: 'Archive Device', icon: <IconArchive size={13} />,
          onClick: () => onArchive(item),
          danger: true,
          disabled: !canArchive,
          title: canArchive ? 'Archive this device: take it out of commission' : requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE)
        } : {
          label: 'Reject', icon: <IconTrash size={13} />,
          onClick: () => onReject(item),
          danger: true,
          disabled: !canReject,
          title: canReject ? 'Delete this device. If it publishes again, it comes back to Quarantine' : requiresRolesTitle(PERMISSION_UUIDS.QUARANTINE_REJECT)
        },
      ] : []}
    />
  )
}

export function DevicesTab({ showToast, onSelectGateway, onSelectCell, onSelectArea, onSelectSchema, onViewTrail, onViewApprovals, hasPermission, userRole = null, activeAlerts = [], unmappedMetricsTo }) {
  /**
   * Which devices have an alert firing on them, via utils/alertSubjects.js so the Site Map, Cells and
   * Gateways resolve alerts the same way. A suppressed alert colours nothing, so only the drawer's
   * banner, which says it is suppressed, is handed one.
   */
  const alertsByDevice = React.useMemo(() => alertIndex(activeAlerts), [activeAlerts])
  const bannerAlerts = React.useMemo(() => alertIndex(activeAlerts, 'device', { suppressed: true }), [activeAlerts])

  const alertFor = React.useCallback(
    (device) => alertForDevice(alertsByDevice, device),
    [alertsByDevice]
  )

  const [assets, setAssets]     = useState([])
  const [cells, setCells]       = useState([])
  const [gateways, setGateways] = useState([])
  const [schemas, setSchemas]   = useState([])
  const [quarantine, setQuarantine] = useState([])
  const [loading, setLoading]   = useState(true)
  const [showForm, setShowForm] = useState(false)
  // A refusal of the form's save, shown in the dialog as the database or the function worded it.
  const [formError, setFormError] = useState(null)
  const [editing, setEditing]   = useState(null)
  const [approveItem, setApproveItem] = useState(null)
  // The quarantined device whose Reject dialog is open, and the archived one whose Restore is.
  const [rejectTarget, setRejectTarget] = useState(null)
  const [archiveTarget, setArchiveTarget] = useState(null)
  const [restoreTarget, setRestoreTarget] = useState(null)
  const [configAsset, setConfigAsset] = useState(null)
  const [nameplateFor, setNameplateFor] = useState(null)
  const [openProposals, setOpenProposals] = useState([])
  // The card's tab, in the path: `/devices`, `/devices/quarantine` or `/devices/replay`. A tab
  // change drops the query, so the filters and the drawer, which belong to that tab, go with it.
  const [view, setView, viewHref] = useUrlTab('devices', VIEWS.map(v => v.id), 'registered')
  // An ID, not the device object -- this page polls, so a captured object would freeze while the
  // row beside it kept updating. Resolved against `assets` every render, or against the queue on the
  // Quarantine tab, so a device let in or archived there closes its drawer. In the address as
  // `?device=`, so a link can open one device: a replay lane on the Replay tab, any other here.
  const [selectedId, setSelectedId] = useUrlState('device', '', {
    allowed: loading ? null : (view === 'quarantine' ? quarantine : assets.filter(a => Boolean(a.shadow_of) === (view === 'replay')))
      .map(a => a.asset_id)
  })
  const [docsForDevice, setDocsForDevice] = useState(null)
  // Bumped when EntityLinksModal closes; the telemetry and catalog read below keys on it, since a
  // document edit is a reasonable moment to re-read.
  const [docRefreshKey, setDocRefreshKey] = useState(0)
  // sparkplug_id -> { metric_name: last value }, for the Out-of-vocabulary finding. Keyed on the
  // issued id, as telemetry.asset_id is, never on the id a device publishes under.
  const [latestBySparkplugId, setLatestBySparkplugId] = useState(new Map())
  const [catalog, setCatalog] = useState([])
  // A device's metric groups are derived from its schemas (utils/deviceTags.js).
  // A new device follows its gateway, so it starts with no cell and no area of its own.
  const [blank]                 = useState({ asset_id: '', asset_name: '', active_gateway_id: '', schema_ids: [], cell_id: '', area_id: '', location_scope: SCOPE_GATEWAY })
  const [areas, setAreas]       = useState([])
  const [form, setForm]         = useState(blank)
  // What the form opened with.
  const [formOpened, setFormOpened] = useState(blank)
  const [lifecycle, setLifecycle] = useUrlList('lifecycle', LIFECYCLE_DEFAULT, { allowed: LIFECYCLE_VALUES, aliases: LIFECYCLE_ALIASES })
  // The device whose export dialog is open, or null.
  const [exportFor, setExportFor] = useState(null)
  // Whether the open device's 3D model dialog is open. Nothing of the model loads until it is.
  const [modelOpen, setModelOpen] = useState(false)
  // Each device's place in the Unified Namespace (utils/unsPath.js): undefined while the bridge is
  // off or before the first read, null when the read failed.
  const [unsPaths, setUnsPaths] = useState(undefined)
  // Each device's Sparkplug topic (utils/sparkplugId.js): undefined before the first read, null when
  // the read failed.
  const [sparkplugTopics, setSparkplugTopics] = useState(undefined)

  /**
   * Latest value per (device, metric), plus the catalog that says which values are legal. Outside
   * loadAll() because `telemetry_latest` is a view over the hypertable and neither side moves fast
   * enough for the 3s poll. Non-fatal: no telemetry loaded means no finding, not a clean bill.
   */
  useEffect(() => {
    let cancelled = false
    Promise.all([
      api.get('/api/v1/telemetry/latest?minutes=1440'),
      api.get('/api/v1/metric-catalog')
    ])
      .then(([rows, cat]) => {
        if (cancelled) return
        const byAsset = new Map()
        for (const row of rows || []) {
          const key = row.asset_id
          if (!byAsset.has(key)) byAsset.set(key, {})
          // telemetry_latest splits the value across three typed columns, as asset_config does.
          // `??` rather than `||`, so a legitimate 0 or false is not read as "no value".
          byAsset.get(key)[row.metric_name] =
            row.val_string ?? row.val_double ?? row.val_bool ?? null
        }
        setLatestBySparkplugId(byAsset)
        setCatalog(cat || [])
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [docRefreshKey])

  /**
   * A device row shaped for the edit form. `schema_ids` is every schema attached to it, so the
   * picker shows the whole set and saving writes it back as device_submodels rows.
   */
  const editFormFor = (device) => ({ ...device, schema_ids: schemaIdsForDevice(device) })

  // Every filter is a query parameter, so a filtered list can be linked to and survives a reload.
  // A drill-down from another page arrives as `?search=<id>` or `?schema=<uuid>`. Each list filter
  // holds several values, any of which a device may match (`?status=online,offline`).
  const [searchQuery, setSearchQuery] = useUrlState('search')
  const [schemaFilter, setSchemaFilter] = useUrlList('schema', NONE, { allowed: loading ? null : schemas.map(s => s.schema_uuid) })
  const [statusFilter, setStatusFilter] = useUrlList('status', NONE, { allowed: STATUS_VALUES })
  const [tagFilter, setTagFilter] = useUrlList('group')
  // An old `?type=` link, from when the Type filter held the findings, is rewritten once to the
  // Metric groups and Status filters (utils/devicesAddress.js).
  const url = useUrl()
  const oldLink = oldDevicesLinkChanges(queryOf(url))
  const oldLinkText = oldLink ? JSON.stringify(oldLink) : ''
  useEffect(() => {
    if (oldLinkText) navigate(withQuery(JSON.parse(oldLinkText)), { replace: true })
  }, [oldLinkText])
  const [gatewayFilter, setGatewayFilter] = useUrlList('gateway', NONE, { allowed: loading ? null : gateways.map(g => g.gateway_id) })
  const [cellFilter, setCellFilter] = useUrlList('cell', NONE, {
    allowed: loading ? null : [CELL_FILTER_UNASSIGNED, CELL_FILTER_SITE_WIDE, ...cells.map(c => c.cell_id)]
  })
  // The area a device is in: its cell's, or the one it or its gateway is Area-Wide in. The Areas
  // table's device count links here.
  const [areaFilter, setAreaFilter] = useUrlList('area', NONE, { allowed: loading ? null : areas.map(a => a.area_id) })
  const [attentionOnly, setAttentionOnly] = useUrlState('attention', false)
  // An old link that showed the replay lanes among the devices (`?replay=1`) opens the Replay tab,
  // which lists them now. The tab change drops the rest of its query.
  const oldLaneLink = view === 'registered' && queryOf(url).has('replay')
  useEffect(() => {
    if (oldLaneLink) setView('replay', { replace: true })
  }, [oldLaneLink, setView])

  const resetFilters = () => {
    setSearchQuery('')
    setSchemaFilter([])
    setStatusFilter([])
    setTagFilter([])
    setGatewayFilter([])
    setAreaFilter([])
    setCellFilter([])
    setAttentionOnly(false)
    setLifecycle(LIFECYCLE_DEFAULT)
  }

  // The Filters popover's own Clear: only the filters inside it, the schema hand-over included. The
  // Replay tab's popover holds Lifecycle and Status, so its Clear resets those two.
  const clearPopoverFilters = () => {
    setLifecycle(LIFECYCLE_DEFAULT)
    if (view === 'replay') {
      setStatusFilter([])
      return
    }
    setTagFilter([])
    setSchemaFilter([])
    setGatewayFilter([])
    setAreaFilter([])
    setCellFilter([])
  }

  const loadAll = useCallback(async (signal) => {
    try {
      const [a, c, g, s, ar, uns, topics] = await Promise.all([
        api.get('/api/v1/devices', { signal }),
        api.get('/api/v1/cells', { signal }),
        api.get('/api/v1/gateways', { signal }),
        api.get('/api/v1/schemas', { signal }),
        // Tolerated: without it the picker simply offers no Area-Wide entries.
        api.get('/api/v1/areas', { signal }).catch(() => []),
        // Read only while the bridge publishes; tolerated, and the drawer says it could not be read.
        unsBridgeOn() ? api.get('/api/v1/uns-paths', { signal }).catch(() => null) : undefined,
        // Tolerated: the drawer says the topic could not be read.
        api.get('/api/v1/sparkplug-topics', { signal }).catch(() => null),
      ])
      setAssets(a); setCells(c); setGateways(g); setSchemas(s); setAreas(ar)
      setUnsPaths(uns === undefined ? undefined : unsPathIndex(uns))
      setSparkplugTopics(sparkplugTopicIndex(topics))

      try {
        const q = await api.get('/api/v1/quarantine', { signal })
        setQuarantine(q)
      } catch (qErr) {
        if (qErr.name !== 'AbortError') {
          setQuarantine([])
        }
      }

      /* Open proposals on these machines, so a device can say what is waiting on it. RLS decides
         what comes back. Tolerated rather than required, so the page loads if the endpoint fails. */
      try {
        const proposals = await api.get('/api/v1/proposals', { signal })
        setOpenProposals((proposals || []).filter(pr => pr.status === 'open'))
      } catch (pErr) {
        if (pErr.name !== 'AbortError') setOpenProposals([])
      }
      setLoading(false)
    } catch (err) {
      if (err.name !== 'AbortError') {
        setLoading(false)
      }
      throw err
    }
  }, [])

  // Reconciliation loop, not the primary refresh -- see useRealtimeTable for why polling stays.
  usePolling(loadAll, refreshInterval())
  // The Quarantine queue is a filtered view of `devices`; `cells` is watched because each row
  // shows its resolved cell.
  useRealtimeTable(['devices', 'gateways', 'cells'], loadAll, { enabled: REALTIME_ENABLED })

  const save = async () => {
    setFormError(null)
    try {
      const payload = {
        asset_name: form.asset_name,
        description: form.description || '',
        active_gateway_id: form.active_gateway_id || null,
        // '' is no cell or area, which api.js turns into NULL. All three keys are always sent
        // because the form always shows the one picker that sets them.
        cell_id: form.cell_id || '',
        area_id: form.area_id || '',
        location_scope: form.location_scope || SCOPE_GATEWAY,
      }
      // Edit only: a device being created takes the column's default rather than an explicit
      // 'audit'.
      if (editing) payload.conformance_policy = form.conformance_policy || 'audit'

      /* The fork is here and nowhere else: fields and validation are shared, and only the last step
         differs by who is asking. */
      if (proposeMode) {
        if (!editing) throw new Error(`${requiresRolesTitle(PERMISSION_UUIDS.DEVICE_MANAGE)} to register a device.`)
        const patch = patchFromForm('device', editFormFor(editing), form)
        const filed = await submitProposal({
          kind: 'device',
          entityId: editing.asset_id,
          patch,
          rationale: form.__rationale,
          proposalId: editingProposal?.id
        })
        setShowForm(false); setEditingProposal(null); loadAll()
        const { msg, to } = proposalNotice(editing.asset_name, filed?.id ?? editingProposal?.id, !!editingProposal)
        showToast(msg, 'success', { to })
        return
      }

      // Schemas are written after the device, through set_device_schemas(), and only when the set
      // changed, so saving a rename writes no schema rows.
      const schemaIds = form.schema_ids || []
      let deviceId = editing?.asset_id
      if (editing) {
        await api.put(`/api/v1/devices/${editing.asset_id}`, payload)
        if (!sameSchemaSet(schemaIds, schemaIdsForDevice(editing))) {
          await api.put(`/api/v1/devices/${editing.asset_id}/schemas`, { schema_ids: schemaIds })
        }
      } else {
        // No asset_id: the devices table generates the UUID (gen_random_uuid()).
        const created = await api.post('/api/v1/devices', payload)
        deviceId = created.id
        if (schemaIds.length > 0) {
          try {
            await api.put(`/api/v1/devices/${created.id}/schemas`, { schema_ids: schemaIds })
          } catch (e) {
            // The device exists now, so the form closes: saving it again would create a second one.
            setShowForm(false); loadAll()
            showToast(`Device '${payload.asset_name}' created, but its schemas were not attached (${e.message}). Open Edit Details to attach them.`, 'error', { to: deviceUrl(deviceId) })
            return
          }
        }
      }
      setShowForm(false); loadAll()
      showToast(`Device '${payload.asset_name}' ${editing ? 'saved' : 'created'}`, 'success', { to: deviceUrl(deviceId) })
    } catch (e) { setFormError(e.message) }
  }

  const closeForm = () => { setShowForm(false); setEditingProposal(null); setFormError(null) }

  /** Tick or untick one schema in the form's set. */
  const toggleSchema = (schemaId) => setForm(f => {
    const current = f.schema_ids || []
    return {
      ...f,
      schema_ids: current.includes(schemaId) ? current.filter(id => id !== schemaId) : [...current, schemaId]
    }
  })

  /** Archived versions are not offered, except one this device already carries. The database refuses the write as well. */
  const offeredSchemas = useMemo(
    () => assignableSchemas(schemas, editing ? schemaIdsForDevice(editing) : []),
    [schemas, editing]
  )

  /** The schema rows the form has ticked: what the device will be judged against once saved. */
  const formSchemas = schemas.filter(s => (form.schema_ids || []).includes(s.schema_uuid))
  const formGroups = deviceTagList(editing, formSchemas)

  // In-flight state for the form. Reject's and Restore's are their dialogs'.
  const [saving, runSave] = usePendingAction()

  // Approve and merge are run from ApproveQuarantineModal, which shows a refusal as it was worded.
  const approveQuarantine = async (assetId, body) => {
    const targetGateway = body?.active_gateway_id || body?.gateway_id || null

    // trackRequest, because this calls the edge function on the supabase client directly and
    // bypasses the `api` wrapper that feeds the activity line.
    const { data, error } = await trackRequest(() => supabase.functions.invoke('approve-quarantine', {
      // `asset_name` is the operator's correction to the announced label. `cell_id` and
      // `location_scope` are the modal's location answer; '' is no cell, and the edge function
      // writes NULL for it.
      body: {
        device_id: assetId,
        gateway_id: targetGateway,
        asset_name: body?.asset_name,
        cell_id: body?.cell_id ?? '',
        area_id: body?.area_id ?? '',
        location_scope: body?.location_scope || SCOPE_GATEWAY
      }
    }))

    if (error) {
      // error.message is always generic on a non-2xx; the real reason (e.g.
      // "Forbidden: Insufficient privileges") lives in the response body.
      const detail = await edgeFunctionErrorMessage(error, 'Quarantine approval denied or failed')
      // Edge functions validate the session with the auth server, so a session PostgREST still
      // accepts first shows up as dead here. Sign out rather than stay half-authenticated.
      throw new Error(await describeAuthFailure(detail, detail))
    }

    if (!data?.success) throw new Error(data?.error || 'Quarantine approval failed')

    setApproveItem(null)
    loadAll()
    // Report the friendly name, not the UUID the edge function is addressed by.
    showToast(`Device '${approveItem?.asset_name || assetId}' approved and onboarded`, 'success', { to: deviceUrl(assetId) })
  }

  const mergeQuarantine = async (assetId, candidateId) => {
    // Tracked for the same reason as approveQuarantine above.
    const { data, error } = await trackRequest(() => supabase.functions.invoke('approve-quarantine', {
      body: { device_id: assetId, merge_into_device_id: candidateId }
    }))

    if (error) {
      const detail = await edgeFunctionErrorMessage(error, 'Quarantine match acceptance denied or failed')
      throw new Error(await describeAuthFailure(detail, detail))
    }

    if (!data?.success) throw new Error(data?.error || 'Quarantine match acceptance failed')

    setApproveItem(null)
    loadAll()
    showToast(`Device '${approveItem?.asset_name || assetId}' matched and merged into the provisioned device`, 'success', { to: deviceUrl(candidateId) })
  }

  // Reject, Archive and Restore are run from a ConfirmModal, which closes only once the act has
  // succeeded and otherwise shows the refusal in the dialog.
  const rejectQuarantine = async (item) => {
    await api.post(`/api/v1/quarantine/${item.asset_id}/reject`, {})
    setRejectTarget(null); loadAll()
    showToast(`Quarantined device '${item.asset_name}' rejected`, 'success')
  }

  const archiveDevice = async (days) => {
    await api.post(`/api/v1/devices/${archiveTarget.asset_id}/archive`, { auto_delete_days: days })
    setArchiveTarget(null); loadAll()
    showToast(`Device '${archiveTarget.asset_name}' archived`, 'success', { to: deviceUrl(archiveTarget.asset_id) })
  }

  // A device archived while it was held goes back to the Quarantine queue, and the toast says so; its
  // link lands there, as any arrival at a device in the queue does.
  const restoreDevice = async (device) => {
    await api.post(`/api/v1/devices/${device.asset_id}/restore`, {})
    setRestoreTarget(null); loadAll()
    const where = device.is_quarantined ? 'to the Quarantine queue' : 'to active service'
    showToast(`Device '${device.asset_name}' restored ${where}`, 'success', { to: deviceUrl(device.asset_id) })
  }

  const canApprove = hasPermission(PERMISSION_UUIDS.QUARANTINE_APPROVE)
  const canReject  = hasPermission(PERMISSION_UUIDS.QUARANTINE_REJECT)
  const canManage  = hasPermission(PERMISSION_UUIDS.DEVICE_MANAGE)
  const canArchive = hasPermission(PERMISSION_UUIDS.ARCHIVE_MANAGE)
  const canPropose = hasPermission(PERMISSION_UUIDS.PROPOSAL_CREATE)

  /* The form ends in a proposal rather than a write for somebody who may not make the change.
     Derived, never stored, so it cannot disagree with the permission. `editingProposal` is the open
     proposal this form adds to: one open proposal per asset per person, so a second change extends
     the first. */
  const proposeMode = !canManage && canPropose

  // The change to Enforce, not the state: what Enforce discards cannot be fetched back.
  const startsEnforcing = form.conformance_policy === 'enforce'
    && editing?.conformance_policy !== 'enforce'
    && formSchemas.length > 0

  const [editingProposal, setEditingProposal] = useState(null)

  // The database refuses Area-Wide with no area and a cell scope with no cell; it would take an empty
  // name, which every list would then show as a blank row. A proposal of nothing is refused too, so one
  // not filed yet is held to what it would change.
  const formCheck = useFormCheck({
    name: { id: 'device-name', missing: !(form.asset_name || '').trim() && 'Give the device a name' },
    location: {
      id: form.location_scope === SCOPE_AREA_WIDE ? 'device-area' : 'device-cell',
      missing: locationIncomplete(form, { cellRequired: true })
        && (form.location_scope === SCOPE_AREA_WIDE ? 'Choose which area the device serves' : 'Choose which cell the device is in'),
    },
  }, {
    unchanged: !!editing && (proposeMode && !editingProposal
      ? Object.keys(patchFromForm('device', editFormFor(editing), form)).length === 0
      : sameForm(formOpened, form)),
  })
  const openForm = (device, seed) => {
    setEditing(device); setForm(seed); setFormOpened(seed); formCheck.reset(); setShowForm(true)
  }

  const withheldFields = nonProposableFields('device')
  const canReadTrail = hasPermission(PERMISSION_UUIDS.AUDIT_TRAIL_READ)

  // The devices whose Out of vocabulary tag has a SCHEMA_REJECTION row to link to. Asked once per
  // device that carries the tag, and only of a role that may read the Audit Trail.
  const outOfVocabularyIds = useMemo(() => (canReadTrail
    ? assets.filter(a => outOfVocabularyMetrics(latestBySparkplugId.get(deviceIds(a).issued), catalog).length > 0)
      .map(a => a.asset_id).sort().join(',')
    : ''), [canReadTrail, assets, latestBySparkplugId, catalog])
  const [rejectedIds, setRejectedIds] = useState(() => new Set())
  useEffect(() => {
    const ids = outOfVocabularyIds ? outOfVocabularyIds.split(',') : []
    if (ids.length === 0) { setRejectedIds(new Set()); return undefined }
    let cancelled = false
    // One question per device, limit 1: a shared page of the newest rows could be filled by one
    // device and hide another's.
    Promise.all(ids.map(id =>
      api.get(`/api/v1/audit-trail?limit=1&action=SCHEMA_REJECTION&entity_ids=${encodeURIComponent(id)}`)
        .then(rows => (rows?.length ? id : null))
        .catch(() => null)))
      .then(found => { if (!cancelled) setRejectedIds(new Set(found.filter(Boolean))) })
    return () => { cancelled = true }
  }, [outOfVocabularyIds])

  // The findings against a device, each with its metrics: Unmodelled (declared at the last birth,
  // outside its schemas) and Out of vocabulary (a last value outside its permitted values). Derived,
  // so adding the metric to the schema clears the first on the next poll. See utils/deviceTags.js.
  const findingsFor = useCallback(
    (a) => deviceFindings(a, schemasForDevice(a, schemas), latestBySparkplugId.get(deviceIds(a).issued) || null, catalog),
    [schemas, latestBySparkplugId, catalog]
  )

  /** What a finding says of `listed`, its metrics: all of them, or the first few. */
  const findingText = (finding, listed) => (finding.tag === UNMODELLED_TAG
    ? `Declared at its last birth but not in the device's schemas: ${listed}`
    : `Last value outside the permitted values: ${listed}`)
  const findingMetrics = (finding) =>
    finding.metrics.map(m => (finding.tag === UNMODELLED_TAG ? m.name : `${m.name} = ${m.value}`))
  const findingLinks = (a, finding) => finding.tag !== UNMODELLED_TAG && rejectedIds.has(a.asset_id)

  /**
   * A finding as a warning badge, in the roster's Status cell and the drawer's subtitle. Its hover
   * text lists the metrics; Unmodelled shows their count. Out of vocabulary links to the device's
   * schema rejections where the Audit Trail holds one.
   */
  const findingBadge = (a, finding) => {
    const unmodelled = finding.tag === UNMODELLED_TAG
    const linked = findingLinks(a, finding)
    const title = findingText(finding, findingMetrics(finding).join(', ')) + (unmodelled ? '' : '.')
      + (linked ? " Opens this device's schema rejections in the Audit Trail." : '')
    return (
      <Badge key={finding.tag} tone="warning" size="sm" icon={<IconAlertTriangle size={10} />} title={title}>
        {unmodelled
          ? `${finding.tag} (${finding.metrics.length})`
          : linked
            ? <RouteLink className="count-link" to={schemaRejectionsUrl(a.asset_id)}>{finding.tag}</RouteLink>
            : finding.tag}
      </Badge>
    )
  }

  /**
   * A device's Status cell, one line of badges so a row is no taller for an alert or a finding: a
   * firing or acknowledged alert first, then its lifecycle state, or ARCHIVED, and its findings, as many
   * whole as the column has room for, and "and N more" opening the device's drawer, which says each. The Registered and
   * Replay tables draw it, resolved by utils/deviceStatus.js, so the cell, the drawer and the Site
   * Map chip agree. `lane`: the row is a replay lane's, whose drawer is on the Replay tab.
   */
  const statusCell = (a, { lane = false } = {}) => {
    const findingTags = findingsFor(a).map(finding => ({ key: finding.tag, label: finding.tag, chip: findingBadge(a, finding) }))
    const more = {
      to: lane ? replayLaneUrl(a.asset_id) : deviceUrl(a.asset_id, a.is_archived),
      title: `Open ${a.asset_name}'s details, which say its state, its alert and its findings`,
      onNavigate: () => setSelectedId(a.asset_id),
    }
    if (a.is_archived) {
      return <TagList line more={more} tags={[{ key: 'state', label: 'ARCHIVED', chip: <ArchivedBadge size="sm" /> }, ...findingTags]} />
    }
    const badge = deviceStatusBadge(a)
    const alert = alertFor(a)
    // AlertBadge draws an alert firing or acknowledged, and nothing for one a window suppressed.
    const alerting = ['alert', 'acknowledged'].includes(alertState(alert))
    return (
      <TagList
        line
        more={more}
        tags={[
          {
            key: 'state',
            label: badge.label,
            // The triangle replaces the dot only once the wait is overdue: a device registered a
            // minute ago is not a fault.
            chip: (
              <Badge
                tone={badge.tone}
                size="sm"
                dot={!badge.overdue}
                icon={badge.overdue ? <IconAlertTriangle size={11} /> : undefined}
                title={badge.title}
              >
                {badge.label}
              </Badge>
            ),
          },
          // The alert sits beside the lifecycle state, not instead of it, and goes first: at a 342px
          // card the line has room for one badge and "and N more", and the alert is the exception.
          alerting && { key: 'alert', label: alert.alert_name, chip: <AlertBadge alert={alert} />, priority: true },
          // The findings follow the state and the alert: they are facts about the device's data,
          // not about the connection.
          ...findingTags,
        ]}
      />
    )
  }

  // Indexes for the three lookups that run per device row, memoised so they survive renders that
  // changed no list.
  const gatewayById = useMemo(
    () => new Map(gateways.map(g => [g.gateway_id, g])),
    [gateways]
  )
  const cellById = useMemo(
    () => new Map(cells.map(c => [c.cell_id, c])),
    [cells]
  )
  const areaById = useMemo(
    () => new Map(areas.map(ar => [ar.area_id, ar])),
    [areas]
  )

  /**
   * A device's metric groups as tags in their own case, each a link that sets the Metric groups filter
   * to that group alone, as a record's chip opens one record. Names, not records and not states, so no
   * icon and no dot. `onPick` follows the filter's change: the drawer closes onto the list. A replay
   * lane's, on the Replay tab, which has no such filter, opens the Registered tab filtered to it.
   */
  const metricGroupTags = (device, onPick) => deviceTagList(device, schemasForDevice(device, schemas))
    .map(tag => ({
      key: tag,
      label: tag,
      chip: (
        <RecordChip
          icon={null}
          to={devicesInGroupUrl(tag)}
          name={tag}
          title={`Show the devices in ${tag}`}
          onNavigate={view === 'replay' ? undefined : () => { setTagFilter([tag]); onPick?.() }}
        />
      ),
    }))

  /**
   * The gateway serving a device, as a chip that opens it on the Gateways page, its live status the
   * dot and the tooltip's words: the roster's Gateway column and the drawer's Serving Gateway.
   */
  const gatewayChip = (device) => {
    const gw = gatewayById.get(device.active_gateway_id) || null
    const status = gw && !gw.is_archived ? gatewayDisplayStatus(gw) : null
    return (
      <RecordChip
        kind="gateways"
        to={gatewayUrl(device.active_gateway_id)}
        onNavigate={() => onSelectGateway?.(device.active_gateway_id)}
        name={gw?.gateway_name || device.gateway_name || device.active_gateway_id}
        dot={status ? gatewayDotStyle(status) : gw && { background: 'var(--text-muted)' }}
        note={status && `Its status is ${GATEWAY_STATUS_LABELS[status] ?? status}.`}
        flag={gw?.is_archived && { text: 'ARCHIVED', tone: 'warning' }}
      />
    )
  }

  // A device an operator needs to act on: quarantined, past its provisioning window with no birth
  // (24h+), carrying a finding (unmodelled metrics, a value out of vocabulary), or with a location
  // finding. No device resolves to an archived cell: the database refuses the archive while one does.
  const needsAttention = useCallback((a) =>
    isInQueue(a) || isProvisioningOverdue(a) || findingsFor(a).length > 0 ||
    // Location findings. Unassigned is the work queue that should drain; a mismatch is "this
    // resolved to something, but look at it".
    needsCellAssignment(a, gatewayById.get(a.active_gateway_id) || null) ||
    a.cell_mismatch, [findingsFor, gatewayById])

  /**
   * The statuses a device is in, as the Status filter offers them. Through the shared helper, not a
   * literal comparison, so a row with a null status lands in the same lane the badge draws it in.
   * "Never seen" is distinct from offline: the row exists but no DBIRTH has ever arrived, and
   * "Offline / DDEATH" is a claim about something the device sent.
   */
  const statusesOf = useCallback((a) => {
    const findings = findingsFor(a).map(f => f.tag)
    return [
      deviceLifecycleStatus(a) === DEVICE_STATUS.ONLINE && !a.is_archived && 'online',
      deviceLifecycleStatus(a) === DEVICE_STATUS.OFFLINE && !isNeverSeen(a) && 'offline',
      isNeverSeen(a) && 'unborn',
      isProvisioningOverdue(a) && 'overdue',
      findings.includes(UNMODELLED_TAG) && STATUS_UNMODELLED,
      findings.includes(OUT_OF_VOCABULARY_TAG) && STATUS_OUT_OF_VOCABULARY,
    ].filter(Boolean)
  }, [findingsFor])

  /**
   * The cell lanes a device is in: its RESOLVED cell, not the explicit override, or every device that
   * follows its gateway would be hidden; and Unassigned and Site-Wide, which are lanes rather than
   * rows in `cells`. A device behind a Site-Wide gateway is in the Site-Wide lane.
   */
  const cellLanesOf = useCallback((a) => [
    needsCellAssignment(a, gatewayById.get(a.active_gateway_id) || null) && CELL_FILTER_UNASSIGNED,
    isSiteWideSource(a.location_source) && CELL_FILTER_SITE_WIDE,
    a.effective_cell_id,
  ].filter(Boolean), [gatewayById])

  // Memoised: the facets resolve schemas, tags, gateway and cell for every device, and this
  // component re-renders on any of thirty pieces of state. The dependency list is the contract:
  // miss a value the facets read and that filter stops responding. Each list filter is any of its
  // values; the filters combine with AND, and each value's count is over what the others let through.
  const { rows: matchingAssets, counts: facetCounts } = useMemo(() => applyFacets(assets, [
    { key: 'lifecycle', chosen: lifecycle, values: lifecycleOf },
    // Matches any attached schema, so a device carrying several is found by each of them.
    { key: 'schema', chosen: schemaFilter, values: a => schemasForDevice(a, schemas).map(sc => sc.schema_uuid) },
    { key: 'group', chosen: tagFilter, values: a => deviceTagList(a, schemasForDevice(a, schemas)) },
    { key: 'gateway', chosen: gatewayFilter, values: a => [a.active_gateway_id || ''] },
    { key: 'area', chosen: areaFilter, values: a => (a.effective_area_id ? [a.effective_area_id] : []) },
    { key: 'cell', chosen: cellFilter, values: cellLanesOf },
    { key: 'status', chosen: statusFilter, values: statusesOf },
    // A facet, so the button's count is this facet's own: what pressing it shows, over what every
    // other filter lets through.
    { key: 'attention', chosen: attentionOnly ? [true] : [], values: a => (needsAttention(a) ? [true] : []) },
  ], (a) => {
    // A device in the Quarantine queue belongs to its tab and nowhere else; an archived one is listed
    // with the archived. The two lists come from different sources, so the separation is enforced here.
    if (isInQueue(a)) return false
    // A replay lane is the Replay tab's, so no filter here counts one: `ensure_shadow_devices()`
    // mints one per captured device when a playback starts.
    if (a.shadow_of) return false
    return matchesSearch(a, searchQuery)
  }), [
    assets, lifecycle, schemaFilter, schemas, tagFilter, gatewayFilter, areaFilter, cellFilter, cellLanesOf,
    statusFilter, statusesOf, attentionOnly, needsAttention, searchQuery,
  ])

  // The Replay tab's rows: the lanes, by the search and the two filters in its Filters panel. A lane
  // is never late with its first birth (utils/deviceProvisioning.js), so its Status offers no 24h+.
  const { rows: matchingLanes, counts: laneCounts } = useMemo(() => applyFacets(assets, [
    { key: 'lifecycle', chosen: lifecycle, values: lifecycleOf },
    { key: 'status', chosen: statusFilter, values: statusesOf },
  ], (a) => !!a.shadow_of && !isInQueue(a) && matchesSearch(a, searchQuery)),
  [assets, lifecycle, statusFilter, statusesOf, searchQuery])

  // Each column sorts on what its cell shows. Status puts a firing alert first, the worst severity
  // first, then an acknowledged one, then the lifecycle badge (statusSortRank(), as Gateways sorts);
  // a suppressed alert is no alert. An archived device has no lifecycle state (archived is its own
  // axis, utils/deviceStatus.js), so it goes last either way, as does a device with no modelled group,
  // no cell resolved or no gateway. Gateway sorts by the gateway's name.
  const rosterSortColumns = useMemo(() => ({
    name: { type: 'text', value: a => a.asset_name },
    gateway: {
      type: 'text',
      value: a => (a.active_gateway_id ? gatewayById.get(a.active_gateway_id)?.gateway_name || a.gateway_name || null : null)
    },
    status: {
      type: 'rank',
      value: a => (a.is_archived ? null : statusSortRank(alertFor(a), deviceStatusBadge(a).tone))
    },
    group: {
      type: 'text',
      value: a => deviceTagList(a, schemasForDevice(a, schemas)).join(', ')
    },
    cell: {
      type: 'text',
      value: a => (NON_CELL_SOURCES.has(a.location_source)
        ? locationSourceLabel(a.location_source)
        : cellById.get(a.effective_cell_id)?.cell_name || null)
    }
  }), [alertFor, schemas, cellById, gatewayById])
  const [filteredAssets, rosterSort] = useSortableRows(matchingAssets, rosterSortColumns, { active: view === 'registered' })
  const [quarantineRows, quarantineSort] = useSortableRows(quarantine, QUARANTINE_SORT, { active: view === 'quarantine' })

  // The device each replay lane plays back, by its `shadow_of`: the Replay tab's Machine column.
  const deviceById = useMemo(() => new Map(assets.map(a => [a.asset_id, a])), [assets])
  const machineOf = useCallback((lane) => deviceById.get(lane.shadow_of) || null, [deviceById])
  // The Replay tab sorts as the roster does; Machine by the machine's name.
  const laneSortColumns = useMemo(() => ({
    name: rosterSortColumns.name,
    machine: { type: 'text', value: a => machineOf(a)?.asset_name || null },
    status: rosterSortColumns.status,
  }), [rosterSortColumns, machineOf])
  const [laneRows, laneSort] = useSortableRows(matchingLanes, laneSortColumns, { active: view === 'replay' })

  // The attention facet's count: exactly the rows pressing Needs attention shows, so the two cannot
  // disagree. Quarantined devices are counted by the Quarantine queue instead.
  const attentionCount = facetCounts.attention.get(true) ?? 0
  // Walks every device's schemas for the Metric groups filter.
  const tagOptions = useMemo(
    () => availableTags(assets, schemas),
    [assets, schemas]
  )
  // Each list's own rows: the roster everything but the queue and the replay lanes, the Replay tab
  // the lanes. The empty states read them to tell none yet from none matching.
  const roster = useMemo(
    () => assets.filter(a => !isInQueue(a) && !a.shadow_of),
    [assets]
  )
  const laneCount = useMemo(() => assets.filter(a => a.shadow_of && !isInQueue(a)).length, [assets])
  // The filters inside the Filters popover, which its button counts; the bar's Clear counts all. The
  // Replay tab's popover holds Lifecycle and Status.
  const popoverFilterCount = view === 'replay'
    ? (statusFilter.length ? 1 : 0) + (lifecycleChanged(lifecycle) ? 1 : 0)
    : [schemaFilter, tagFilter, gatewayFilter, areaFilter, cellFilter].filter(l => l.length > 0).length +
      (lifecycleChanged(lifecycle) ? 1 : 0)
  const activeFilterCount = view === 'replay'
    ? popoverFilterCount + (searchQuery ? 1 : 0)
    : popoverFilterCount + (statusFilter.length ? 1 : 0) + (searchQuery ? 1 : 0) + (attentionOnly ? 1 : 0)
  const schemaNames = schemaFilter.map(id => schemas.find(sc => sc.schema_uuid === id)?.schema_name).filter(Boolean)

  /** The cell filter's values: the two lanes, then the cells under their areas. */
  const cellOptions = useMemo(() => {
    const areaName = (id) => areaById.get(id)?.area_name || 'No area'
    return [
      { value: CELL_FILTER_UNASSIGNED, label: 'Unassigned (needs a cell)', group: 'Not in a cell' },
      { value: CELL_FILTER_SITE_WIDE, label: 'Site-Wide', group: 'Not in a cell' },
      ...[...cells]
        .sort((x, y) => areaName(x.area_id).localeCompare(areaName(y.area_id)) || x.cell_name.localeCompare(y.cell_name))
        .map(c => ({ value: c.cell_id, label: c.cell_name, group: areaName(c.area_id) })),
    ]
  }, [cells, areaById])

  // A tab change closes the panel: it belongs to the list it was opened from.
  const chooseView = (next) => { setView(next); setSelectedId(null) }

  // Arriving from a chip, an alert row or the Site Map with one device named: open it rather than
  // leave a one-row table. A device in the Quarantine queue opens its drawer on that tab, and a
  // replay lane on the Replay tab. Identifier equality only; see the hook.
  useArrivalSelection(
    searchQuery,
    assets,
    (a, term) => deviceIdentifiers(a).includes(term),
    (a) => {
      // Replaced, not pushed: Back from here should leave the page, not land on the arrival again.
      // The tab first: a tab change drops the query, the search with it.
      if (isInQueue(a)) { setView('quarantine', { replace: true }); setSelectedId(a.asset_id); return }
      const tab = a.shadow_of ? 'replay' : 'registered'
      const moving = view !== tab
      if (moving) setView(tab, { replace: true })
      // An archived device is off the default list, so the list shows it as well as the drawer.
      const shown = moving ? LIFECYCLE_DEFAULT : lifecycle
      if (a.is_archived && shown.length > 0 && !shown.includes('archived')) setLifecycle([...shown, 'archived'])
      setSelectedId(a.asset_id)
    }
  )

  // Resolved fresh every render, as the note on selectedId says. A deleted device resolves to null
  // and the drawer closes itself. Each tab's drawer opens on its own tab only: the Registered tab's
  // on a device, the Replay tab's on a replay lane.
  const selectedDevice = (view !== 'quarantine'
    && assets.find(a => a.asset_id === selectedId && Boolean(a.shadow_of) === (view === 'replay'))) || null
  const selectedHeld = (view === 'quarantine' && quarantine.find(q => q.asset_id === selectedId)) || null
  const selectedIds = deviceIds(selectedDevice)
  /* A replay lane holds no model of its own: it shows its machine's, read-only. A lane whose
     machine has none, or is not in the list, has nothing to show and the drawer offers no action. */
  const laneMachine = selectedDevice?.shadow_of
    ? assets.find(a => a.asset_id === selectedDevice.shadow_of) || null
    : null
  const modelPath = (selectedDevice?.shadow_of ? laneMachine : selectedDevice)?.model_3d_path || null
  // The model's dialog belongs to the device it was opened on, and closes with the model it shows.
  useEffect(() => { setModelOpen(false) }, [selectedId])
  const laneHasNoModel = !!selectedDevice?.shadow_of && !modelPath
  useEffect(() => { if (laneHasNoModel) setModelOpen(false) }, [laneHasNoModel])

  /* How many automations apply to the open device, named or site-wide (automations_for_entity()),
     for the drawer's View in Automations. A failed read leaves the action without its count. */
  const selectedAssetId = selectedDevice?.asset_id ?? null
  const [automationCount, setAutomationCount] = useState(null)
  useEffect(() => {
    setAutomationCount(null)
    if (!selectedAssetId) return undefined
    let live = true
    Promise.resolve()
      .then(() => api.automationsForEntity(selectedAssetId))
      .then(rows => { if (live && Array.isArray(rows)) setAutomationCount(new Set(rows.map(r => r.key)).size) }, () => {})
    return () => { live = false }
  }, [selectedAssetId])

  /* Both device lanes count: `devices` and `device_nameplate` are two kinds of change to one
     machine, keyed by the same id. */
  const openForSelected = useMemo(
    () => (selectedDevice
      ? openProposals.filter(p => p.entity_id === selectedDevice.asset_id
          && (p.entity_type === 'devices' || p.entity_type === 'device_nameplate'))
      : []),
    [openProposals, selectedDevice]
  )
  const selectedGateway = selectedDevice
    ? gateways.find(g => g.gateway_id === selectedDevice.active_gateway_id) || null
    : null
  // The panel reports the RESOLVED cell, so it has to run the same resolution the table does
  // rather than reading `cell_id` directly -- an inherited device has none of its own. The cells
  // resolve the area above a cell.
  const selectedLocation = selectedDevice ? resolveDeviceLocation(selectedDevice, selectedGateway, cellById) : null
  // Versions their lineage has moved past: a migration to finish.
  const archivedVersions = selectedDevice
    ? schemasForDevice(selectedDevice, schemas).filter(s => !isAssignableSchema(s))
    : []
  // What is wrong with it, at the drawer's top: each of the roster's findings as a sentence.
  const selectedWarnings = selectedDevice ? [
    selectedDevice.is_quarantined && {
      id: 'quarantined',
      tone: 'warning',
      text: selectedDevice.is_archived
        ? 'Held in quarantine when it was archived. Restore returns it to the Quarantine tab.'
        : isHeldAgain(selectedDevice)
        ? 'In quarantine: this device is registered, and is held again. The Quarantine tab says why. Its readings are dropped until it is approved there.'
        : 'In quarantine: Aber could not match it to a registered device. Its readings are dropped until it is approved on the Quarantine tab.'
    },
    isProvisioningOverdue(selectedDevice) && {
      id: 'overdue',
      tone: 'warning',
      text: 'Awaiting first birth: provisioned more than 24h ago, and it has never sent a DBIRTH. Check that it is powered, reachable and publishing under its Sparkplug Device ID.'
    },
    ...findingsFor(selectedDevice).map(finding => ({
      id: finding.tag,
      tone: 'warning',
      text: (
        <>
          <strong>{finding.tag}.</strong> {findingText(finding, namesListed(findingMetrics(finding)))}.
          {findingLinks(selectedDevice, finding) && (
            <> <RouteLink to={schemaRejectionsUrl(selectedDevice.asset_id)}>View in Audit Trail</RouteLink></>
          )}
        </>
      )
    })),
    !selectedDevice.is_archived && selectedLocation?.location_source === SOURCE_UNASSIGNED && {
      id: 'unassigned',
      tone: 'warning',
      text: `Unassigned. ${unassignedHint(selectedDevice, selectedGateway) || 'It resolves to no cell.'}`
    },
    !selectedDevice.is_archived && selectedDevice.cell_mismatch && {
      id: 'gateway-elsewhere',
      tone: 'warning',
      text: `Gateway elsewhere: its gateway serves ${cellById.get(selectedDevice.gateway_cell_id)?.cell_name || 'another cell'}.`
    },
    !selectedDevice.is_archived && archivedVersions.length > 0 && {
      id: 'archived-version',
      tone: 'warning',
      text: `On an archived schema version: ${namesListed(archivedVersions.map(s => s.schema_name))}. Move it forward by publishing from the Schemas page.`
    },
  ] : []
  const selectedUns = selectedDevice && unsTopicField({
    index: unsPaths,
    device: selectedDevice,
    cell: cellById.get(selectedLocation?.effective_cell_id),
    area: areaById.get(selectedLocation?.effective_area_id),
    source: selectedLocation?.location_source,
    onCopy: showToast
  })

  return (
    <div className="page-layout page-fill">
      <div className="page-main">

      {/* One card, three tabs, and the card scrolls. The Quarantine tab carries the attention state
          while a birth waits, so the roster never moves when a device arrives. */}
      <div className="card card-fill">
        <CardHeading
          icon={<IconCpu size={15} />}
          title="Devices"
          description="Shopfloor devices that publish through a gateway, the births still waiting to be let in, and the lanes a playback replays through."
        />
        <TabStrip
          ariaLabel="Devices"
          value={view}
          onChange={chooseView}
          hrefFor={viewHref}
          tabs={VIEWS.map(v => (v.id === 'quarantine' ? { ...v, attention: quarantine.length } : v))}
        />

      {view === 'quarantine' && (<>
        {loading ? <LoadingState label="quarantined devices" /> :
         quarantine.length === 0 ? (
          <EmptyState message="Nothing is waiting to be let in." />
        ) : (
          <div className="table-wrap">
            {/* Fits its card: a column the card has no room for goes, and the row's drawer has it
                (App.css). Approve & Onboard stays in the row until the narrowest step. */}
            <table className="table-fit">
              <thead>
                <tr>
                  <SortHeader sort={quarantineSort} column="name" className="fit-name">Reported Name</SortHeader>
                  <SortHeader sort={quarantineSort} column="published_id" className="fit-id fit-520" title="Sparkplug B id the device published under">Published ID</SortHeader>
                  <SortHeader sort={quarantineSort} column="gateway" className="fit-700">Gateway</SortHeader>
                  <SortHeader sort={quarantineSort} column="discovered_at" className="fit-1280" title="When the platform first heard from it">Discovered At</SortHeader>
                  <ColumnHeader className="fit-1100" title="The metrics the device declared in its Sparkplug B birth">Payload</ColumnHeader>
                  <th className="row-actions fit-520">Actions</th>
                </tr>
              </thead>
              <tbody>
                {quarantineRows.map(q => {
                  const [suggestion] = suggestMatches(q, assets, schemas)
                  return (
                  // Clicks on a button, link or input inside the row are its own (rowSelectHandler).
                  <tr
                    key={q.quarantine_id}
                    className={`row-selectable${selectedId === q.asset_id ? ' row-selected' : ''}`}
                    onClick={rowSelectHandler(() => setSelectedId(id => id === q.asset_id ? null : q.asset_id))}
                    tabIndex={0}
                    onKeyDown={e => {
                      if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget) return
                      e.preventDefault()
                      setSelectedId(id => id === q.asset_id ? null : q.asset_id)
                    }}
                  >
                    {/* The name, then one line of flags, each cut and sliding, so every row is one
                        height: a MALFORMED_IDENTITY reason is a full sentence. The drawer has each
                        in full, and the line is kept empty in a row with none. */}
                    <td className="fit-name">
                      <div className="fit-name-line">
                        <strong><OverflowText>{q.asset_name}</OverflowText></strong>
                      </div>
                      <div className="cell-flag-line">
                        {q.quarantine_reason && (
                          <div className="cell-flag cell-flag-danger">
                            <IconAlertTriangle size={10} />
                            <OverflowText>{q.quarantine_reason}</OverflowText>
                          </div>
                        )}
                        {suggestion && (
                          <Tooltip text={suggestion.evidence}>
                            <div className="cell-flag cell-flag-warning">
                              <IconAlertTriangle size={10} />
                              <OverflowText>Possible match: {suggestion.candidateName}</OverflowText>
                            </div>
                          </Tooltip>
                        )}
                        {/* Where Reject would be, why it is not: Approve & Onboard is its way out. */}
                        {isHeldAgain(q) && (
                          <div className="cell-flag">
                            <IconCheck size={10} />
                            <OverflowText>{HELD_AGAIN_ROW}</OverflowText>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="fit-id fit-520"><CopyableId value={q.reported_identity} label="published device id" onNotify={showToast} /></td>
                    {/* The gateway its birth came through, as the roster's Gateway column draws it. */}
                    <td className="fit-700 device-record-cell">
                      {q.gateway_id
                        ? gatewayChip({ active_gateway_id: q.gateway_id, gateway_name: q.gateway_name })
                        : <span className="cell-meta">{NO_VALUE}</span>}
                    </td>
                    <Tooltip text={formatDateTime(q.discovered_at)}><td className="cell-meta fit-1280">{formatRelative(q.discovered_at)}</td></Tooltip>
                    {/* One line of the names; the rest open in the row's drawer, which lists them all. */}
                    <QuarantinePayloadCell
                      className="fit-1100"
                      metrics={q.reported_metrics}
                      fallbackJson={q.birth_payload}
                      more={{
                        to: heldDeviceUrl(q.asset_id),
                        title: `Open ${q.asset_name}'s details, which list every metric its birth declared`,
                        noun: 'metrics',
                        onNavigate: () => setSelectedId(q.asset_id)
                      }}
                    />
                    {/* The row's one act; Reject and Archive Device are the drawer's. */}
                    <td className="row-actions fit-520">
                      <ActionButton
                        className="btn btn-primary btn-sm"
                        permitted={canApprove}
                        deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.QUARANTINE_APPROVE)}
                        onClick={() => setApproveItem(q)}
                        title="Name it, choose its gateway and location, and admit it"
                      >
                        Approve &amp; Onboard
                      </ActionButton>
                    </td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </>)}

      {view === 'registered' && (<>
      {/* The toolbar: search, status and Needs attention in the row, the rest in the popover. */}
      <div className="filter-bar">
        <SearchInput
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search name, UUID or Sparkplug ID…"
          ariaLabel="Search devices"
        />

        <FilterDropdown
          label="Status"
          noun="status"
          plural="statuses"
          options={STATUS_OPTIONS}
          value={statusFilter}
          onChange={setStatusFilter}
          counts={facetCounts.status}
          width="md"
        />

        <Tooltip text="Devices late with their first birth, publishing unmodelled metrics or values out of vocabulary, with no cell, or in a cell apart from their gateway's. Counted among those the other filters show.">
          <button
            className={`btn btn-sm ${attentionOnly ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setAttentionOnly(v => !v)}
            aria-pressed={attentionOnly}
          >
            <IconAlertTriangle size={13} /> Needs attention ({attentionCount})
          </button>
        </Tooltip>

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

          <FilterList
            label="Metric groups"
            plural="metric groups"
            options={tagOptions.map(t => ({ value: t, label: t }))}
            value={tagFilter}
            onChange={setTagFilter}
            counts={facetCounts.group}
            tip={tagOptions.length === 0
              ? 'No device has a metric group yet. A device\'s groups come from the schemas attached to it.'
              : 'A device\'s metric groups come from the schemas attached to it: the part of each metric name before its first /.'}
          />

          <FilterList
            label="Schema"
            plural="schemas"
            options={schemas.map(sc => ({ value: sc.schema_uuid, label: sc.schema_name }))}
            value={schemaFilter}
            onChange={setSchemaFilter}
            counts={facetCounts.schema}
          />

          <FilterList
            label="Gateway"
            plural="gateways"
            options={gateways.map(g => ({ value: g.gateway_id, label: g.gateway_name }))}
            value={gatewayFilter}
            onChange={setGatewayFilter}
            counts={facetCounts.gateway}
          />

          <FilterList
            label="Area"
            plural="areas"
            options={areas.map(ar => ({ value: ar.area_id, label: ar.area_name }))}
            value={areaFilter}
            onChange={setAreaFilter}
            counts={facetCounts.area}
            tip="The area of a device's cell, or the area it or its gateway serves whole as Area-Wide."
          />

          {/* Filters on the RESOLVED cell, plus the two derived lanes. */}
          <FilterList
            label="Cell"
            plural="cells"
            options={cellOptions}
            value={cellFilter}
            onChange={setCellFilter}
            counts={facetCounts.cell}
            tip="A device's own cell if it has one, otherwise its gateway's."
          />
        </FiltersPopover>

        <div className="filter-bar-actions">
          <ClearFilters count={activeFilterCount} onClear={resetFilters} />
          <ActionButton
            className="btn btn-primary btn-sm"
            permitted={canManage}
            deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.DEVICE_MANAGE)}
            onClick={() => openForm(null, blank)}
          >
            <IconPlus size={14} /> New Device
          </ActionButton>
        </div>
      </div>

      {/* Named here because the schema filter sits inside the popover, out of sight. */}
      {schemaNames.length > 0 && (
        <div className="card-body">
          <div className="form-hint">
            Showing devices provisioned with {schemaNames.length === 1 ? 'schema' : 'any of the schemas'}{' '}
            {schemaNames.map((name, i) => (
              <React.Fragment key={`${i}-${name}`}>{i > 0 && ', '}<strong>{name}</strong></React.Fragment>
            ))}.
          </div>
        </div>
      )}

        {loading ? <LoadingState label="devices" /> :
         filteredAssets.length === 0 ? (
           <EmptyState
             icon={<IconCpu size={36} />}
             filtered={activeFilterCount > 0 || roster.length > 0}
             message="No devices yet."
             filteredMessage="No devices match these filters."
           />
         ) : (
          <div className="table-wrap">
            {/* Fits its card: a column the card has no room for goes, and the drawer has it (App.css). */}
            <table className="table-fit">
              <thead>
                <tr>
                  <SortHeader sort={rosterSort} column="name" className="fit-name">Name</SortHeader>
                  <SortHeader sort={rosterSort} column="cell" className="fit-520" title="The device's own cell if it has one, otherwise its gateway's. A cell set on the device stays if the gateway moves.">Cell</SortHeader>
                  <SortHeader sort={rosterSort} column="gateway" className="fit-880" title="The gateway serving it, its dot the gateway's live status.">Gateway</SortHeader>
                  <SortHeader sort={rosterSort} column="status" title="Its lifecycle state, any alert, and any finding. Sorts by the alert, then the lifecycle state.">Status</SortHeader>
                  <SortHeader sort={rosterSort} column="group" className="fit-1100" style={{ width: 'auto' }} title="The metric groups the device's schemas model: the part of each metric name before its first /.">Metric groups</SortHeader>
                </tr>
              </thead>
              <tbody>
                {filteredAssets.map(a => {
                  return (
                    <React.Fragment key={a.asset_id}>
                      {/* Clicks originating on a button, link or input inside the row are ignored
                          -- see rowSelectHandler. Enter or Space on the row itself does what a click
                          does; keys on a control inside it stay that control's. */}
                      <tr
                        className={`row-selectable${selectedId === a.asset_id ? ' row-selected' : ''}${a.is_archived ? ' row-archived' : ''}`}
                        onClick={rowSelectHandler(() => setSelectedId(id => id === a.asset_id ? null : a.asset_id))}
                        tabIndex={0}
                        onKeyDown={e => {
                          if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget) return
                          e.preventDefault()
                          setSelectedId(id => id === a.asset_id ? null : a.asset_id)
                        }}
                      >
                        <td className="fit-name">
                          {/* One line, cut and sliding, so every row is one height. */}
                          <div className="fit-name-line">
                            <strong><OverflowText>{a.asset_name}</OverflowText></strong>
                            {a.is_archived && (
                              <ArchivedBadge size="sm" className="cell-tag" />
                            )}
                          </div>
                        </td>
                        <td className="fit-520 device-record-cell">
                          {(() => {
                            // The resolved cell, one line: the cell, and the area of an Area-Wide
                            // lane, are chips that open them. Where the cell came from is the drawer's
                            // Location; a cell its gateway does not serve is the chip's flag.
                            const gw = gatewayById.get(a.active_gateway_id) || null
                            const cell = cellById.get(a.effective_cell_id)

                            // Every lane that resolves to no cell, not just Site-Wide: use
                            // NON_CELL_SOURCES, or a simulated device reads as Unassigned.
                            if (NON_CELL_SOURCES.has(a.location_source)) {
                              const area = isAreaWideSource(a.location_source) ? areaById.get(a.effective_area_id) : null
                              const areaName = area?.area_name || 'its area'
                              const gwName = a.gateway_name || gw?.gateway_name || 'its gateway'
                              const lane = (
                                <Badge size="sm"
                                       title={a.location_source === SOURCE_SITE_WIDE
                                         ? 'Asserted to have no single cell — campus-wide or mobile'
                                         : a.location_source === SOURCE_AREA_WIDE
                                           ? `Asserted to have no single cell — serves the whole of ${areaName}`
                                           : a.location_source === SOURCE_FOLLOWED_SITE
                                             ? `Follows its gateway, ${gwName}, which serves the whole campus`
                                             : a.location_source === SOURCE_FOLLOWED_AREA
                                               ? `Follows its gateway, ${gwName}, which serves the whole of ${areaName}`
                                               : noCellReason(gw) || 'Resolves to a lane rather than to a cell'}>
                                  {locationSourceLabel(a.location_source)}
                                </Badge>
                              )
                              // A line of its own, as a chip is, so the row is no taller for a badge.
                              return (
                                <div className="device-location device-location-line badge-line">
                                  {area && <RecordChip kind="areas" to={areaUrl(area.area_id)} onNavigate={() => onSelectArea?.(area.area_id)} icon={<AreaIcon area={area} size={11} />} name={area.area_name} />}
                                  {lane}
                                </div>
                              )
                            }
                            if (!cell) {
                              return (
                                <div className="device-location device-location-line badge-line">
                                  <Badge tone="warning" size="sm"
                                         icon={<IconAlertTriangle size={10} />}
                                         title={unassignedHint(a, gw) || 'No cell resolved'}>
                                    Unassigned
                                  </Badge>
                                </div>
                              )
                            }
                            return (
                              <RecordChip
                                kind="cells"
                                to={cellUrl(cell.cell_id)}
                                onNavigate={() => onSelectCell?.(cell.cell_id)}
                                icon={<CellIcon cell={cell} size={11} />}
                                name={cell.cell_name}
                                note={a.cell_mismatch && `Its gateway serves ${cellById.get(a.gateway_cell_id)?.cell_name || 'another cell'}.`}
                                flag={a.cell_mismatch && { text: 'GATEWAY ELSEWHERE', tone: 'warning' }}
                              />
                            )
                          })()}
                        </td>
                        <td className="fit-880 device-record-cell">
                          {a.active_gateway_id ? gatewayChip(a) : <span className="cell-meta">{NO_VALUE}</span>}
                        </td>
                        <td>{statusCell(a)}</td>
                        <td className="fit-1100">
                          {/* Names in their own case, each a link to the list filtered to it: one line
                              of those that fit, then "and N more", which opens the device's details. */}
                          <TagList
                            line
                            tags={metricGroupTags(a)}
                            more={{
                              to: deviceUrl(a.asset_id),
                              title: `Open ${a.asset_name}'s details, which list every metric group`,
                              noun: 'metric groups',
                              onNavigate: () => setSelectedId(a.asset_id)
                            }}
                          />
                        </td>
                      </tr>
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </>)}

      {view === 'replay' && (<>
      {/* The search, then every filter in the Filters panel. A playback makes the lanes, so the tab
          has no New button. */}
      <div className="filter-bar">
        <SearchInput
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search name, UUID or Sparkplug ID…"
          ariaLabel="Search replay lanes"
        />

        <FiltersPopover activeCount={popoverFilterCount} onClear={clearPopoverFilters}>
          <FilterList
            label="Lifecycle"
            plural="lifecycles"
            options={LIFECYCLE_OPTIONS}
            value={lifecycle}
            defaultValue={LIFECYCLE_DEFAULT}
            onChange={setLifecycle}
            counts={laneCounts.lifecycle}
          />

          <FilterList
            label="Status"
            plural="statuses"
            options={LANE_STATUS_OPTIONS}
            value={statusFilter}
            onChange={setStatusFilter}
            counts={laneCounts.status}
          />
        </FiltersPopover>

        <div className="filter-bar-actions">
          <ClearFilters count={activeFilterCount} onClear={resetFilters} />
        </div>
      </div>

        {loading ? <LoadingState label="replay lanes" /> :
         laneRows.length === 0 ? (
           <EmptyState
             icon={<IconPlay size={36} />}
             filtered={activeFilterCount > 0 || laneCount > 0}
             message="No replay lanes yet. A playback makes one for each device its capture recorded."
             filteredMessage="No replay lanes match these filters."
           />
         ) : (
          <div className="table-wrap">
            {/* Fits its card as the roster does: Machine goes at the narrowest step, and the drawer
                names it. Every lane is on the Playback gateway and placed in no cell, so neither is
                a column. */}
            <table className="table-fit">
              <thead>
                <tr>
                  <SortHeader sort={laneSort} column="name" className="fit-name">Name</SortHeader>
                  <SortHeader sort={laneSort} column="machine" className="fit-520" title="The device this lane plays back: the one its capture recorded.">Machine</SortHeader>
                  <SortHeader sort={laneSort} column="status" title="Its state, any alert, and any finding. A lane is online only while a playback plays it.">Status</SortHeader>
                </tr>
              </thead>
              <tbody>
                {laneRows.map(a => {
                  const machine = machineOf(a)
                  return (
                    // As a roster row: a click on a control inside it is the control's (rowSelectHandler).
                    <tr
                      key={a.asset_id}
                      className={`row-selectable${selectedId === a.asset_id ? ' row-selected' : ''}${a.is_archived ? ' row-archived' : ''}`}
                      onClick={rowSelectHandler(() => setSelectedId(id => id === a.asset_id ? null : a.asset_id))}
                      tabIndex={0}
                      onKeyDown={e => {
                        if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget) return
                        e.preventDefault()
                        setSelectedId(id => id === a.asset_id ? null : a.asset_id)
                      }}
                    >
                      <td className="fit-name">
                        <div className="fit-name-line">
                          <strong><OverflowText>{a.asset_name}</OverflowText></strong>
                          {a.is_archived && <ArchivedBadge size="sm" className="cell-tag" />}
                        </div>
                      </td>
                      <td className="fit-520 device-record-cell">
                        {machine
                          ? <RecordChip {...deviceChipProps(machine, alertFor(machine))} />
                          : <span className="cell-meta">{NO_VALUE}</span>}
                      </td>
                      <td>{statusCell(a, { lane: true })}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </>)}
      </div>

      {showForm && (
        <Modal
          title={editing ? 'Edit Device Configuration' : 'Register New Device'}
          subject={editing?.asset_name}
          icon={editing ? <IconPencil size={18} /> : <IconPlus size={18} />}
          lead={proposeMode ? 'Files this as a proposal, for an approver to decide.' : editing ? 'Saves the changes to this device’s configuration.' : 'Adds a device, ready for its first birth.'}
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
              onClick={() => formCheck.press(() => runSave(save))}
              title={proposeMode ? 'Ask for these changes — an approver applies them, or says why not' : undefined}
            >
              {proposeMode ? (editingProposal ? 'Update Your Proposal' : 'Propose a Change') : 'Save Device'}
            </ActionButton>
          }
        >
            {/* Every field here is editable. The identifiers and the topic helper are facts, and
                live on the drawer where they are copyable. */}
            <div className="form-group">
              <label className="form-label" htmlFor="device-name">Device Name <RequiredMark /></label>
              <input id="device-name" className="form-control" value={form.asset_name} onChange={e => setForm(f => ({ ...f, asset_name: e.target.value }))} placeholder="e.g. CNC Mill 01" aria-required="true" {...fieldErrorProps(formCheck.errors.name, 'device-name-error', 'device-name-hint')} />
              <div id="device-name-hint" className="form-hint">
                A display label only — rename it freely. Identity on the wire is the Sparkplug ID, which is generated from the database key and never moves, so renaming never breaks ingestion or detaches telemetry history.
              </div>
              <UnsRenameNote
                index={unsPaths}
                renamed={!!editing && (form.asset_name || '').trim() !== (editing.asset_name || '')}
                deviceId={editing?.asset_id}
              />
              <FieldError id="device-name-error" error={formCheck.errors.name} />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="device-description">Description</label>
              <textarea
                id="device-description"
                className="form-control"
                rows={2}
                value={form.description || ''}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                placeholder="e.g. Spindle rebuilt 2026-03; runs warmer than its twin"
              />
              <div className="form-hint">
                {/* Says what it is NOT for, because the tempting misuse is to encode something here
                    that belongs in a typed field -- and then to start parsing it. */}
                Optional. Shown here, and served by i3X as the device's description; nothing acts on it. For identification a consumer should trust — manufacturer, serial number, firmware — use the Digital Nameplate, whose fields carry published IDTA identifiers.
              </div>
            </div>

            {editing?.shadow_of || proposeMode ? (
              // A replay lane stays on the Playback gateway for everyone, and a proposal cannot move a
              // device, so either reads its gateway. The form still holds the id, so a save writes it
              // unchanged. Named as the drawer names it: the name, else the id; none bound is Not set.
              <StaticField
                label="Serving Gateway"
                value={form.active_gateway_id
                  ? gateways.find(g => g.gateway_id === form.active_gateway_id)?.gateway_name
                    || (editing?.active_gateway_id === form.active_gateway_id && editing?.gateway_name)
                    || form.active_gateway_id
                  : null}
                reason={editing?.shadow_of
                  ? 'This is a replay lane. It stays on the Playback gateway, and the database refuses a move.'
                  : withheldFields.active_gateway_id}
              />
            ) : (
              <div className="form-group">
                <label className="form-label" htmlFor="device-gateway">Serving Gateway</label>
                <select id="device-gateway" className="form-control" value={form.active_gateway_id || ''} onChange={e => setForm(f => ({ ...f, active_gateway_id: e.target.value }))}>
                  <option value="">— Unassigned Gateway —</option>
                  {/* Playback is listed but disabled rather than filtered out, so whoever looks for it
                      finds it, with the hint beneath saying why it cannot be picked. */}
                  {gateways.filter(g => !g.is_archived).map(g => (
                    <option key={g.gateway_id} value={g.gateway_id} disabled={!gatewayAcceptsDevices(g)}>
                      {g.gateway_name} ({g.gateway_id}) — Status: {g.status}
                      {gatewayAcceptsDevices(g) ? '' : ' — replay lane, not assignable'}
                    </option>
                  ))}
                  {/* An archived gateway is not offered, and the database refuses one. A device
                      already on one keeps it (an unchanged gateway passes), so it stays visible. */}
                  {gateways.filter(g => g.is_archived && g.gateway_id === form.active_gateway_id).map(g => (
                    <option key={g.gateway_id} value={g.gateway_id}>{g.gateway_name} ({g.gateway_id}) — archived</option>
                  ))}
                </select>
                {/* Shown always: the question is why Playback cannot be picked, asked while something
                    else is selected, so the sentence names Playback rather than the selection. */}
                <div className="form-hint">
                  {`The Playback gateway is not offered. ${noDeviceAssignmentReason({ is_shadow: true })}`}
                </div>
              </div>
            )}

            {/* Where the device is, which is not how its data reaches us. Follow Gateway stores
                nothing and takes the gateway's place; a cell, an area or the site is the device's
                own and wins over the gateway's. */}
            {(() => {
              const formGateway = gateways.find(g => g.gateway_id === form.active_gateway_id) || null
              const following = form.location_scope === SCOPE_GATEWAY
              const siteWide = form.location_scope === SCOPE_SITE_WIDE
              const areaWide = form.location_scope === SCOPE_AREA_WIDE
              const inCell = normaliseScope(form.location_scope) === SCOPE_CELL
              const location = resolveDeviceLocation(
                { cell_id: inCell ? form.cell_id : null, area_id: areaWide ? form.area_id : null, location_scope: form.location_scope },
                formGateway
              )
              const chosenAreaName = areas.find(ar => ar.area_id === form.area_id)?.area_name
              const nameOf = (id) => cells.find(c => c.cell_id === id)?.cell_name
              const gatewayCellName = nameOf(location.gateway_cell_id)
              // Whether a cell means anything for this device, decided by its gateway. There is no
              // CHECK on the device side; a stored cell would be accepted and ignored.
              const acceptsCell = gatewayAcceptsCell(formGateway)
              // Where Follow Gateway puts the device now, in the sentence the Cell and Area pages
              // would use. An unplaced device is the one finding here.
              const followedLine = followedPlaceLine(formGateway, { cells, areas })
              const unplaced = location.location_source === SOURCE_UNASSIGNED

              // A synthetic gateway's lane resolves ahead of the device's own place, so the gateway
              // decides it, in the drawer's words. Deliberately does not clear `cell_id`: nothing
              // here is refused on save, so a stored cell applies again if the gateway changes.
              if (!acceptsCell) {
                return (
                  <StaticField
                    label="Location"
                    value={locationSourceLabel(location.location_source)}
                    reason={`Follows the gateway. ${noCellReason(formGateway)} Any cell already set on it is kept, and applies again if that changes.`}
                  />
                )
              }

              return (
                <div className="form-group">
                  <label className="form-label">Location</label>
                  {/* One exclusive choice of scope, then the cell or the area it calls for.
                      The scopes are exclusive by CHECK (`devices_site_wide_has_no_cell`, the
                      area-wide pair and `devices_follow_gateway_has_no_place`), which is what a
                      radio group says. */}
                  <LocationPicker
                    idPrefix="device"
                    form={form}
                    onChange={fields => setForm(f => ({ ...f, ...fields }))}
                    cells={cells}
                    areas={areas}
                    followGateway
                    // In a cell requires one: the empty option is a prompt, not an answer.
                    cellEmptyLabel="— Choose a cell —"
                    error={formCheck.errors.location}
                  />

                  <div className={`form-hint${following && unplaced ? ' hint-warning' : ''}`}>
                    {following
                      ? (unplaced
                        ? <><IconAlertTriangle size={12} /> {followedLine}. {followedPlaceFix(formGateway)}</>
                        : `${followedLine}. It moves when the gateway does.`)
                      : siteWide
                        ? 'Reported as Site-Wide rather than under any cell. Use this for campus-wide or mobile assets.'
                        : areaWide
                          ? `Reported as Area-Wide in ${chosenAreaName || 'this area'} rather than under any cell in it. Use this for a building management system or anything that serves the whole area.`
                          : form.cell_id
                            ? `Set on this device — it stays in ${nameOf(location.effective_cell_id) || 'this cell'} even if its gateway moves.`
                            : 'Choose the cell this device is in, or use Follow Gateway to take its gateway’s place.'}
                  </div>

                  {location.cell_mismatch && (
                    <div className="form-hint hint-warning">
                      <IconAlertTriangle size={12} /> This device is filed in <strong>{nameOf(location.effective_cell_id)}</strong> but its
                      gateway serves <strong>{gatewayCellName}</strong>. That is allowed — a shared or host-run
                      connector often reaches across cells — but check it is what you meant.
                    </div>
                  )}
                </div>
              )
            })()}

            {proposeMode ? (
              <StaticField
                label="Schemas"
                value={formSchemas.map(s => s.schema_name).join(', ')}
                reason={withheldFields.schema_ids}
              />
            ) : (
              <SchemaPicker
                legend="Schemas (optional)"
                schemas={offeredSchemas}
                value={form.schema_ids || []}
                onToggle={toggleSchema}
              >
                {/* The contract every DDATA value is judged against comes first; the quarantine hint
                    second, since suggestMatches() weights a modelled-metric overlap above name
                    similarity. */}
                <div className="form-hint">
                  The contracts this device's metrics are judged against. A metric any of them models
                  is modelled. Once the device exists, its Schema Conformance setting decides whether a
                  violation is recorded or the reading is dropped. Optional: with none ticked nothing is
                  judged. They also help identify this device if it turns up in the Quarantine queue
                  under another name, by matching the metrics it reports against their required fields.
                </div>
                {/* Said only when it applies: the device is on a version its lineage has moved past,
                    which is a migration to finish. */}
                {formSchemas.some(s => !isAssignableSchema(s)) && (
                  <div className="form-hint hint-warning">
                    This device is still on an archived version. It stays ticked so saving does not
                    silently detach it — move it forward by publishing from the Schemas page, not from here.
                  </div>
                )}
              </SchemaPicker>
            )}

            {/* What the ticked schemas make of the device: nothing here can be typed into. Absent
                while no ticked schema models a group. */}
            {formGroups.length > 0 && <StaticField label="Metric Groups" value={formGroups.join(', ')} />}

            {/* Only when editing: a device being created has no schema yet, and the column defaults
                to 'audit' server-side. */}
            {editing && proposeMode && (
              <StaticField
                label="Schema Conformance"
                value={CONFORMANCE_LABELS[form.conformance_policy || 'audit']}
                reason={withheldFields.conformance_policy}
              />
            )}
            {editing && !proposeMode && (
              <div className="form-group">
                <label className="form-label" htmlFor="device-conformance">Schema Conformance</label>
                <select
                  id="device-conformance"
                  className="form-control"
                  value={form.conformance_policy || 'audit'}
                  onChange={e => setForm(f => ({ ...f, conformance_policy: e.target.value }))}
                  // A choice that can be saved, so not aria-invalid.
                  aria-describedby={startsEnforcing ? 'device-conformance-error' : undefined}
                >
                  {Object.entries(CONFORMANCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <div className="form-hint">
                  Applies to DDATA values judged against the schemas bound to this device. Only the
                  offending metric is affected; the rest of the message is written either way.
                </div>

                {/* The state that looks like it worked and does nothing: with no schema attached,
                    'enforce' is inert. */}
                {form.conformance_policy === 'enforce'
                  && formSchemas.length === 0 && (
                  <div className="form-hint hint-warning">
                    This device has no schema attached, so enforcing does nothing — there is
                    nothing to judge a value against. Attach a schema above first.
                  </div>
                )}

                <FieldError
                  id="device-conformance-error"
                  error={startsEnforcing
                    ? "From the next message, a value contradicting this device's schema will not be written "
                      + 'to the historian and cannot be recovered. The violation is still recorded in the '
                      + 'Audit Trail. Schema changes take up to five minutes to take effect.'
                    : null}
                />
              </div>
            )}

            {/* The rationale, only when proposing: it is written to an approver who has not stood
                in front of the machine. */}
            {proposeMode && (
              <div className="form-group">
                <label className="form-label" htmlFor="propose-rationale">Why (optional)</label>
                <textarea
                  id="propose-rationale"
                  className="form-control"
                  rows={2}
                  value={form.__rationale || ''}
                  onChange={e => setForm(f => ({ ...f, __rationale: e.target.value }))}
                  placeholder="e.g. the label on the machine says SPINDLE-4, not SPINDLE-A"
                />
              </div>
            )}
        </Modal>
      )}

      {approveItem && (
        <ApproveQuarantineModal
          item={approveItem}
          cells={cells}
          areas={areas}
          gateways={gateways}
          suggestion={suggestMatches(approveItem, assets, schemas)[0] || null}
          onApprove={approveQuarantine}
          onMerge={mergeQuarantine}
          onCancel={() => setApproveItem(null)}
        />
      )}
      {/* Reject deletes the row, so nothing is left to restore; a device that publishes again is
          held afresh. Only a device nobody registered is offered it. */}
      {rejectTarget && (
        <ConfirmModal
          title="Reject Device"
          subject={rejectTarget.asset_name}
          icon={<IconTrash size={18} />}
          message={
            `Reject the device '${rejectTarget.asset_name}'` +
            (rejectTarget.reported_identity ? ` (published as ${rejectTarget.reported_identity})` : '') +
            '? This deletes the device and the metrics its birth declared, and cannot be undone. If the' +
            ' device publishes again, it comes back to Quarantine.'
          }
          requireTyped={rejectTarget.asset_name}
          requireTypedLabel="device name"
          confirmLabel="Reject Device"
          pendingLabel="Rejecting…"
          onConfirm={() => rejectQuarantine(rejectTarget)}
          onCancel={() => setRejectTarget(null)}
        />
      )}
      {archiveTarget && <ArchiveModal type="device" entityId={archiveTarget.asset_id} displayName={archiveTarget.asset_name} onArchive={archiveDevice} onCancel={() => setArchiveTarget(null)} />}
      {restoreTarget && (
        <RestoreEntityModal
          type="device" name={restoreTarget.asset_name}
          onConfirm={() => restoreDevice(restoreTarget)}
          onCancel={() => setRestoreTarget(null)}
        />
      )}
      {configAsset && (
        <AssetConfigModal
          asset={configAsset}
          schemas={schemas}
          onClose={() => setConfigAsset(null)}
        />
      )}
      {nameplateFor && (
        <DeviceNameplateModal
          asset={nameplateFor}
          canManage={canManage}
          showToast={showToast}
          onClose={() => setNameplateFor(null)}
          /* The dialog files its own proposal, so it needs the permission, not a destination. */
          canPropose={canPropose}
        />
      )}
      {docsForDevice && (
        <EntityLinksModal entityType="device" entityId={docsForDevice.asset_id} entityName={docsForDevice.asset_name} onClose={() => { setDocsForDevice(null); setDocRefreshKey(k => k + 1) }} showToast={showToast} hasPermission={hasPermission} />
      )}
      {/* The bundle is withheld from a replay lane, which is a recording of an asset rather than
          one, and from a reader without `audit_trail:read`: the bundle carries the trail, and
          aas-export refuses it on the same permission. */}
      {exportFor && (
        <DeviceExportModal
          device={{ id: exportFor.asset_id, name: exportFor.asset_name }}
          initialFormat="json"
          bundleDisabledReason={exportFor.shadow_of
            ? 'A replay lane is a recording of a device. Take the bundle from the device it was recorded from.'
            : !canReadTrail
              ? `The bundle carries the Audit Trail. ${requiresRolesTitle(PERMISSION_UUIDS.AUDIT_TRAIL_READ)}.`
              : null}
          onClose={() => setExportFor(null)}
          showToast={showToast}
          unmappedMetricsTo={unmappedMetricsTo}
        />
      )}
      {/* The device row itself, not a copy: an upload reloads it, and the dialog turns from the
          drop zone to the viewer. An archived device's model can be seen but not changed. */}
      {modelOpen && selectedDevice && (
        <Model3DUploader
          device={selectedDevice}
          modelOf={laneMachine}
          canManage={canManage && !selectedDevice.is_archived}
          showToast={showToast}
          onChange={() => loadAll()}
          onClose={() => setModelOpen(false)}
        />
      )}
      </div>

      <ContextPanel
        open={!!selectedDevice}
        onClose={() => setSelectedId(null)}
        type="DEVICE"
        onCopy={showToast}
        alert={selectedDevice ? alertForDevice(bannerAlerts, selectedDevice) : null}
        icon={<IconCpu size={16} />}
        title={selectedDevice?.asset_name || ''}
        subtitle={selectedDevice && (
          <>
            {/* One badge for the lifecycle state. ARCHIVED stays separate because it is a separate
                axis. */}
            {(() => {
              const badge = deviceStatusBadge(selectedDevice)
              return <Badge tone={badge.tone} size="sm" title={badge.title}>{badge.label}</Badge>
            })()}
            {selectedDevice.is_archived && <ArchivedBadge size="sm" />}
            {/* A finding is a warning beside the state it qualifies. */}
            {findingsFor(selectedDevice).map(finding => findingBadge(selectedDevice, finding))}
          </>
        )}
        warnings={selectedWarnings}
        recordId={selectedDevice && { label: 'Device UUID', value: selectedDevice.asset_id }}
        description={selectedDevice && {
          value: selectedDevice.description,
          help: "Operator note. Shown here, and served by i3X as the device's description; nothing acts on it."
        }}
        fields={selectedDevice ? [
          // A replay lane's machine, as the Replay tab's Machine column names it.
          ...(selectedDevice.shadow_of ? [{
            label: 'Machine',
            full: true,
            value: laneMachine ? <RecordChip {...deviceChipProps(laneMachine, alertFor(laneMachine))} /> : null,
            help: 'The device this replay lane plays back: the one its capture recorded. Opens it on the Registered tab.'
          }] : []),
          // Always the issued id, whatever the device publishes under: readings, exports, the AAS
          // shell and i3X are keyed on it.
          { label: 'Sparkplug Device ID', value: selectedIds.issued, mono: true, copyable: true },
          ...(selectedIds.published ? [{
            label: 'Published ID',
            value: selectedIds.published,
            mono: true,
            copyable: true,
            help: 'The ID this device publishes under, in place of its Sparkplug Device ID. Aber matches the device by it, and stores its readings under the Sparkplug Device ID.'
          }] : []),
          // The view's topic, so it can be pasted into an MQTT client: the group the gateway
          // publishes under, and the id the device publishes under.
          sparkplugTopicField({ index: sparkplugTopics, device: selectedDevice, gateway: selectedGateway }),
          {
            // One row for where the device is: Area › Cell, the lane standing in for a cell, or
            // Unassigned. The resolved location, not the explicit override; "(from gateway)" marks
            // a device that follows its gateway, which moves when the gateway does.
            label: 'Location',
            full: true,
            value: selectedLocation && (() => {
              const source = selectedLocation.location_source
              if (source === SOURCE_UNASSIGNED) {
                return <Badge tone="warning" size="sm" icon={<IconAlertTriangle size={10} />}>Unassigned</Badge>
              }
              const area = areaById.get(selectedLocation.effective_area_id)
              const cell = cellById.get(selectedLocation.effective_cell_id)
              const place = cell ? (
                <RecordChip
                  kind="cells"
                  to={cellUrl(cell.cell_id)}
                  onNavigate={() => onSelectCell?.(cell.cell_id)}
                  icon={<CellIcon cell={cell} size={11} />}
                  name={cell.cell_name}
                />
              ) : NON_CELL_SOURCES.has(source) ? <span>{locationSourceLabel(source)}</span> : null
              if (!place) return null
              return (
                <div className="device-location">
                  {area && (
                    <>
                      <RecordChip
                        kind="areas"
                        to={areaUrl(area.area_id)}
                        onNavigate={() => onSelectArea?.(area.area_id)}
                        icon={<AreaIcon area={area} size={11} />}
                        name={area.area_name}
                      />
                      <span aria-hidden="true">›</span>
                    </>
                  )}
                  {place}
                  {isFollowedSource(source) && <span className="cell-meta">(from gateway)</span>}
                  {source === SOURCE_EXPLICIT && <span className="cell-meta">(set on device)</span>}
                </div>
              )
            })(),
            help: selectedLocation?.location_source === SOURCE_UNASSIGNED
              ? unassignedHint(selectedDevice, selectedGateway) || 'No cell resolved'
              : selectedLocation?.location_source === SOURCE_EXPLICIT
                ? 'Set on the device itself, so it stays here regardless of its gateway.'
                : isFollowedSource(selectedLocation?.location_source)
                  ? `Follows its gateway: ${followedPlaceLine(selectedGateway, { cells, areas })}. It moves when the gateway does.`
                  : selectedLocation?.location_scope === SCOPE_SITE_WIDE
                    ? 'Marked Site-Wide: it belongs to no single cell.'
                    : selectedLocation?.location_scope === SCOPE_AREA_WIDE
                      ? 'Marked Area-Wide: it belongs to an area rather than to any one cell in it.'
                      : noCellReason(selectedGateway) || undefined
          },
          // Where the location puts its readings in the Unified Namespace, or why nowhere.
          ...(selectedUns ? [selectedUns] : []),
          {
            // A link, not a picker: rebinding lives in Edit Details behind an explicit save. After
            // where the device is, as the roster's Cell column comes before its Gateway.
            label: 'Serving Gateway',
            full: true,
            value: selectedDevice.active_gateway_id ? gatewayChip(selectedDevice) : null,
            help: "The edge node carrying this device's data. Reassign it in Edit Details."
          },
          {
            // Resolved through schemasForDevice: every `device_submodels` row
            // (`submodel_schema_ids`), since a device may carry several.
            label: 'Schema',
            value: (() => {
              const attached = schemasForDevice(selectedDevice, schemas)
              if (attached.length === 0) return null
              return (
                <div className="context-device-list">
                  {attached.map(schema => (
                    <RecordChip
                      key={schema.schema_uuid}
                      kind="schemas"
                      to={schemaUrl(schema.schema_uuid)}
                      onNavigate={() => onSelectSchema?.(schema.schema_uuid)}
                      name={schema.schema_name}
                    />
                  ))}
                </div>
              )
            })(),
            full: true,
            help: 'The metric contract(s) this device is judged against. Opens on the Schemas page.'
          },
          {
            label: 'Metric groups',
            // Every group, as the table's tags; one sets the filter and closes the drawer onto the list.
            value: (() => {
              const tags = metricGroupTags(selectedDevice, () => setSelectedId(''))
              return tags.length ? <TagList tags={tags} limit={tags.length} /> : null
            })(),
            full: true,
            help: "The metric groups this device's schemas model: the part of each metric name before its first /."
          },
          // Each derived metric its inputs make possible, with its current value and its window.
          ...[derivedValuesField({ device: selectedDevice, schemas, catalog })].filter(Boolean),
        ] : []}
        actions={selectedDevice ? [
          selectedDevice.is_archived ? {
            label: 'Restore Device', icon: <IconRefreshCw size={13} />,
            onClick: () => setRestoreTarget(selectedDevice),
            disabled: !canArchive,
            primary: true,
            title: !canArchive ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE) : 'Restore device back to active service'
          } : {
            icon: <IconPencil size={13} />,
            // Seeded with every attached schema.
            label: proposeMode ? 'Propose a Change' : 'Edit Details',
            onClick: () => {
              // Seeded with the open proposal's patch applied, so adding a second field extends the
              // request rather than replacing it.
              const mine = proposeMode ? openForSelected.find(pr => pr.entity_type === 'devices') : null
              setEditingProposal(mine || null)
              openForm(selectedDevice, { ...editFormFor(selectedDevice), ...formFromPatch('device', mine?.patch) })
            },
            disabled: !canManage && !canPropose,
            primary: true,
            title: proposeMode
              ? 'Ask for a change to this device — an approver applies it, or says why not'
              : !canManage && !canPropose
                ? requiresRolesTitle(PERMISSION_UUIDS.DEVICE_MANAGE)
                : 'Edit device parameters'
          },
          /* No separate Propose a Change action: the dialog above is the only form, and for
             somebody who may not save it its footer files a proposal. See `proposeMode`. */
          /* What is already waiting on this machine, only when something is. The count comes from
             RLS, so it is what this person may see. */
          openForSelected.length > 0 && {
            label: `View in Approvals (${openForSelected.length})`,
            icon: <IconInbox size={13} />,
            to: approvalsForUrl(selectedDevice.asset_id),
            onClick: () => onViewApprovals?.(selectedDevice),
            title: `${plural(openForSelected.length, 'change')} to this device awaiting a decision. Opens the approvals queue, filtered to it`
          },
          {
            // The device's readings over time, a chart a metric with its latest reading, and their
            // CSV export.
            label: 'View in History', icon: <IconChartLine size={13} />,
            to: deviceHistoryUrl(selectedDevice.asset_id),
            title: "Chart this device's readings over time on the History page, and export them"
          },
          /* One action that follows the model: View when one is attached, Add when none is. Viewing
             needs no permission; attaching does, and an archived device cannot take a new one. A
             replay lane views its machine's model and is never offered Add. */
          (!selectedDevice.shadow_of || modelPath) && {
            label: modelPath ? 'View 3D Model' : 'Add 3D Model…',
            icon: <IconCube size={13} />,
            onClick: () => setModelOpen(true),
            disabled: !modelPath && (!canManage || selectedDevice.is_archived),
            title: selectedDevice.shadow_of
              ? `Turn and zoom the 3D model of ${laneMachine.asset_name}, which this replay lane shows`
              : modelPath
              ? "Turn and zoom this device's 3D model, and download its file"
              : !canManage
                ? requiresRolesTitle(PERMISSION_UUIDS.DEVICE_MANAGE)
                : selectedDevice.is_archived
                  ? 'Restore this device to attach a 3D model'
                  : "Attach a 3D model to this device. It is exported in the device's AAS"
          },
          /* Every role reads automations, so nothing here is gated. The count is what applies: the
             automations that name the device, and the site-wide ones. */
          !selectedDevice.shadow_of && {
            label: automationCount === null ? 'View in Automations' : `View in Automations (${automationCount})`,
            icon: <IconZap size={13} />,
            to: automationsForEntityUrl(selectedDevice.asset_id),
            title: 'Open the Automations page on the automations that apply to this device, and why'
          },
          {
            // A read of what the device declared at birth: not gated on device:manage and not
            // refused for an archived device, like the AAS export.
            label: 'Configuration Parameters', icon: <IconFileText size={13} />,
            onClick: () => setConfigAsset(selectedDevice),
            title: 'Inspect the DBIRTH metric parameters this device reported'
          },
          /* Withheld from a replay lane: a nameplate carries a serial number that identifies one
             physical object, and a shadow is a recording of an asset, not a second asset. */
          !selectedDevice.shadow_of && {
            // Directly above the exports on purpose: it is the only thing here that changes what
            // they contain.
            label: 'Digital Nameplate…', icon: <IconTag size={13} />,
            onClick: () => setNameplateFor(selectedDevice),
            title: canManage
              ? "Manufacturer, serial number and versions — exported in this device's AAS"
              : `View this device's nameplate. ${requiresRolesTitle(PERMISSION_UUIDS.DEVICE_MANAGE)} to edit it`
          },
          {
            // One action for the three formats. A read, so not gated on device:manage and not
            // refused for an archived device; the dialog says when the bundle is withheld.
            label: 'Export…',
            icon: <IconDownload size={13} />,
            onClick: () => setExportFor(selectedDevice),
            title: 'Download this device as AAS JSON, an AASX package or a bundle with its history'
          },
          /* Also withheld from a replay lane: links are resolved through `shadow_of` at read time,
             and a copy here would go stale. */
          !selectedDevice.shadow_of && {
            label: 'Attached Links', icon: <IconBookOpen size={13} />,
            onClick: () => setDocsForDevice(selectedDevice),
            title: 'Attach or edit links for this device — documents, an asset register, a file repository, any URL'
          },
          /* Withheld from a reader who may not open the page: the nav hides Audit Trail without
             `audit_trail:read`. `.filter(Boolean)` drops it. */
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: trailUrl(selectedDevice.asset_id, 'DEVICE'),
            onClick: () => onViewTrail?.(selectedDevice),
            title: 'Open the Audit Trail filtered to this device'
          },
          // Archive only, never beside Restore: the two are mutually exclusive states of the
          // same row, and offering both would make one of them a no-op.
          !selectedDevice.is_archived && {
            label: 'Archive Device', icon: <IconArchive size={13} />,
            onClick: () => setArchiveTarget(selectedDevice),
            disabled: !canArchive,
            danger: true,
            title: !canArchive ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE) : 'Archive this device: take it out of commission'
          },
        ].filter(Boolean) : []}
      >
        {/* The device's own windows, and its cell's. */}
        {selectedDevice && (
          <SuppressionWindows
            kind="device"
            subjectId={selectedDevice.asset_id}
            subjectName={selectedDevice.asset_name}
            cell={cellById.get(selectedLocation?.effective_cell_id)
              ? { id: selectedLocation.effective_cell_id, name: cellById.get(selectedLocation.effective_cell_id).cell_name }
              : null}
            userRole={userRole}
            showToast={showToast}
            open={!!selectedDevice}
          />
        )}
      </ContextPanel>

      {/* The Quarantine row's drawer. Its acts open the dialogs the row's did. */}
      <QuarantineDrawer
        item={selectedHeld}
        suggestion={selectedHeld ? suggestMatches(selectedHeld, assets, schemas)[0] || null : null}
        catalog={catalog}
        canApprove={canApprove}
        canReject={canReject}
        canArchive={canArchive}
        onApprove={setApproveItem}
        onReject={setRejectTarget}
        onArchive={setArchiveTarget}
        onSelectGateway={onSelectGateway}
        onClose={() => setSelectedId(null)}
        onCopy={showToast}
      />
    </div>
  )
}
