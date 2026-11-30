import React, { useId, useState } from 'react'
import { DisclosureButton } from './DisclosureButton'
import { IconZap } from './Icons'
import { RecordChip } from './RecordChip'
import { RouteLink } from './RouteLink'
import { areaUrl, cellUrl, gatewayUrl } from '../../routes'
import { alertForDevice } from '../../utils/alertSubjects'
import { isPlaced } from '../../utils/areaPlans'
import { CellIcon } from '../../utils/cellIcon'
import { SCOPE_AREA_WIDE, SCOPE_SITE_WIDE, groupDevicesByCell } from '../../utils/cellResolution'
import { deviceChipProps } from '../../utils/deviceStatus'
import { plural } from '../../utils/format'
import { gatewayChipProps } from '../../utils/gatewayStatus'
import { areaWideInService, inServiceDevices, inServiceGateways } from '../../utils/inService'
import { STATUS_WORD, placeDotStyle, placeState } from '../../utils/placeState'

/** The id of an area's Area-Wide branch, beside its cells' ids. */
export const AREA_WIDE_BRANCH = 'area-wide'

/** The flag a device or gateway that serves a whole area carries outside the Area-Wide branch. */
export const AREA_WIDE_FLAG = { text: 'AREA-WIDE', tone: 'muted' }

/**
 * A place's equipment as disclosure navigation, not an ARIA tree: each row is a record's chip, a link
 * to its page, and a branch's chevron (DisclosureButton) after it shows or hides the list under it.
 * Tab moves from a link to its chevron to the open list, and no arrow keys are involved, as in the
 * sidebar's tab lists. One branch is open at each level: opening one closes the one beside it that was
 * open, and the branches under it. A closed branch shows its `count`; a row with nothing under it has
 * no chevron.
 *
 * `nodes` are `[{ id, row, count?, aside?, muted?, label?, children? }]`: `row` the chip, `aside` words
 * after it (where a gateway is filed), `muted` a row that is here for what it holds rather than for
 * itself, `label` the chevron's name ("Show the gateways in Bay 1"). An id is unique in the tree.
 *
 * `open` and `onOpen` let the page hold the top level's open branch, as the Site Map holds an area's
 * open cell in its address; without them the tree holds it.
 */
export function PlaceTree({ nodes, label, open, onOpen }) {
  const listId = useId()
  // The open branch at each level, from the top.
  const [path, setPath] = useState([])
  const top = open === undefined ? (path[0] ?? null) : (open || null)
  // The deeper levels hold only while the top branch is the one they were opened under.
  const deeper = path[0] === top ? path.slice(1) : []
  const openAt = (level) => (level === 0 ? top : deeper[level - 1] ?? null)
  const toggle = (level, id) => {
    const closing = openAt(level) === id
    const next = [top, ...deeper].slice(0, level)
    if (!closing) next.push(id)
    setPath(next)
    if (level === 0) onOpen?.(closing ? null : id)
  }

  const branch = (list, level, at) => list.map((n, i) => {
    const kids = n.children?.length > 0
    const isOpen = kids && openAt(level) === n.id
    const kidsId = `${listId}${at}-${i}`
    return (
      <li key={n.id} className="place-tree-item">
        <div className={`place-tree-row${n.muted ? ' is-muted' : ''}`}>
          {n.row}
          {n.aside && <span className="place-tree-aside">{n.aside}</span>}
          {kids && (
            <span className="place-tree-end">
              {!isOpen && n.count && <span className="place-tree-count">{n.count}</span>}
              <DisclosureButton
                open={isOpen}
                controls={kidsId}
                label={n.label}
                onToggle={() => toggle(level, n.id)}
              />
            </span>
          )}
        </div>
        {kids && (
          <ul id={kidsId} className="place-tree context-subtree" hidden={!isOpen}>
            {branch(n.children, level + 1, `${at}-${i}`)}
          </ul>
        )}
      </li>
    )
  })

  return <ul className="place-tree" aria-label={label}>{branch(nodes, 0, '')}</ul>
}

/** "1 gateway · 3 devices", leaving out a kind there is none of. */
const tally = (gateways, devices) =>
  [gateways > 0 && plural(gateways, 'gateway'), devices > 0 && plural(devices, 'device')].filter(Boolean).join(' · ')

/** What a branch's chevron is called: "Show the gateways in Bay 1", from the rows directly under it. */
const showWhat = (gateways, devices) =>
  gateways > 0 && devices > 0 ? 'gateways and devices' : gateways > 0 ? 'gateways' : 'devices'

/**
 * What a place's tree reads from the lists a page holds: the equipment in service, the devices resolved to
 * their cells and grouped by gateway, every gateway by id (archived too, for where one is filed), the
 * cells and areas by id, and the alert index (alertIndex()). `onSelectDevice`, `onSelectGateway` and
 * `onSelectCell` are the page's in-place navigation for a chip's plain click, as on its other chips.
 */
export function placeIndex({ cells = [], areas = [], gateways = [], devices = [], alerts, onSelectDevice, onSelectGateway, onSelectCell }) {
  const liveDevices = inServiceDevices(devices)
  const liveGateways = inServiceGateways(gateways)
  const byCell = groupDevicesByCell(liveDevices)
  const group = (rows, keyOf) => rows.reduce((m, r) => {
    const k = keyOf(r)
    if (k) m.set(k, [...(m.get(k) || []), r])
    return m
  }, new Map())
  const byGateway = group(liveDevices, d => d.active_gateway_id)
  const gatewaysByCell = group(liveGateways, g => g.cell_id)
  return {
    devices, gateways, alerts, onSelectDevice, onSelectGateway, onSelectCell,
    cellsById: new Map(cells.map(c => [c.cell_id, c])),
    areasById: new Map(areas.map(a => [a.area_id, a])),
    gatewayById: new Map(gateways.map(g => [g.gateway_id, g])),
    devicesOf: (cell) => byCell.get(cell.cell_id) || [],
    gatewaysOf: (cell) => gatewaysByCell.get(cell.cell_id) || [],
    devicesOnGateway: (gatewayId) => byGateway.get(gatewayId) || [],
  }
}

/**
 * Where a gateway is filed, as a muted row says it beside its chip: "in Paint Shop" (the cell a link),
 * "Area-Wide in North Shop", "Site-Wide", "Unassigned", "Archived".
 */
function gatewayPlace(g, ix) {
  const link = (to, name, onNavigate) => <RouteLink className="place-tree-where" to={to} onNavigate={onNavigate}>{name}</RouteLink>
  if (g.is_archived) return { words: 'Archived', aside: 'Archived' }
  if (g.is_simulated) return { words: 'Simulated', aside: 'Simulated' }
  if (g.location_scope === SCOPE_SITE_WIDE) return { words: 'Site-Wide', aside: 'Site-Wide' }
  if (g.location_scope === SCOPE_AREA_WIDE) {
    const area = ix.areasById.get(g.area_id)
    if (!area) return { words: 'Area-Wide', aside: 'Area-Wide' }
    return { words: `Area-Wide in ${area.area_name}`, aside: <>Area-Wide in {link(areaUrl(area.area_id), area.area_name)}</> }
  }
  const cell = g.cell_id && ix.cellsById.get(g.cell_id)
  if (cell) {
    return { words: `in ${cell.cell_name}`, aside: <>in {link(cellUrl(cell.cell_id), cell.cell_name, ix.onSelectCell && (() => ix.onSelectCell(cell.cell_id)))}</> }
  }
  return { words: 'Unassigned', aside: 'Unassigned' }
}

/** A device's row: its chip, with its dot, its alert's flag and the alert's name and summary in the tooltip. */
function deviceNode(key, d, ix, { areaWide = false } = {}) {
  const chip = deviceChipProps(d, alertForDevice(ix.alerts, d))
  return {
    id: `${key}/${d.asset_id}`,
    row: (
      <RecordChip
        {...chip}
        flag={areaWide ? [...chip.flag, AREA_WIDE_FLAG] : chip.flag}
        onNavigate={ix.onSelectDevice && (() => ix.onSelectDevice(d.asset_id))}
      />
    ),
  }
}

/**
 * A gateway's row and the devices under it that the branch holds. One filed in the branch (`own`) says
 * in its tooltip how many of its devices are filed elsewhere; one filed elsewhere is muted, with where.
 */
function gatewayNode(key, g, devices, own, ix) {
  const id = `${key}/${g.gateway_id}`
  // A gateway the page could not read is named from its devices, with no state to show.
  const known = ix.gatewayById.has(g.gateway_id)
  const chip = known ? gatewayChipProps(g) : { kind: 'gateways', to: gatewayUrl(g.gateway_id), name: g.gateway_name, flag: [] }
  const away = own ? ix.devicesOnGateway(g.gateway_id).length - devices.length : 0
  const place = own || !known ? null : gatewayPlace(g, ix)
  const note = [
    chip.note,
    away > 0 && `${plural(away, 'of its devices', 'of its devices')} ${away === 1 ? 'is' : 'are'} filed elsewhere.`,
    !own && `It is filed elsewhere${place ? ` (${place.words})` : ''}: only its devices here are listed.`,
  ].filter(Boolean).join(' ')
  return {
    id,
    row: (
      <RecordChip {...chip} note={note} onNavigate={ix.onSelectGateway && (() => ix.onSelectGateway(g.gateway_id))}>
        {g.deployment === 'host' && <span className="chip-flag chip-flag-accent" role="img" aria-label="Runs on this host"><IconZap size={9} /></span>}
      </RecordChip>
    ),
    aside: place?.aside,
    muted: !own,
    count: tally(0, devices.length),
    label: `Show the devices on ${g.gateway_name}`,
    children: devices.map(d => deviceNode(id, d, ix)),
  }
}

/**
 * A branch's equipment: its own gateways first, each with the branch's devices behind it; then the
 * gateways filed elsewhere that some of its devices are behind, muted; then its devices with no gateway.
 */
export function equipmentNodes(key, devices, ownGateways, ix) {
  const byGateway = new Map()
  const loose = []
  for (const d of devices) {
    if (!d.active_gateway_id) { loose.push(d); continue }
    byGateway.set(d.active_gateway_id, [...(byGateway.get(d.active_gateway_id) || []), d])
  }
  const ownIds = new Set(ownGateways.map(g => g.gateway_id))
  const elsewhere = [...byGateway.keys()].filter(id => !ownIds.has(id)).map(id => {
    const behind = byGateway.get(id)
    const g = ix.gatewayById.get(id) || { gateway_id: id, gateway_name: behind[0].gateway_name || id }
    return gatewayNode(key, g, behind, false, ix)
  })
  return [
    ...ownGateways.map(g => gatewayNode(key, g, byGateway.get(g.gateway_id) || [], true, ix)),
    ...elsewhere,
    ...loose.map(d => deviceNode(key, d, ix)),
  ]
}

/** A cell's gateways and devices, by equipmentNodes(): the cell drawer's tree. */
export const cellEquipmentNodes = (cell, ix) => equipmentNodes(cell.cell_id, ix.devicesOf(cell), ix.gatewaysOf(cell), ix)

/**
 * A cell's row in an area's tree: its rolled-up dot, its icon and name, a link to it on the Cells page,
 * and NOT PLACED while it has no place on the plan; its gateways and devices under it.
 */
export function cellNode(cell, ix) {
  const devices = ix.devicesOf(cell)
  const children = cellEquipmentNodes(cell, ix)
  const state = placeState(devices, ix.alerts)
  const unplaced = !!cell.area_id && !isPlaced(cell)
  const gateways = children.filter(n => n.children).length
  return {
    id: cell.cell_id,
    row: (
      <RecordChip
        kind="cells"
        to={cellUrl(cell.cell_id)}
        onNavigate={ix.onSelectCell && (() => ix.onSelectCell(cell.cell_id))}
        icon={<CellIcon cell={cell} size={11} />}
        name={cell.cell_name}
        dot={placeDotStyle(state)}
        note={`${STATUS_WORD[state.pin]}.${unplaced ? ' It has no place on the plan yet: set one in Edit Details, on the Cells page.' : ''}`}
        flag={unplaced && { text: 'NOT PLACED', tone: 'warning' }}
      />
    ),
    count: tally(gateways, devices.length),
    label: `Show the ${showWhat(gateways, children.length - gateways)} in ${cell.cell_name}`,
    children,
  }
}

/**
 * An area's tree: its cells in service, then an Area-Wide branch while gateways or devices serve the
 * whole area (areaWideInService()). `cells` are the area's cells to list, in their order.
 */
export function areaNodes(area, cells, ix) {
  const nodes = cells.map(c => cellNode(c, ix))
  const wide = areaWideInService(area.area_id, ix.devices, ix.gateways)
  if (wide.gateways.length + wide.devices.length > 0) {
    const children = equipmentNodes(AREA_WIDE_BRANCH, wide.devices, wide.gateways, ix)
    const gateways = children.filter(n => n.children).length
    nodes.push({
      id: AREA_WIDE_BRANCH,
      row: <span className="place-tree-group">Area-Wide</span>,
      count: tally(gateways, wide.devices.length),
      label: `Show the Area-Wide ${showWhat(gateways, children.length - gateways)}`,
      children,
    })
  }
  return nodes
}
