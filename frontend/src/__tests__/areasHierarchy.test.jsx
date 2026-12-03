/**
 * The ISA-95 rung above the cells: the Areas page files cells into areas and carries each area's
 * plan, and the Site Map draws every area at once with its cells pinned on it. Both read the same
 * lists every other page reads.
 */
import React from 'react'
import { cleanup, render, screen, waitFor, fireEvent, within, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cellUrl, deviceUrl, siteMapAreaUrl } from '../routes'
import { AreasTab } from '../components/tabs/AreasTab'
import { SiteMapTab } from '../components/tabs/SiteMapTab'
import { api } from '../api'
import { expectCardHeading, expectSearchFirst, expectToolbarButton, pageToolbar } from '../test/cardHeading'
import { dropdownButton, openDropdown, pick } from '../test/listFilters'
import { getByTooltip, tooltipOf } from '../test/tooltips'
import { pressHeld } from '../test/dialogs'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    // The plan is downloaded through the authenticated client and handed to an <img>; without a
    // stub the download rejects and every plan reads as unavailable rather than as a drawing.
    loadAreaPlanUrl: vi.fn().mockResolvedValue('blob:plan-1'),
    api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), uploadAreaPlan: vi.fn(), removeAreaPlan: vi.fn() }
  }
})

const NOW = Date.parse('2026-09-11T12:00:00Z')

const areaA = { area_id: 'area-a', area_name: 'North Shop', description: null, icon: 'Factory', cells: [], cell_count: 0, plan_path: 'area-a/plan-1.svg', plan_aspect: 1.5 }
const areaB = { area_id: 'area-b', area_name: 'Press Hall', description: 'The annexe', icon: 'Warehouse', cells: [], cell_count: 0, plan_path: null, plan_aspect: null }

const gateway = {
  gateway_id: 'gw-1', gateway_name: 'Line_Gateway', cell_id: 'cell-1', location_scope: 'cell', sparkplug_group: 'Aber',
  status: 'ONLINE', deployment: 'remote', is_archived: false,
  last_heartbeat: new Date(NOW - 20_000).toISOString(), device_count: 1, devices: []
}

const device = {
  asset_id: 'dev-1', asset_name: 'CNC_01', status: 'ONLINE', active_gateway_id: 'gw-1',
  gateway_name: 'Line_Gateway', cell_id: null, area_id: null, location_scope: 'cell',
  effective_cell_id: 'cell-1', gateway_cell_id: 'cell-1', location_source: 'inherited',
  cell_mismatch: false, effective_area_id: 'area-a'
}

const bms = {
  asset_id: 'dev-bms', asset_name: 'BMS_A', status: 'ONLINE', active_gateway_id: null,
  cell_id: null, area_id: 'area-a', location_scope: 'area_wide', effective_cell_id: null,
  gateway_cell_id: null, location_source: 'area_wide', cell_mismatch: false, effective_area_id: 'area-a'
}

const cells = [
  // Placed on A's plan.
  { cell_id: 'cell-1', cell_name: 'Bay 1', area_id: 'area-a', plan_x: 0.3, plan_y: 0.4, is_archived: false, description: 'Five-axis machining, two shifts', gateways: [gateway], gateway_count: 1 },
  // Also in A, and placed well clear of Bay 1: BOTH are pins, which is the point of the one view.
  { cell_id: 'cell-2', cell_name: 'Bay 2', area_id: 'area-a', plan_x: 0.8, plan_y: 0.8, is_archived: false, gateways: [], gateway_count: 0 },
  // In B, with no place on its plan.
  { cell_id: 'cell-3', cell_name: 'Paint Shop', area_id: 'area-b', plan_x: null, plan_y: null, is_archived: false, gateways: [], gateway_count: 0 },
  // In no area.
  { cell_id: 'cell-4', cell_name: 'Loose End', area_id: null, plan_x: null, plan_y: null, is_archived: false, gateways: [], gateway_count: 0 }
]

const routeGet = (overrides = {}) => (path) => {
  if (path.startsWith('/api/v1/areas')) return Promise.resolve(overrides.areas ?? [areaA, areaB])
  if (path.startsWith('/api/v1/cells')) return Promise.resolve(overrides.cells ?? cells)
  if (path.startsWith('/api/v1/gateways')) return Promise.resolve(overrides.gateways ?? [gateway])
  if (path.startsWith('/api/v1/devices')) return Promise.resolve(overrides.devices ?? [device, bms])
  if (path.startsWith('/api/v1/settings')) return Promise.resolve(overrides.settings ?? [])
  return Promise.resolve([])
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
  api.get.mockImplementation(routeGet())
  api.put.mockResolvedValue({})
})

afterEach(() => {
  vi.useRealTimers()
})

const areaCards = () => [...document.querySelectorAll('.shopfloor-grid > .area-card')]
const pins = () => [...document.querySelectorAll('.area-card .area-plan-pin')]
const pinNames = () => pins().map(p => p.getAttribute('aria-label'))
const lanes = () => [...document.querySelectorAll('.site-lanes > .site-lane')]
const panel = () => document.querySelector('.context-panel')
/** North Shop's tree in the open panel: what says the panel is on that area. */
const northShopTree = () => within(panel()).queryByRole('list', { name: 'North Shop: its cells, gateways and devices' })
const follows = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
const grid = () => document.querySelector('.shopfloor-grid')

describe('SiteMapTab draws the areas on the Site Map', () => {
  const renderSiteMap = async () => {
    render(<SiteMapTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
    await waitFor(() => expect(areaCards().length).toBeGreaterThan(0))
  }

  it('names the enterprise and the site in the Site Map card, and says when the site is not set', async () => {
    await renderSiteMap()
    const hierarchy = screen.getByRole('group', { name: 'Hierarchy' })
    expect(within(hierarchy).getByText('Aber')).toBeInTheDocument()
    expect(within(hierarchy).getByText(/Not set — name it on the Settings page/)).toBeInTheDocument()
    // One card, the Site Map: the ladder, the lanes and the plans share it, under a real heading.
    const cards = [...document.querySelectorAll('.card')]
    expect(cards).toHaveLength(1)
    expect(within(cards[0]).getByRole('heading', { name: /^Site Map/ })).toHaveClass('section-title')
    const header = expectCardHeading('Site Map', /plan/)
    expect(cards[0].querySelector(':scope > .card-header')).toBe(header)
    // The legend explains the map, so it ends the toolbar under the heading.
    expect(pageToolbar().querySelector(':scope > .filter-bar-actions .shopfloor-legend')).toHaveTextContent('Alert firing')
    expect(cards[0].querySelector(':scope > .card-body')).toContainElement(hierarchy)
  })

  it('names the enterprise from the group the site was installed with, before any gateway enrols', async () => {
    // The group is named at install (ingestion.sparkplugGroup), so a fresh stack knows it; a
    // gateway enrolled under another group does not replace it.
    api.get.mockImplementation(routeGet({
      settings: [{ key: 'sparkplug.group_id', value: 'Broughton-Plant' }],
      gateways: [{ ...gateway, sparkplug_group: 'Elsewhere' }],
    }))
    await renderSiteMap()
    const hierarchy = screen.getByRole('group', { name: 'Hierarchy' })
    await waitFor(() => expect(within(hierarchy).getByText('Broughton-Plant')).toBeInTheDocument())
    expect(within(hierarchy).queryByText(/Elsewhere/)).toBeNull()
  })

  it('names the site once the setting holds a name', async () => {
    api.get.mockImplementation(routeGet({ settings: [{ key: 'site.name', value: 'Broughton' }] }))
    await renderSiteMap()
    const hierarchy = screen.getByRole('group', { name: 'Hierarchy' })
    await waitFor(() => expect(within(hierarchy).getByText('Broughton')).toBeInTheDocument())
    expect(within(hierarchy).queryByText(/Not set/)).toBeNull()
  })

  it('shows every area at once, with every placed cell pinned and the counts above it', async () => {
    await renderSiteMap()
    expect(areaCards().map(t => within(t).getByText(/North Shop|Press Hall/).textContent)).toEqual(['North Shop', 'Press Hall'])
    // Cells, gateways and devices in the header; Area-Wide assets count, so North Shop's BMS does,
    // and it is broken out in the same line.
    expect(areaCards()[0].querySelector('.area-card-counts').textContent.trim()).toBe('2 Cells · 1 Gateway · 2 Devices · 1 Area-Wide')
    expect(areaCards()[1].querySelector('.area-card-counts').textContent.trim()).toBe('1 Cell · 0 Gateways · 0 Devices')
    // Both of North Shop's cells are pinned, and the header's count agrees with what is drawn.
    expect(pinNames()).toEqual(['Bay 1', 'Bay 2'])
    expect(within(areaCards()[0]).getByRole('button', { name: 'Bay 1' }).querySelector('.area-plan-pin-label')).toHaveTextContent('Bay 1')
    // Nothing to enter and nothing to come back from.
    expect(screen.queryByRole('button', { name: 'All areas' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Zoom' })).toBeNull()
    const unfiled = document.querySelector('[data-tray="unfiled"]')
    expect(within(unfiled).getByText('Loose End')).toBeInTheDocument()
  })

  it('offers an area\'s description beside its name, and only where there is one', async () => {
    await renderSiteMap()

    const withOne = areaCards()[1]
    const tip = within(withOne).getByRole('button', { name: 'About Press Hall' })
    expect(tip).toHaveClass('help-tip')

    // The bubble is portalled and shows on hover, so it is absent until the pointer arrives.
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseEnter(tip)
    expect(screen.getByRole('tooltip')).toHaveTextContent('The annexe')

    // North Shop has no description, so it gets no tip.
    expect(within(areaCards()[0]).queryByRole('button', { name: /^About North Shop$/ })).toBeNull()
  })

  /* The grid widens as the plant shrinks, and the pin grows with the tile: at the narrowest a pin
     is still above the 24px a pointer needs. */
  it('sizes the grid and its pins from the number of areas', async () => {
    await renderSiteMap()
    expect(grid().style.getPropertyValue('--map-columns')).toBe('2')
    expect(grid().style.getPropertyValue('--pin-size')).toBe('36px')

    api.get.mockImplementation(routeGet({ areas: [areaA] }))
    render(<SiteMapTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
    await waitFor(() => expect(document.querySelectorAll('.shopfloor-grid').length).toBe(2))
    const single = [...document.querySelectorAll('.shopfloor-grid')][1]
    expect(single.style.getPropertyValue('--map-columns')).toBe('1')
    expect(single.style.getPropertyValue('--pin-size')).toBe('40px')
  })

  it('keeps the three site lanes side by side in the Site Map card, each in its own hue, with no area selector', async () => {
    // Site-Wide, Simulated and Unassigned belong to no area. Area-Wide is not among them: it
    // belongs to an area and is counted on that area's card.
    await renderSiteMap()
    // Named for the ISA-95 level they sit under; "campus" only glosses it.
    expect(screen.getByRole('group', { name: 'Site lanes' })).toBe(document.querySelector('.site-lanes'))
    expect(lanes().map(l => l.textContent.replace(/\d+ Gateways?.*$/, '').trim())).toEqual(['Site-Wide', 'Simulated', 'Unassigned'])
    expect(lanes().map(l => l.className)).toEqual([
      expect.stringContaining('site-lane-site'),
      expect.stringContaining('site-lane-simulated'),
      expect.stringContaining('site-lane-queue')
    ])
    expect(within(document.querySelector('.site-lanes')).queryByText(/Area-Wide/)).toBeNull()
    // Every lane is empty on this fixture, so none draws a status dot.
    expect(lanes().every(l => !l.querySelector('.tile-dot'))).toBe(true)
    // Each lane and each area card opens the panel, so each ends in a chevron, hidden from readers.
    expect(lanes().every(l => l.querySelector('.site-lane-chevron[aria-hidden="true"] svg'))).toBe(true)
    expect(areaCards().every(c => c.querySelector('.area-card-header > .area-card-chevron[aria-hidden="true"]'))).toBe(true)
    // The area cards are the way into an area: no selector, no arrows.
    expect(document.querySelector('.shopfloor-areas')).toBeNull()
    expect(screen.queryByRole('button', { name: /Next area|Previous area/ })).toBeNull()
    // No drag-and-drop: nothing on the page is draggable and nothing offers to rearrange.
    expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /Rearrang/ })).toBeNull()
  })

  // Area-Wide and Site-Wide gateways store no cell_id, so the Unassigned lane must not count them.
  it('files an Area-Wide gateway under its area and keeps it out of the Unassigned queue', async () => {
    const areaWideGw = {
      gateway_id: 'gw-aw', gateway_name: 'Test_Remote', cell_id: null, area_id: 'area-a',
      location_scope: 'area_wide', sparkplug_group: 'Aber', status: 'ONLINE',
      deployment: 'remote', is_archived: false, last_heartbeat: new Date(NOW - 20_000).toISOString(),
      device_count: 0, devices: []
    }
    api.get.mockImplementation(routeGet({ gateways: [areaWideGw], cells: [], devices: [] }))
    await renderSiteMap()
    const unassigned = lanes()[2]
    expect(unassigned.textContent).toContain('Unassigned')
    expect(unassigned.querySelector('.site-lane-counts').textContent.trim()).toBe('0 Gateways · 0 Devices')
    // Counted once, under the area that owns it, and named as the area's own rather than a cell's.
    expect(areaCards()[0].querySelector('.area-card-counts').textContent.trim())
      .toBe('0 Cells · 1 Gateway · 0 Devices · 1 Area-Wide')
  })

  // A device that follows its gateway is placed where the gateway is, which for a wide gateway is no cell.
  it('files a device that follows an Area-Wide gateway under its area, and one behind a Site-Wide gateway in the Site-Wide lane', async () => {
    const followsArea = {
      ...bms, asset_id: 'dev-f-area', asset_name: 'AssemblyFlow_Child', location_scope: 'gateway', area_id: null,
      location_source: 'followed_area', effective_area_id: 'area-a'
    }
    const followsSite = {
      ...bms, asset_id: 'dev-f-site', asset_name: 'Campus_Child', location_scope: 'gateway', area_id: null,
      location_source: 'followed_site', effective_area_id: null
    }
    api.get.mockImplementation(routeGet({ gateways: [], cells: [], devices: [followsArea, followsSite] }))
    await renderSiteMap()
    expect(areaCards()[0].querySelector('.area-card-counts').textContent.trim())
      .toBe('0 Cells · 0 Gateways · 1 Device · 1 Area-Wide')
    expect(lanes()[0].querySelector('.site-lane-counts').textContent.trim()).toBe('0 Gateways · 1 Device')
    expect(lanes()[2].querySelector('.site-lane-counts').textContent.trim()).toBe('0 Gateways · 0 Devices')
  })

  it('still queues a gateway that is scoped to a cell and has none', async () => {
    const looseGw = {
      gateway_id: 'gw-loose', gateway_name: 'Loose_Gateway', cell_id: null, area_id: null,
      location_scope: 'cell', sparkplug_group: 'Aber', status: 'ONLINE', deployment: 'remote',
      is_archived: false, last_heartbeat: new Date(NOW - 20_000).toISOString(), device_count: 0, devices: []
    }
    api.get.mockImplementation(routeGet({ gateways: [looseGw], cells: [], devices: [] }))
    await renderSiteMap()
    expect(lanes()[2].querySelector('.site-lane-counts').textContent.trim()).toBe('1 Gateway · 0 Devices')
    // A narrow card shows only the icon, so the button names the lane and its tally itself.
    expect(lanes()[2]).toHaveAttribute('aria-label', 'Unassigned: 1 gateway, 0 devices')
  })

  // Archived equipment keeps its scope and cell, but it is out of service on purpose. A replay lane
  // is a recording, not equipment: left out even where its row resolved to a cell or a lane.
  it('counts no archived gateway or device, and no replay lane, in a lane, an area card or a pin', async () => {
    const archivedGw = (id, where) => ({ ...gateway, gateway_id: id, gateway_name: id, is_archived: true, ...where })
    api.get.mockImplementation(routeGet({
      gateways: [
        gateway,
        archivedGw('Old_Site_Gw', { cell_id: null, location_scope: 'site_wide' }),
        archivedGw('Old_Area_Gw', { cell_id: null, area_id: 'area-a', location_scope: 'area_wide' }),
        archivedGw('Old_Cell_Gw', { cell_id: 'cell-1' })
      ],
      devices: [
        device, bms,
        { ...device, asset_id: 'dev-old', asset_name: 'Old_CNC', is_archived: true },
        { ...bms, asset_id: 'dev-old-site', asset_name: 'Old_Tracker', area_id: null, location_scope: 'site_wide', location_source: 'site_wide', effective_area_id: null, is_archived: true },
        { ...device, asset_id: 'dev-lane', asset_name: 'Old_CNC_Replay', shadow_of: 'dev-1' },
        { ...bms, asset_id: 'dev-lane-bms', asset_name: 'Old_BMS_Replay', shadow_of: 'dev-bms' },
        { ...bms, asset_id: 'dev-lane-site', asset_name: 'Old_Tracker_Replay', area_id: null, location_scope: 'site_wide', location_source: 'site_wide', effective_area_id: null, shadow_of: 'dev-old-site' }
      ]
    }))
    await renderSiteMap()
    expect(lanes()[0].querySelector('.site-lane-counts').textContent.trim()).toBe('0 Gateways · 0 Devices')
    expect(areaCards()[0].querySelector('.area-card-counts').textContent.trim()).toBe('2 Cells · 1 Gateway · 2 Devices · 1 Area-Wide')
    expect(tooltipOf(within(areaCards()[0]).getByRole('button', { name: 'Bay 1' }))).toContain('1 gateway(s), 1 device(s)')
    fireEvent.click(screen.getByRole('button', { name: /Site-Wide/ }))
    expect(within(panel()).getByText('No Site-Wide assets.')).toBeInTheDocument()
    expect(within(panel()).queryByText(/Old_/)).toBeNull()
  })

  it('opens a lane into the details panel listing its assets, one lane at a time', async () => {
    api.get.mockImplementation(routeGet({ devices: [device, bms, { ...device, asset_id: 'dev-2', asset_name: 'Loose_Device', effective_cell_id: null, gateway_cell_id: null, location_source: 'unassigned', effective_area_id: null }] }))
    await renderSiteMap()
    expect(document.querySelector('.context-panel-open')).toBeNull()
    // The one lane holding something draws its dot; the empty two do not.
    expect(lanes().map(l => !!l.querySelector('.tile-dot'))).toEqual([false, false, true])
    fireEvent.click(screen.getByRole('button', { name: /Unassigned/ }))
    expect(document.querySelector('.context-panel-open')).toBeTruthy()
    expect(within(panel()).getByText('Unassigned')).toBeInTheDocument()
    expect(within(panel()).getByText('Loose_Device')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Unassigned/ })).toHaveAttribute('aria-pressed', 'true')
    // Another lane takes the panel over; the first is no longer pressed.
    fireEvent.click(screen.getByRole('button', { name: /Site-Wide/ }))
    expect(within(panel()).queryByText('Loose_Device')).toBeNull()
    expect(within(panel()).getByText(/A permanent home, not a queue/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Unassigned/ })).toHaveAttribute('aria-pressed', 'false')
    // A second click on the open lane closes the panel.
    fireEvent.click(screen.getByRole('button', { name: /Site-Wide/ }))
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeNull())
  })

  /* An empty Unassigned queue is the good state. Amber over 0 · 0 is a standing false alarm, so a
     lane wears its hue only while it holds something. */
  it('mutes a lane that holds nothing and fills one that does', async () => {
    const siteWideDevice = {
      ...device, asset_id: 'dev-sw', asset_name: 'Weather_Station', effective_cell_id: null,
      gateway_cell_id: null, location_source: 'site_wide', effective_area_id: null
    }
    api.get.mockImplementation(routeGet({ devices: [siteWideDevice], gateways: [] }))
    await renderSiteMap()
    const [siteWide, simulated, unassigned] = lanes()
    expect(siteWide).not.toHaveClass('is-empty')
    expect(siteWide.querySelector('.tile-dot')).not.toBeNull()
    expect(simulated).toHaveClass('is-empty')
    expect(unassigned).toHaveClass('is-empty')
    // No dot either: grey beside a zero says nothing twice.
    expect(unassigned.querySelector('.tile-dot')).toBeNull()
  })

  // An action with nothing to act on is a dead end, so each is offered only while there is something.
  it('offers a lane only the actions it can honour', async () => {
    const looseDevice = {
      ...device, asset_id: 'dev-loose', asset_name: 'Loose_Device', effective_cell_id: null,
      gateway_cell_id: null, location_source: 'unassigned', effective_area_id: null
    }
    const looseGw = {
      gateway_id: 'gw-loose', gateway_name: 'Loose_Gateway', cell_id: null, area_id: null,
      location_scope: 'cell', sparkplug_group: 'Aber', status: 'ONLINE', deployment: 'remote',
      is_archived: false, last_heartbeat: new Date(NOW - 20_000).toISOString(), device_count: 0, devices: []
    }
    api.get.mockImplementation(routeGet({ devices: [looseDevice], gateways: [gateway, looseGw] }))
    await renderSiteMap()

    // The Simulated lane holds nothing, so neither page is offered.
    fireEvent.click(screen.getByRole('button', { name: /Simulated/ }))
    expect(within(panel()).queryByRole('link', { name: /View in Devices/ })).toBeNull()
    expect(within(panel()).queryByRole('link', { name: /View in Gateways/ })).toBeNull()
    expect(within(panel()).getByText('No simulated assets.')).toBeInTheDocument()

    // The queue holds one of each, so both are offered, the first as the one primary.
    fireEvent.click(screen.getByRole('button', { name: /Unassigned/ }))
    expect(within(panel()).getByRole('link', { name: /View in Devices/ })).toHaveClass('btn-primary')
    expect(within(panel()).getByRole('link', { name: /View in Gateways/ })).not.toHaveClass('btn-primary')
    // The panel's title carries the lane's own icon.
    expect(panel().querySelector('.context-panel-title-row .context-panel-icon svg')).toBeTruthy()
    expect(getByTooltip('File these 1 device(s) on the Devices page', panel())).toBeInTheDocument()
  })

  it('offers the Devices page alone to a lane holding only devices', async () => {
    const siteWideDevice = {
      ...device, asset_id: 'dev-sw', asset_name: 'Weather_Station', effective_cell_id: null,
      gateway_cell_id: null, location_source: 'site_wide', effective_area_id: null
    }
    api.get.mockImplementation(routeGet({ devices: [siteWideDevice], gateways: [] }))
    await renderSiteMap()
    fireEvent.click(screen.getByRole('button', { name: /Site-Wide/ }))
    expect(within(panel()).getByText('Weather_Station')).toBeInTheDocument()
    expect(within(panel()).getByRole('link', { name: /View in Devices/ })).toBeInTheDocument()
    expect(within(panel()).queryByRole('link', { name: /View in Gateways/ })).toBeNull()
  })

  it('gives the panel to whichever of a lane or an area was clicked last, a pin opening its area', async () => {
    await renderSiteMap()
    const pinOnCard = (name) => within(areaCards()[0]).getByRole('button', { name })
    fireEvent.click(pinOnCard('Bay 1'))
    // A pin opens its area's panel, at its cell's branch.
    expect(northShopTree()).toBeInTheDocument()
    expect(within(panel()).getByRole('button', { name: 'Show the gateways in Bay 1' })).toHaveAttribute('aria-expanded', 'true')
    expect(pinOnCard('Bay 1')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: /Simulated/ }))
    expect(northShopTree()).toBeNull()
    expect(within(panel()).getByText('Simulated')).toBeInTheDocument()
    expect(pinOnCard('Bay 1')).toHaveAttribute('aria-pressed', 'false')
    expect(within(areaCards()[0]).getByRole('button', { name: 'North Shop' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('opens an area from its name, listing its cells, gateways and devices as a tree', async () => {
    await renderSiteMap()
    fireEvent.click(within(areaCards()[0]).getByRole('button', { name: 'North Shop' }))
    expect(northShopTree()).toBeInTheDocument()
    // The plan is drawn beside the panel, so the panel does not describe it.
    expect(within(panel()).queryByText(/plan uploaded/i)).toBeNull()
    // The top level is the cells, each a link to its page, then Area-Wide; every branch is closed.
    const tree = within(panel()).getByRole('list', { name: /^North Shop: its cells/ })
    expect(within(tree).getByRole('link', { name: /^Bay 1/ })).toHaveAttribute('href', '/cells?search=cell-1')
    expect(within(tree).getByRole('link', { name: /^Bay 2/ })).toBeInTheDocument()
    // A cell with nothing under it has no chevron; a closed branch shows what it holds.
    expect(within(tree).queryByRole('button', { name: /in Bay 2$/ })).toBeNull()
    const bay1 = within(tree).getByRole('button', { name: 'Show the gateways in Bay 1' })
    expect(bay1).toHaveAttribute('aria-expanded', 'false')
    expect(bay1.closest('.place-tree-row')).toHaveTextContent('1 gateway · 1 device')
    expect(within(tree).queryByRole('link', { name: /^Line_Gateway/ })).toBeNull()

    // The cell opens on its gateway, and the gateway on its device.
    fireEvent.click(bay1)
    expect(bay1).toHaveAttribute('aria-expanded', 'true')
    expect(within(tree).getByRole('link', { name: /^Line_Gateway/ })).toHaveAttribute('href', '/gateways?search=gw-1')
    fireEvent.click(within(tree).getByRole('button', { name: 'Show the devices on Line_Gateway' }))
    expect(within(tree).getByRole('link', { name: /^CNC_01/ })).toBeInTheDocument()

    // Area-Wide has no place on any plan, so the tree is where it lives. One branch is open at a
    // time: opening it closes Bay 1.
    fireEvent.click(within(tree).getByRole('button', { name: 'Show the Area-Wide devices' }))
    expect(bay1).toHaveAttribute('aria-expanded', 'false')
    expect(within(tree).queryByRole('link', { name: /^CNC_01/ })).toBeNull()
    expect(within(tree).getByRole('link', { name: /^BMS_A/ })).not.toHaveTextContent('AREA-WIDE')
    // Everything in A is placed, so no cell is flagged.
    expect(within(panel()).queryByText('NOT PLACED')).toBeNull()
    // The area's own icon on the title; its one primary is the page that edits it.
    expect(panel().querySelector('.context-panel-title-row .context-panel-icon svg')).toBeTruthy()
    expect(panel().querySelector('.context-panel-actions .btn-primary')).toHaveTextContent('View in Areas')

    // B's cell has no place, so it is flagged rather than lost.
    fireEvent.click(within(areaCards()[1]).getByRole('button', { name: 'Press Hall' }))
    expect(within(panel()).getByRole('link', { name: /^Paint Shop/ })).toHaveTextContent('NOT PLACED')
    expect(within(panel()).getByText('The annexe')).toBeInTheDocument()
  })

  /* The name is a control, but nobody aims for it: the plan is the biggest thing on the card and
     the cursor already says pointer, so the card takes the click as well. */
  it('opens the area from the card itself, and leaves a pin to its own cell', async () => {
    await renderSiteMap()
    fireEvent.click(areaCards()[0].querySelector('.area-plan'))
    expect(northShopTree()).toBeInTheDocument()

    // A pin stops its own click: it opens its cell's branch, and the card does not close the panel.
    fireEvent.click(within(areaCards()[0]).getByRole('button', { name: 'Bay 1' }))
    expect(northShopTree()).toBeInTheDocument()
    expect(within(panel()).getByRole('button', { name: 'Show the gateways in Bay 1' })).toHaveAttribute('aria-expanded', 'true')

    // And the name still closes what it opened, rather than the card reopening it behind.
    const name = within(areaCards()[0]).getByRole('button', { name: 'North Shop' })
    expect(name).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(name)
    expect(name).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(name)
    expect(name).toHaveAttribute('aria-pressed', 'true')
  })

  /* The line under a card carries one thing only -- a cell the plan does not draw -- so its
     absence means there is nothing outstanding. An Area-Wide asset is a count, not a job, and
     rides in the header with the others. */
  it('spends a line under the card on unplaced cells alone, and none when there are none', async () => {
    await renderSiteMap()
    expect(within(areaCards()[0]).getByText(/1 Area-Wide/)).toBeInTheDocument()
    expect(areaCards()[0].querySelector('.area-card-aside')).toBeNull()
    expect(within(areaCards()[1]).getByText('1 cell not placed')).toBeInTheDocument()

    api.get.mockImplementation(routeGet({ cells: [cells[0]], devices: [device] }))
    render(<SiteMapTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
    await waitFor(() => expect(document.querySelectorAll('.shopfloor-grid').length).toBe(2))
    const clean = [...document.querySelectorAll('.shopfloor-grid')][1].querySelector('.area-card')
    expect(clean.querySelector('.area-card-aside')).toBeNull()
  })

  it('opens an area card from the keyboard, and leaves a key on a pin to the pin', async () => {
    await renderSiteMap()
    const card = areaCards()[0]
    expect(card).toHaveAttribute('tabindex', '0')
    fireEvent.keyDown(within(card).getByRole('button', { name: 'Bay 1' }), { key: 'Enter' })
    expect(document.querySelector('.context-panel-open')).toBeNull()
    fireEvent.keyDown(card, { key: 'Enter' })
    expect(northShopTree()).toBeInTheDocument()
    fireEvent.keyDown(card, { key: ' ' })
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeNull())
  })

  it('offers no archived toggle while no area is archived', async () => {
    await renderSiteMap()
    expect(screen.queryByRole('button', { name: /Show archived areas/ })).toBeNull()
  })

  it('leaves an archived cell off its live area\'s plan', async () => {
    api.get.mockImplementation(routeGet({ cells: [cells[0], { ...cells[1], is_archived: true }, cells[2], cells[3]] }))
    await renderSiteMap()
    expect(pinNames()).toEqual(['Bay 1'])
  })

  it('hides an archived area and its pins until asked, then draws it muted', async () => {
    api.get.mockImplementation(routeGet({ areas: [{ ...areaA, is_archived: true, archived_at: '2026-09-01T00:00:00Z' }, areaB] }))
    await renderSiteMap()
    expect(screen.queryByRole('button', { name: 'North Shop' })).toBeNull()
    expect(pinNames()).toEqual([])
    const toggle = screen.getByRole('button', { name: /Show archived areas \(1\)/ })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    // A filter, so on the toolbar's left, ahead of the legend's group.
    expect(toggle.parentElement).toBe(pageToolbar())
    expect(follows(toggle, pageToolbar().querySelector('.filter-bar-actions'))).toBe(true)
    // Says what is hidden with it: North Shop's two cells, CNC_01 in Bay 1 and its BMS.
    expect(toggle).toHaveAccessibleDescription(expect.stringMatching(/2 cells and 2 devices/))

    // Shown, the dot gives way to the archive glyph and the card is muted.
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    const card = screen.getByRole('button', { name: 'North Shop' }).closest('.area-card')
    expect(card).toHaveClass('area-card-archived')
    expect(within(card).getByText('ARCHIVED')).toBeInTheDocument()
    expect(card.querySelector('.area-card-header .tile-dot')).toBeNull()
    expect(screen.getByRole('button', { name: 'North Shop' })).toHaveAccessibleDescription(/archived/i)
    expect(pinNames()).toEqual(expect.arrayContaining(['Bay 1', 'Bay 2']))
    // The one beside it is untouched.
    expect(screen.getByRole('button', { name: 'Press Hall' }).closest('.area-card')).not.toHaveClass('area-card-archived')

    // Hidden again, its open panel closes with it.
    fireEvent.click(screen.getByRole('button', { name: 'North Shop' }))
    expect(document.querySelector('.context-panel-open')).toBeTruthy()
    fireEvent.click(toggle)
    await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeNull())
  })

  it('says so when every area is archived', async () => {
    api.get.mockImplementation(routeGet({ areas: [{ ...areaA, is_archived: true }] }))
    render(<SiteMapTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
    await waitFor(() => expect(screen.getByText(/Every area is archived/)).toBeInTheDocument())
    expect(areaCards()).toHaveLength(0)
  })

  it('opens on the area a plan preview named, drawing it even when archived', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    window.history.replaceState({}, '', '/site-map?area=area-a')
    try {
      api.get.mockImplementation(routeGet({ areas: [{ ...areaA, is_archived: true }, areaB] }))
      render(<SiteMapTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
      await waitFor(() => expect(document.querySelector('.context-panel-open')).toBeTruthy())
      expect(northShopTree()).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Show archived areas/ })).toHaveAttribute('aria-pressed', 'true')
      const name = screen.getByRole('button', { name: 'North Shop' })
      expect(name).toHaveAttribute('aria-pressed', 'true')
      expect(scrolled.mock.contexts[0]).toBe(name.closest('.area-card'))
    } finally {
      window.history.replaceState({}, '', '/')
      delete Element.prototype.scrollIntoView
    }
  })

  it('draws the uploaded plan where there is one, and the default outline where there is not', async () => {
    await renderSiteMap()
    expect(areaCards()[0].querySelector('.area-plan').getAttribute('data-plan')).toBe('uploaded')
    expect(areaCards()[1].querySelector('.area-plan').getAttribute('data-plan')).toBe('outline')
  })

  it('opens a pin into its area\'s panel at that cell, and a second click closes the branch', async () => {
    await renderSiteMap()
    fireEvent.click(await screen.findByRole('button', { name: 'Bay 1' }))
    const panel = document.querySelector('.context-panel')
    // The area's panel, not a cell's: its title and the Areas page as the one primary.
    expect(within(panel).getByText('North Shop', { selector: '.context-panel-title *' })).toBeInTheDocument()
    expect(panel.querySelector('.context-panel-actions .btn-primary')).toHaveTextContent('View in Areas')
    expect(within(panel).queryByText('View in Cells')).toBeNull()
    // The cell's branch is open on its gateway; its description is the Cells page's.
    expect(within(panel).getByRole('link', { name: /^Line_Gateway/ })).toBeInTheDocument()
    expect(within(panel).queryByText('Five-axis machining, two shifts')).toBeNull()
    // The address names both, and the pin and the tree point at each other.
    expect(window.location.search).toMatch(/area=area-a/)
    expect(window.location.search).toMatch(/cell=cell-1/)
    expect(screen.getByRole('button', { name: 'Bay 1' })).toHaveAttribute('aria-pressed', 'true')
    // A second click on the same pin closes the branch and leaves the area open.
    fireEvent.click(screen.getByRole('button', { name: 'Bay 1' }))
    expect(within(panel).getByRole('button', { name: 'Show the gateways in Bay 1' })).toHaveAttribute('aria-expanded', 'false')
    expect(window.location.search).not.toMatch(/cell=/)
    expect(document.querySelector('.context-panel-open')).toBeTruthy()
  })

  it('opens an older link to a cell alone on its area, at that cell', async () => {
    window.history.replaceState(null, '', '/site-map?cell=cell-1')
    try {
      await renderSiteMap()
      await waitFor(() => expect(window.location.search).toMatch(/area=area-a/))
      expect(within(panel()).getByRole('button', { name: 'Show the gateways in Bay 1' })).toHaveAttribute('aria-expanded', 'true')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('opens no panel for a cell in no area, whose chip opens it on the Cells page', async () => {
    window.history.replaceState(null, '', '/site-map?cell=cell-4')
    try {
      await renderSiteMap()
      await waitFor(() => expect(window.location.search).not.toMatch(/cell=/))
      expect(document.querySelector('.context-panel-open')).toBeNull()
      const unfiled = document.querySelector('[data-tray="unfiled"]')
      expect(within(unfiled).getByRole('link', { name: /^Loose End/ })).toHaveAttribute('href', '/cells?search=cell-4')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  /* Online is counted as on the Gateways row and in the Cells drawer for the same cell. A
     quarantined device arrives stored ONLINE and a missing status is not running, so neither is
     online; the quarantined and the unborn are named apart. */
  it('counts online in the area panel by the shared rule, naming the quarantined and the unborn', async () => {
    const BORN = '2026-10-01T08:00:00Z'
    api.get.mockImplementation(routeGet({
      devices: [
        { ...device, first_dbirth_at: BORN },
        { ...device, asset_id: 'dev-q', asset_name: 'Unknown_01', is_quarantined: true },
        { ...device, asset_id: 'dev-n', asset_name: 'CNC_02', status: null, first_dbirth_at: BORN },
        { ...device, asset_id: 'dev-b', asset_name: 'CNC_03', status: 'OFFLINE' },
        { ...bms, first_dbirth_at: BORN }
      ]
    }))
    await renderSiteMap()
    // The area's count takes its Area-Wide device too.
    fireEvent.click(within(areaCards()[0]).getByRole('button', { name: 'Bay 1' }))
    expect(within(panel()).getByText('Cells, Gateways and Devices (2/5 online · 1 quarantined · 1 awaiting first birth)')).toBeInTheDocument()
  })

  /* A lane's gateway lists its devices in service under it: not the archived one, nor the replay lane. */
  it('counts a lane gateway\'s devices in service on its closed branch', async () => {
    const looseGw = {
      gateway_id: 'gw-loose', gateway_name: 'Loose_Gateway', cell_id: null, area_id: null,
      location_scope: 'cell', sparkplug_group: 'Aber', status: 'ONLINE', deployment: 'remote',
      is_archived: false, last_heartbeat: new Date(NOW - 20_000).toISOString(), device_count: 4, devices: []
    }
    const behind = { ...device, active_gateway_id: 'gw-loose', gateway_name: 'Loose_Gateway', effective_cell_id: null, gateway_cell_id: null, location_source: 'unassigned', effective_area_id: null }
    api.get.mockImplementation(routeGet({
      gateways: [gateway, looseGw],
      devices: [
        { ...behind, asset_id: 'dev-l1', status: 'ONLINE' },
        { ...behind, asset_id: 'dev-l2', is_quarantined: true },
        { ...behind, asset_id: 'dev-l3', status: null, first_dbirth_at: '2026-10-01T08:00:00Z' },
        { ...behind, asset_id: 'dev-l4', status: 'OFFLINE' },
        { ...behind, asset_id: 'dev-l5', is_archived: true },
        { ...behind, asset_id: 'dev-l6', shadow_of: 'dev-l1' }
      ]
    }))
    await renderSiteMap()
    fireEvent.click(screen.getByRole('button', { name: /Unassigned/ }))
    const chevron = within(panel()).getByRole('button', { name: 'Show the devices on Loose_Gateway' })
    expect(chevron.closest('.place-tree-row')).toHaveTextContent('4 devices')
    expect(within(panel()).getByText('Gateways and Devices (1/4 online · 1 quarantined · 1 awaiting first birth)')).toBeInTheDocument()
  })

  it('offers no area selector and says what to do on a plant with no areas', async () => {
    api.get.mockImplementation(routeGet({ areas: [], devices: [device] }))
    render(<SiteMapTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onNavigateTab={vi.fn()} />)
    await waitFor(() => expect(screen.getByText(/No areas yet/)).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'All areas' })).toBeNull()
    expect(areaCards()).toHaveLength(0)
    expect(document.querySelector('.shopfloor-grid')).toBeNull()
  })
})

describe('AreasTab files cells into areas', () => {
  const renderAreas = async (props = {}) => {
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} {...props} />)
    await waitFor(() => expect(screen.getByText('North Shop')).toBeInTheDocument())
  }

  const rowFor = (name) => screen.getByText(name).closest('tr')

  it('lists the unfiled cells in a banner above the card, and each area\'s cells beside it', async () => {
    await renderAreas()
    const banner = screen.getByText(/1 unfiled cell/).parentElement
    // Above the card, as the Cells and Gateways pages report their unfinished business.
    expect(banner.closest('.card')).toBeNull()
    expect(follows(banner, document.querySelector('.card'))).toBe(true)
    expect(screen.getByText('Loose End')).toBeInTheDocument()
    const rowA = rowFor('North Shop')
    expect(within(rowA).getByText('Bay 1')).toBeInTheDocument()
    expect(within(rowA).getByText('Bay 2')).toBeInTheDocument()
    expect(within(rowFor('Press Hall')).getByText('Paint Shop')).toBeInTheDocument()
  })

  it('opens a row from the keyboard, and leaves a key on a cell chip to the chip', async () => {
    const onSelectCell = vi.fn()
    await renderAreas({ onSelectCell })
    const row = rowFor('North Shop')
    expect(row).toHaveAttribute('tabindex', '0')
    // The chip is a link to the cell's page. A key on it is the link's, and its click stops at the
    // chip, so neither selects the row.
    const chip = within(row).getByRole('link', { name: 'Bay 1' })
    expect(chip).toHaveAttribute('href', '/cells?search=cell-1')
    fireEvent.keyDown(chip, { key: 'Enter' })
    expect(document.querySelector('.context-panel-open')).toBeNull()
    fireEvent.click(chip)
    expect(onSelectCell).toHaveBeenCalledWith('cell-1')
    expect(document.querySelector('.context-panel-open')).toBeNull()
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(document.querySelector('.context-panel-open')).toBeTruthy()
    expect(row).toHaveClass('row-selected')
    fireEvent.keyDown(row, { key: ' ' })
    expect(row).not.toHaveClass('row-selected')
  })

  it('attaches links to an area, the way every other asset carries them', async () => {
    // The same modal Cells, Gateways and Devices open.
    await renderAreas()
    fireEvent.click(screen.getByText('North Shop'))

    fireEvent.click(screen.getByRole('button', { name: /Attached Links/ }))

    const modal = document.querySelector('.modal')
    expect(within(modal).getByText(/^Attached Links —/)).toBeInTheDocument()
    expect(within(modal).getByText('North Shop')).toBeInTheDocument()

    // The singular noun, and the area's own id: what the modal reads back with.
    expect(api.get).toHaveBeenCalledWith(
      expect.stringContaining('entity_type=area')
    )
  })

  /* An area archives the way a cell does: the same dialog, the same timer, and the row leaves the
     table for the Entities page, which is the only place it can be deleted from. */
  it('archives an area through the shared dialog rather than deleting it from here', async () => {
    api.post.mockResolvedValue({})
    await renderAreas()
    fireEvent.click(screen.getByText('Press Hall'))
    expect(screen.queryByRole('button', { name: /Delete Area/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Archive Area/ }))
    const dialog = document.querySelector('.modal')
    expect(within(dialog).getByRole('heading')).toHaveTextContent('Archive Area — Press Hall')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Archive Area' })) })
    expect(api.post).toHaveBeenCalledWith('/api/v1/areas/area-b/archive', { auto_delete_days: 30 })
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('hides an archived area behind the lifecycle filter, and offers Restore on it', async () => {
    api.post.mockResolvedValue({})
    api.get.mockImplementation(routeGet({ areas: [areaA, { ...areaB, is_archived: true, archived_at: '2026-09-01T00:00:00Z' }] }))
    await renderAreas()
    // Every list opens on Active.
    expect(screen.queryByText('Press Hall')).toBeNull()
    pick('Lifecycle', 'archived')
    const row = rowFor('Press Hall')
    expect(within(row).getByText('ARCHIVED')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Press Hall'))
    // Archived, Restore is the one primary and comes first.
    expect(document.querySelectorAll('.context-panel-actions .btn-primary')).toHaveLength(1)
    expect(document.querySelector('.context-panel-actions .context-action')).toHaveTextContent('Restore Area')
    // It asks first, in the dialog Entities' Restore uses.
    fireEvent.click(screen.getByRole('button', { name: /Restore Area/ }))
    expect(api.post).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: /^Restore Area — / })
    expect(within(dialog).getByText(/Restore the area 'Press Hall' to active service\?/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Restore Area' })) })
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/api/v1/areas/area-b/restore', {})
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('restores nothing when its Restore dialog is cancelled', async () => {
    api.get.mockImplementation(routeGet({ areas: [areaA, { ...areaB, is_archived: true, archived_at: '2026-09-01T00:00:00Z' }] }))
    await renderAreas()
    pick('Lifecycle', 'archived')
    fireEvent.click(screen.getByText('Press Hall'))
    fireEvent.click(screen.getByRole('button', { name: /Restore Area/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: /^Restore Area — / })).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('lists an area\'s cells, gateways and devices in the hierarchy\'s order, and leaves its plan to the drawer', async () => {
    await renderAreas()
    const headers = [...document.querySelectorAll('.table-wrap thead th')].map(th => th.textContent)
    expect(headers).toEqual(['Icon', 'Area', 'Cells', 'Gateways', 'Devices'])
    const rowA = rowFor('North Shop')
    expect(within(rowA).queryByText('Plan')).toBeNull()
    expect(within(rowA).getByRole('link', { name: /^Line_Gateway/ })).toHaveAttribute('href', '/gateways?search=gw-1')
    // Press Hall has neither: the one quiet dash in each.
    const rowB = rowFor('Press Hall')
    expect(within(rowB).queryByText('Default outline')).toBeNull()
    expect([...rowB.querySelectorAll('td')].slice(3).map(td => td.textContent)).toEqual(['—', '—'])
  })

  it('shows no banner at all once every cell is filed', async () => {
    api.get.mockImplementation(routeGet({ cells: cells.filter(c => c.area_id) }))
    await renderAreas()
    expect(screen.queryByText(/unfiled cell/)).toBeNull()
    expect(screen.queryByText(/Every cell is filed/)).toBeNull()
  })

  it('saves the chosen icon with a new area, and shows it on the row', async () => {
    api.post.mockResolvedValue({})
    await renderAreas()
    fireEvent.click(screen.getByRole('button', { name: /New Area/ }))
    fireEvent.change(screen.getByLabelText('Area Name'), { target: { value: 'Stores' } })
    // Each option is named by its picture, and the hint says what the icon is for.
    expect(screen.getByRole('radiogroup', { name: 'Area icon' })).toHaveAccessibleDescription(/^A picture to tell this area apart/)
    expect(screen.getByRole('radio', { name: 'Office block' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: 'Warehouse' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Area' })) })
    expect(api.post.mock.calls[0][1]).toMatchObject({ area_name: 'Stores', icon: 'Warehouse' })
  })

  /* The Site Map's count: the devices in service in the area's cells and Area-Wide in it, with
     Area-Wide a breakdown of that total. An archived device and a replay lane are left out, the lane
     even where it resolves into a cell, and an Area-Wide gateway is counted as a gateway. */
  it('lists the devices in service in an area, its Area-Wide ones included and marked, as the Site Map counts them', async () => {
    api.get.mockImplementation(routeGet({
      devices: [
        device, bms,
        { ...device, asset_id: 'dev-old', asset_name: 'CNC_Old', is_archived: true },
        { ...bms, asset_id: 'dev-old-bms', asset_name: 'BMS_Old', is_archived: true },
        { ...device, asset_id: 'dev-lane', asset_name: 'CNC_01_Replay', shadow_of: 'dev-1' }
      ],
      gateways: [
        gateway,
        { ...gateway, gateway_id: 'gw-wide', gateway_name: 'Wide_Gateway', cell_id: null, location_scope: 'area_wide', area_id: 'area-a' },
        { ...gateway, gateway_id: 'gw-old', gateway_name: 'Old_Gateway', is_archived: true }
      ]
    }))
    await renderAreas()
    const rowA = rowFor('North Shop')
    // The devices themselves, a chip each; the archived and the lane are left out, and the one that
    // belongs to the area rather than to a cell says so.
    const devices = [...rowA.querySelectorAll('td:last-child a.chip-link')]
    expect(devices.map(a => a.querySelector('.chip-name').textContent)).toEqual(['CNC_01', 'BMS_A'])
    expect(devices[0]).toHaveAttribute('href', deviceUrl('dev-1'))
    expect(devices[1].querySelector('.chip-flag-muted')).toHaveTextContent('AREA-WIDE')
    expect(devices[0].querySelector('.chip-flag-muted')).toBeNull()

    // The panel's tree counts the same: the two devices on its label, and the Area-Wide gateway as a
    // gateway, the archived one left out. The subtitle does not say it again.
    fireEvent.click(screen.getByText('North Shop'))
    expect(within(panel()).getByText(/^Cells, Gateways and Devices \(\d\/2 online\)$/)).toBeInTheDocument()
    expect(panel().querySelector('.context-panel-subtitle')).toBeNull()
    const wide = within(northShopTree()).getByRole('button', { name: /^Show the Area-Wide/ })
    expect(wide.closest('.place-tree-row')).toHaveTextContent('1 gateway · 1 device')
    expect(panel()).not.toHaveTextContent('Old_Gateway')
  })

  it('lists only active cells in the panel, as the table does', async () => {
    api.get.mockImplementation(routeGet({
      cells: [...cells, { cell_id: 'cell-old', cell_name: 'Old Bay', area_id: 'area-a', is_archived: true, gateways: [], gateway_count: 0 }]
    }))
    await renderAreas()
    fireEvent.click(screen.getByText('North Shop'))
    // The tree is what is in service, as on the Site Map; the Cells page's lifecycle filter finds the rest.
    const tree = northShopTree()
    expect(within(tree).getByRole('link', { name: /^Bay 1/ })).toBeInTheDocument()
    expect(within(tree).queryByRole('link', { name: /Old Bay/ })).toBeNull()
  })

  /** Drops the chip of `cellId` on `target`, as a drag from the page does. */
  const dropCell = async (cellId, target) => {
    const dataTransfer = { getData: () => JSON.stringify({ cell_id: cellId }), setData: vi.fn() }
    fireEvent.dragOver(target, { dataTransfer })
    await act(async () => { fireEvent.drop(target, { dataTransfer }) })
  }
  const queue = () => screen.getByText(/1 unfiled cell/).parentElement
  const filingDialog = () => document.querySelector('.modal')
  const PLACE_CLEARED = /Its place on North Shop's plan is cleared\. Set a new one on the Cells page\./

  it('asks before filing a dropped cell, naming the cell and the area, and writes nothing yet', async () => {
    await renderAreas()
    await dropCell('cell-4', rowFor('Press Hall'))

    expect(api.put).not.toHaveBeenCalled()
    const dialog = filingDialog()
    expect(within(dialog).getByRole('heading', { name: /^Move Cell — / })).toBeInTheDocument()
    expect(within(dialog).getByText('Move Loose End to Press Hall?')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Move Cell' })).toHaveClass('btn-primary')
  })

  it('files the cell with one write naming the area once the dialog is confirmed, and says so', async () => {
    const showToast = vi.fn()
    let finish
    api.put.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await renderAreas({ showToast })
    await dropCell('cell-4', rowFor('Press Hall'))
    await act(async () => { fireEvent.click(within(filingDialog()).getByRole('button', { name: 'Move Cell' })) })

    expect(within(filingDialog()).getByRole('button', { name: /Moving…/ })).toBeDisabled()
    await act(async () => { finish({}) })
    expect(api.put).toHaveBeenCalledTimes(1)
    expect(api.put.mock.calls[0][0]).toBe('/api/v1/cells/cell-4')
    // Only the name and the area: nothing else is sent back with the move.
    expect(api.put.mock.calls[0][1]).toEqual({ cell_name: 'Loose End', area_id: 'area-b' })
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/Loose End.*Press Hall/), 'success', { to: cellUrl('cell-4') })
    expect(filingDialog()).toBeNull()
  })

  it('writes nothing on Cancel, and leaves the cell where it was', async () => {
    await renderAreas()
    await dropCell('cell-1', rowFor('Press Hall'))
    fireEvent.click(within(filingDialog()).getByRole('button', { name: 'Cancel' }))

    expect(filingDialog()).toBeNull()
    expect(api.put).not.toHaveBeenCalled()
    expect(within(rowFor('North Shop')).getByText('Bay 1')).toBeInTheDocument()
    expect(within(rowFor('Press Hall')).queryByText('Bay 1')).toBeNull()
  })

  it('says a placed cell loses its place, and says nothing of a place to a cell with none', async () => {
    await renderAreas()
    await dropCell('cell-1', rowFor('Press Hall'))
    expect(within(filingDialog()).getByText('Move Bay 1 to Press Hall?', { exact: false })).toHaveTextContent(PLACE_CLEARED)
    fireEvent.click(within(filingDialog()).getByRole('button', { name: 'Cancel' }))

    await dropCell('cell-3', rowFor('North Shop'))
    expect(within(filingDialog()).getByText('Move Paint Shop to North Shop?')).toBeInTheDocument()
    expect(filingDialog()).not.toHaveTextContent(/place/i)
  })

  it('asks to unfile a cell dropped back onto the queue, then writes it out of its area', async () => {
    await renderAreas()
    await dropCell('cell-1', queue())

    expect(api.put).not.toHaveBeenCalled()
    const dialog = filingDialog()
    expect(within(dialog).getByRole('heading', { name: /^Unfile Cell — / })).toBeInTheDocument()
    expect(within(dialog).getByText('Take Bay 1 out of North Shop?', { exact: false })).toHaveTextContent(PLACE_CLEARED)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Unfile Cell' })) })
    expect(api.put).toHaveBeenCalledTimes(1)
    expect(api.put.mock.calls[0][1]).toEqual({ cell_name: 'Bay 1', area_id: '' })
  })

  it('neither asks nor writes for a drop on the cell\'s own area', async () => {
    await renderAreas()
    await dropCell('cell-1', rowFor('North Shop'))
    expect(filingDialog()).toBeNull()
    expect(api.put).not.toHaveBeenCalled()
  })

  it('refuses a new area whose name would break a topic', async () => {
    await renderAreas()
    fireEvent.click(screen.getByRole('button', { name: /New Area/ }))
    fireEvent.change(screen.getByLabelText('Area Name'), { target: { value: 'Block/2' } })
    // Said under the name as it is typed, and a press sends nothing.
    expect(screen.getByLabelText('Area Name')).toHaveAccessibleDescription(/The name cannot contain \/ \+ or #$/)
    pressHeld(screen.getByRole('dialog'), 'Save Area', 'The name cannot contain / + or #')
    expect(api.post).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Area Name'), { target: { value: '' } })
    pressHeld(screen.getByRole('dialog'), 'Save Area', 'Give the area a name')
    fireEvent.change(screen.getByLabelText('Area Name'), { target: { value: 'Block 2' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Area' })) })
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('withholds the drag and the actions from somebody who may not manage cells', async () => {
    await renderAreas({ hasPermission: () => false })
    expect(screen.getByRole('button', { name: /New Area/ })).toHaveAttribute('aria-disabled', 'true')
    await dropCell('cell-4', rowFor('Press Hall'))
    expect(filingDialog()).toBeNull()
    expect(api.put).not.toHaveBeenCalled()
  })
})

describe('AreasTab is the house list card', () => {
  const renderAreas = async (route = {}) => {
    api.get.mockImplementation(routeGet(route))
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(document.querySelector('.card-header')).toBeInTheDocument())
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  }

  it('scrolls inside its card, with no count on the heading', async () => {
    await renderAreas()
    expect(document.querySelector('.page-layout')).toHaveClass('page-fill')
    expect(document.querySelector('.card')).toHaveClass('card-fill')
    expect(document.querySelector('.card-header .section-count')).toBeNull()
    expect(document.querySelector('.card-fill > .table-wrap')).toBeInTheDocument()
  })

  it('names the page in its card header, with no title tip, and New Area ends the toolbar', async () => {
    await renderAreas()
    expectCardHeading('Areas', /ISA-95/)
    const button = expectToolbarButton(/New Area/)
    expect(button.parentElement.lastElementChild).toBe(button)
  })

  it('starts the toolbar with the search box, then the lifecycle', async () => {
    await renderAreas()
    expect(expectSearchFirst('Search areas').nextElementSibling).toBe(dropdownButton('Lifecycle'))
  })

  it('narrows the list under a search, and keeps the counts beside the lifecycle values', async () => {
    await renderAreas()
    expect(within(openDropdown('Lifecycle')).getByRole('checkbox', { name: 'Active 2' })).toBeInTheDocument()
    fireEvent.click(dropdownButton('Lifecycle'))
    fireEvent.change(screen.getByPlaceholderText(/Search by area ID or name/), { target: { value: 'North Shop' } })
    expect(screen.queryByText('Press Hall')).toBeNull()
    expect(document.querySelector('.card-header .section-count')).toBeNull()
  })

  it('draws the unfiled banner as a page callout with one body element', async () => {
    await renderAreas()
    const banner = document.querySelector('.callout.callout-warning.callout-page')
    expect(banner).toBeInTheDocument()
    expect(banner.children).toHaveLength(2)
    expect(banner.children[0]).toHaveClass('callout-icon')
  })

  it('tells none-yet from none-match', async () => {
    await renderAreas({ areas: [] })
    expect(screen.getByText('No areas yet. Add one, then file the cells into it.')).toBeInTheDocument()

    cleanup()
    await renderAreas()
    fireEvent.change(screen.getByPlaceholderText(/Search by area ID or name/), { target: { value: 'nothing-like-this' } })
    expect(screen.getByText('No areas match these filters.')).toBeInTheDocument()
  })

  it('opens the New Area form in the shared modal, and names the roles when denied', async () => {
    await renderAreas()
    fireEvent.click(screen.getByRole('button', { name: /New Area/ }))
    expect(screen.getByRole('dialog', { name: 'New Area' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    cleanup()
    render(<AreasTab showToast={vi.fn()} hasPermission={() => false} onSelectCell={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /New Area/ })).toHaveAttribute('aria-disabled', 'true'))
    expect(screen.getByRole('button', { name: /New Area/ })).toHaveAccessibleDescription(expect.stringMatching(/^Requires /))
    expect(screen.getByRole('button', { name: /New Area/ })).not.toHaveAccessibleDescription(/Admin permissions/)
  })
})

describe('AreasTab manages an area\'s plan from its panel', () => {
  const openArea = async (name = 'North Shop', props = {}) => {
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} {...props} />)
    await waitFor(() => expect(screen.getByText(name)).toBeInTheDocument())
    fireEvent.click(screen.getByText(name))
    return document.querySelector('.context-panel')
  }

  const planRow = () => document.querySelector('.area-plan-panel .drop-zone')
  const planPanel = () => document.querySelector('.area-plan-panel')

  it('draws the plan with every cell on it, with the fields and above the actions', async () => {
    const panel = await openArea()
    expect(within(panel).getByText('Area plan')).toBeInTheDocument()
    const preview = planPanel().querySelector('.area-plan-preview')
    expect(preview.querySelector('.area-plan').getAttribute('data-plan')).toBe('uploaded')
    expect([...preview.querySelectorAll('.area-plan-pin-label')].map(l => l.textContent)).toEqual(['Bay 1', 'Bay 2'])
    // Every cell drawn alike, as marks rather than controls.
    expect(preview.querySelector('.area-plan-pin-selected, .area-plan-pin-muted, button')).toBeNull()
    expect(planPanel().closest('.context-panel-facts')).toBeTruthy()
    expect(follows(planPanel(), panel.querySelector('.context-panel-actions'))).toBe(true)
    expect(within(panel).queryByText(/Plan attached|placed on it/)).toBeNull()
  })

  it('opens the Site Map on the area from View in Site Map, not from its plan', async () => {
    const onShowOnSiteMap = vi.fn()
    const panel = await openArea('North Shop', { onShowOnSiteMap })
    // The plan is a picture: a click that misses Expand lands on nothing.
    expect(planPanel().querySelector('a')).toBeNull()
    const action = within(panel.querySelector('.context-panel-actions')).getByRole('link', { name: /View in Site Map/ })
    // A real link: Tab reaches it, Enter follows it, and Ctrl-click opens the map in a new tab.
    expect(action).toHaveAttribute('href', '/site-map?area=area-a')
    fireEvent.click(action)
    expect(onShowOnSiteMap).toHaveBeenLastCalledWith('area-a')
    fireEvent.click(action, { ctrlKey: true })
    expect(onShowOnSiteMap).toHaveBeenCalledTimes(1)
  })

  it('titles the panel with the area\'s icon, Edit Details its one primary', async () => {
    const panel = await openArea()
    expect(panel.querySelector('.context-panel-title-row .context-panel-icon svg')).toBeTruthy()
    expect(panel.querySelectorAll('.context-panel-actions .btn-primary')).toHaveLength(1)
    expect(panel.querySelector('.context-panel-actions .btn-primary')).toHaveTextContent('Edit Details')
  })

  it('offers a drop zone on an area with no plan, and Replace and Remove on one with', async () => {
    await openArea('Press Hall')
    expect(screen.getByRole('button', { name: 'Upload plan for Press Hall' })).toBe(planRow())
    expect(within(planRow()).getByText(/Drop an SVG plan here/)).toBeInTheDocument()
    expect(within(planRow()).getByText(/Default outline · 0 cells placed on it/)).toBeInTheDocument()
    expect(planPanel().querySelector('.area-plan-preview')).toBeNull()
    expect(screen.queryByRole('button', { name: /Remove Plan/ })).toBeNull()

    cleanup()
    await openArea('North Shop')
    expect(within(planPanel()).getByRole('button', { name: /Replace Plan/ })).toBeInTheDocument()
    expect(within(planPanel()).getByRole('button', { name: /Remove Plan/ })).toBeInTheDocument()
  })

  it('takes a plan dropped onto the zone, not only one browsed for', async () => {
    api.uploadAreaPlan.mockResolvedValue({})
    await openArea('Press Hall')
    const file = new File(['<svg viewBox="0 0 4 3"/>'], 'annexe.svg', { type: 'image/svg+xml' })
    await act(async () => { fireEvent.drop(planRow(), { dataTransfer: { files: [file] } }) })
    expect(api.uploadAreaPlan).toHaveBeenCalledTimes(1)
    expect(api.uploadAreaPlan.mock.calls[0][1]).toBe(file)
  })

  it('uploads a plan against the area itself', async () => {
    api.uploadAreaPlan.mockResolvedValue({})
    await openArea('Press Hall')
    const file = new File(['<svg viewBox="0 0 4 3"/>'], 'annexe.svg', { type: 'image/svg+xml' })
    const input = within(planPanel()).getByTestId('area-plan-input')
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }) })
    expect(api.uploadAreaPlan).toHaveBeenCalledTimes(1)
    expect(api.uploadAreaPlan.mock.calls[0][0]).toMatchObject({ area_id: 'area-b' })
    expect(api.uploadAreaPlan.mock.calls[0][1]).toBe(file)
  })

  it('says the plan is attached, as a link to the area on the Site Map', async () => {
    api.uploadAreaPlan.mockResolvedValue({})
    const showToast = vi.fn()
    await openArea('Press Hall', { showToast })
    const file = new File(['<svg viewBox="0 0 4 3"/>'], 'annexe.svg', { type: 'image/svg+xml' })
    const input = within(planPanel()).getByTestId('area-plan-input')
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }) })
    expect(showToast).toHaveBeenCalledWith('Plan attached to Press Hall', 'success', { to: siteMapAreaUrl('area-b') })
    expect(siteMapAreaUrl('area-b')).toBe('/site-map?area=area-b')
  })

  it('removes a plan once the dialog is confirmed', async () => {
    api.removeAreaPlan.mockResolvedValue({})
    await openArea()
    fireEvent.click(within(planPanel()).getByRole('button', { name: /Remove Plan/ }))
    const dialog = document.querySelector('.modal')
    expect(within(dialog).getByText(/Remove the plan from North Shop\?/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Plan' })) })
    expect(api.removeAreaPlan).toHaveBeenCalledWith(expect.objectContaining({ area_id: 'area-a' }))
  })

  it('refuses a file that is not an SVG before anything is uploaded', async () => {
    const showToast = vi.fn()
    render(<AreasTab showToast={showToast} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('North Shop')).toBeInTheDocument())
    fireEvent.click(screen.getByText('North Shop'))
    const file = new File(['png'], 'plan.png', { type: 'image/png' })
    const input = within(planPanel()).getByTestId('area-plan-input')
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }) })
    expect(api.uploadAreaPlan).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/not an SVG/), 'error')
  })

  it('shows the plan read-only to somebody who may not manage cells', async () => {
    render(<AreasTab showToast={vi.fn()} hasPermission={() => false} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('North Shop')).toBeInTheDocument())
    fireEvent.click(screen.getByText('North Shop'))
    expect(planPanel().querySelector('.area-plan-preview [data-plan="uploaded"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Upload plan|Replace Plan|Remove Plan/ })).toBeNull()

    // With no plan, the reader sees the default outline rather than a drop zone they cannot use.
    fireEvent.click(screen.getByText('Press Hall'))
    expect(planPanel().querySelector('.area-plan-preview [data-plan="outline"]')).toBeTruthy()
    expect(planRow()).toBeNull()
  })

  it('clears its filter with the control the other asset pages carry', async () => {
    // Wording and count together: the same control the other asset pages carry.
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('North Shop')).toBeInTheDocument())
    const searchBox = screen.getByPlaceholderText(/Search by area ID or name/)

    // Nothing to clear on arrival, so nothing is offered.
    expect(screen.queryByRole('button', { name: /Clear filters/ })).toBeNull()

    fireEvent.change(searchBox, { target: { value: 'North Shop' } })
    expect(screen.getByRole('button', { name: /Clear filters/ })).toHaveTextContent('Clear filters (1)')

    fireEvent.click(screen.getByRole('button', { name: /Clear filters/ }))
    expect(searchBox).toHaveValue('')
    expect(screen.queryByRole('button', { name: /Clear filters/ })).toBeNull()
  })

  it('counts the lifecycle select and resets it to Active', async () => {
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('North Shop')).toBeInTheDocument())
    const lifecycle = dropdownButton('Lifecycle')
    expect(lifecycle).toHaveTextContent('Active')

    pick('Lifecycle', 'archived')
    expect(lifecycle).toHaveTextContent('Archived')
    expect(screen.getByRole('button', { name: /Clear filters/ })).toHaveTextContent('Clear filters (1)')

    fireEvent.change(screen.getByPlaceholderText(/Search by area ID or name/), { target: { value: 'x' } })
    expect(screen.getByRole('button', { name: /Clear filters/ })).toHaveTextContent('Clear filters (2)')

    fireEvent.click(screen.getByRole('button', { name: /Clear filters/ }))
    expect(lifecycle).toHaveTextContent('Active')
    expect(screen.queryByRole('button', { name: /Clear filters/ })).toBeNull()
  })

  it('takes Active and Archived at once in the address, and opens an older lifecycle=all', async () => {
    window.history.replaceState(null, '', '/areas?lifecycle=all')
    const first = render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('North Shop')).toBeInTheDocument())
    expect(new URLSearchParams(window.location.search).get('lifecycle')).toBe('active,archived')
    expect(dropdownButton('Lifecycle')).toHaveTextContent('Any lifecycle')
    first.unmount()

    window.history.replaceState(null, '', '/areas')
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('North Shop')).toBeInTheDocument())
    pick('Lifecycle', 'archived', 'active')
    expect(new URLSearchParams(window.location.search).get('lifecycle')).toBe('active,archived')
  })
})

/* Each column sorts on what its cell shows: Cells and Devices count the cells still in service, as
   the row lists them, and the Area-Wide badge beside the device count is not part of it. */
describe('AreasTab: sorting by a column (#801)', () => {
  const area = (id, name, plan = null) => ({
    area_id: id, area_name: name, description: null, icon: 'Factory', cells: [], cell_count: 0,
    plan_path: plan, plan_aspect: plan ? 1.5 : null
  })
  const cell = (id, areaId, archived = false) => ({
    cell_id: id, cell_name: id, area_id: areaId, plan_x: null, plan_y: null, is_archived: archived, gateways: [], gateway_count: 0
  })
  const inCell = (id, cellId, areaId) => ({
    ...device, asset_id: id, asset_name: id, effective_cell_id: cellId, gateway_cell_id: cellId, effective_area_id: areaId
  })
  const areaWide = (id, areaId) => ({ ...bms, asset_id: id, asset_name: id, area_id: areaId, effective_area_id: areaId })

  // In this order from the API. Line 10 has two cells in service and three archived, holding four
  // devices and three; Line 9 one cell with six; Boiler House three empty cells and five Area-Wide.
  const AREAS = [area('area-10', 'Line 10'), area('area-9', 'Line 9', 'area-9/plan-1.svg'), area('area-bh', 'Boiler House')]
  const CELLS = [
    cell('Bay 10A', 'area-10'), cell('Bay 10B', 'area-10'),
    cell('Old 10C', 'area-10', true), cell('Old 10D', 'area-10', true), cell('Old 10E', 'area-10', true),
    cell('Bay 9A', 'area-9'),
    cell('Boiler 1', 'area-bh'), cell('Boiler 2', 'area-bh'), cell('Boiler 3', 'area-bh')
  ]
  const DEVICES = [
    ...[1, 2, 3, 4].map(n => inCell(`L10_${n}`, 'Bay 10A', 'area-10')),
    ...[1, 2, 3].map(n => inCell(`L10_old_${n}`, 'Old 10C', 'area-10')),
    ...[1, 2, 3, 4, 5, 6].map(n => inCell(`L9_${n}`, 'Bay 9A', 'area-9')),
    ...[1, 2, 3, 4, 5].map(n => areaWide(`BH_${n}`, 'area-bh'))
  ]

  // Line 9 has a gateway in its cell, Boiler House two Area-Wide, Line 10 none.
  const GATEWAYS = [
    { ...gateway, gateway_id: 'gw-9', gateway_name: 'GW_9', cell_id: 'Bay 9A' },
    ...[1, 2].map(n => ({ ...gateway, gateway_id: `gw-bh${n}`, gateway_name: `GW_BH${n}`, cell_id: null, location_scope: 'area_wide', area_id: 'area-bh' }))
  ]

  const renderSorted = async (url = '/areas') => {
    window.history.replaceState(null, '', url)
    api.get.mockImplementation(routeGet({ areas: AREAS, cells: CELLS, devices: DEVICES, gateways: GATEWAYS }))
    render(<AreasTab showToast={vi.fn()} hasPermission={() => true} onSelectCell={vi.fn()} onSelectDevice={vi.fn()} onSelectGateway={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Boiler House')).toBeInTheDocument())
  }
  const names = () => [...document.querySelectorAll('.table-wrap tbody tr')].map(r => r.querySelector('strong').textContent)
  const address = () => window.location.pathname + window.location.search

  it('sorts the areas by name in natural order, and reverses on a second click', async () => {
    await renderSorted()
    expect(names()).toEqual(['Line 10', 'Line 9', 'Boiler House'])
    const header = screen.getByRole('columnheader', { name: 'Area' })

    fireEvent.click(screen.getByRole('button', { name: 'Area' }))
    expect(names()).toEqual(['Boiler House', 'Line 9', 'Line 10'])
    expect(header).toHaveAttribute('aria-sort', 'ascending')
    expect(address()).toBe('/areas?sort=name')

    fireEvent.click(screen.getByRole('button', { name: 'Area' }))
    expect(names()).toEqual(['Line 10', 'Line 9', 'Boiler House'])
    expect(header).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/areas?sort=-name')
  })

  it('sorts Cells, Gateways and Devices by the counts the row shows', async () => {
    await renderSorted()
    // 1, 2 and 3 cells in service; counting the archived three would put Line 10 last.
    fireEvent.click(screen.getByRole('button', { name: 'Cells' }))
    expect(names()).toEqual(['Line 9', 'Line 10', 'Boiler House'])

    // 4, 5 and 6: the archived cell's devices do not count, and Boiler House's Area-Wide five do.
    fireEvent.click(screen.getByRole('button', { name: 'Devices' }))
    expect(names()).toEqual(['Line 10', 'Boiler House', 'Line 9'])
    // Its devices are chips, the Area-Wide ones marked; three shown, and one link to the rest.
    const boiler = screen.getByText('Boiler House').closest('tr')
    expect(boiler.querySelectorAll('td:last-child a.chip-link')).toHaveLength(3)
    expect(within(boiler).getByRole('link', { name: 'and 2 more devices' })).toBeInTheDocument()

    // 0, 1 and 2: a cell's gateway and the Area-Wide ones, which say so.
    fireEvent.click(screen.getByRole('button', { name: 'Gateways' }))
    expect(names()).toEqual(['Line 10', 'Line 9', 'Boiler House'])
    expect(within(boiler).getByRole('link', { name: /^GW_BH1/ })).toHaveTextContent('AREA-WIDE')
    expect(screen.queryByRole('button', { name: 'Plan' })).toBeNull()
  })

  it('opens sorted when the address already holds a sort', async () => {
    await renderSorted('/areas?sort=-cells')
    expect(names()).toEqual(['Boiler House', 'Line 10', 'Line 9'])
    expect(screen.getByRole('columnheader', { name: 'Cells' })).toHaveAttribute('aria-sort', 'descending')
    expect(address()).toBe('/areas?sort=-cells')
  })
})
