import React, { useState, useCallback, useMemo } from 'react'
import { Callout } from '../common/Callout'
import { RecordChip } from '../common/RecordChip'
import { OverflowText } from '../common/OverflowText'
import { PlaceTree, cellEquipmentNodes, placeIndex } from '../common/PlaceTree'
import { areaUrl, cellHistoryUrl, cellUrl, devicesInCellUrl, devicesInServiceInCellsUrl, siteMapAreaUrl, trailUrl, unassignedDevicesUrl } from '../../routes'
import { api } from '../../api'
import { PERMISSION_UUIDS, REALTIME_ENABLED, refreshInterval } from '../../constants'
import { requiresRolesTitle } from '../../hooks/usePermissions'
import { usePolling } from '../../hooks/usePolling'
import { useRealtimeTable } from '../../hooks/useRealtimeTable'
import { gatewayChipProps, gatewayNeedsAttention } from '../../utils/gatewayStatus'
import { groupDevicesByCell, NON_CELL_SOURCES } from '../../utils/cellResolution'
import { TagList } from '../common/TagList'
import { ActionButton } from '../common/ActionButton'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { sameForm, useFormCheck } from '../../hooks/useFormCheck'
import { usePendingAction } from '../../hooks/usePendingAction'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { SuppressionWindows } from '../common/SuppressionWindows'
import { patchFromForm, formFromPatch, submitProposal, proposalNotice } from '../../utils/proposeFromForm'
import { CellIcon, CELL_ICONS, DEFAULT_CELL_ICON } from '../../utils/cellIcon'
import { AreaIcon } from '../../utils/areaIcon'
import { placeNameProblem, unsBridgeOn, unsPathIndex } from '../../utils/unsPath'
import { unsFilterField, UnsRenameNote } from '../common/UnsPlace'
import { isPlaced, MIN_PIN_SPACING_SETTING, DEFAULT_MIN_PIN_SPACING } from '../../utils/areaPlans'
import { cellWarnings } from '../../utils/drawerWarnings'
import { useSetting } from '../../hooks/useSettings'
import { CellPlacementPicker } from '../common/CellPlacementPicker'
import { ExpandablePlanPreview } from '../common/AreaPlanPreview'
import { ArchiveModal } from '../modals/ArchiveModal'
import { RestoreEntityModal } from '../modals/RestoreEntityModal'
import { EntityLinksModal } from '../modals/EntityLinksModal'
import {
  IconLayoutDashboard,
  IconChartLine,
  IconPlus,
  IconPencil,
  IconArchive,
  IconRefreshCw,
  IconBookOpen,
  IconHistory,
  IconShieldAlert,
  IconCpu,
  IconMap
} from '../common/Icons'
import { CardHeading } from '../common/CardHeading'
import { Badge, ArchivedBadge } from '../common/Badge'
import { SearchInput } from '../common/SearchInput'
import { SortHeader } from '../common/SortHeader'
import { ClearFilters } from '../common/ClearFilters'
import { LoadingState } from '../common/LoadingState'
import { EmptyState } from '../common/EmptyState'
import { Modal } from '../common/Modal'
import { RequiredMark } from '../common/RequiredMark'
import { plural } from '../../utils/format'
import { deviceChipProps, deviceColumnTags, devicesOnlineLabel } from '../../utils/deviceStatus'
import { inServiceDevices, inServiceGateways } from '../../utils/inService'
import { alertIndex, alertForDevice } from '../../utils/alertSubjects'
import { useArrivalSelection } from '../../hooks/useArrivalSelection'
import { useUrlList, useUrlState } from '../../hooks/useUrlState'
import { FilterDropdown } from '../common/FilterChecklist'
import {
  LIFECYCLE_ALIASES, LIFECYCLE_DEFAULT, LIFECYCLE_OPTIONS, LIFECYCLE_VALUES, applyFacets, lifecycleChanged, lifecycleOf
} from '../../utils/listFilters'
import { useSortableRows } from '../../hooks/useTableSort'
import { Tooltip } from '../common/Tooltip'

export function CellsTab({ showToast, onSelectDevice, onSelectGateway, onSelectArea, onViewTrail, onShowOnSiteMap, hasPermission, userRole = null, activeAlerts = [] }) {
  /** Devices Grafana currently has an alert firing on -- see utils/alertSubjects.js. */
  const alerts = React.useMemo(() => alertIndex(activeAlerts), [activeAlerts])
  /** A device in the table's Devices column, as the drawer draws it, with its state in words too. */
  const deviceChip = (d) => <RecordChip {...deviceChipProps(d, alertForDevice(alerts, d))} onNavigate={() => onSelectDevice?.(d.asset_id)} />
  const [cells, setCells]       = useState([])
  const [areas, setAreas]       = useState([])
  const [assets, setAssets]     = useState([])
  // Every gateway, for where a gateway that serves a cell from elsewhere is filed. Empty when the read
  // failed: the cells' own gateways come embedded with them.
  const [gatewayRows, setGatewayRows] = useState([])
  const [loading, setLoading]   = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [formError, setFormError] = useState(null)
  const [editing, setEditing]   = useState(null)
  // DEFAULT_CELL_ICON rather than the literal 'Factory': the column's default, the CHECK
  // constraint and this form all have to agree, and one imported constant is one place they can.
  // `area_id` '' is unfiled and `plan_x`/`plan_y` '' is unplaced;
  // api.js turns each into NULL.
  const blank = { cell_name: '', description: '', icon: DEFAULT_CELL_ICON, area_id: '', plan_x: '', plan_y: '' }
  const [formVal, setFormVal]   = useState(blank)
  // What the form opened with.
  const [formOpened, setFormOpened] = useState(blank)
  // The spacing the database enforces between two cells on one plan; the picker refuses earlier.
  const minSpacingSetting = useSetting(MIN_PIN_SPACING_SETTING, DEFAULT_MIN_PIN_SPACING)
  const minSpacing = Number.isFinite(Number(minSpacingSetting)) ? Number(minSpacingSetting) : DEFAULT_MIN_PIN_SPACING
  const [archiveTarget, setArchiveTarget] = useState(null)
  // The archived cell whose Restore dialog is open.
  const [restoreTarget, setRestoreTarget] = useState(null)
  const [linksForCell, setLinksForCell] = useState(null)
  // Each device's place in the Unified Namespace (utils/unsPath.js): undefined while the bridge is
  // off or before the first read, null when the read failed.
  const [unsPaths, setUnsPaths] = useState(undefined)
  // The filters are query parameters. A cell handed over from another page arrives as
  // `?search=<cell_id>`; the search predicate matches cell_id or cell_name.
  const [lifecycle, setLifecycle] = useUrlList('lifecycle', LIFECYCLE_DEFAULT, { allowed: LIFECYCLE_VALUES, aliases: LIFECYCLE_ALIASES })
  const [searchQuery, setSearchQuery] = useUrlState('search')
  const [attentionOnly, setAttentionOnly] = useUrlState('attention', false)
  const [emptyOnly, setEmptyOnly] = useUrlState('empty', false)
  const clearSearch = useCallback(() => setSearchQuery(''), [setSearchQuery])

  const loadAll = useCallback(async (signal) => {
    try {
      // /api/v1/cells embeds each cell's gateways only. Device membership is the resolved effective
      // cell, grouped from `assets` by groupDevicesByCell.
      const [c, a, ar, g, uns] = await Promise.all([
        api.get('/api/v1/cells', { signal }),
        api.get('/api/v1/devices', { signal }),
        api.get('/api/v1/areas', { signal }).catch(() => []),
        api.get('/api/v1/gateways', { signal }).catch(() => []),
        // Read only while the bridge publishes; tolerated, and the drawer says it could not be read.
        unsBridgeOn() ? api.get('/api/v1/uns-paths', { signal }).catch(() => null) : undefined
      ])
      setCells(c); setAssets(a); setAreas(ar); setGatewayRows(g || [])
      setUnsPaths(uns === undefined ? undefined : unsPathIndex(uns))

      /* This person's open proposals, so the edit dialog can seed itself with an open patch rather
         than replace it. Tolerated rather than required. */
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
  // gateways and devices are watched too: a device moving between gateways changes this page
  // without touching a `cells` row.
  useRealtimeTable(['cells', 'gateways', 'devices', 'areas'], loadAll, { enabled: REALTIME_ENABLED })

  // In-flight state for the form's Save. Restore's is its dialog's.
  const [saving, runSave] = usePendingAction()

  const save = async () => {
    try {
      /* THE FORK IS AT THE END, not at the beginning: the fields, their validation and their null
         handling are shared, and only the last step differs -- by who is asking. */
      // A place is a pair: half of one is none of it.
      const placed = formVal.plan_x !== '' && formVal.plan_y !== '' && formVal.plan_x !== null && formVal.plan_y !== null
      const form = { ...formVal, plan_x: placed ? Number(formVal.plan_x) : '', plan_y: placed ? Number(formVal.plan_y) : '' }
      if (proposeMode) {
        if (!editing) throw new Error('A cell can only be created by an Administrator.')
        const patch = patchFromForm('cell', editing, form)
        const filed = await submitProposal({
          kind: 'cell', entityId: editing.cell_id, patch,
          rationale: formVal.__rationale, proposalId: editingProposal?.id
        })
        setShowForm(false); setEditingProposal(null); loadAll()
        const { msg, to } = proposalNotice(editing.cell_name, filed?.id ?? editingProposal?.id, !!editingProposal)
        showToast(msg, 'success', { to })
        return
      }

      const saved = editing
        ? await api.put(`/api/v1/cells/${editing.cell_id}`, form)
        : await api.post('/api/v1/cells', form)
      setShowForm(false); loadAll()
      showToast(`Cell '${form.cell_name}' ${editing ? 'saved' : 'created'}`, 'success', { to: cellUrl(editing?.cell_id ?? saved?.id) })
    } catch (e) { setFormError(e.message) }
  }

  const closeForm = () => { setShowForm(false); setEditingProposal(null) }

  const archiveCell = async (days) => {
    await api.post(`/api/v1/cells/${archiveTarget.cell_id}/archive`, { auto_delete_days: days })
    // Closed after the request, so ArchiveModal holds its Archiving state for the round trip, and
    // only once it succeeded: a refusal is shown in the dialog.
    setArchiveTarget(null); loadAll()
    showToast(`Cell '${archiveTarget.cell_name}' archived`, 'success', { to: cellUrl(archiveTarget.cell_id) })
  }

  // Run from the Restore dialog, which shows a refusal and stays open.
  const restoreCell = async (cellId, name) => {
    await api.post(`/api/v1/cells/${cellId}/restore`, {})
    setRestoreTarget(null); loadAll()
    showToast(`Cell '${name}' restored to active service`, 'success', { to: cellUrl(cellId) })
  }

  // An ID, not the cell object: this page polls, so the selection is resolved against `cells` on
  // every render. In the address as `?cell=`.
  const [selectedId, setSelectedId] = useUrlState('cell', '', { allowed: loading ? null : cells.map(c => c.cell_id) })
  const toggleCell = (cellId) => setSelectedId(id => id === cellId ? null : cellId)
  // Enter or Space on the element itself acts as its click; a key on a control inside it is that
  // control's.
  const onOwnKey = (act) => (e) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    if (e.key === ' ') e.preventDefault()
    act()
  }

  const canManage = hasPermission(PERMISSION_UUIDS.CELL_MANAGE)
  const canArchive = hasPermission(PERMISSION_UUIDS.ARCHIVE_MANAGE)
  const canReadTrail = hasPermission(PERMISSION_UUIDS.AUDIT_TRAIL_READ)
  const canPropose = hasPermission(PERMISSION_UUIDS.PROPOSAL_CREATE)

  /* One form, two endings (utils/proposeFromForm.js): for somebody who may not save it, the footer
     files a proposal. Derived rather than stored, so it cannot disagree with the permission. */
  const proposeMode = !canManage && canPropose
  const [editingProposal, setEditingProposal] = useState(null)
  const [openProposals, setOpenProposals] = useState([])

  // The database refuses the same names. A proposal of nothing is refused too, so one not filed yet is
  // held to what it would change.
  const nameProblem = placeNameProblem(formVal.cell_name, 'cell')
  const nameGiven = (formVal.cell_name || '').trim() !== ''
  const formCheck = useFormCheck({
    name: { id: 'cell-name', missing: !nameGiven && nameProblem, wrong: nameGiven && nameProblem },
  }, {
    unchanged: !!editing && (proposeMode && !editingProposal
      ? Object.keys(patchFromForm('cell', editing, formVal)).length === 0
      : sameForm(formOpened, formVal)),
  })

  const openForm = (cell, seed) => {
    setEditing(cell); setFormVal(seed); setFormOpened(seed); setFormError(null); formCheck.reset(); setShowForm(true)
  }

  // Devices that resolve to no cell, surfaced only when that is an unanswered question. Site-Wide
  // and Area-Wide are deliberate answers, and Simulated and Shadow devices cannot be given a cell.
  // `effective_cell_id`, not `cell_id`, which is NULL for every device that inherits.
  const unlinkedDevices = assets.filter(a =>
    !a.is_archived && !a.effective_cell_id && !NON_CELL_SOURCES.has(a.location_source)
  )

  // Cell membership, grouped from the device list this page already holds: a cell's devices are
  // those that resolve to it, which no PostgREST embed can express.
  const devicesByCell = useMemo(() => groupDevicesByCell(assets), [assets])

  const areaOf = (areaId) => areas.find(a => a.area_id === areaId) || null
  const formArea = areaOf(formVal.area_id)

  /** A place belongs to one area's plan, so changing the area clears it. */
  const chooseArea = (areaId) => {
    setFormVal(f => ({ ...f, area_id: areaId, plan_x: '', plan_y: '' }))
  }

  // Every count on this page counts equipment in service, as the Site Map does.
  const liveGateways = (c) => inServiceGateways(c.gateways)
  const liveDevices = (c) => inServiceDevices(devicesByCell.get(c.cell_id))

  // gatewayNeedsAttention(), not `gatewayLiveStatus(g) !== 'ONLINE'`: PENDING_ENROLLMENT and
  // AWAITING_BIRTH are unfinished tasks, not faults.
  const cellNeedsAttention = (c) =>
    liveGateways(c).some(g => gatewayNeedsAttention(g)) ||
    liveDevices(c).some(a => a.is_quarantined)

  // One test for the filter, the badge and the help: nothing in service here at all. A gateway
  // serving no devices is not empty.
  const cellIsEmpty = (c) => liveGateways(c).length === 0 && liveDevices(c).length === 0

  // Lifecycle is any of its values, and each toggle a facet of one value, so every count is over
  // what the search and the other filters let through: a toggle's number is the rows pressing it shows.
  const { rows: matchingCells, counts: facetCounts } = applyFacets(cells, [
    { key: 'lifecycle', chosen: lifecycle, values: lifecycleOf },
    { key: 'attention', chosen: attentionOnly ? [true] : [], values: c => (cellNeedsAttention(c) ? [true] : []) },
    { key: 'empty', chosen: emptyOnly ? [true] : [], values: c => (cellIsEmpty(c) ? [true] : []) },
  ], (c) => {
    if (searchQuery) {
      const q = searchQuery.toLowerCase()
      if (!String(c.cell_id).toLowerCase().includes(q) && !c.cell_name.toLowerCase().includes(q)) return false
    }
    return true
  })

  // An unfiled cell has no area to sort by, so it goes last either way.
  const sortColumns = useMemo(() => {
    const areaNames = new Map(areas.map(a => [a.area_id, a.area_name]))
    return {
      name: { type: 'text', value: c => c.cell_name },
      area: { type: 'text', value: c => (c.area_id ? areaNames.get(c.area_id) || c.area_id : null) },
      gateways: { type: 'number', value: c => inServiceGateways(c.gateways).length },
      devices: { type: 'number', value: c => inServiceDevices(devicesByCell.get(c.cell_id)).length }
    }
  }, [areas, devicesByCell])
  const [filteredCells, sort] = useSortableRows(matchingCells, sortColumns)
  // Whether a row has a description, so every row keeps the line one takes.
  const described = filteredCells.some(c => c.description)

  const attentionCount = facetCounts.attention.get(true) ?? 0
  const emptyCount = facetCounts.empty.get(true) ?? 0
  const activeFilterCount =
    (searchQuery ? 1 : 0) + (attentionOnly ? 1 : 0) + (emptyOnly ? 1 : 0) + (lifecycleChanged(lifecycle) ? 1 : 0)

  // Arriving from a cell chip or the Site Map with one cell named: open it, and show it whatever
  // its state. Identifier equality only, since the search predicate also matches names.
  useArrivalSelection(
    searchQuery,
    cells,
    (c, term) => c.cell_id === term,
    (c) => {
      if (c.is_archived && lifecycle.length > 0 && !lifecycle.includes('archived')) setLifecycle(v => [...v, 'archived'])
      setSelectedId(c.cell_id)
    }
  )

  // A cell that is deleted resolves to null and the drawer closes itself.
  const selectedCell = cells.find(c => c.cell_id === selectedId) || null
  const selectedCellGateways = selectedCell?.gateways || []
  const selectedCellDevices = selectedCell ? (devicesByCell.get(selectedCell.cell_id) || []) : []
  const selectedCellArea = selectedCell ? areaOf(selectedCell.area_id) : null
  // What the database counts before it archives a cell, and refuses while either is non-zero:
  // every device that resolves here, whatever its lifecycle, and every gateway filed here.
  const selectedCellItems = selectedCellDevices.length + selectedCellGateways.length
  const selectedCellHolds = [
    selectedCellDevices.length > 0 && plural(selectedCellDevices.length, 'device'),
    selectedCellGateways.length > 0 && plural(selectedCellGateways.length, 'gateway')
  ].filter(Boolean).join(' and ')
  const selectedCellQuarantined = selectedCellDevices.filter(d => d.is_quarantined).length
  // What the drawer counts: devices in service, as the table does.
  const selectedCellLiveDevices = selectedCell ? liveDevices(selectedCell) : []
  // The cell's branch of the Areas and Site Map tree: its gateways, each with the devices under it filed
  // here, then its devices with no gateway. A cell's name in it selects that cell here.
  const selectedCellTree = selectedCell ? cellEquipmentNodes(selectedCell, placeIndex({
    cells, areas, devices: assets, alerts, onSelectDevice, onSelectGateway, onSelectCell: (id) => setSelectedId(id),
    gateways: gatewayRows.length ? gatewayRows : cells.flatMap(c => c.gateways || []),
  })) : []

  return (
    <div className="page-layout page-fill">
      <div className="page-main">
      {/* Above the card: a page-level finding, and the first thing worth knowing on arrival. */}
      {unlinkedDevices.length > 0 && (
        <Callout tone="warning" page>
          <strong>{plural(unlinkedDevices.length, 'device')} not linked to any cell.</strong>{' '}
          Set a cell on each device from the Devices page, give its gateway a cell on the Gateways page,
          or mark it Site-Wide or Area-Wide if it belongs to no single cell.
          {/* Each a chip that opens it; past five, one link to the Devices page's Unassigned lane. */}
          <TagList
            limit={5}
            tags={unlinkedDevices.map(a => ({ key: a.asset_id, label: a.asset_name, chip: deviceChip(a) }))}
            more={{ to: unassignedDevicesUrl(), title: "Show every device with no cell, under the Cell filter's Unassigned", noun: 'devices' }}
          />
        </Callout>
      )}

      {/* One card, composed as every card is: the title, then the toolbar that narrows what is
          below and ends in the primary action. */}
      <div className="card card-fill">
        <CardHeading
          icon={<IconLayoutDashboard size={15} />}
          title="Cells"
          description="A line, bay or group of assets within an area. Gateways and devices are filed in cells, which can be pinned on the area’s plan."
        />

          <div className="filter-bar">
            <SearchInput
              value={searchQuery}
              onChange={v => (v ? setSearchQuery(v) : clearSearch())}
              placeholder="Search by Cell UUID or name…"
              ariaLabel="Search cells"
            />

            {/* Lifecycle is a filter like the rest, opening on Active; the counts are beside each value. */}
            <FilterDropdown
              label="Lifecycle"
              noun="lifecycle"
              plural="lifecycles"
              options={LIFECYCLE_OPTIONS}
              value={lifecycle}
              onChange={setLifecycle}
              counts={facetCounts.lifecycle}
              defaultValue={LIFECYCLE_DEFAULT}
              everyIsAny
              width="sm"
            />

            <Tooltip text="Cells containing an offline or stale gateway, or any quarantined device. Counted among those the other filters show.">
              <button
                className={`btn btn-sm ${attentionOnly ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setAttentionOnly(v => !v)}
                aria-pressed={attentionOnly}
              >
                <IconShieldAlert size={13} /> Needs attention ({attentionCount})
              </button>
            </Tooltip>

            <Tooltip text="Cells with no gateway and no device in service. Counted among those the other filters show.">
              <button
                className={`btn btn-sm ${emptyOnly ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setEmptyOnly(v => !v)}
                aria-pressed={emptyOnly}
              >
                Empty ({emptyCount})
              </button>
            </Tooltip>

            <div className="filter-bar-actions">
              <ClearFilters
                count={activeFilterCount}
                onClear={() => { clearSearch(); setAttentionOnly(false); setEmptyOnly(false); setLifecycle(LIFECYCLE_DEFAULT) }}
              />
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canManage}
                deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.CELL_MANAGE)}
                onClick={() => openForm(null, blank)}
              >
                <IconPlus size={14} /> New Cell
              </ActionButton>
            </div>
          </div>

        {/* One table, not a card per cell: a cell reads as one row and the drawer holds its detail,
            which is what keeps the page scannable at any fleet size. */}
        {loading ? (
          <LoadingState label="cells" />
        ) : filteredCells.length === 0 ? (
          <EmptyState
            icon={<IconLayoutDashboard size={36} />}
            filtered={cells.length > 0}
            message="No cells yet. Add one, then file it in an area."
            filteredMessage="No cells match these filters."
          />
        ) : (
          <div className="table-wrap">
            {/* Fits its card: a column the card has no room for goes, and the drawer has it (App.css). */}
            <table className="table-fit">
              <thead>
                <tr>
                  {/* The cell's own glyph, chosen in the New Cell form. Its header is a
                      screen-reader label, because a 32px column cannot carry a word. */}
                  <th className="cell-icon-col"><span className="sr-only">Icon</span></th>
                  <SortHeader sort={sort} column="name" className="fit-name">Cell</SortHeader>
                  <SortHeader sort={sort} column="area" title="The ISA-95 area the cell is in. NOT PLACED marks a cell with no place on its plan. Edit Details files or places it.">Area</SortHeader>
                  <SortHeader sort={sort} column="gateways" className="fit-1100" title="Gateways in service filed in this cell, each with its status.">Gateways</SortHeader>
                  <SortHeader sort={sort} column="devices" className="fit-700" title="Devices in service in this cell: its gateways' devices, plus any device filed here explicitly, a quarantined one first.">Devices</SortHeader>
                </tr>
              </thead>
              <tbody>
                {filteredCells.map(c => {
                  const cellGateways = liveGateways(c)
                  // Devices that RESOLVE to this cell, not those merely reachable through its
                  // gateways -- see groupDevicesByCell.
                  const cellAssets = liveDevices(c)
                  const cellArea = c.area_id ? areas.find(a => a.area_id === c.area_id) : null

                  return (
                    <tr
                      key={c.cell_id}
                      className={`row-selectable${selectedId === c.cell_id ? ' row-selected' : ''}${c.is_archived ? ' row-archived' : ''}`}
                      tabIndex={0}
                      onClick={rowSelectHandler(() => toggleCell(c.cell_id))}
                      onKeyDown={onOwnKey(() => toggleCell(c.cell_id))}
                    >
                      <td className="cell-icon-col"><CellIcon cell={c} size={16} /></td>
                      <td className="fit-name">
                        {/* One line for the name and one for the description, each cut and sliding, as
                            on the Areas page. */}
                        <div className="fit-name-line">
                          <strong><OverflowText>{c.cell_name}</OverflowText></strong>
                          {c.is_archived && (
                            <ArchivedBadge size="sm" className="badge-follow" title="Archived: out of service, with no devices or gateways in it" />
                          )}
                        </div>
                        {described && <OverflowText className="cell-meta">{c.description || '\u00a0'}</OverflowText>}
                      </td>
                      <td>
                        {/* Unfiled is a state to act on, in the queue's colour; a place is context,
                            a chip that opens the area, flagged while the cell has no place on its plan
                            (the default outline takes a place as a plan does). */}
                        {!c.area_id
                          ? <div className="badge-line"><Badge tone="warning" size="sm">Unfiled</Badge></div>
                          : (
                            <RecordChip
                              kind="areas"
                              to={areaUrl(c.area_id)}
                              onNavigate={() => onSelectArea?.(c.area_id)}
                              icon={cellArea ? <AreaIcon area={cellArea} size={11} /> : undefined}
                              name={cellArea?.area_name || c.area_id}
                              note={isPlaced(c) ? null : 'This cell has no place on its plan yet: set one in Edit Details.'}
                              flag={!isPlaced(c) && { text: 'NOT PLACED', tone: 'warning' }}
                            />
                          )}
                      </td>
                      <td className="fit-1100">
                        {/* One line, as the Areas page's gateways are; no page lists a cell's
                            gateways, so the rest open in the cell's drawer. */}
                        <TagList
                          line
                          more={{ to: cellUrl(c.cell_id, c.is_archived), title: `Open ${c.cell_name}'s details, which list every gateway in it`, noun: 'gateways', onNavigate: () => setSelectedId(c.cell_id) }}
                          tags={cellGateways.map(g => ({
                            key: g.gateway_id,
                            // The overflow tooltip reads names; these are keyed by UUID.
                            label: g.gateway_name,
                            chip: <RecordChip {...gatewayChipProps(g)} onNavigate={() => onSelectGateway?.(g.gateway_id)} />
                          }))}
                        />
                      </td>
                      <td className="fit-700">
                        {/* The same column as Devices on the Areas and Gateways pages: the rest are one
                            link to the Devices page on this cell's devices, a quarantined device first. */}
                        <TagList
                          line
                          tags={deviceColumnTags(cellAssets, deviceChip)}
                          more={{ to: devicesInServiceInCellsUrl([c.cell_id]), title: `Show every device in ${c.cell_name} on the Devices page`, noun: 'devices' }}
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showForm && (
        <Modal
          title={editing ? 'Edit Cell' : 'New Cell'}
          subject={editing?.cell_name}
          icon={editing ? <IconPencil size={18} /> : <IconPlus size={18} />}
          lead={proposeMode ? 'Files this as a proposal, for an approver to decide.' : editing ? 'Saves the changes to this cell.' : 'Adds a cell, where gateways and devices are placed.'}
          size="md"
          busy={saving}
          onClose={closeForm}
          problem={formCheck.problem}
          error={formError}
          dismiss="Cancel"
          footer={
            <ActionButton
              pending={saving}
              // Named for the act, not for the button: creating a cell and editing one are
              // different waits and the operator knows which they asked for.
              pendingLabel={proposeMode ? 'Proposing…' : editing ? 'Saving…' : 'Creating…'}
              onClick={() => formCheck.press(() => runSave(save))}
              title={proposeMode ? 'Ask for these changes — an approver applies them, or says why not' : undefined}
            >
              {proposeMode ? (editingProposal ? 'Update Your Proposal' : 'Propose a Change') : 'Save Cell'}
            </ActionButton>
          }
        >
          <div className="form-group">
            <label className="form-label" htmlFor="cell-name">Cell Name <RequiredMark /></label>
            <input id="cell-name" className="form-control" value={formVal.cell_name} onChange={e => setFormVal(f => ({ ...f, cell_name: e.target.value }))} placeholder="e.g. Assembly Line 1" aria-required="true" {...fieldErrorProps(formCheck.errors.name, 'cell-name-error')} />
            <UnsRenameNote
              index={unsPaths}
              renamed={!!editing && (formVal.cell_name || '').trim() !== editing.cell_name}
              cellId={editing?.cell_id}
            />
            <FieldError id="cell-name-error" error={formCheck.errors.name} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="cell-description">Description (Optional)</label>
            <Tooltip text="Shown under the cell's name in the table, and in its details panel">
              <input id="cell-description" className="form-control" value={formVal.description || ''} onChange={e => setFormVal(f => ({ ...f, description: e.target.value }))} placeholder="e.g. Five-axis machining, two shifts" />
            </Tooltip>
          </div>
          <div className="form-group">
            {/* A grid of buttons, not a select: the choice is visual. Each picture's name is its
                accessible name and its tooltip, so the grid shows the pictures alone. */}
            <label className="form-label">Cell Icon</label>
            <div className="icon-picker" role="radiogroup" aria-label="Cell icon" aria-describedby="cell-icon-hint">
              {CELL_ICONS.map(({ key, label, Icon }) => (
                <Tooltip key={key} text={label}>
                  <button
                    type="button"
                    role="radio"
                    aria-label={label}
                    aria-checked={(formVal.icon || DEFAULT_CELL_ICON) === key}
                    className={`icon-picker-option ${(formVal.icon || DEFAULT_CELL_ICON) === key ? 'is-selected' : ''}`}
                    onClick={() => setFormVal(f => ({ ...f, icon: key }))}
                  >
                    <Icon size={20} aria-hidden="true" />
                  </button>
                </Tooltip>
              ))}
            </div>
            <div className="form-hint" id="cell-icon-hint">A picture to tell this cell apart on the Site Map and in lists.</div>
          </div>
          {/* Where the cell is: its area, and a place on that area's plan. An area is a row on
              the Areas page; the place is this cell's own. */}
          <div className="form-group">
            <label className="form-label" htmlFor="cell-area">Area</label>
            <Tooltip text="The ISA-95 area this cell is in. Unfiled cells are listed as a queue on the Areas page.">
              <select
                id="cell-area"
                className="form-control"
                value={formVal.area_id || ''}
                onChange={e => chooseArea(e.target.value)}
              >
                <option value="">— Unfiled —</option>
                {areas.map(a => <option key={a.area_id} value={a.area_id}>{a.area_name}</option>)}
              </select>
            </Tooltip>
          </div>
          {formArea && (
            <div className="form-group">
              <div className="form-label">Place on the Plan</div>
              <CellPlacementPicker
                area={formArea}
                cells={cells}
                cellId={editing?.cell_id || null}
                cellIcon={formVal.icon}
                value={formVal.plan_x !== '' && formVal.plan_y !== '' && formVal.plan_x !== null && formVal.plan_y !== null
                  ? { x: Number(formVal.plan_x), y: Number(formVal.plan_y) }
                  : null}
                onChange={p => setFormVal(f => ({ ...f, plan_x: p ? p.x : '', plan_y: p ? p.y : '' }))}
                minSpacing={minSpacing}
              />
            </div>
          )}
          {/* The rationale, only when proposing: it is written to an approver who has not stood
              in the cell. */}
          {proposeMode && (
            <div className="form-group">
              <label className="form-label" htmlFor="cell-propose-rationale">Why (optional)</label>
              <textarea
                id="cell-propose-rationale"
                className="form-control"
                rows={2}
                value={formVal.__rationale || ''}
                onChange={e => setFormVal(f => ({ ...f, __rationale: e.target.value }))}
                placeholder="e.g. the cell was renamed on the area plan last month"
              />
            </div>
          )}
        </Modal>
      )}

      {archiveTarget && (
        <ArchiveModal
          type="cell" entityId={archiveTarget.cell_id} displayName={archiveTarget.cell_name}
          onArchive={archiveCell} onCancel={() => setArchiveTarget(null)}
        />
      )}

      {restoreTarget && (
        <RestoreEntityModal
          type="cell" name={restoreTarget.cell_name}
          onConfirm={() => restoreCell(restoreTarget.cell_id, restoreTarget.cell_name)} onCancel={() => setRestoreTarget(null)}
        />
      )}

      {linksForCell && (
        <EntityLinksModal entityType="cell" entityId={linksForCell.cell_id} entityName={linksForCell.cell_name} onClose={() => setLinksForCell(null)} showToast={showToast} hasPermission={hasPermission} />
      )}
      </div>

      <ContextPanel
        open={!!selectedCell}
        onClose={() => setSelectedId(null)}
        type="CELL"
        onCopy={showToast}
        title={selectedCell?.cell_name || ''}
        icon={selectedCell && <CellIcon cell={selectedCell} size={16} />}
        subtitle={selectedCell?.is_archived && <ArchivedBadge size="sm" />}
        warnings={cellWarnings(selectedCell)}
        recordId={selectedCell && { label: 'Cell UUID', value: selectedCell.cell_id }}
        description={selectedCell && { value: selectedCell.description }}
        fields={selectedCell ? [
          {
            label: 'Area',
            value: selectedCell.area_id
              ? (
                <RecordChip
                  kind="areas"
                  to={areaUrl(selectedCell.area_id)}
                  onNavigate={() => onSelectArea?.(selectedCell.area_id)}
                  icon={<AreaIcon area={selectedCellArea} size={11} />}
                  name={selectedCellArea?.area_name || selectedCell.area_id}
                />
              )
              : 'Unfiled',
            help: 'The ISA-95 area this cell is in. Its devices derive their area from it.'
          },
          {
            // The cell's branch of the area's tree: which device is behind which gateway. The devices'
            // count stays on the label, so how big the cell is and whether it is healthy read at a
            // glance; it counts what is in service, as the Site Map does.
            label: devicesOnlineLabel(selectedCellLiveDevices, 'Gateways and Devices'),
            value: selectedCellTree.length
              ? <PlaceTree key={selectedCell.cell_id} nodes={selectedCellTree} label={`${selectedCell.cell_name}: its gateways and devices`} />
              : null,
            full: true,
            help: 'Its gateways, each with its devices filed here, then any device with no gateway. A gateway filed elsewhere is dashed, with where it is filed.'
          },
          unsFilterField({ index: unsPaths, cellId: selectedCell.cell_id, onCopy: showToast }),
          // The purge timer.
          selectedCell.is_archived && {
            label: 'Retention',
            value: selectedCell.auto_delete_at
              ? `Auto-Purge: ${new Date(selectedCell.auto_delete_at).toLocaleDateString()}`
              : 'Never auto-purged',
            full: true
          },
        ].filter(Boolean) : []}
        actions={selectedCell ? [
          {
            label: proposeMode ? 'Propose a Change' : 'Edit Details', icon: <IconPencil size={13} />,
            // The primary while the cell is not archived; Restore Cell is, once it is.
            primary: !selectedCell.is_archived,
            onClick: () => {
              // Seeded with the open proposal's patch when there is one: one open proposal per
              // asset per person, so a second field extends the request.
              const mine = proposeMode
                ? openProposals.find(pr => pr.entity_type === 'cells' && pr.entity_id === selectedCell.cell_id)
                : null
              setEditingProposal(mine || null)
              openForm(selectedCell, {
                ...selectedCell,
                // The selects and the picker want '' for nothing, not null.
                area_id: selectedCell.area_id || '',
                plan_x: selectedCell.plan_x ?? '',
                plan_y: selectedCell.plan_y ?? '',
                ...formFromPatch('cell', mine?.patch)
              })
            },
            disabled: (!canManage && !canPropose) || selectedCell.is_archived,
            title: selectedCell.is_archived
              ? 'Restore this cell before editing it'
              : proposeMode
                ? 'Ask for a change to this cell — an approver applies it, or says why not'
                : !canManage && !canPropose
                  ? requiresRolesTitle(PERMISSION_UUIDS.CELL_MANAGE)
                  : 'Edit cell configuration'
          },
          {
            // Ungated, as the History page is: the machines of this cell compared over time, one
            // metric on one scale, and their hours of the day.
            label: 'View in History', icon: <IconChartLine size={13} />,
            to: cellHistoryUrl(selectedCell.cell_id),
            title: "Compare this cell's machines over time on the History page"
          },
          /* Withheld from a reader who may not open the page: the nav hides Audit Trail without
             `audit_trail:read`. `.filter(Boolean)` drops it. */
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: trailUrl(selectedCell.cell_id, 'CELL'),
            onClick: () => onViewTrail?.(selectedCell),
            title: 'Open the immutable audit trace for this cell'
          },
          // The Site Map draws areas, so an unfiled cell has nowhere to open.
          selectedCellArea && {
            label: 'View in Site Map', icon: <IconMap size={13} />,
            to: siteMapAreaUrl(selectedCellArea.area_id),
            onClick: () => onShowOnSiteMap?.(selectedCellArea.area_id),
            title: `Open the Site Map on ${selectedCellArea.area_name}, this cell's area`
          },
          {
            label: 'Attached Links', icon: <IconBookOpen size={13} />,
            onClick: () => setLinksForCell(selectedCell),
            title: 'Attach or edit links for this cell — documents, an asset register, a file repository, any URL'
          },
          // Beside Archive Cell, as the way to what holds it. The Devices page's roster leaves
          // quarantined devices to its Quarantine table, so the tooltip counts those.
          selectedCellDevices.length > 0 && {
            label: 'View in Devices', icon: <IconCpu size={13} />,
            to: devicesInCellUrl(selectedCell.cell_id),
            title: `Open the Devices page on this cell's devices, archived ones included.${selectedCellQuarantined
              ? ` ${plural(selectedCellQuarantined, 'quarantined device')} ${selectedCellQuarantined === 1 ? 'is' : 'are'} in its Quarantine table.`
              : ''}`
          },
          // Archive is a thing done to one cell you have chosen, like the actions before it.
          selectedCell.is_archived ? {
            label: 'Restore Cell', icon: <IconRefreshCw size={13} />,
            primary: true,
            onClick: () => setRestoreTarget(selectedCell),
            disabled: !canArchive,
            title: !canArchive ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE) : 'Restore cell back to active service'
          } : {
            label: 'Archive Cell', icon: <IconArchive size={13} />,
            onClick: () => setArchiveTarget(selectedCell),
            disabled: !canArchive || selectedCellItems > 0,
            danger: true,
            title: !canArchive
              ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE)
              : selectedCellItems > 0
                ? `This cell holds ${selectedCellHolds}. Move ${selectedCellItems === 1 ? 'it' : 'them'} to another cell, or delete ${selectedCellItems === 1 ? 'it' : 'them'}, then archive the cell.`
                : 'Archive Cell'
          },
        ].filter(Boolean) : []}
        // Its area's plan, with this cell's pin ringed and the area's other cells dimmed, and Expand
        // on it: a section after the fields, as the Areas drawer has it. A plan is managed from its
        // area, and an unfiled cell has none.
        beforeActions={selectedCellArea && (
          <div className="area-plan-panel">
            <div className="area-plan-panel-header">
              <span className="context-panel-section-label">Area plan</span>
            </div>
            {isPlaced(selectedCell)
              ? <ExpandablePlanPreview area={selectedCellArea} cells={cells} highlightCellId={selectedCell.cell_id} />
              : <span className="area-plan-panel-meta context-field-empty">Not placed — set a place in Edit Details</span>}
          </div>
        )}
      >
        {/* Every device in the cell when an alert is read. */}
        {selectedCell && (
          <SuppressionWindows
            kind="cell"
            subjectId={selectedCell.cell_id}
            subjectName={selectedCell.cell_name}
            userRole={userRole}
            showToast={showToast}
            open={!!selectedCell}
          />
        )}
      </ContextPanel>

    </div>
  )
}
