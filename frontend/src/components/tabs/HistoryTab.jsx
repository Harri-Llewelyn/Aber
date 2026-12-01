import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import { Callout } from '../common/Callout'
import { CardHeading } from '../common/CardHeading'
import { TabStrip } from '../common/TabStrip'
import { SearchInput } from '../common/SearchInput'
import { TimeWindowControl } from '../common/TimeWindowControl'
import { FiltersPopover } from '../common/FiltersPopover'
import { ReplayLanesCheck } from '../common/ReplayLanesCheck'
import { EmptyState } from '../common/EmptyState'
import { LoadingState } from '../common/LoadingState'
import { RouteLink } from '../common/RouteLink'
import { OverflowText } from '../common/OverflowText'
import { DerivedTag } from '../common/DerivedTag'
import { SortHeader } from '../common/SortHeader'
import { IconChartLine, IconCpu, IconFactory, IconLayoutDashboard } from '../common/Icons'
import { HISTORY_TABS } from '../../navigation'
import { areaUrl, cellUrl, devicesInServiceInCellsUrl } from '../../routes'
import { RecordChip } from '../common/RecordChip'
import { TagList } from '../common/TagList'
import { deviceChipProps } from '../../utils/deviceStatus'
import { inServiceDevices } from '../../utils/inService'
import { navigate, pathSegments, useUrl, useUrlList, useUrlState } from '../../hooks/useUrlState'
import { useTimeWindow } from '../../hooks/useTimeWindow'
import { useSortableRows } from '../../hooks/useTableSort'
import { deviceIdentifiers } from '../../utils/sparkplugId'
import { REPLAY_LANES_PARAM, isReplayLane } from '../../utils/replayLanes'
import { unitSymbol } from '../../utils/units'
import { NO_VALUE } from '../../utils/format'
import {
  AREA_PATH, AREA_TAB, CELL_PATH, CELL_TAB, DEFAULT_HISTORY_WINDOW, HISTORY_RANGES, HISTORY_SPANS, METRIC_PATH, METRIC_TAB, OVERVIEW_PATH,
  areaAddress, areaIdFrom, cellAddress, cellIdFrom, deviceHistoryPath, deviceMatches, historyAreas, historyCells, historyDevices,
  deviceMetrics, historyMetrics, historyPath, metricAddress, metricNameFrom, pickedAddress, telemetryKey,
} from '../../utils/history'
import { HistoryDevice } from './HistoryDevice'
import { HistoryAlerts } from './HistoryAlerts'
import { ALERTS_PATH, ALERTS_TAB } from '../../utils/alertHistory'
import { HistoryOverview } from './HistoryOverview'
import { HistoryCell } from './HistoryCell'
import { HistoryMetric } from './HistoryMetric'
import { HistoryArea } from './HistoryArea'

/** Each tab's own address, where a tab click starts it afresh. */
const TAB_PATHS = {
  overview: OVERVIEW_PATH, device: deviceHistoryPath(''), [METRIC_TAB]: METRIC_PATH, [CELL_TAB]: CELL_PATH, [AREA_TAB]: AREA_PATH, [ALERTS_TAB]: ALERTS_PATH,
}

/** A read the page can go on without: its rows, or [] when it failed. */
const tolerated = (load) => load.then(rows => rows || [], () => [])

/** The picker's sortable columns; with none chosen, the devices are in name order. */
const PICKER_SORT = {
  device: { type: 'text', value: d => d.asset_name },
  cell: { type: 'text', value: d => d.cell_name },
  area: { type: 'text', value: d => d.area_name },
}

/**
 * A picker row's name cell: the link to its charts, one line cut and sliding, so every row is one
 * height, with Archived or what `children` adds (a DERIVED tag) whole beside it.
 */
const PickerName = ({ to, title, name, archived = false, children }) => (
  <td className="fit-name">
    <div className="fit-name-line">
      <RouteLink to={to} className="count-link" title={title}><OverflowText>{name}</OverflowText></RouteLink>
      {archived && <span className="badge badge-sm badge-neutral history-picker-badge">Archived</span>}
      {children}
    </div>
  </td>
)

/**
 * The devices as a table, each a link to its charts: the Device tab with no device chosen. The
 * toolbar's search narrows it, and a heading sorts it. `hidden` is how many replay lanes the list
 * leaves out, so an empty list can say they are why.
 */
function DevicePicker({ devices, search, win, hidden }) {
  const matching = useMemo(() => devices.filter(d => deviceMatches(d, search)), [devices, search])
  const [shown, sort] = useSortableRows(matching, PICKER_SORT)
  if (devices.length === 0) {
    return hidden > 0
      ? <EmptyState icon={<IconCpu size={36} />} message="Only replay lanes are registered. Show them in Filters to chart one." />
      : <EmptyState icon={<IconCpu size={36} />} message="No device is registered yet, so there is nothing to chart." />
  }
  if (shown.length === 0) {
    return <EmptyState icon={<IconCpu size={36} />} message={`No device matches "${search.trim()}".`} />
  }
  return (
    <div className="table-wrap">
      <table className="table-fit">
        <caption className="sr-only">Choose a device to chart its readings</caption>
        <thead>
          <tr>
            <SortHeader sort={sort} column="device" className="fit-name">Device</SortHeader>
            <SortHeader sort={sort} column="cell">Cell</SortHeader>
            <SortHeader sort={sort} column="area">Area</SortHeader>
          </tr>
        </thead>
        <tbody>
          {shown.map(d => (
            <tr key={d.asset_id}>
              <PickerName to={pickedAddress(d.asset_id, win)} title={`Chart ${d.asset_name}'s readings`} name={d.asset_name} archived={d.is_archived} />
              <td className="cell-meta"><PlaceCell chip={d.cell_id && cellChip(d.cell_id, d.cell_name)} id={d.cell_id} /></td>
              <td className="cell-meta"><PlaceCell chip={d.area_id && areaChip(d.area_id, d.area_name)} id={d.area_id} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * A picker's records, a chip each that opens it on its own page; past three, one link to the list of
 * them (`more`, `{ to, title }`). None is a dash.
 */
const RecordsCell = ({ tags, more }) => <TagList line tags={tags} more={more} />

/** A device, a cell or an area named in a picker, as an entry of RecordsCell or a chip of its own. */
const deviceTag = (d) => ({ key: d.asset_id, label: d.asset_name, chip: <RecordChip {...deviceChipProps(d)} /> })
const cellChip = (id, name) => <RecordChip kind="cells" to={cellUrl(id)} name={name} />
const areaChip = (id, name) => <RecordChip kind="areas" to={areaUrl(id)} name={name} />
/**
 * One place's chip as a one-line column draws it, so a long name is cut to its cell rather than
 * widening a table that does not hide its columns. None is the quiet dash.
 */
const PlaceCell = ({ chip, id }) => <TagList line tags={chip ? [{ key: id, chip }] : []} />

/** The picker's sortable columns for cells; with none chosen, the cells are in name order. */
const CELL_SORT = {
  cell: { type: 'text', value: c => c.name },
  area: { type: 'text', value: c => c.area_name },
  machines: { type: 'number', value: c => c.machines.length },
}

/**
 * The cells as a table, each a link to its machines compared: the Cell tab with no cell chosen. The
 * toolbar's search narrows it by cell or area, and a heading sorts it.
 */
function CellPicker({ cells, search, win }) {
  const needle = search.trim().toLowerCase()
  const matching = useMemo(
    () => cells.filter(c => !needle || `${c.name} ${c.area_name ?? ''}`.toLowerCase().includes(needle)),
    [cells, needle]
  )
  const [shown, sort] = useSortableRows(matching, CELL_SORT)
  if (cells.length === 0) {
    return <EmptyState icon={<IconLayoutDashboard size={36} />} message="No cell is set up yet, so there are no machines to compare." />
  }
  if (shown.length === 0) {
    return <EmptyState icon={<IconLayoutDashboard size={36} />} message={`No cell matches "${search.trim()}".`} />
  }
  return (
    <div className="table-wrap">
      <table className="table-fit">
        <caption className="sr-only">Choose a cell to compare its machines</caption>
        <thead>
          <tr>
            <SortHeader sort={sort} column="cell" className="fit-name">Cell</SortHeader>
            <SortHeader sort={sort} column="area">Area</SortHeader>
            <SortHeader sort={sort} column="machines">Machines</SortHeader>
          </tr>
        </thead>
        <tbody>
          {shown.map(c => (
            <tr key={c.cell_id}>
              <PickerName to={cellAddress(c.cell_id, win)} title={`Compare the machines in ${c.name}`} name={c.name} archived={c.is_archived} />
              <td className="cell-meta"><PlaceCell chip={c.area_id && areaChip(c.area_id, c.area_name)} id={c.area_id} /></td>
              <td className="cell-meta">
                <RecordsCell
                  tags={c.machines.map(deviceTag)}
                  more={{ to: devicesInServiceInCellsUrl([c.cell_id]), title: `Show every machine in ${c.name} on the Devices page`, noun: 'machines' }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** No device named in the address. Hoisted: useUrlList's default is compared, not copied. */
const NONE = Object.freeze([])

/** The metric picker's sortable columns; with none chosen, the metrics are in name order. */
const METRIC_SORT = {
  metric: { type: 'text', value: m => m.name },
  unit: { type: 'text', value: m => m.unit },
  devices: { type: 'number', value: m => m.count },
}

/**
 * The metrics some device reports as a table, each a link to it across those devices: the Metric tab
 * with no metric chosen. The toolbar's search narrows it, and a heading sorts it. A `devices` list in the
 * address (Chart in Overview's selection box) narrows the metrics to those the devices report, and each link
 * keeps it.
 */
function MetricChooser({ devices, schemas, catalog, search, win }) {
  const [keys] = useUrlList('devices', NONE, { allowed: null })
  const [metrics, reporters] = useMemo(() => {
    const picked = keys.length ? devices.filter(d => keys.includes(telemetryKey(d))) : devices
    // The devices that report each metric, the ones its count counts.
    const byMetric = new Map()
    for (const d of inServiceDevices(picked)) {
      for (const name of deviceMetrics(d, schemas, catalog)) byMetric.set(name, [...(byMetric.get(name) || []), d])
    }
    return [historyMetrics(picked, schemas, catalog), byMetric]
  }, [devices, schemas, catalog, keys])
  const needle = search.trim().toLowerCase()
  const matching = useMemo(() => metrics.filter(m => !needle || m.name.toLowerCase().includes(needle)), [metrics, needle])
  const [shown, sort] = useSortableRows(matching, METRIC_SORT)
  if (metrics.length === 0) {
    return <EmptyState icon={<IconChartLine size={36} />} message="No device in service reports a metric yet, so there is nothing to compare." />
  }
  if (shown.length === 0) {
    return <EmptyState icon={<IconChartLine size={36} />} message={`No metric matches "${search.trim()}".`} />
  }
  return (
    <div className="table-wrap">
      <table className="table-fit">
        <caption className="sr-only">Choose a metric to compare across the devices that report it</caption>
        <thead>
          <tr>
            <SortHeader sort={sort} column="metric" className="fit-name">Metric</SortHeader>
            <SortHeader sort={sort} column="unit">Unit</SortHeader>
            <SortHeader sort={sort} column="devices">Devices</SortHeader>
          </tr>
        </thead>
        <tbody>
          {shown.map(m => (
            <tr key={m.name}>
              <PickerName to={metricAddress(m.name, win, { devices: keys })} title={`Compare ${m.name} across the devices that report it`} name={m.name}>
                {m.derived && <> <DerivedTag className="badge-follow" /></>}
              </PickerName>
              <td className="cell-meta"><div className="cut-line"><OverflowText>{unitSymbol(m.unit) ?? NO_VALUE}</OverflowText></div></td>
              <td className="cell-meta">
                <RecordsCell
                  tags={(reporters.get(m.name) || []).map(deviceTag)}
                  more={{ to: metricAddress(m.name, win, { devices: keys }), title: `Compare ${m.name} across every device that reports it`, noun: 'devices' }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The picker's sortable columns for areas; with none chosen, the areas are in name order. */
const AREA_SORT = {
  area: { type: 'text', value: a => a.name },
  cells: { type: 'number', value: a => a.cells.length },
  machines: { type: 'number', value: a => a.machines.length },
}

/**
 * The areas as a table, each a link to its cells compared: the Area tab with no area chosen. The
 * toolbar's search narrows it, and a heading sorts it.
 */
function AreaPicker({ areas, search, win }) {
  const needle = search.trim().toLowerCase()
  const matching = useMemo(() => areas.filter(a => !needle || a.name.toLowerCase().includes(needle)), [areas, needle])
  const [shown, sort] = useSortableRows(matching, AREA_SORT)
  if (areas.length === 0) {
    return <EmptyState icon={<IconFactory size={36} />} message="No area is set up yet, so there are no cells to compare." />
  }
  if (shown.length === 0) {
    return <EmptyState icon={<IconFactory size={36} />} message={`No area matches "${search.trim()}".`} />
  }
  return (
    <div className="table-wrap">
      <table className="table-fit">
        <caption className="sr-only">Choose an area to compare its cells</caption>
        <thead>
          <tr>
            <SortHeader sort={sort} column="area" className="fit-name">Area</SortHeader>
            <SortHeader sort={sort} column="cells">Cells</SortHeader>
            <SortHeader sort={sort} column="machines">Machines</SortHeader>
          </tr>
        </thead>
        <tbody>
          {shown.map(a => (
            <tr key={a.area_id}>
              <PickerName to={areaAddress(a.area_id, win)} title={`Compare the cells in ${a.name}`} name={a.name} archived={a.is_archived} />
              <td className="cell-meta">
                <RecordsCell
                  tags={a.cells.map(c => ({ key: c.cell_id, label: c.name, chip: cellChip(c.cell_id, c.name) }))}
                  more={{ to: areaUrl(a.area_id, a.is_archived), title: `Open ${a.name} on the Areas page, which lists every cell in it`, noun: 'cells' }}
                />
              </td>
              <td className="cell-meta">
                <RecordsCell
                  tags={a.machines.map(deviceTag)}
                  more={{ to: devicesInServiceInCellsUrl(a.cells.map(c => c.cell_id)), title: `Show every machine in ${a.name}'s cells on the Devices page`, noun: 'machines' }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * The History page: a site's readings over time. Overview, its first tab and its default, shows
 * where readings arrived across every device; Device charts each metric of one device. Both take
 * the window the time control sets. Ungated, as the Site Map is: what it shows is what the
 * telemetry views let the viewer read; Export CSV, on the Device, Overview, Metric, Cell and Area tabs, is
 * for an Administrator or a Shopfloor Manager. The
 * address names the tab, the device and the window: `/history` and `/history/overview` are the
 * Overview, `/history/device` picks a device, and `/history/device/<id>?range=24h` charts one.
 * Replay lanes are left out of Overview and the Device tab's lists until `?replay=1`, the Devices
 * page's key, shows them; a lane's own address sets it, and charts the lane either way.
 * The Metric tab compares one metric across every device that reports it, `/history/metric` picks the
 * metric and `/history/metric/<name>?area=&cell=&devices=` compares them. The Cell tab compares one metric
 * across the machines of a cell, `/history/cell` picks the cell and `/history/cell/<id>?metric=…` compares
 * them. The Area tab does the same one level up, the cells of an area by their mean or total,
 * `/history/area/<id>?metric=…&agg=total`. The Alerts tab (`/history/alerts`) lists the alerts that fired over
 * the same window; a row's subject opens through `onSelectDevice` and `onSelectGateway`, and `userRole` lets
 * its empty state say what the viewer may not see.
 * `userRole` also decides who may Export (an Administrator or a Shopfloor Manager), and `showToast` is
 * what an export reports to.
 */
export function HistoryTab({ showToast, userRole, onSelectDevice, onSelectGateway }) {
  const url = useUrl()
  const segments = pathSegments(url)
  const { tab: pathTab, deviceId } = historyPath(segments)
  // The tabs of their own files; historyPath() knows Overview and the Device tab.
  const tab = [ALERTS_TAB, CELL_TAB, METRIC_TAB, AREA_TAB].includes(segments[1]) ? segments[1] : pathTab
  const cellId = cellIdFrom(segments)
  const metricName = metricNameFrom(segments)
  const areaId = areaIdFrom(segments)
  const [win, setWin] = useTimeWindow({ ranges: HISTORY_RANGES, fallback: DEFAULT_HISTORY_WINDOW, spans: HISTORY_SPANS })
  const [search, setSearch] = useUrlState('search', '')
  // Replay lanes are out of the Device tab's lists until this is on, as on the Devices page.
  const [showLanes, setShowLanes] = useUrlState(REPLAY_LANES_PARAM, false)
  const [loaded, setLoaded] = useState(null)
  const [error, setError] = useState(null)
  // The refresh timer, in seconds, as Logs keeps it: in the page, not the address.
  const [every, setEvery] = useState(0)

  useEffect(() => {
    let live = true
    Promise.all([
      api.get('/api/v1/devices'),
      tolerated(api.get('/api/v1/cells')),
      tolerated(api.get('/api/v1/areas')),
      tolerated(api.get('/api/v1/schemas')),
      tolerated(api.get('/api/v1/metric-catalog')),
    ]).then(([devices, cells, areas, schemas, catalog]) => {
      if (live) setLoaded({ devices: historyDevices(devices || [], cells, areas), cells, areas, schemas, catalog })
    }).catch(e => { if (live) setError(e.message || 'The devices could not be read.') })
    return () => { live = false }
  }, [])

  const device = useMemo(
    () => (deviceId && loaded ? loaded.devices.find(d => deviceIdentifiers(d).includes(deviceId)) || null : null),
    [deviceId, loaded]
  )

  // A link to a lane's charts turns the check on, once for each lane opened: unticking it afterwards
  // leaves the lane charted, and keeps it in the switcher's list.
  const openedLane = tab === 'device' && device && isReplayLane(device) ? device.asset_id : null
  useEffect(() => { if (openedLane) setShowLanes(true) }, [openedLane, setShowLanes])
  const laneCount = useMemo(() => (loaded ? loaded.devices.filter(isReplayLane).length : 0), [loaded])
  const pickable = useMemo(
    () => (loaded ? loaded.devices.filter(d => showLanes || !isReplayLane(d)) : []),
    [loaded, showLanes]
  )

  const cells = useMemo(() => (loaded ? historyCells(loaded.cells, loaded.devices, loaded.areas) : []), [loaded])
  const cell = useMemo(() => (cellId ? cells.find(c => c.cell_id === cellId) || null : null), [cellId, cells])
  const areas = useMemo(() => historyAreas(loaded?.areas, cells), [loaded, cells])
  const area = useMemo(() => (areaId ? areas.find(a => a.area_id === areaId) || null : null), [areaId, areas])
  // Worked out only for the Metric tab: it reads every device's schemas.
  const metrics = useMemo(
    () => (loaded && tab === METRIC_TAB ? historyMetrics(loaded.devices, loaded.schemas, loaded.catalog) : []),
    [loaded, tab]
  )

  // A tab click starts the tab afresh, as the tab bars elsewhere do: at its own window, the Device
  // tab at its picker.
  const tabPath = (id) => TAB_PATHS[id] ?? `/history/${id}`
  const openTab = (id) => navigate(tabPath(id))

  return (
    <div className="page-layout page-fill">
      <div className="page-main">
        <div className="card card-fill">
          <CardHeading
            icon={<IconChartLine size={15} />}
            title="History"
            description="Where readings arrived across the site, a device's readings charted, and one metric compared across devices, a cell's machines and an area's cells, over a period you choose."
          />
          <TabStrip ariaLabel="History" value={tab} onChange={openTab} hrefFor={tabPath} tabs={HISTORY_TABS} />

          {error ? (
            <Callout tone="danger">{`The devices could not be read: ${error}`}</Callout>
          ) : !loaded ? (
            <LoadingState label="devices" />
          ) : tab === 'overview' ? (
            <HistoryOverview
              devices={loaded.devices}
              cells={loaded.cells}
              areas={loaded.areas}
              schemas={loaded.schemas}
              catalog={loaded.catalog}
              win={win}
              setWin={setWin}
              every={every}
              setEvery={setEvery}
              userRole={userRole}
              showToast={showToast}
            />
          ) : tab === CELL_TAB ? (
            cellId ? (
              cell ? (
                <HistoryCell
                  key={cell.cell_id}
                  cell={cell}
                  cells={cells}
                  schemas={loaded.schemas}
                  catalog={loaded.catalog}
                  win={win}
                  setWin={setWin}
                  every={every}
                  setEvery={setEvery}
                  userRole={userRole}
                  showToast={showToast}
                />
              ) : (
                <EmptyState icon={<IconLayoutDashboard size={36} />} message="No cell answers to this address. It may have been deleted.">
                  <RouteLink to={cellAddress('', win)} className="count-link">Choose another cell</RouteLink>
                </EmptyState>
              )
            ) : (
              <>
                <div className="filter-bar">
                  <SearchInput value={search} onChange={setSearch} placeholder="Find a cell…" ariaLabel="Find a cell by its name or area" />
                  <TimeWindowControl value={win} onChange={setWin} ranges={HISTORY_RANGES} spans={HISTORY_SPANS} />
                </div>
                <CellPicker cells={cells} search={search} win={win} />
              </>
            )
          ) : tab === METRIC_TAB ? (
            metricName ? (
              <HistoryMetric
                key={metricName}
                metric={metricName}
                devices={loaded.devices}
                schemas={loaded.schemas}
                catalog={loaded.catalog}
                metrics={metrics}
                areas={areas}
                cells={cells}
                win={win}
                setWin={setWin}
                every={every}
                setEvery={setEvery}
                userRole={userRole}
                showToast={showToast}
              />
            ) : (
              <>
                <div className="filter-bar">
                  <SearchInput value={search} onChange={setSearch} placeholder="Find a metric…" ariaLabel="Find a metric by its name" />
                  <TimeWindowControl value={win} onChange={setWin} ranges={HISTORY_RANGES} spans={HISTORY_SPANS} />
                </div>
                <MetricChooser devices={loaded.devices} schemas={loaded.schemas} catalog={loaded.catalog} search={search} win={win} />
              </>
            )
          ) : tab === AREA_TAB ? (
            areaId ? (
              area ? (
                <HistoryArea
                  key={area.area_id}
                  area={area}
                  areas={areas}
                  devices={loaded.devices}
                  schemas={loaded.schemas}
                  catalog={loaded.catalog}
                  win={win}
                  setWin={setWin}
                  every={every}
                  setEvery={setEvery}
                  userRole={userRole}
                  showToast={showToast}
                />
              ) : (
                <EmptyState icon={<IconFactory size={36} />} message="No area answers to this address. It may have been deleted.">
                  <RouteLink to={areaAddress('', win)} className="count-link">Choose another area</RouteLink>
                </EmptyState>
              )
            ) : (
              <>
                <div className="filter-bar">
                  <SearchInput value={search} onChange={setSearch} placeholder="Find an area…" ariaLabel="Find an area by its name" />
                  <TimeWindowControl value={win} onChange={setWin} ranges={HISTORY_RANGES} spans={HISTORY_SPANS} />
                </div>
                <AreaPicker areas={areas} search={search} win={win} />
              </>
            )
          ) : tab === ALERTS_TAB ? (
            <HistoryAlerts
              devices={loaded.devices}
              win={win}
              setWin={setWin}
              every={every}
              setEvery={setEvery}
              userRole={userRole}
              onSelectDevice={onSelectDevice}
              onSelectGateway={onSelectGateway}
            />
          ) : deviceId ? (
            device ? (
              <HistoryDevice
                key={device.asset_id}
                device={device}
                devices={loaded.devices}
                schemas={loaded.schemas}
                catalog={loaded.catalog}
                win={win}
                setWin={setWin}
                every={every}
                setEvery={setEvery}
                userRole={userRole}
                showToast={showToast}
                showLanes={showLanes}
                setShowLanes={setShowLanes}
                laneCount={laneCount}
              />
            ) : (
              <EmptyState icon={<IconCpu size={36} />} message="No device answers to this address. It may have been deleted.">
                <RouteLink to={pickedAddress('', win)} className="count-link">Choose another device</RouteLink>
              </EmptyState>
            )
          ) : (
            <>
              <div className="filter-bar">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder="Find a device…"
                  ariaLabel="Find a device by its name, id, cell or area"
                />
                <TimeWindowControl value={win} onChange={setWin} ranges={HISTORY_RANGES} spans={HISTORY_SPANS} />
                {laneCount > 0 && (
                  <FiltersPopover activeCount={showLanes ? 1 : 0} onClear={() => setShowLanes(false)}>
                    <ReplayLanesCheck checked={showLanes} onChange={setShowLanes} count={laneCount} />
                  </FiltersPopover>
                )}
              </div>
              <DevicePicker devices={pickable} search={search} win={win} hidden={showLanes ? 0 : laneCount} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
