import React, { useState, useCallback, useMemo } from 'react'
import { RecordChip } from '../common/RecordChip'
import { OverflowText } from '../common/OverflowText'
import { Tooltip } from '../common/Tooltip'
import { TagList } from '../common/TagList'
import { AREA_WIDE_FLAG, PlaceTree, areaNodes, placeIndex } from '../common/PlaceTree'
import { areaHistoryUrl, areaUrl, cellUrl, devicesInAreaUrl, siteMapAreaUrl, trailUrl } from '../../routes'
import { alertForDevice, alertIndex } from '../../utils/alertSubjects'
import { gatewayChipProps } from '../../utils/gatewayStatus'
import { api } from '../../api'
import { PERMISSION_UUIDS, REALTIME_ENABLED, refreshInterval } from '../../constants'
import { requiresRolesTitle } from '../../hooks/usePermissions'
import { usePolling } from '../../hooks/usePolling'
import { useRealtimeTable } from '../../hooks/useRealtimeTable'
import { usePendingAction } from '../../hooks/usePendingAction'
import { useArrivalSelection } from '../../hooks/useArrivalSelection'
import { sameForm, useFormCheck } from '../../hooks/useFormCheck'
import { useUrlList, useUrlState } from '../../hooks/useUrlState'
import { FilterDropdown } from '../common/FilterChecklist'
import {
  LIFECYCLE_ALIASES, LIFECYCLE_DEFAULT, LIFECYCLE_OPTIONS, LIFECYCLE_VALUES, applyFacets, lifecycleChanged, lifecycleOf
} from '../../utils/listFilters'
import { useSortableRows } from '../../hooks/useTableSort'
import { isAreaWideSource, groupCellsByArea, groupDevicesByCell } from '../../utils/cellResolution'
import { isPlaced } from '../../utils/areaPlans'
import { areaWarnings } from '../../utils/drawerWarnings'
import { areaWideIn, archiveRefusal } from '../../utils/areaArchive'
import { areaWideInService, inServiceDevices, inServiceGateways } from '../../utils/inService'
import { deviceChipProps, deviceColumnTags, devicesOnlineLabel } from '../../utils/deviceStatus'
import { CellIcon } from '../../utils/cellIcon'
import { AreaIcon, AREA_ICONS, DEFAULT_AREA_ICON } from '../../utils/areaIcon'
import { placeNameProblem, unsBridgeOn, unsPathIndex, unsTopicRoot } from '../../utils/unsPath'
import { unsFilterField, UnsRenameNote } from '../common/UnsPlace'
import { patchFromForm, formFromPatch, submitProposal, proposalNotice } from '../../utils/proposeFromForm'
import { ActionButton } from '../common/ActionButton'
import { FieldError, fieldErrorProps } from '../common/FieldError'
import { ContextPanel, rowSelectHandler } from '../common/ContextPanel'
import { CardHeading } from '../common/CardHeading'
import { Badge, ArchivedBadge } from '../common/Badge'
import { Callout } from '../common/Callout'
import { SearchInput } from '../common/SearchInput'
import { SortHeader } from '../common/SortHeader'
import { ClearFilters } from '../common/ClearFilters'
import { LoadingState } from '../common/LoadingState'
import { EmptyState } from '../common/EmptyState'
import { Modal } from '../common/Modal'
import { RequiredMark } from '../common/RequiredMark'
import { plural } from '../../utils/format'
import { AreaPlanPanel } from '../common/AreaPlanPanel'
import { ArchiveModal } from '../modals/ArchiveModal'
import { ConfirmModal } from '../modals/ConfirmModal'
import { RestoreEntityModal } from '../modals/RestoreEntityModal'
import { EntityLinksModal } from '../modals/EntityLinksModal'
import {
  IconFactory,
  IconPlus,
  IconPencil,
  IconArchive,
  IconRefreshCw,
  IconHistory,
  IconBookOpen,
  IconMap,
  IconChartLine
} from '../common/Icons'

/**
 * The ISA-95 areas: the parts of the one site. A cell files into at most one; the page's job
 * is to get every cell filed, so the unfiled cells sit in a banner above the card, and the area
 * rows are drop targets. The banner is gone once the queue drains, and is itself the drop target
 * that takes a cell out of its area; a cell also leaves its area from its own form on the Cells
 * page. Devices are not filed here: a device's area is its cell's, or its own when it is
 * Area-Wide, which is set on the Devices page. An area's plan is managed from its details panel,
 * whose View in Site Map action opens the Site Map on the area through `onShowOnSiteMap`.
 */
export function AreasTab({ showToast, onSelectCell, onSelectDevice, onSelectGateway, onViewTrail, onShowOnSiteMap, hasPermission, activeAlerts = [] }) {
  /** The firing alerts by device, for the device chips' dots and flags (utils/alertSubjects.js). */
  const alerts = useMemo(() => alertIndex(activeAlerts), [activeAlerts])
  const [areas, setAreas]       = useState([])
  const [cells, setCells]       = useState([])
  const [assets, setAssets]     = useState([])
  const [gateways, setGateways] = useState([])
  const [loading, setLoading]   = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [formError, setFormError] = useState(null)
  const [editing, setEditing]   = useState(null)
  // The area whose links are open.
  const [linksForArea, setLinksForArea] = useState(null)
  // Each device's place in the Unified Namespace (utils/unsPath.js): undefined while the bridge is
  // off or before the first read, null when the read failed.
  const [unsPaths, setUnsPaths] = useState(undefined)

  const blank = { area_name: '', description: '', icon: DEFAULT_AREA_ICON }
  const [formVal, setFormVal]   = useState(blank)
  // What the form opened with.
  const [formOpened, setFormOpened] = useState(blank)
  // Archive, never delete, from this page: the delete is the Entities page's. The table
  // opens on Active; archived areas are shown, tinted, under the lifecycle filter.
  const [archiveTarget, setArchiveTarget] = useState(null)
  // The archived area whose Restore dialog is open.
  const [restoreTarget, setRestoreTarget] = useState(null)
  // The filters are query parameters; an area handed over from another page arrives as
  // `?search=<area_id>`.
  const [lifecycle, setLifecycle] = useUrlList('lifecycle', LIFECYCLE_DEFAULT, { allowed: LIFECYCLE_VALUES, aliases: LIFECYCLE_ALIASES })
  const [searchQuery, setSearchQuery] = useUrlState('search')
  const clearSearch = useCallback(() => setSearchQuery(''), [setSearchQuery])

  const loadAll = useCallback(async (signal) => {
    try {
      // Cells come from their own endpoint, as the Cells page reads them.
      const [ar, c, a, g, uns] = await Promise.all([
        api.get('/api/v1/areas', { signal }),
        api.get('/api/v1/cells', { signal }),
        api.get('/api/v1/devices', { signal }),
        api.get('/api/v1/gateways', { signal }),
        // Read only while the bridge publishes; tolerated, and the drawer says it could not be read.
        unsBridgeOn() ? api.get('/api/v1/uns-paths', { signal }).catch(() => null) : undefined
      ])
      setAreas(ar); setCells(c); setAssets(a); setGateways(g)
      setUnsPaths(uns === undefined ? undefined : unsPathIndex(uns))

      /* The reader's own open proposals, so Propose a Change can add to one rather than replace
         it. Tolerated rather than required: the page works without them, and somebody who holds no
         `proposal:create` is refused this read. */
      try {
        const proposals = await api.get('/api/v1/proposals', { signal })
        setOpenProposals((proposals || []).filter(pr => pr.status === 'open'))
      } catch (pErr) {
        if (pErr.name !== 'AbortError') setOpenProposals([])
      }
      setLoading(false)
    } catch (err) {
      if (err.name !== 'AbortError') setLoading(false)
      throw err
    }
  }, [])

  usePolling(loadAll, refreshInterval())
  useRealtimeTable(['cells', 'gateways', 'devices', 'areas'], loadAll, { enabled: REALTIME_ENABLED })

  const [saving, runSave] = usePendingAction()

  const canManage = hasPermission(PERMISSION_UUIDS.CELL_MANAGE)
  const canArchive = hasPermission(PERMISSION_UUIDS.ARCHIVE_MANAGE)
  const canReadTrail = hasPermission(PERMISSION_UUIDS.AUDIT_TRAIL_READ)
  const canPropose = hasPermission(PERMISSION_UUIDS.PROPOSAL_CREATE)

  /* One form, two endings (utils/proposeFromForm.js): for somebody who may not save it, the footer
     files a proposal. Derived rather than stored, so it cannot disagree with the permission. */
  const proposeMode = !canManage && canPropose
  const [editingProposal, setEditingProposal] = useState(null)
  const [openProposals, setOpenProposals] = useState([])

  // Every control that is off its default: the lifecycle filter opens on Active.
  const activeFilterCount = (searchQuery ? 1 : 0) + (lifecycleChanged(lifecycle) ? 1 : 0)

  // The database refuses the same names. A proposal of nothing is refused too, so one not filed yet is
  // held to what it would change.
  const nameProblem = placeNameProblem(formVal.area_name, 'area')
  const nameGiven = (formVal.area_name || '').trim() !== ''
  const formCheck = useFormCheck({
    name: { id: 'area-name', missing: !nameGiven && nameProblem, wrong: nameGiven && nameProblem },
  }, {
    unchanged: !!editing && (proposeMode && !editingProposal
      ? Object.keys(patchFromForm('area', editing, formVal)).length === 0
      : sameForm(formOpened, formVal)),
  })

  const openForm = (area, seed) => {
    setEditing(area); setFormVal(seed); setFormOpened(seed); setFormError(null); formCheck.reset(); setShowForm(true)
  }

  const save = async () => {
    try {
      /* THE FORK IS AT THE END, not at the beginning: the fields and their validation are shared,
         and only the last step differs -- by who is asking. */
      if (proposeMode) {
        if (!editing) throw new Error('An area can only be created by an Administrator.')
        const patch = patchFromForm('area', editing, formVal)
        const filed = await submitProposal({
          kind: 'area', entityId: editing.area_id, patch,
          rationale: formVal.__rationale, proposalId: editingProposal?.id
        })
        setShowForm(false); setEditingProposal(null); loadAll()
        const { msg, to } = proposalNotice(editing.area_name, filed?.id ?? editingProposal?.id, !!editingProposal)
        showToast(msg, 'success', { to })
        return
      }

      const saved = editing
        ? await api.put(`/api/v1/areas/${editing.area_id}`, formVal)
        : await api.post('/api/v1/areas', formVal)
      setShowForm(false); loadAll()
      showToast(`Area '${formVal.area_name}' ${editing ? 'saved' : 'created'}`, 'success', { to: areaUrl(editing?.area_id ?? saved?.id) })
    } catch (e) { setFormError(e.message) }
  }

  /**
   * Archiving an area moves nothing: its cells stay filed in it and every uns/ topic beneath it
   * keeps its name. It leaves this table, is hidden from the Site Map, and runs its timer on the
   * Entities page's Archived tab, which is where deleting it lives.
   */
  const archiveArea = async (days) => {
    await api.post(`/api/v1/areas/${archiveTarget.area_id}/archive`, { auto_delete_days: days })
    // Closed after the request, so ArchiveModal holds its Archiving state for the round trip, and
    // only once it succeeded: a refusal is shown in the dialog.
    setArchiveTarget(null); setSelectedId(null); loadAll()
    showToast(`Area '${archiveTarget.area_name}' archived`, 'success', { to: areaUrl(archiveTarget.area_id) })
  }

  // Run from the Restore dialog, which shows a refusal and stays open.
  const restoreArea = async (area) => {
    await api.post(`/api/v1/areas/${area.area_id}/restore`, {})
    setRestoreTarget(null); loadAll()
    showToast(`Area '${area.area_name}' restored to active service`, 'success', { to: areaUrl(area.area_id) })
  }

  // A dropped cell waiting on its dialog, `{ cell, areaId }`; areaId null takes it out of its area.
  const [filing, setFiling] = useState(null)

  /** Ask before filing one cell into an area, or into none. Nothing is written at the drop. */
  const fileCell = (cell, areaId) => {
    if ((cell.area_id || null) === (areaId || null)) return
    setFiling({ cell, areaId: areaId || null })
  }

  /**
   * The dialog's question. A place belongs to one area's plan, so a move clears it
   * (place_cell_in_its_area() in 0001), and the dialog says so for a placed cell. A placed cell
   * always has an area (cells_place_needs_an_area).
   */
  const filingQuestion = ({ cell, areaId }) => {
    const nameOf = (id) => areas.find(a => a.area_id === id)?.area_name
    const from = nameOf(cell.area_id)
    const ask = areaId ? `Move ${cell.cell_name} to ${nameOf(areaId)}?` : `Take ${cell.cell_name} out of ${from}?`
    return isPlaced(cell) ? `${ask} Its place on ${from}'s plan is cleared. Set a new one on the Cells page.` : ask
  }

  /** File the cell the dialog asked about: one PUT naming the area, or none. A refusal stays in the dialog. */
  const confirmFiling = async () => {
    const { cell, areaId } = filing
    await api.put(`/api/v1/cells/${cell.cell_id}`, { cell_name: cell.cell_name, area_id: areaId || '' })
    setFiling(null)
    loadAll()
    const areaName = areas.find(a => a.area_id === areaId)?.area_name
    showToast(areaName ? `'${cell.cell_name}' → ${areaName}` : `'${cell.cell_name}' unfiled`, 'success', { to: cellUrl(cell.cell_id) })
  }

  const handleDragStart = (e, cell) => {
    if (!canManage) return
    e.dataTransfer.setData('application/json', JSON.stringify({ cell_id: cell.cell_id }))
  }
  const handleDragOver = (e) => { if (canManage) e.preventDefault() }
  const handleDrop = (e, areaId) => {
    e.preventDefault()
    if (!canManage) return
    let payload
    try { payload = JSON.parse(e.dataTransfer.getData('application/json')) } catch { return }
    const cell = cells.find(c => c.cell_id === payload?.cell_id)
    if (cell) fileCell(cell, areaId)
  }

  // In the address as `?area=`.
  const [selectedId, setSelectedId] = useUrlState('area', '', { allowed: loading ? null : areas.map(a => a.area_id) })
  const toggleArea = (areaId) => setSelectedId(id => id === areaId ? null : areaId)
  // Enter or Space on the element itself acts as its click; a key on a control inside it is that
  // control's.
  const onOwnKey = (act) => (e) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    if (e.key === ' ') e.preventDefault()
    act()
  }

  // Membership, derived: cells by area from the cell list, devices by cell from the device list.
  const cellsByArea = useMemo(() => groupCellsByArea(cells), [cells])
  const devicesByCell = useMemo(() => groupDevicesByCell(assets), [assets])
  const unfiled = (cellsByArea.get(null) || []).filter(c => !c.is_archived)

  /**
   * An area's equipment, made as the Site Map's card makes it: its active cells, and the gateways and
   * devices in service in them or Area-Wide in the area, its cells' first. `wideGateways` and
   * `wideDevices` are a breakdown of the lists, not an addition to them.
   */
  const countsByArea = useMemo(() => {
    const liveGateways = inServiceGateways(gateways)
    return new Map(areas.map(a => {
      const activeCells = (cellsByArea.get(a.area_id) || []).filter(c => !c.is_archived)
      const wide = areaWideInService(a.area_id, assets, gateways)
      const gatewayList = [...activeCells.flatMap(c => liveGateways.filter(g => g.cell_id === c.cell_id)), ...wide.gateways]
      const deviceList = [...activeCells.flatMap(c => inServiceDevices(devicesByCell.get(c.cell_id))), ...wide.devices]
      return [a.area_id, {
        cells: activeCells.length,
        activeCells,
        gateways: gatewayList.length,
        gatewayList,
        devices: deviceList.length,
        deviceList,
        wideGateways: wide.gateways,
      }]
    }))
  }, [areas, cellsByArea, devicesByCell, assets, gateways])
  const countsOf = (area) => countsByArea.get(area.area_id) || { cells: 0, activeCells: [], gateways: 0, gatewayList: [], devices: 0, deviceList: [], wideGateways: [] }

  /**
   * The Devices column's entries, a chip for each device as the Gateways and Cells tables draw theirs, a
   * quarantined one first; one that belongs to the area rather than to a cell in it says AREA-WIDE.
   */
  const deviceTags = ({ deviceList }) => deviceColumnTags(deviceList, d => {
    const chip = deviceChipProps(d, alertForDevice(alerts, d))
    const flag = isAreaWideSource(d.location_source) ? [...chip.flag, AREA_WIDE_FLAG] : chip.flag
    return <RecordChip {...chip} flag={flag} onNavigate={() => onSelectDevice?.(d.asset_id)} />
  })

  /** The Gateways column's entries: its cells' gateways, then the Area-Wide ones, which say AREA-WIDE. */
  const gatewayTags = ({ gatewayList, wideGateways }) => gatewayList.map(g => {
    const chip = gatewayChipProps(g)
    const flag = wideGateways.includes(g) ? [...chip.flag, AREA_WIDE_FLAG] : chip.flag
    return {
      key: g.gateway_id,
      label: g.gateway_name,
      chip: <RecordChip {...chip} flag={flag} onNavigate={() => onSelectGateway?.(g.gateway_id)} />
    }
  })

  // Lifecycle is any of its values; its counts are over what the search lets through.
  const { rows: matchingAreas, counts: facetCounts } = applyFacets(areas, [
    { key: 'lifecycle', chosen: lifecycle, values: lifecycleOf },
  ], (a) => {
    if (!searchQuery) return true
    const q = searchQuery.toLowerCase()
    return String(a.area_id).toLowerCase().includes(q) || a.area_name.toLowerCase().includes(q)
  })

  // The counts of what the Cells, Gateways and Devices columns show.
  const sortColumns = useMemo(() => ({
    name: { type: 'text', value: a => a.area_name },
    cells: { type: 'number', value: a => countsByArea.get(a.area_id)?.cells ?? 0 },
    gateways: { type: 'number', value: a => countsByArea.get(a.area_id)?.gateways ?? 0 },
    devices: { type: 'number', value: a => countsByArea.get(a.area_id)?.devices ?? 0 }
  }), [countsByArea])
  const [filteredAreas, sort] = useSortableRows(matchingAreas, sortColumns)
  // Whether a row has a description, so every row keeps the line one takes.
  const described = filteredAreas.some(a => a.description)

  // An arrival by id opens the area whatever its state, so a link to an archived one still lands.
  useArrivalSelection(searchQuery, areas, (a, term) => a.area_id === term, (a) => {
    if (a.is_archived && lifecycle.length > 0 && !lifecycle.includes('archived')) setLifecycle(v => [...v, 'archived'])
    setSelectedId(a.area_id)
  })

  const selectedArea = areas.find(a => a.area_id === selectedId) || null
  const selectedCells = selectedArea ? (cellsByArea.get(selectedArea.area_id) || []) : []
  // The drawer's tree reads the lists this page holds, as the Site Map's does.
  const tree = selectedArea && (() => {
    const ix = placeIndex({ cells, areas, gateways, devices: assets, alerts, onSelectDevice, onSelectGateway, onSelectCell })
    return areaNodes(selectedArea, countsOf(selectedArea).activeCells, ix)
  })()

  // A link to the cell's page; the click stops here, so it does not also select the area row.
  const cellChip = (c) => (
    <RecordChip
      key={c.cell_id}
      kind="cells"
      className={canManage ? 'chip-draggable' : ''}
      draggable={canManage}
      onDragStart={e => handleDragStart(e, c)}
      to={cellUrl(c.cell_id)}
      onClick={e => e.stopPropagation()}
      onNavigate={() => onSelectCell?.(c.cell_id)}
      icon={<CellIcon cell={c} size={11} />}
      name={c.cell_name}
      note={`${plural(inServiceDevices(devicesByCell.get(c.cell_id)).length, 'device')} in service.${canManage ? ' Drag it onto an area to file it.' : ''}`}
      flag={c.is_archived && 'ARCHIVED'}
    />
  )

  return (
    <div className="page-layout page-fill">
      <div className="page-main">

      {/* Above the card: the queue this page exists to drain, and the first thing worth knowing
          on arrival. Also the drop target for taking a cell out of its area. */}
      {unfiled.length > 0 && (
        <Callout tone="warning" page onDragOver={handleDragOver} onDrop={e => handleDrop(e, null)}>
          <strong>{plural(unfiled.length, 'unfiled cell')}:</strong>{' '}
          {/* A row of chips at their own width, wrapping, as a drawer's list is. */}
          <div className="context-device-list">{unfiled.map(cellChip)}</div>
          <span className="cell-meta">
            {canManage
              ? 'Drag each onto an area below. A cell dropped here is taken out of its area.'
              : 'File them from the Cells page.'}
          </span>
        </Callout>
      )}

      <div className="card card-fill">
        <CardHeading
          icon={<IconFactory size={15} />}
          title="Areas"
          description="The ISA-95 level between the site and its cells, such as a hall or a yard, so readings can say where they came from."
        />

          <div className="filter-bar">
            <SearchInput
              value={searchQuery}
              onChange={v => (v ? setSearchQuery(v) : clearSearch())}
              placeholder="Search by area ID or name…"
              ariaLabel="Search areas"
            />
            {/* Lifecycle is a filter like the rest, as it is on the Cells page, opening on Active;
                the counts are beside each value. */}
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
            <div className="filter-bar-actions">
              <ClearFilters count={activeFilterCount} onClear={() => { clearSearch(); setLifecycle(LIFECYCLE_DEFAULT) }} />
              <ActionButton
                className="btn btn-primary btn-sm"
                permitted={canManage}
                deniedTitle={requiresRolesTitle(PERMISSION_UUIDS.CELL_MANAGE)}
                onClick={() => openForm(null, blank)}
              >
                <IconPlus size={14} /> New Area
              </ActionButton>
            </div>
          </div>

        {loading ? (
          <LoadingState label="areas" />
        ) : filteredAreas.length === 0 ? (
          <EmptyState
            icon={<IconFactory size={36} />}
            filtered={areas.length > 0}
            message="No areas yet. Add one, then file the cells into it."
            filteredMessage="No areas match these filters."
          />
        ) : (
          <div className="table-wrap">
            {/* Fits its card: a column the card has no room for goes, and the drawer has it (App.css). */}
            <table className="table-fit">
              <thead>
                <tr>
                  <th className="cell-icon-col"><span className="sr-only">Icon</span></th>
                  <SortHeader sort={sort} column="name" className="fit-name" title="Also the area's segment of every topic beneath it in the Unified Namespace.">Area</SortHeader>
                  <SortHeader sort={sort} column="cells" className="fit-700" title="Its cells in service. Drag one onto another area's row to file it there.">Cells</SortHeader>
                  <SortHeader sort={sort} column="gateways" className="fit-1100" title="Gateways in service in this area: its cells' gateways, then any Area-Wide in it, each with its status.">Gateways</SortHeader>
                  <SortHeader sort={sort} column="devices" title="Devices in service in this area, in its cells or Area-Wide in it, each with its state. AREA-WIDE marks one that belongs to no one cell.">Devices</SortHeader>
                </tr>
              </thead>
              <tbody>
                {filteredAreas.map(a => {
                  const counts = countsOf(a)
                  return (
                    <tr
                      key={a.area_id}
                      className={`row-selectable${selectedId === a.area_id ? ' row-selected' : ''}${a.is_archived ? ' row-archived' : ''}`}
                      tabIndex={0}
                      onClick={rowSelectHandler(() => toggleArea(a.area_id))}
                      onKeyDown={onOwnKey(() => toggleArea(a.area_id))}
                      onDragOver={handleDragOver}
                      onDrop={e => handleDrop(e, a.area_id)}
                    >
                      <td className="cell-icon-col"><AreaIcon area={a} size={16} /></td>
                      <td className="fit-name">
                        {/* One line for the name and one for the description, each cut and sliding, so
                            every row is one height; while any row has a description, every row keeps
                            its line. */}
                        <div className="fit-name-line">
                          <strong><OverflowText>{a.area_name}</OverflowText></strong>
                          {a.is_archived && (
                            <ArchivedBadge size="sm" className="badge-follow" title="Archived: its cells are still filed here and its topics are unchanged" />
                          )}
                        </div>
                        {described && <OverflowText className="cell-meta">{a.description || '\u00a0'}</OverflowText>}
                      </td>
                      <td className="fit-700">
                        {/* One line of chips; the rest open in the area's drawer, whose tree lists them
                            all. A chip drags onto another area's row to file the cell. */}
                        <TagList
                          line
                          tags={counts.activeCells.map(c => ({ key: c.cell_id, label: c.cell_name, chip: cellChip(c) }))}
                          more={{ to: areaUrl(a.area_id, a.is_archived), title: `Open ${a.area_name}'s details, which list every cell in it`, noun: 'cells', onNavigate: () => setSelectedId(a.area_id) }}
                        />
                      </td>
                      <td className="fit-1100">
                        {/* No page lists an area's gateways, so the rest open in its drawer, as the
                            cells do. */}
                        <TagList
                          line
                          tags={gatewayTags(counts)}
                          more={{ to: areaUrl(a.area_id, a.is_archived), title: `Open ${a.area_name}'s details, which list every gateway in it`, noun: 'gateways', onNavigate: () => setSelectedId(a.area_id) }}
                        />
                      </td>
                      <td>
                        {/* The devices themselves: the rest are one link to the Devices page filtered to
                            this area. */}
                        <TagList
                          line
                          tags={deviceTags(counts)}
                          more={{ to: devicesInAreaUrl(a.area_id), title: `Show every device in ${a.area_name} on the Devices page`, noun: 'devices' }}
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
          title={editing ? 'Edit Area' : 'New Area'}
          subject={editing?.area_name}
          icon={editing ? <IconPencil size={18} /> : <IconPlus size={18} />}
          lead={proposeMode ? 'Files this as a proposal, for an approver to decide.' : editing ? 'Saves the changes to this area.' : 'Adds an area of the site, for cells to be filed into.'}
          size="md"
          busy={saving}
          onClose={() => { setShowForm(false); setEditingProposal(null) }}
          problem={formCheck.problem}
          error={formError}
          dismiss="Cancel"
          footer={
            <ActionButton
              pending={saving}
              pendingLabel={proposeMode ? 'Proposing…' : editing ? 'Saving…' : 'Creating…'}
              onClick={() => formCheck.press(() => runSave(save))}
              title={proposeMode ? 'File this as a proposal for an approver to decide' : undefined}
            >
              {proposeMode ? (editingProposal ? 'Update Your Proposal' : 'Propose a Change') : 'Save Area'}
            </ActionButton>
          }
        >
          <div className="form-group">
            <label className="form-label" htmlFor="area-name">Area Name <RequiredMark /></label>
            <input id="area-name" className="form-control" value={formVal.area_name} onChange={e => setFormVal(f => ({ ...f, area_name: e.target.value }))} placeholder="e.g. Machine Shop" aria-required="true" {...fieldErrorProps(formCheck.errors.name, 'area-name-error', 'area-name-hint')} />
            <div id="area-name-hint" className="form-hint">
              Becomes the <span className="mono">&lt;area&gt;</span> segment of every <span className="mono">{unsTopicRoot()}/</span> topic beneath it, so it cannot contain <span className="mono">/</span>, <span className="mono">+</span> or <span className="mono">#</span>.
            </div>
            <UnsRenameNote
              index={unsPaths}
              renamed={!!editing && (formVal.area_name || '').trim() !== editing.area_name}
              areaId={editing?.area_id}
            />
            <FieldError id="area-name-error" error={formCheck.errors.name} />
          </div>
          <div className="form-group">
            {/* A grid of buttons, as the cell form has: the choice is visual. Each picture's name is its
                accessible name and its tooltip, so the grid shows the pictures alone. */}
            <label className="form-label">Area Icon</label>
            <div className="icon-picker" role="radiogroup" aria-label="Area icon" aria-describedby="area-icon-hint">
              {AREA_ICONS.map(({ key, label, Icon }) => (
                <Tooltip key={key} text={label}>
                  <button
                    type="button"
                    role="radio"
                    aria-label={label}
                    aria-checked={(formVal.icon || DEFAULT_AREA_ICON) === key}
                    className={`icon-picker-option ${(formVal.icon || DEFAULT_AREA_ICON) === key ? 'is-selected' : ''}`}
                    onClick={() => setFormVal(f => ({ ...f, icon: key }))}
                  >
                    <Icon size={20} aria-hidden="true" />
                  </button>
                </Tooltip>
              ))}
            </div>
            <div className="form-hint" id="area-icon-hint">A picture to tell this area apart on the Site Map, in the Areas list and in a cell's or device's details.</div>
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="area-description">Description (Optional)</label>
            <input id="area-description" className="form-control" value={formVal.description || ''} onChange={e => setFormVal(f => ({ ...f, description: e.target.value }))} placeholder="e.g. Machining and assembly, north side" />
          </div>
          {/* The rationale, only when proposing: it is written to an approver who has not stood
              in front of the area and does not know why this was asked for. */}
          {proposeMode && (
            <div className="form-group">
              <label className="form-label" htmlFor="area-propose-rationale">Why (optional)</label>
              <textarea
                id="area-propose-rationale"
                className="form-control"
                rows={2}
                value={formVal.__rationale || ''}
                onChange={e => setFormVal(f => ({ ...f, __rationale: e.target.value }))}
                placeholder="What prompted this — an approver sees it beside the change"
              />
            </div>
          )}
        </Modal>
      )}

      {archiveTarget && (
        <ArchiveModal
          type="area" entityId={archiveTarget.area_id} displayName={archiveTarget.area_name}
          onArchive={archiveArea} onCancel={() => setArchiveTarget(null)}
        />
      )}

      {restoreTarget && (
        <RestoreEntityModal
          type="area" name={restoreTarget.area_name}
          onConfirm={() => restoreArea(restoreTarget)} onCancel={() => setRestoreTarget(null)}
        />
      )}

      {linksForArea && (
        <EntityLinksModal
          entityType="area"
          entityId={linksForArea.area_id}
          entityName={linksForArea.area_name}
          onClose={() => setLinksForArea(null)}
          showToast={showToast}
          hasPermission={hasPermission}
        />
      )}

      {filing && (
        <ConfirmModal
          title={filing.areaId ? 'Move Cell' : 'Unfile Cell'}
          subject={filing.cell.cell_name}
          icon={<IconFactory size={18} />}
          message={filingQuestion(filing)}
          confirmLabel={filing.areaId ? 'Move Cell' : 'Unfile Cell'}
          pendingLabel={filing.areaId ? 'Moving…' : 'Unfiling…'}
          confirmClassName="btn btn-primary"
          onConfirm={confirmFiling}
          onCancel={() => setFiling(null)}
        />
      )}
      </div>

      <ContextPanel
        open={!!selectedArea}
        onClose={() => setSelectedId(null)}
        type="AREA"
        onCopy={showToast}
        title={selectedArea?.area_name || ''}
        icon={selectedArea && <AreaIcon area={selectedArea} size={16} />}
        subtitle={selectedArea && (
          <Badge size="sm">
            {plural(countsOf(selectedArea).cells, 'Cell')} · {plural(countsOf(selectedArea).gateways, 'Gateway')} · {plural(countsOf(selectedArea).devices, 'Device')}
          </Badge>
        )}
        warnings={areaWarnings(selectedArea, selectedCells)}
        recordId={selectedArea && { label: 'Area UUID', value: selectedArea.area_id }}
        description={selectedArea && { value: selectedArea.description }}
        fields={selectedArea ? [
          {
            label: devicesOnlineLabel(countsOf(selectedArea).deviceList, 'Cells, Gateways and Devices'),
            value: tree.length
              ? <PlaceTree key={selectedArea.area_id} nodes={tree} label={`${selectedArea.area_name}: its cells, gateways and devices`} />
              : null,
            full: true,
            help: 'Its cells, each with its gateways and their devices, then what serves the whole area (Area-Wide). File a cell from the Cells page, or by dragging it onto an area\'s row.'
          },
          unsFilterField({ index: unsPaths, areaId: selectedArea.area_id, onCopy: showToast })
        ].filter(Boolean) : []}
        actions={selectedArea ? [
          {
            label: proposeMode ? 'Propose a Change' : 'Edit Details', icon: <IconPencil size={13} />,
            // The primary unless archived: an area has no destination, and Restore outranks it.
            primary: !selectedArea.is_archived,
            onClick: () => {
              // Seeded with the open proposal's patch when there is one: one open proposal per
              // asset per person, so a second field extends the request.
              const mine = proposeMode
                ? openProposals.find(pr => pr.entity_type === 'areas' && pr.entity_id === selectedArea.area_id)
                : null
              setEditingProposal(mine || null)
              openForm(selectedArea, {
                area_name: selectedArea.area_name,
                description: selectedArea.description || '',
                icon: selectedArea.icon || DEFAULT_AREA_ICON,
                ...formFromPatch('area', mine?.patch)
              })
            },
            disabled: !canManage && !canPropose,
            title: proposeMode
              ? 'Ask for a change to this area — an approver applies it, or says why not'
              : !canManage
                ? requiresRolesTitle(PERMISSION_UUIDS.CELL_MANAGE)
                : 'Rename or describe this area'
          },
          {
            // Ungated, as the History page is: the cells of this area compared over time, one metric on
            // one scale, each its mean or total, and their hours of the day.
            label: 'View in History', icon: <IconChartLine size={13} />,
            to: areaHistoryUrl(selectedArea.area_id),
            title: "Compare this area's cells over time on the History page"
          },
          canReadTrail && {
            label: 'View in Audit Trail', icon: <IconHistory size={13} />,
            to: trailUrl(selectedArea.area_id, 'AREA'),
            onClick: () => onViewTrail?.(selectedArea),
            title: 'Open the immutable audit trace for this area'
          },
          {
            // Every area is drawn there; the address shows archived areas for an archived one.
            label: 'View in Site Map', icon: <IconMap size={13} />,
            to: siteMapAreaUrl(selectedArea.area_id),
            onClick: () => onShowOnSiteMap?.(selectedArea.area_id),
            title: 'Open the Site Map on this area'
          },
          {
            // Attached directly: there is no proposal lane for a link.
            label: 'Attached Links', icon: <IconBookOpen size={13} />,
            onClick: () => setLinksForArea(selectedArea),
            title: 'Attach or edit links for this area — documents, a site plan, any URL'
          },
          // Archive or Restore, never both: the two are mutually exclusive states of the same row.
          // The delete is the Entities page's, where it is typed back and irreversible.
          selectedArea.is_archived
            ? {
              label: 'Restore Area', icon: <IconRefreshCw size={13} />,
              primary: true,
              onClick: () => setRestoreTarget(selectedArea),
              disabled: !canArchive,
              title: !canArchive ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE) : 'Return this area to service; its retention timer is cleared'
            }
            : (() => {
              // Refused by the database while anything is Area-Wide in the area (0199).
              const refusal = archiveRefusal(areaWideIn(selectedArea.area_id, assets, gateways))
              return {
                label: 'Archive Area', icon: <IconArchive size={13} />,
                onClick: () => setArchiveTarget(selectedArea),
                disabled: !canArchive || !!refusal,
                danger: true,
                title: !canArchive
                  ? requiresRolesTitle(PERMISSION_UUIDS.ARCHIVE_MANAGE)
                  : refusal || 'Archive this area. Its cells stay filed in it and its topics keep their name; deleting it is done from Entities.'
              }
            })()
        ].filter(Boolean) : []}
        beforeActions={selectedArea && (
          <AreaPlanPanel
            area={selectedArea}
            cells={selectedCells}
            canManage={canManage}
            showToast={showToast}
            onChanged={loadAll}
          />
        )}
      />
    </div>
  )
}
