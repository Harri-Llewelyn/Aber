import React from 'react'
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { MetricsTab } from '../components/tabs/MetricsTab'
import { api } from '../api'
import { PERMISSION_UUIDS } from '../constants'
import { requiresRolesTitle } from '../hooks/usePermissions'
import { metricUrl, unmappedMetricsUrl } from '../routes'
import { navigate } from '../hooks/useUrlState'
import { queryTabLink, tabBar, tabLink, tabLinks } from '../test/tabBar'
import { dropdownButton, openDropdown, pick, valueName } from '../test/listFilters'
import { tooltipOf } from '../test/tooltips'

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

const CATALOG = [
  { metric_uuid: 'm1', name: 'Axes/DISPLACEMENT', metric_group: 'Axes', datatype: 10, category: 'SAMPLE', units: 'MILLIMETER', standard: 'MTConnect', deprecated: false },
  { metric_uuid: 'm2', name: 'Controller/EXECUTION', metric_group: 'Controller', datatype: 12, category: 'EVENT', standard: 'MTConnect', deprecated: false },
  { metric_uuid: 'm3', name: 'Controller/FIRMWARE', metric_group: 'Controller', datatype: 12, category: 'EVENT', standard: 'MTConnect', deprecated: false },
  { metric_uuid: 'm4', name: 'safety_interlock', metric_group: null, datatype: 11, category: 'EVENT', standard: null, deprecated: false },
  { metric_uuid: 'm9', name: 'temperature', metric_group: null, datatype: 10, deprecated: true }
]

const VOCABULARY = [
  { kind: 'DATA_ITEM_TYPE', name: 'ANGLE', category: 'SAMPLE' },
  { kind: 'DATA_ITEM_TYPE', name: 'ACCELERATION', category: 'SAMPLE' },
  { kind: 'DATA_ITEM_TYPE', name: 'EXECUTION', category: 'EVENT' },
  { kind: 'DATA_ITEM_TYPE', name: 'FIRMWARE', category: 'EVENT' },
  { kind: 'COMPONENT', name: 'Axes', category: null },
  { kind: 'COMPONENT', name: 'Actuator', category: null },
  { kind: 'UNIT', name: 'MILLIMETER', category: null },
  { kind: 'UNIT', name: 'PERCENT', category: null }
]

const ISO_VOCABULARY = [
  {
    name: 'AVAILABILITY', kpi_id: 'A', category: 'OEE', unit: 'PERCENT',
    formula: 'A = APT / PBT', description: 'Availability ratio',
    semantic_id: 'https://aber.local/semantics/iso22400/AVAILABILITY'
  },
  {
    name: 'MTBF', kpi_id: 'MTBF', category: 'Maintenance', unit: 'HOUR',
    formula: 'MTBF = APT / number of failures', description: 'Mean operating time between failures',
    semantic_id: 'https://aber.local/semantics/iso22400/MTBF'
  }
]

const OPCUA_VOCABULARY = [
  {
    name: 'ActualPosition', companion_spec: 'OPC 40010 Robotics',
    node_id: 'nsu=http://opcfoundation.org/UA/Robotics/;i=16662',
    datatype: 'Double', unit: 'MILLIMETER', description: 'Current position of an axis.',
    semantic_id: 'nsu=http://opcfoundation.org/UA/Robotics/;i=16662'
  },
  {
    name: 'Manufacturer', companion_spec: 'OPC 40001 Machinery',
    node_id: 'nsu=http://opcfoundation.org/UA/Machinery/;i=6002',
    datatype: 'LocalizedText', unit: null, description: 'Name of the machine manufacturer.',
    semantic_id: 'nsu=http://opcfoundation.org/UA/Machinery/;i=6002'
  }
]

// A slice of ashrae223_vocabulary: two classes under different superclasses and one relation, which
// the Concept picker must leave out.
const ASHRAE223_VOCABULARY = [
  {
    name: 'TemperatureSensor', concept_kind: 'Class', label: 'Temperature sensor', subclass_of: 'Sensor',
    description: 'A `Sensor` that measures temperature.',
    semantic_id: 'http://data.ashrae.org/standard223#TemperatureSensor'
  },
  {
    name: 'Fan', concept_kind: 'Class', label: 'Fan', subclass_of: 'Equipment',
    description: 'A piece of `Equipment` that causes a gas to flow.',
    semantic_id: 'http://data.ashrae.org/standard223#Fan'
  },
  {
    name: 'hasProperty', concept_kind: 'Relation', label: 'has property', subclass_of: null,
    description: 'A `Relation` that associates a `Concept` with a `Property`.',
    semantic_id: 'http://data.ashrae.org/standard223#hasProperty'
  }
]

// A slice of idta_submodel_templates: the Digital Nameplate identifies most elements by IEC CDD IRDI
// and a few by IRI, and records which.
const NAMEPLATE = {
  template_id: 'https://admin-shell.io/idta/nameplate/3/0/Nameplate', template_name: 'Digital Nameplate', template_version: '3.0'
}
const TEMPLATE_ELEMENTS = [
  { ...NAMEPLATE, id_short: 'ManufacturerName', semantic_id: '0112/2///61987#ABA565#009', semantic_id_type: 'IRDI', description: 'Legal name of the manufacturer.' },
  { ...NAMEPLATE, id_short: 'SerialNumber', semantic_id: '0112/2///61987#ABA951#009', semantic_id_type: 'IRDI', description: 'Serial number of this instance.' },
  { ...NAMEPLATE, id_short: 'UniqueFacilityIdentifier', semantic_id: 'https://admin-shell.io/idta/nameplate/3/0/UniqueFacilityIdentifier', semantic_id_type: 'IRI', description: 'Facility the product was made in.' }
]

const routes = {
  '/api/v1/schemas': [],
  '/api/v1/metric-catalog': CATALOG,
  '/api/v1/metric-groups': [
    { group_uuid: 'g1', name: 'Axes', standard: 'MTConnect' },
    { group_uuid: 'g6', name: 'Actuator', standard: 'MTConnect' },
    { group_uuid: 'g2', name: 'OEE', standard: 'ISO 22400' },
    { group_uuid: 'g3', name: 'Machine', standard: 'OPC UA' },
    { group_uuid: 'g4', name: 'Hydraulic', standard: null },
    { group_uuid: 'g5', name: 'BMS', standard: 'ASHRAE 223P' }
  ],
  '/api/v1/mtconnect-vocabulary': VOCABULARY,
  '/api/v1/iso22400-vocabulary': ISO_VOCABULARY,
  '/api/v1/opcua-vocabulary': OPCUA_VOCABULARY,
  '/api/v1/ashrae223-vocabulary': ASHRAE223_VOCABULARY,
  '/api/v1/idta-submodel-templates': TEMPLATE_ELEMENTS,
  '/api/v1/gateways': [],
  '/api/v1/devices': []
}

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')

const renderTab = (props = {}) => render(
  <MetricsTab showToast={vi.fn()} hasPermission={() => true} {...props} />
)

/**
 * The table on a tab of the page's one card, selecting that tab first. Located by the tab's name,
 * not by position. Null until the tab's table renders.
 */
const cardTable = (tabName) => {
  const tab = queryTabLink(tabName)
  if (!tab) return null
  if (tab.getAttribute('aria-current') !== 'page') fireEvent.click(tab)
  return document.querySelector('.card table')
}

const catalogTable = () => cardTable('Metric Catalog')

/** The metric drawer, open while a row is selected. */
const drawer = () => document.querySelector('.context-panel')
const drawerButton = (name) => within(drawer()).getByRole('button', { name })

/** Selecting a row opens the drawer. `table` scopes the name, which the drawer title repeats. */
const selectMetric = (table, name) => {
  fireEvent.click(within(table).getByText(name).closest('tr'))
  return within(drawer())
}

/**
 * Waits for the catalog to render, then opens every group. The groups default to collapsed, so the
 * gate waits on a group header and then expands the sections the assertions read.
 */
const waitForCatalog = async () => {
  await waitFor(() => expect(catalogTable()).toBeTruthy())
  await waitFor(() => expect(within(catalogTable()).getAllByRole('button', { expanded: false }).length).toBeGreaterThan(0))
  for (const header of within(catalogTable()).queryAllByRole('button', { expanded: false })) {
    fireEvent.click(header)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation((path) => {
    const key = Object.keys(routes).find(r => path.startsWith(r))
    return Promise.resolve(key ? routes[key] : [])
  })
})

describe('Metrics page: one card with four tabs', () => {
  it('names the page in the card heading, with the rail icon and a one-sentence description', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    expect(document.querySelector('.page-heading')).toBeNull()
    expect(document.querySelectorAll('.card')).toHaveLength(1)
    const heading = document.querySelector('.card-heading')
    expect(heading.querySelector('h3.section-title').textContent).toBe('Metrics')
    expect(heading.querySelector('h3 svg')).toBeTruthy()
    const description = heading.querySelector('.card-heading-description').textContent
    expect(description.match(/[.!?](\s|$)/g)).toHaveLength(1)
    expect(description.split(' ').length).toBeLessThanOrEqual(28)
  })

  it('puts the tabs directly in the card, catalog first and selected, Derived, Deprecated and Uncatalogued always present', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    expect(tabBar().parentElement).toHaveClass('card')
    await waitFor(() => expect(tabLinks().map(t => t.textContent))
      .toEqual(['Metric Catalog', 'Derived', 'Deprecated Metrics', 'Uncatalogued (0)']))
    expect(tabLink('Metric Catalog').getAttribute('aria-current')).toBe('page')
  })

  it('scrolls the table inside the card, not the page', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    const fill = document.querySelector('.page-fill .card-fill')
    expect(fill).toBeTruthy()
    expect(catalogTable().parentElement).toHaveClass('table-wrap')
    expect(catalogTable().parentElement.parentElement).toBe(fill)
    expect(deprecatedTableOf().parentElement.parentElement).toBe(fill)
  })

  it('carries no count on the card, the catalog’s two tabs or the group headings', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    expect(document.querySelector('.card .section-count')).toBeNull()
    // Uncatalogued carries its count by design (metricsUncatalogued.test.jsx).
    for (const name of ['Metric Catalog', 'Derived', 'Deprecated Metrics']) {
      expect(tabLink(name).textContent).not.toMatch(/\d/)
    }
  })

  it('explains each tab in its own tooltip, with no "?" after the last tab', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    const tabs = tabLinks()
    expect(tabs[0]).toHaveAccessibleDescription(/schema authors build from/)
    expect(tabs[1]).toHaveAccessibleDescription(/computes from others/)
    expect(tabs[2]).toHaveAccessibleDescription(/withheld from the schema builder/)
    expect(tabs[3]).toHaveAccessibleDescription(/no catalog row describes/)
    expect(document.querySelector('.card > .tab-strip').children).toHaveLength(1)

    deprecatedTableOf()
    expect(document.querySelector('.card .tab-strip .help-tip')).toBeNull()
  })

  it('keeps the catalog’s toolbar row, with Add Metric at its right-hand end, and draws none for Deprecated', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    const bar = document.querySelector('.card > .tab-strip + .filter-bar')
    expect(bar).toBeTruthy()
    expect(screen.getByLabelText('Search the metric catalog').closest('.filter-bar')).toBe(bar)
    expect(screen.getByRole('button', { name: /Add Metric/ }).closest('.filter-bar-actions').parentElement).toBe(bar)

    deprecatedTableOf()
    expect(document.querySelector('.card .filter-bar')).toBeNull()
    expect(document.querySelector('.card > .tab-strip').nextElementSibling).toHaveClass('table-wrap')
    expect(screen.queryByRole('button', { name: /Add Metric/ })).toBeNull()
  })

  it('closes the drawer when the tab changes, since its row is no longer listed', async () => {
    renderTab()
    await waitForCatalog()

    selectMetric(catalogTable(), 'Axes/DISPLACEMENT')
    expect(drawer().getAttribute('aria-hidden')).toBe('false')
    fireEvent.click(tabLink('Deprecated Metrics'))
    expect(drawer().getAttribute('aria-hidden')).toBe('true')
  })
})

/** The Deprecated Metrics tab's table, selecting the tab first. */
const deprecatedTableOf = () => cardTable('Deprecated Metrics')

describe('Metric Catalog — collapsible groups', () => {
  it('opens COLLAPSED, showing each group header rather than every row', async () => {
    // Collapsed on arrival: the catalog outgrew being unrolled.
    renderTab()

    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())
    expect(screen.queryByText('Axes/DISPLACEMENT')).toBeNull()
    expect(screen.queryByText('Controller/EXECUTION')).toBeNull()
    expect(screen.queryByText('safety_interlock')).toBeNull()

    // The header names the group and says how many it holds; its tooltip says what its names begin with.
    const header = screen.getByRole('button', { name: 'Controller, 2 metrics', expanded: false })
    expect(within(header).getByText('Controller').closest('.overflow-text')).toHaveClass('table-group-label')
    expect(header.querySelector('.group-heading-count [aria-hidden]')).toHaveTextContent('· 2')
    expect(tooltipOf(header)).toBe('Metrics named "Controller/…"')
  })

  it('expands a single group without touching the others', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false }))

    expect(screen.getByText('Controller/EXECUTION')).toBeTruthy()
    expect(screen.getByText('Controller/FIRMWARE')).toBeTruthy()
    // Expansion is per group, not a single global toggle.
    expect(screen.queryByText('Axes/DISPLACEMENT')).toBeNull()
  })

  it('collapses again on a second click', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false }))
    fireEvent.click(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: true }))

    expect(screen.queryByText('Controller/EXECUTION')).toBeNull()
  })

  it('leaves the rest of the row intact when expanded', async () => {
    // Guards the table rendering itself, not just visibility: expansion is a row-level condition
    // inside the same <tbody>, so a mistake here silently drops columns.
    renderTab()
    await waitForCatalog()

    const row = screen.getByText('Axes/DISPLACEMENT').closest('tr')
    expect(within(row).getByText('SAMPLE')).toBeTruthy()
    // The symbol and the code, the Metrics page being where the code is chosen.
    expect(within(row).getByText('mm (MILLIMETER)')).toBeTruthy()
    // Actions live in the drawer, not in the row.
    expect(within(row).queryByRole('button')).toBeNull()
  })
})

// A second deprecated row that names a replacement, so the Superseded By column has a name to show.
const WITH_REPLACEMENT = [
  ...CATALOG,
  { metric_uuid: 'm8', name: 'Controller/OLD_EXECUTION', metric_group: 'Controller', datatype: 12, category: 'EVENT', standard: 'MTConnect', deprecated: true, superseded_by: 'm2' }
]

/**
 * Deprecated metrics have a tab of their own, where Restore is one row away, rather than a
 * collapsed tail inside the catalog table.
 */
describe('Deprecated Metrics tab', () => {
  const withCatalog = (rows) => api.get.mockImplementation((path) =>
    Promise.resolve(path.startsWith('/api/v1/metric-catalog')
      ? rows
      : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))

  const deprecatedTable = () => cardTable('Deprecated Metrics')

  it('lists deprecated metrics on their own tab, and not in the catalog table', async () => {
    renderTab()
    await waitForCatalog()
    await waitFor(() => expect(deprecatedTable()).toBeTruthy())

    expect(within(deprecatedTable()).getByText('temperature')).toBeTruthy()
    // Every group is open, so absence here means the row is not in the catalog at all.
    expect(within(catalogTable()).queryByText('temperature')).toBeNull()
  })

  it('keeps the tab when nothing is deprecated, and says so', async () => {
    withCatalog(CATALOG.filter(m => !m.deprecated))
    renderTab()
    await waitForCatalog()

    fireEvent.click(tabLink('Deprecated Metrics'))
    expect(screen.getByText('No metric is deprecated.')).toBeTruthy()
    expect(document.querySelector('.card table')).toBeNull()
  })

  it('names the replacement, not its uuid', async () => {
    withCatalog(WITH_REPLACEMENT)
    renderTab()
    await waitFor(() => expect(deprecatedTable()).toBeTruthy())

    const row = within(deprecatedTable()).getByText('Controller/OLD_EXECUTION').closest('tr')
    expect(within(row).getByText('Controller/EXECUTION')).toBeTruthy()
    expect(within(row).queryByText('m2')).toBeNull()
  })

  it('is not narrowed by the catalog search, which belongs to the catalog tab', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    fireEvent.change(screen.getByLabelText('Search the metric catalog'), { target: { value: 'EXECUTION' } })
    expect(within(deprecatedTable()).getByText('temperature')).toBeTruthy()
    expect(screen.queryByLabelText('Search the metric catalog')).toBeNull()
  })

  it('disables Restore and Deprecate for a Shopfloor Manager, who holds archive:manage and not schema:manage', async () => {
    render(<MetricsTab showToast={vi.fn()} hasPermission={(p) => p !== PERMISSION_UUIDS.SCHEMA_MANAGE} />)
    await waitFor(() => expect(deprecatedTable()).toBeTruthy())

    selectMetric(deprecatedTable(), 'temperature')
    const restore = drawerButton('Restore')
    expect(restore.getAttribute('aria-disabled')).toBe('true')
    expect(tooltipOf(restore)).toBe(requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE))
    await waitForCatalog()
    selectMetric(catalogTable(), 'Axes/DISPLACEMENT')
    const deprecate = drawerButton('Deprecate')
    expect(deprecate.getAttribute('aria-disabled')).toBe('true')
    expect(tooltipOf(deprecate)).toBe(requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE))
  })

  it('keeps the card and its rows on screen while the catalog reloads', async () => {
    renderTab()
    await waitFor(() => expect(deprecatedTable()).toBeTruthy())

    let release
    api.get.mockImplementation((path) => (path.startsWith('/api/v1/metric-catalog')
      ? new Promise(resolve => { release = () => resolve(CATALOG) })
      : Promise.resolve(routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))
    api.post.mockResolvedValue({})
    selectMetric(deprecatedTable(), 'temperature')
    fireEvent.click(drawerButton('Restore'))
    fireEvent.click(screen.getByRole('button', { name: 'Restore Metric' }))
    await waitFor(() => expect(release).toBeTruthy())

    expect(within(deprecatedTable()).getByText('temperature')).toBeTruthy()
    expect(screen.queryByText('Loading catalog…')).toBeNull()
    release()
  })
})

describe('Restore Metric', () => {
  const setup = async (rows = CATALOG) => {
    api.get.mockImplementation((path) =>
      Promise.resolve(path.startsWith('/api/v1/metric-catalog')
        ? rows
        : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))
    const showToast = vi.fn()
    render(<MetricsTab showToast={showToast} hasPermission={() => true} />)
    await waitFor(() => expect(cardTable('Deprecated Metrics')).toBeTruthy())
    return showToast
  }

  const openRestore = (name) => {
    selectMetric(cardTable('Deprecated Metrics'), name)
    fireEvent.click(drawerButton('Restore'))
    return document.querySelector('.modal')
  }

  it('asks first, naming the metric and the replacement pointer it clears', async () => {
    await setup(WITH_REPLACEMENT)
    const modal = openRestore('Controller/OLD_EXECUTION')

    expect(modal).toBeTruthy()
    expect(within(modal).getByText(/offered to schema authors/)).toBeTruthy()
    expect(within(modal).getByText('Controller/EXECUTION')).toBeTruthy()
    expect(modal.textContent).toMatch(/restoring clears that pointer/)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('says there is no pointer to clear when none was named', async () => {
    await setup()
    const modal = openRestore('temperature')

    expect(modal.textContent).toMatch(/names no replacement/)
  })

  it('posts the restore route on confirmation and reloads the catalog', async () => {
    const showToast = await setup()
    openRestore('temperature')
    const loads = api.get.mock.calls.filter(([p]) => p.startsWith('/api/v1/metric-catalog')).length

    fireEvent.click(screen.getByRole('button', { name: 'Restore Metric' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog/m9/restore'))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/temperature.*restored/), 'success', { to: metricUrl('m9') }))
    expect(api.get.mock.calls.filter(([p]) => p.startsWith('/api/v1/metric-catalog')).length).toBeGreaterThan(loads)
    expect(document.querySelector('.modal')).toBeNull()
  })

  it('posts nothing when cancelled', async () => {
    await setup()
    openRestore('temperature')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.querySelector('.modal')).toBeNull()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('reports a refused restore in the dialog, which stays open', async () => {
    api.post.mockRejectedValueOnce(new Error('Metric not restored — it may no longer exist, or you may not have permission to change the catalog.'))
    const showToast = await setup()
    openRestore('temperature')

    fireEvent.click(screen.getByRole('button', { name: 'Restore Metric' }))

    // In the dialog: a toast would be drawn behind it.
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(/^Metric not restored/)
    expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error')
  })

  it('names Restore in the toast a deprecation leaves', async () => {
    const showToast = await setup()
    await waitForCatalog()
    selectMetric(catalogTable(), 'Axes/DISPLACEMENT')
    fireEvent.click(drawerButton('Deprecate'))
    fireEvent.click(screen.getByRole('button', { name: 'Deprecate Metric' }))

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/deprecated.*restore it/), 'success', { to: metricUrl('m1', true) }))
  })
})

/**
 * A metric's semantic id is an assertion about it, not part of what a device publishes, so an
 * Administrator corrects it in place. The name and datatype are shown and not offered.
 */
describe('Edit Metric — correcting a semantic id', () => {
  const EXECUTION_ID = 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/EXECUTION'
  const IEC_CDD = '0112/2///61987#ABA565#009'
  const MAPPED = CATALOG.map(m => (m.metric_uuid === 'm2'
    ? { ...m, semantic_id: EXECUTION_ID, semantic_id_type: 'IRI' }
    : m))
  const modelling = (...names) => ({
    schema_definition: { type: 'object', properties: Object.fromEntries(names.map(n => [n, { type: 'string' }])) }
  })
  const SCHEMAS = [
    { schema_uuid: 's1', ...modelling('Controller/EXECUTION') },
    { schema_uuid: 's2', ...modelling('Controller/EXECUTION', 'Axes/DISPLACEMENT') }
  ]

  const setup = async (hasPermission = () => true) => {
    api.get.mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/metric-catalog') ? MAPPED
        : path.startsWith('/api/v1/schemas') ? SCHEMAS
          : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))
    const showToast = vi.fn()
    render(<MetricsTab showToast={showToast} hasPermission={hasPermission} />)
    await waitForCatalog()
    return showToast
  }

  const openEdit = (name) => {
    selectMetric(catalogTable(), name)
    fireEvent.click(drawerButton('Edit'))
    return within(document.querySelector('.modal'))
  }

  it('offers Edit in the drawer, disabled for a Shopfloor Manager as Deprecate is', async () => {
    await setup((p) => p !== PERMISSION_UUIDS.SCHEMA_MANAGE)

    selectMetric(catalogTable(), 'Controller/EXECUTION')
    const edit = drawerButton('Edit')
    expect(edit.getAttribute('aria-disabled')).toBe('true')
    expect(tooltipOf(edit)).toBe(requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE))
    fireEvent.click(edit)
    expect(document.querySelector('.modal')).toBeNull()
  })

  it('offers Edit on a deprecated metric too, which still carries its id into schemas', async () => {
    await setup()
    selectMetric(cardTable('Deprecated Metrics'), 'temperature')
    expect(drawerButton('Edit').disabled).toBe(false)
  })

  it('shows the name and datatype as text, and the stored pair in the field', async () => {
    await setup()
    const modal = openEdit('Controller/EXECUTION')

    expect(modal.getAllByText('Controller/EXECUTION').length).toBeGreaterThan(0)
    expect(modal.getByText('String')).toBeTruthy()
    // The semantic id and the permitted values are all that is typed into: name and datatype have
    // no control.
    expect(modal.getAllByRole('textbox')).toHaveLength(2)
    expect(modal.getByRole('textbox', { name: /Semantic ID/ }).value).toBe(EXECUTION_ID)
    expect(modal.getByRole('combobox', { name: 'Reference Type' }).value).toBe('IRI')
  })

  it('offers IRI, IRDI and ExpandedNodeId only', async () => {
    await setup()
    const modal = openEdit('Controller/EXECUTION')
    const options = [...modal.getByRole('combobox', { name: 'Reference Type' }).querySelectorAll('option')]
    expect(options.map(o => o.value)).toEqual(['', 'IRI', 'IRDI', 'ExpandedNodeId'])
  })

  it('says how many schemas model the metric, as Deprecate does', async () => {
    await setup()
    expect(openEdit('Controller/EXECUTION').getByText(/model this/).textContent).toMatch(/2\s+schemas\s+model this/)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(openEdit('Controller/FIRMWARE').getByText(/No schema models this metric/)).toBeTruthy()
  })

  it('has nothing to save until the pair changes', async () => {
    await setup()
    const modal = openEdit('Controller/EXECUTION')
    refusesToSave(modal, 'Nothing has changed.')
  })

  it('sends only the semantic id and its type, and reloads the catalog', async () => {
    api.put.mockResolvedValue({ id: 'm2' })
    const showToast = await setup()
    const modal = openEdit('Controller/EXECUTION')
    const loads = api.get.mock.calls.filter(([p]) => p.startsWith('/api/v1/metric-catalog')).length

    fireEvent.change(modal.getByRole('textbox', { name: /Semantic ID/ }), { target: { value: IEC_CDD } })
    expect(modal.getByRole('combobox', { name: 'Reference Type' }).value).toBe('IRDI')
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledWith(
      '/api/v1/metric-catalog/m2', { semantic_id: IEC_CDD, semantic_id_type: 'IRDI' }
    ))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/Controller\/EXECUTION.*saved/), 'success', { to: metricUrl('m2') }))
    expect(api.get.mock.calls.filter(([p]) => p.startsWith('/api/v1/metric-catalog')).length).toBeGreaterThan(loads)
    expect(document.querySelector('.modal')).toBeNull()
  })

  it('clears the id and the type with it, which leaves the metric unmapped', async () => {
    api.put.mockResolvedValue({ id: 'm2' })
    const showToast = await setup()
    const modal = openEdit('Controller/EXECUTION')

    fireEvent.change(modal.getByRole('textbox', { name: /Semantic ID/ }), { target: { value: '' } })
    const type = modal.getByRole('combobox', { name: 'Reference Type' })
    expect(type.value).toBe('')
    expect(type.disabled).toBe(true)
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledWith(
      '/api/v1/metric-catalog/m2', { semantic_id: '', semantic_id_type: '' }
    ))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/cleared/), 'success', { to: metricUrl('m2') }))
  })

  it('reports a refused edit in the dialog, which stays open', async () => {
    api.put.mockRejectedValueOnce(new Error('Metric not changed — it may no longer exist, or you may not have permission to change the catalog.'))
    const showToast = await setup()
    const modal = openEdit('Controller/EXECUTION')

    fireEvent.change(modal.getByRole('textbox', { name: /Semantic ID/ }), { target: { value: IEC_CDD } })
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    expect(await modal.findByRole('alert')).toHaveTextContent(/^Metric not changed/)
    expect(showToast).not.toHaveBeenCalledWith(expect.anything(), 'error')
  })

  it('writes nothing when cancelled', async () => {
    await setup()
    const modal = openEdit('Controller/EXECUTION')
    fireEvent.change(modal.getByRole('textbox', { name: /Semantic ID/ }), { target: { value: IEC_CDD } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(document.querySelector('.modal')).toBeNull()
    expect(api.put).not.toHaveBeenCalled()
  })

  it('marks a stored id that is the one Add Metric would suggest', async () => {
    await setup()
    const modal = openEdit('Controller/EXECUTION')

    expect(modal.getByText('Suggested')).toBeTruthy()
    expect(modal.queryByRole('button', { name: 'Use Suggested' })).toBeNull()
  })

  it('puts back the id Add Metric would suggest for an unmapped MTConnect metric', async () => {
    // Restoring a cleared id used to mean retyping the derived IRI by hand.
    api.put.mockResolvedValue({ id: 'm3' })
    await setup()
    const modal = openEdit('Controller/FIRMWARE')
    expect(modal.getByRole('textbox', { name: /Semantic ID/ }).value).toBe('')

    fireEvent.click(modal.getByRole('button', { name: 'Use Suggested' }))
    expect(modal.getByRole('combobox', { name: 'Reference Type' }).value).toBe('IRI')
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/v1/metric-catalog/m3', {
      semantic_id: 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/FIRMWARE',
      semantic_id_type: 'IRI'
    }))
  })

  it('suggests nothing for a local extension', async () => {
    await setup()
    const modal = openEdit('safety_interlock')

    expect(modal.queryByRole('button', { name: 'Use Suggested' })).toBeNull()
    expect(modal.queryByText('Suggested')).toBeNull()
  })

  it('points a metric at a nameplate element chosen from the search, not typed', async () => {
    api.put.mockResolvedValue({ id: 'm3' })
    await setup()
    const modal = openEdit('Controller/FIRMWARE')
    fireEvent.click(modal.getByRole('button', { name: 'Search Vocabularies' }))
    fireEvent.change(modal.getByRole('textbox', { name: 'Search the vocabularies and templates' }), { target: { value: 'serial' } })
    fireEvent.click(within(modal.getByRole('list', { name: 'Matching concepts' })).getAllByRole('button')[0])

    expect(modal.getByRole('combobox', { name: 'Reference Type' }).value).toBe('IRDI')
    expect(modal.getByRole('note').textContent).toMatch(/SerialNumber comes from IDTA Digital Nameplate 3\.0/)
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/v1/metric-catalog/m3', {
      semantic_id: '0112/2///61987#ABA951#009', semantic_id_type: 'IRDI'
    }))
  })

  it('keeps the label row to the label and its help, so the narrow dialog does not wrap it', async () => {
    // Seen live: in the 480px dialog, Use suggested and Search vocabularies beside the label wrapped
    // it onto three lines and pushed the search button over the Reference Type select.
    await setup()
    const modal = openEdit('Controller/EXECUTION')
    const labelRow = document.querySelector('label[for="metric-edit-semantic-id"]').parentElement
    expect(labelRow.contains(modal.getByText('Suggested'))).toBe(false)

    fireEvent.change(modal.getByRole('textbox', { name: /Semantic ID/ }), { target: { value: '' } })
    for (const name of ['Use Suggested', 'Search Vocabularies']) {
      expect(labelRow.contains(modal.getByRole('button', { name })), `${name} sits in the label row`).toBe(false)
    }
  })

  it('closes only the search on Escape, and the dialog on the next one', async () => {
    await setup()
    const modal = openEdit('Controller/FIRMWARE')
    fireEvent.click(modal.getByRole('button', { name: 'Search Vocabularies' }))
    fireEvent.change(modal.getByRole('textbox', { name: 'Search the vocabularies and templates' }), { target: { value: 'serial' } })
    // From a result as much as from the search box: both sit in the panel.
    fireEvent.keyDown(within(modal.getByRole('list', { name: 'Matching concepts' })).getAllByRole('button')[0], { key: 'Escape' })

    expect(document.querySelector('.modal')).toBeTruthy()
    expect(modal.queryByRole('textbox', { name: 'Search the vocabularies and templates' })).toBeNull()
    expect(document.activeElement).toBe(modal.getByRole('button', { name: 'Search Vocabularies' }))
    expect(api.put).not.toHaveBeenCalled()

    // The toggle has focus again, so its tooltip shows, and the next Escape closes that first.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.querySelector('.modal')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.querySelector('.modal')).toBeNull()
  })
})

describe('Metric Catalog — search', () => {
  const search = () => screen.getByLabelText('Search the metric catalog')

  it('auto-expands matching groups, so a search is not a list of shut headers', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())

    fireEvent.change(search(), { target: { value: 'EXECUTION' } })

    // Revealed without anyone clicking a header -- the whole point of the override.
    expect(screen.getByText('Controller/EXECUTION')).toBeTruthy()
    expect(screen.queryByText('Controller/FIRMWARE')).toBeNull()
    expect(screen.queryByText('Axes/DISPLACEMENT')).toBeNull()
  })

  it('matches case-insensitively on the metric name', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())

    fireEvent.change(search(), { target: { value: 'axes/' } })
    expect(screen.getByText('Axes/DISPLACEMENT')).toBeTruthy()
  })

  it('says so when nothing matches, rather than rendering a bare table header', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())

    fireEvent.change(search(), { target: { value: 'no-such-metric' } })
    expect(screen.getByText(/No metric matches/)).toBeTruthy()
  })

  it('restores the collapsed view when the search is cleared', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())

    fireEvent.change(search(), { target: { value: 'EXECUTION' } })
    expect(screen.getByText('Controller/EXECUTION')).toBeTruthy()

    fireEvent.change(search(), { target: { value: '' } })
    expect(screen.queryByText('Controller/EXECUTION')).toBeNull()
  })

  it('lets a group the search opened be closed', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: false })).toBeTruthy())

    fireEvent.change(search(), { target: { value: 'EXECUTION' } })
    fireEvent.click(screen.getByRole('button', { name: /^Controller, \d+ metrics?$/, expanded: true }))
    expect(screen.queryByText('Controller/EXECUTION')).toBeNull()
  })
})

/**
 * Eight active metrics across the standards, with and without a semantic id, and two deprecated ones
 * the filters must neither count nor list. A NULL and a '' semantic id are both unmapped, as the AAS
 * export counts them; a NULL and a '' standard are both a local extension, as the column shows them.
 */
const FILTER_CATALOG = [
  { metric_uuid: 'f1', name: 'Axes/DISPLACEMENT', metric_group: 'Axes', datatype: 10, category: 'SAMPLE', standard: 'MTConnect', semantic_id: 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/DISPLACEMENT', semantic_id_type: 'IRI', deprecated: false },
  { metric_uuid: 'f2', name: 'Controller/EXECUTION', metric_group: 'Controller', datatype: 12, category: 'EVENT', standard: 'MTConnect', semantic_id: null, deprecated: false },
  { metric_uuid: 'f3', name: 'Controller/FIRMWARE', metric_group: 'Controller', datatype: 12, category: 'EVENT', standard: 'MTConnect', semantic_id: '', deprecated: false },
  { metric_uuid: 'f4', name: 'OEE/AVAILABILITY', metric_group: 'OEE', datatype: 10, category: 'SAMPLE', standard: 'ISO 22400', semantic_id: 'https://aber.local/semantics/iso22400/AVAILABILITY', semantic_id_type: 'IRI', deprecated: false },
  { metric_uuid: 'f5', name: 'OEE/MTBF', metric_group: 'OEE', datatype: 10, category: 'SAMPLE', standard: 'ISO 22400', semantic_id: null, deprecated: false },
  { metric_uuid: 'f6', name: 'Machine/SpeedOverride', metric_group: 'Machine', datatype: 10, category: 'SAMPLE', standard: 'OPC UA', semantic_id: 'nsu=http://opcfoundation.org/UA/Robotics/;i=16662', semantic_id_type: 'ExpandedNodeId', deprecated: false },
  { metric_uuid: 'f7', name: 'safety_interlock', metric_group: null, datatype: 11, category: null, standard: null, semantic_id: null, deprecated: false },
  // A local extension may carry an id the site typed: Local extension lists it, Unmapped does not.
  { metric_uuid: 'f8', name: 'Hydraulic/PRESSURE', metric_group: 'Hydraulic', datatype: 10, category: null, standard: '', semantic_id: 'urn:example:site:hydraulic-pressure', semantic_id_type: 'IRI', deprecated: false },
  { metric_uuid: 'f9', name: 'temperature', metric_group: null, datatype: 10, standard: null, semantic_id: null, deprecated: true },
  { metric_uuid: 'f10', name: 'Controller/OLD_EXECUTION', metric_group: 'Controller', datatype: 12, category: 'EVENT', standard: 'MTConnect', semantic_id: null, deprecated: true }
]

/** The Standard filter's value for Local extension, as MetricsTab keeps it. */
const LOCAL_FILTER = '__local__'

describe('Metric Catalog — Standard and Unmapped filters', () => {
  /** The Standard filter: a dropdown in the toolbar, whose button says what is chosen. */
  const standardFilter = () => dropdownButton('Standard')
  const unmappedButton = () => screen.getByRole('button', { name: /^Unmapped \(\d+\)$/ })
  const search = () => screen.getByLabelText('Search the metric catalog')
  /** Each value the Standard filter offers, with its count, read from its open panel. */
  const optionTexts = () => {
    const texts = [...openDropdown('Standard').querySelectorAll('.filter-checklist-option')].map(o => o.textContent)
    fireEvent.click(standardFilter())
    return texts
  }
  /** Chooses the one standard whose words are `label`, so the test does not know its value. */
  const chooseStandard = (label) => {
    const panel = openDropdown('Standard')
    for (const box of within(panel).getAllByRole('checkbox')) {
      if (box.checked !== valueName(label)(box.closest('label').textContent)) fireEvent.click(box)
    }
    fireEvent.click(standardFilter())
  }
  /** The metric names the catalog table shows, in order; none while it renders no table. */
  const listed = () => {
    const table = catalogTable()
    return table ? [...table.querySelectorAll('tbody tr:not(.table-group-row) td:first-child .mono')].map(el => el.textContent) : []
  }
  const ALL_OPTIONS = [
    'MTConnect 3', 'ISO 22400 2', 'OPC UA 1', 'ASHRAE 223P 0', 'VDA 5050 0', 'Local extension 2'
  ]

  const mockFilterCatalog = () => api.get.mockImplementation((path) =>
    Promise.resolve(path.startsWith('/api/v1/metric-catalog')
      ? FILTER_CATALOG
      : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))

  const setup = async () => {
    mockFilterCatalog()
    renderTab()
    await waitFor(() => expect(within(catalogTable()).getAllByRole('button', { expanded: false }).length).toBeGreaterThan(0))
  }

  it('sits in the toolbar beside the search, before Clear filters and Add Metric', async () => {
    await setup()

    const bar = search().closest('.filter-bar')
    const controls = [...bar.children]
    const at = (el) => controls.indexOf(el.closest('.filter-bar > *'))
    expect(at(standardFilter())).toBe(at(search()) + 1)
    expect(at(unmappedButton())).toBe(at(search()) + 2)
    expect(controls[at(search()) + 3]).toHaveClass('filter-bar-actions')
    expect(standardFilter()).toHaveClass('filter-dropdown')
  })

  it('offers each standard the form offers, and Local extension, each with its active count', async () => {
    await setup()

    expect(optionTexts()).toEqual(ALL_OPTIONS)
    expect(standardFilter()).toHaveTextContent('Any standard')
    // The deprecated MTConnect metric is in no count; its tab is not filtered.
    expect(unmappedButton().textContent).toBe('Unmapped (4)')
    expect(unmappedButton().getAttribute('aria-pressed')).toBe('false')
  })

  it('narrows to one standard and opens the groups it matched', async () => {
    await setup()
    expect(listed()).toEqual([])

    chooseStandard('ISO 22400')

    expect(listed()).toEqual(['OEE/AVAILABILITY', 'OEE/MTBF'])
    expect(within(catalogTable()).queryByText('Axes')).toBeNull()
  })

  it('lists a NULL and a blank standard alike under Local extension', async () => {
    await setup()

    chooseStandard('Local extension')

    expect(listed()).toEqual(['Hydraulic/PRESSURE', 'safety_interlock'])
  })

  it('narrows to the metrics with no semantic id, NULL and blank alike, and opens their groups', async () => {
    await setup()

    fireEvent.click(unmappedButton())

    expect(unmappedButton().getAttribute('aria-pressed')).toBe('true')
    expect(unmappedButton()).toHaveClass('btn-primary')
    expect(listed()).toEqual(['Controller/EXECUTION', 'Controller/FIRMWARE', 'OEE/MTBF', 'safety_interlock'])
  })

  it('combines the two filters: a metric must match both', async () => {
    await setup()

    chooseStandard('ISO 22400')
    fireEvent.click(unmappedButton())
    expect(listed()).toEqual(['OEE/MTBF'])

    chooseStandard('Local extension')
    expect(listed()).toEqual(['safety_interlock'])
  })

  it('combines with the search', async () => {
    await setup()

    fireEvent.click(unmappedButton())
    fireEvent.change(search(), { target: { value: 'controller' } })
    expect(listed()).toEqual(['Controller/EXECUTION', 'Controller/FIRMWARE'])

    chooseStandard('MTConnect')
    fireEvent.change(search(), { target: { value: 'FIRM' } })
    expect(listed()).toEqual(['Controller/FIRMWARE'])
  })

  it('counts each standard among what the search and Unmapped let through, and Unmapped among what the search and Standard do', async () => {
    await setup()

    fireEvent.change(search(), { target: { value: 'OEE' } })
    fireEvent.click(unmappedButton())
    // Of the OEE metrics, only MTBF has no semantic id.
    expect(optionTexts()).toEqual(['MTConnect 0', 'ISO 22400 1', 'OPC UA 0', 'ASHRAE 223P 0', 'VDA 5050 0', 'Local extension 0'])
    expect(unmappedButton().textContent).toBe('Unmapped (1)')

    // No OEE metric is under OPC UA, so pressing Unmapped there would show none.
    chooseStandard('OPC UA')
    expect(unmappedButton().textContent).toBe('Unmapped (0)')
  })

  it('opens a link written with one standard', async () => {
    mockFilterCatalog()
    window.history.replaceState(null, '', '/metrics?standard=OPC%20UA')
    renderTab()
    await waitFor(() => expect(listed()).toEqual(['Machine/SpeedOverride']))
    expect(standardFilter()).toHaveTextContent('OPC UA')
  })

  it('takes several standards, any of which a metric may be under, in the address', async () => {
    await setup()

    pick('Standard', 'ISO 22400', LOCAL_FILTER)
    expect(listed()).toEqual(['Hydraulic/PRESSURE', 'OEE/AVAILABILITY', 'OEE/MTBF', 'safety_interlock'])
    expect(standardFilter()).toHaveTextContent('2 standards')
    expect(new URLSearchParams(window.location.search).get('standard')).toBe(`ISO 22400,${LOCAL_FILTER}`)
  })

  it('says so when nothing matches, in the page’s empty state', async () => {
    await setup()

    chooseStandard('ASHRAE 223P')

    expect(catalogTable()).toBeNull()
    expect(document.querySelector('.empty-state').textContent).toBe('No metric matches these filters.')
  })

  it('names the search alone in the empty state, as before', async () => {
    await setup()

    fireEvent.change(search(), { target: { value: 'no-such-metric' } })
    expect(document.querySelector('.empty-state').textContent).toBe('No metric matches no-such-metric.')
  })

  it('leaves the Deprecated Metrics tab unfiltered', async () => {
    await setup()

    chooseStandard('ISO 22400')
    fireEvent.click(unmappedButton())
    const deprecated = cardTable('Deprecated Metrics')

    expect(within(deprecated).getByText('temperature')).toBeTruthy()
    expect(within(deprecated).getByText('Controller/OLD_EXECUTION')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Standard: / })).toBeNull()
  })

  it('lets Collapse all close the groups the filters opened, and keeps the filters', async () => {
    await setup()

    fireEvent.click(unmappedButton())
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }))

    expect(listed()).toEqual([])
    expect(unmappedButton().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(catalogTable()).getByRole('button', { name: /^OEE, \d+ metrics?$/, expanded: false }))
    expect(listed()).toEqual(['OEE/MTBF'])
  })

  it('counts the search and both filters in Clear filters, and resets all three', async () => {
    await setup()

    fireEvent.change(search(), { target: { value: 'o' } })
    chooseStandard('MTConnect')
    fireEvent.click(unmappedButton())
    expect(listed()).toEqual(['Controller/EXECUTION', 'Controller/FIRMWARE'])

    fireEvent.click(screen.getByRole('button', { name: /Clear filters \(3\)/ }))
    expect(search().value).toBe('')
    expect(standardFilter()).toHaveTextContent('Any standard')
    expect(unmappedButton().getAttribute('aria-pressed')).toBe('false')
    // Back to the collapsed catalog, with every group listed.
    expect(listed()).toEqual([])
    expect(within(catalogTable()).getAllByRole('button', { expanded: false })).toHaveLength(6)
    expect(screen.queryByRole('button', { name: /Clear filters/ })).toBeNull()
  })

  describe('opened with a filter handed over by another page', () => {
    const tab = (name) => tabLink(name)

    it('opens the catalog on the metrics with no semantic id, the toggle on', async () => {
      mockFilterCatalog()
      // The export warning links here.
      window.history.replaceState(null, '', unmappedMetricsUrl())
      renderTab()

      await waitFor(() => expect(listed().length).toBeGreaterThan(0))
      expect(listed()).toEqual(['Controller/EXECUTION', 'Controller/FIRMWARE', 'OEE/MTBF', 'safety_interlock'])
      expect(unmappedButton().getAttribute('aria-pressed')).toBe('true')
      expect(unmappedButton()).toHaveClass('btn-primary')
      expect(standardFilter()).toHaveTextContent('Any standard')
      expect(search().value).toBe('')
    })

    it('replaces a search, a standard and the Deprecated Metrics tab already in use', async () => {
      mockFilterCatalog()
      renderTab()
      await waitFor(() => expect(within(catalogTable()).getAllByRole('button', { expanded: false }).length).toBeGreaterThan(0))
      fireEvent.change(search(), { target: { value: 'o' } })
      chooseStandard('MTConnect')
      fireEvent.click(tab('Deprecated Metrics'))
      expect(tab('Deprecated Metrics').getAttribute('aria-current')).toBe('page')

      // The warning's link is an address, so what was on screen does not survive it.
      act(() => navigate(unmappedMetricsUrl()))

      await waitFor(() => expect(tab('Metric Catalog').getAttribute('aria-current')).toBe('page'))
      expect(search().value).toBe('')
      expect(standardFilter()).toHaveTextContent('Any standard')
      expect(unmappedButton().getAttribute('aria-pressed')).toBe('true')
      expect(listed()).toEqual(['Controller/EXECUTION', 'Controller/FIRMWARE', 'OEE/MTBF', 'safety_interlock'])
    })

    it('can be turned off again, and Clear filters resets it', async () => {
      mockFilterCatalog()
      window.history.replaceState(null, '', unmappedMetricsUrl())
      renderTab()
      await waitFor(() => expect(listed().length).toBeGreaterThan(0))

      fireEvent.click(screen.getByRole('button', { name: /Clear filters \(1\)/ }))

      expect(unmappedButton().getAttribute('aria-pressed')).toBe('false')
      expect(listed()).toEqual([])
    })

    it('starts unfiltered with no hand-over, and drops one it does not know', async () => {
      mockFilterCatalog()
      // Values the page does not offer read as the defaults, and leave the address.
      window.history.replaceState(null, '', '/metrics?unmapped=yes&standard=no-such-standard')
      renderTab()

      await waitFor(() => expect(within(catalogTable()).getAllByRole('button', { expanded: false }).length).toBeGreaterThan(0))
      expect(unmappedButton().getAttribute('aria-pressed')).toBe('false')
      expect(standardFilter()).toHaveTextContent('Any standard')
      expect(listed()).toEqual([])
      expect(window.location.search).toBe('')
    })
  })

  it('opens a filtered row’s drawer, whose Edit offers the suggested id and the vocabulary search', async () => {
    await setup()

    fireEvent.click(unmappedButton())
    selectMetric(catalogTable(), 'Controller/FIRMWARE')
    fireEvent.click(drawerButton('Edit'))
    const modal = within(document.querySelector('.modal'))

    expect(modal.getByRole('textbox', { name: /Semantic ID/ }).value).toBe('')
    expect(modal.getByRole('button', { name: 'Use Suggested' })).toBeTruthy()
    expect(modal.getByRole('button', { name: 'Search Vocabularies' })).toBeTruthy()
  })
})

describe('Metric Catalog — Expand all / Collapse all', () => {
  const allButton = () => screen.getByRole('button', { name: /^(Expand|Collapse) all$/ })
  const groupToggles = () => [...catalogTable().querySelectorAll('.table-group-button')]
  const openGroups = () => groupToggles().filter(b => b.getAttribute('aria-expanded') === 'true').length

  it('starts the row above the groups, not the toolbar, and reads "Expand all" while every group is shut', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    const row = allButton().closest('.groups-header')
    expect(row).toBeTruthy()
    expect(row.firstElementChild).toContainElement(allButton())
    expect(allButton().closest('.filter-bar')).toBeNull()
    // Between the toolbar and the table, the table scroller beside it rather than inside it.
    expect(row.previousElementSibling).toHaveClass('filter-bar')
    expect(row.nextElementSibling).toHaveClass('table-wrap')
    expect(allButton().textContent).toBe('Expand all')
    expect(openGroups()).toBe(0)
  })

  it('draws no row over an empty list', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    fireEvent.change(screen.getByLabelText('Search the metric catalog'), { target: { value: 'nothing-is-called-this' } })
    expect(screen.queryByRole('button', { name: /^(Expand|Collapse) all$/ })).toBeNull()
    expect(document.querySelector('.groups-header')).toBeNull()
  })

  it('opens every group, then reads "Collapse all" and shuts them again', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    fireEvent.click(allButton())
    expect(openGroups()).toBe(groupToggles().length)
    expect(screen.getByText('safety_interlock')).toBeTruthy()
    expect(allButton().textContent).toBe('Collapse all')

    fireEvent.click(allButton())
    expect(openGroups()).toBe(0)
    expect(allButton().textContent).toBe('Expand all')
  })

  it('closes the groups a search opened, and keeps the search', async () => {
    renderTab()
    await waitFor(() => expect(catalogTable()).toBeTruthy())

    fireEvent.change(screen.getByLabelText('Search the metric catalog'), { target: { value: 'o' } })
    expect(openGroups()).toBe(groupToggles().length)
    expect(allButton().textContent).toBe('Collapse all')

    fireEvent.click(allButton())
    expect(openGroups()).toBe(0)
    expect(screen.queryByText('Controller/EXECUTION')).toBeNull()
    expect(screen.getByLabelText('Search the metric catalog').value).toBe('o')
    expect(allButton().textContent).toBe('Expand all')
  })

  it('pins each group heading below the table header while its rows scroll', () => {
    // jsdom does no layout, so the rule is read from the stylesheet: the band sticks at the pinned
    // header's height inside the card's table scroller.
    expect(APP_CSS).toMatch(/\n\.table-group-row > td \{\n {2}position: sticky;\n {2}top: var\(--table-head-height, 0px\);/)
    expect(APP_CSS).toMatch(/\n\.card-fill > \.table-wrap \{ --table-head-height: 40px; \}/)
  })
})

describe('Metric Catalog — Add Metric dialog', () => {
  const addButton = () => screen.getByRole('button', { name: /Add Metric/ })

  it('is a filled toolbar button that opens no form until pressed', async () => {
    renderTab()
    await waitForCatalog()

    expect(addButton().textContent).toContain('Add Metric')
    expect(addButton().className).toContain('btn-primary')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Data Item Type')).toBeNull()
  })

  it('opens a dialog carrying the form', async () => {
    renderTab()
    await waitForCatalog()

    fireEvent.click(addButton())

    const dialog = screen.getByRole('dialog', { name: 'Add Metric' })
    expect(within(dialog).getByText('Data Item Type')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Add Metric' })).toBeTruthy()
  })

  it('closes on Cancel and on Escape', async () => {
    renderTab()
    await waitForCatalog()

    fireEvent.click(addButton())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(addButton())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('discards what was typed, so a reopened dialog does not inherit stale input', async () => {
    renderTab()
    await waitForCatalog()

    fireEvent.click(addButton())
    const description = screen.getByPlaceholderText('What this metric represents')
    fireEvent.change(description, { target: { value: 'half-finished note' } })
    expect(description.value).toBe('half-finished note')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(addButton())

    expect(screen.getByPlaceholderText('What this metric represents').value).toBe('')
  })

  it('disables the control without the manage permission, and names the role that holds it', async () => {
    render(<MetricsTab showToast={vi.fn()} hasPermission={() => false} />)
    await waitForCatalog()

    expect(addButton().getAttribute('aria-disabled')).toBe('true')
    expect(addButton()).toHaveAccessibleDescription(requiresRolesTitle(PERMISSION_UUIDS.SCHEMA_MANAGE))
    fireEvent.click(addButton())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows a refused add in the dialog, which stays open', async () => {
    api.post.mockRejectedValueOnce(new Error('duplicate key'))
    await openFormForError()
    expect(screen.getByRole('alert').textContent).toMatch(/duplicate key/)
    expect(screen.getByRole('dialog', { name: 'Add Metric' })).toBeTruthy()
  })
})

// Fills the smallest valid MTConnect metric and presses Add.
const openFormForError = async () => {
  renderTab()
  await waitForCatalog()
  fireEvent.click(screen.getByRole('button', { name: /Add Metric/ }))
  fireEvent.change(screen.getByLabelText('Data Item Type'), { target: { value: 'ANGLE' } })
  fireEvent.click(addMetricButton())
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
}

describe('Metric drawer', () => {
  it('opens on a row with its fields and closes on a second click', async () => {
    renderTab()
    await waitForCatalog()

    const inDrawer = selectMetric(catalogTable(), 'Axes/DISPLACEMENT')
    expect(drawer().getAttribute('aria-hidden')).toBe('false')
    expect(inDrawer.getByText('mm (MILLIMETER)')).toBeTruthy()
    expect(inDrawer.getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(inDrawer.getByRole('button', { name: 'Deprecate' })).toBeTruthy()
    expect(inDrawer.queryByRole('button', { name: 'Restore' })).toBeNull()

    fireEvent.click(within(catalogTable()).getByText('Axes/DISPLACEMENT').closest('tr'))
    expect(drawer().getAttribute('aria-hidden')).toBe('true')
  })

  it('offers Restore, not Deprecate, on a deprecated metric', async () => {
    renderTab()
    await waitFor(() => expect(cardTable('Deprecated Metrics')).toBeTruthy())

    const inDrawer = selectMetric(cardTable('Deprecated Metrics'), 'temperature')
    expect(inDrawer.getByRole('button', { name: 'Restore' })).toBeTruthy()
    expect(inDrawer.queryByRole('button', { name: 'Deprecate' })).toBeNull()
  })

  it('shows the metric icon and one primary, listed first: Edit on a catalog metric', async () => {
    renderTab()
    await waitForCatalog()

    selectMetric(catalogTable(), 'Axes/DISPLACEMENT')
    expect(drawer().querySelector('.context-panel-icon svg')).toBeTruthy()
    const actions = [...drawer().querySelectorAll('.context-action')]
    expect(actions.filter(a => a.classList.contains('btn-primary'))).toHaveLength(1)
    expect(actions[0].textContent).toMatch(/Edit/)
    expect(actions[0]).toHaveClass('btn-primary')
  })

  it('makes Restore the one primary on a deprecated metric, listed first', async () => {
    renderTab()
    await waitFor(() => expect(cardTable('Deprecated Metrics')).toBeTruthy())

    selectMetric(cardTable('Deprecated Metrics'), 'temperature')
    const actions = [...drawer().querySelectorAll('.context-action')]
    expect(actions.filter(a => a.classList.contains('btn-primary'))).toHaveLength(1)
    expect(actions[0].textContent).toMatch(/Restore/)
    expect(actions[0]).toHaveClass('btn-primary')
  })

  it('opens from a row on Enter, on both tabs, and every row is a selectable row', async () => {
    renderTab()
    await waitForCatalog()

    const row = within(catalogTable()).getByText('Axes/DISPLACEMENT').closest('tr')
    expect(row).toHaveClass('row-selectable')
    expect(row.tabIndex).toBe(0)
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(drawer().getAttribute('aria-hidden')).toBe('false')
    expect(within(drawer()).getAllByText('Axes/DISPLACEMENT').length).toBeGreaterThan(0)

    const deprecatedRow = within(cardTable('Deprecated Metrics')).getByText('temperature').closest('tr')
    expect(deprecatedRow).toHaveClass('row-selectable')
    fireEvent.keyDown(deprecatedRow, { key: ' ' })
    expect(within(drawer()).getByRole('button', { name: 'Restore' })).toBeTruthy()
  })

  it('leaves a key pressed on the copy chip to the chip, and toggles closed on a second Enter', async () => {
    api.get.mockImplementation((path) => Promise.resolve(path.startsWith('/api/v1/metric-catalog')
      ? CATALOG.map(m => (m.metric_uuid === 'm1' ? { ...m, semantic_id: 'https://aber.local/semantics/x/DISPLACEMENT', semantic_id_type: 'IRI' } : m))
      : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))
    renderTab()
    await waitForCatalog()

    const row = within(catalogTable()).getByText('Axes/DISPLACEMENT').closest('tr')
    fireEvent.keyDown(within(row).getByRole('button', { name: /Copy semantic id/ }), { key: 'Enter' })
    expect(drawer().getAttribute('aria-hidden')).toBe('true')

    fireEvent.keyDown(row, { key: 'Enter' })
    expect(drawer().getAttribute('aria-hidden')).toBe('false')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(drawer().getAttribute('aria-hidden')).toBe('true')
  })
})

// Multi-standard metric builder (MTConnect / ISO 22400 / OPC UA / ASHRAE 223P) and semantic ids

const standardSelect = () => screen.getByLabelText('Standard')
// The Add Metric form's SemanticIdField, the only one on the page while no dialog is open.
const semanticIdInput = () => screen.getByRole('textbox', { name: /Semantic ID/ })
const referenceTypeSelect = () => screen.getByRole('combobox', { name: 'Reference Type' })
const useSuggestedButton = () => screen.queryByRole('button', { name: 'Use Suggested' })
// The Datatype column header shares the picker's first sentence, so the query names the element kind.
const datatypeSelect = () =>
  screen.getByLabelText('Sparkplug Datatype')
const conceptSelect = () => screen.getByLabelText('Concept')
const addMetricButton = () => within(screen.getByRole('dialog', { name: 'Add Metric' })).getByRole('button', { name: 'Add Metric' })
/** The press sends nothing, and the line above the buttons says why. */
const refusesToAdd = (why) => {
  fireEvent.click(addMetricButton())
  expect(api.post).not.toHaveBeenCalled()
  expect(document.querySelector('.modal-problem')).toHaveTextContent(why)
}
/** Nothing is in the way: the press sends the metric. */
const canBeAdded = async () => {
  fireEvent.click(addMetricButton())
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog', expect.anything()))
}
/** Save Metric sends nothing, and says why above the buttons. */
const refusesToSave = (modal, why) => {
  fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))
  expect(api.put).not.toHaveBeenCalled()
  expect(document.querySelector('.modal-problem')).toHaveTextContent(why)
}

// The Units column header has a title of its own, but a query by title text can still match the
// wrong element kind, so it names the select.
const unitsSelect = () =>
  screen.getByLabelText('Units')

/** The "Devices will publish this metric as …" line. */
const namePreview = () => screen.getByText(/Devices will publish this metric as/)

const openForm = async () => {
  renderTab()
  await waitForCatalog()
  fireEvent.click(screen.getByRole('button', { name: /Add Metric/ }))
}

describe('Metric builder — standard selector', () => {
  it('opens on MTConnect, so the existing path is unchanged', async () => {
    await openForm()
    expect(standardSelect().value).toBe('MTConnect')
    expect(screen.getByText('Data Item Type')).toBeTruthy()
    expect(screen.getByText('Sub Type')).toBeTruthy()
  })

  it('swaps the picker to KPIs for ISO 22400 and drops the MTConnect-only fields', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })

    expect(screen.getByText('KPI')).toBeTruthy()
    expect(screen.queryByText('Data Item Type')).toBeNull()
    // A KPI is a whole concept — there is no ACTUAL/COMMANDED variant to qualify.
    expect(screen.queryByText('Sub Type')).toBeNull()
  })

  it('swaps the picker to data points for OPC UA', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'OPC UA' } })

    expect(screen.getByText('Data Point')).toBeTruthy()
    expect(screen.queryByText('Data Item Type')).toBeNull()
  })

  it('takes free text for a custom metric, with no vocabulary behind it', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: '' } })

    expect(screen.getByText('Metric Name')).toBeTruthy()
    expect(screen.queryByText('Data Item Type')).toBeNull()
    expect(screen.queryByText('KPI')).toBeNull()
  })

  it('clears the previous vocabulary’s selection when the standard changes', async () => {
    // `standard` is what an AAS export reads to pick a namespace, so a type left over from
    // another vocabulary would be a wrong interoperability claim rather than a cosmetic bug.
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    fireEvent.change(screen.getByLabelText('KPI'), { target: { value: 'AVAILABILITY' } })
    expect(semanticIdInput().value).toContain('iso22400/AVAILABILITY')

    fireEvent.change(standardSelect(), { target: { value: 'MTConnect' } })
    // Nothing carried over: the ISO id is gone, and MTConnect derives nothing until a type is
    // chosen (the surviving group alone does not name a metric).
    expect(semanticIdInput().value).toBe('')
    expect(referenceTypeSelect().value).toBe('')
  })
})

describe('Metric builder — vocabulary prefill', () => {
  it('fills an ISO KPI’s unit, semantic id and group from the standard', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    fireEvent.change(screen.getByLabelText('KPI'), { target: { value: 'AVAILABILITY' } })

    expect(unitsSelect().value).toBe('PERCENT')
    expect(semanticIdInput().value).toBe('https://aber.local/semantics/iso22400/AVAILABILITY')
    expect(referenceTypeSelect().value).toBe('IRI')
    // The group comes from the KPI family, so the composed name matches what the catalog uses.
    expect(within(namePreview()).getByText('OEE/AVAILABILITY')).toBeTruthy()
  })

  it('offers a unit the MTConnect enum does not list rather than showing blank', async () => {
    // MTBF is measured in HOUR. Without the fallback the select would silently drop the unit the
    // vocabulary had just supplied.
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    fireEvent.change(screen.getByLabelText('KPI'), { target: { value: 'MTBF' } })

    expect(unitsSelect().value).toBe('HOUR')
  })

  it('fills in an OPC UA data point’s group from its vocabulary entry', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'OPC UA' } })
    fireEvent.change(
      screen.getByLabelText('Data Point'),
      { target: { value: 'OPC 40010 Robotics::ActualPosition' } }
    )

    expect(within(namePreview()).getByText('MotionDevice/ActualPosition')).toBeTruthy()
    expect(semanticIdInput().value).toBe('nsu=http://opcfoundation.org/UA/Robotics/;i=16662')
    // MotionDevice is not in this deployment's group registry, so it arrives pre-typed under
    // "+ New group…" rather than as a select value with no option behind it.
    expect(screen.getByPlaceholderText('e.g. Hydraulic').value).toBe('MotionDevice')
  })

  it('resolves the right row when two companion specs share a browse name', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'OPC UA' } })
    fireEvent.change(
      screen.getByLabelText('Data Point'),
      { target: { value: 'OPC 40001 Machinery::Manufacturer' } }
    )

    expect(semanticIdInput().value).toBe('nsu=http://opcfoundation.org/UA/Machinery/;i=6002')
    expect(within(namePreview()).getByText('Machine/Manufacturer')).toBeTruthy()
  })

  it('leaves the datatype unset, not "Double", when a group change orphans the data point', async () => {
    // The orphaning clears the whole prefill, datatype included. The select has to say so rather
    // than display its first option over a value that is no longer there.
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'OPC UA' } })
    fireEvent.change(
      screen.getByLabelText('Data Point'),
      { target: { value: 'OPC 40010 Robotics::ActualPosition' } }
    )
    expect(datatypeSelect().value).toBe('10')

    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'Machine' } })

    expect(datatypeSelect().value).toBe('')
    expect(screen.getByText(/Choose a Sparkplug datatype/)).toBeTruthy()
    // The data point went with the group, and it comes first in the form.
    refusesToAdd('Choose a data point')
    expect(datatypeSelect()).toHaveAccessibleDescription(/Choose a Sparkplug datatype/)
    expect(document.activeElement).toBe(screen.getByLabelText('Data Point'))
  })
})

/**
 * Two companion specifications can define one browse name: the seed has Manufacturer, Mass and
 * PowerOnDuration twice each. The API orders by spec, so a lookup by name alone finds Machinery's
 * Manufacturer whichever was chosen.
 */
describe('Metric builder — OPC UA points that share a browse name', () => {
  const AM_MANUFACTURER = {
    name: 'Manufacturer', companion_spec: 'OPC 40540 Additive Manufacturing',
    node_id: 'nsu=http://opcfoundation.org/UA/AdditiveManufacturing/;i=6011',
    datatype: 'String', unit: null, description: 'Manufacturer of the feedstock.',
    semantic_id: 'nsu=http://opcfoundation.org/UA/AdditiveManufacturing/;i=6011'
  }
  const AM_KEY = 'OPC 40540 Additive Manufacturing::Manufacturer'
  const groupSelect = () => screen.getByLabelText('Group')
  const dataPointSelect = () => screen.getByLabelText('Data Point')

  // Feedstock is registered, so the prefill selects it as a group rather than typing it new.
  const mockVocabularies = () => api.get.mockImplementation((path) => Promise.resolve(
    path.startsWith('/api/v1/opcua-vocabulary') ? [...OPCUA_VOCABULARY, AM_MANUFACTURER]
      : path.startsWith('/api/v1/metric-groups')
        ? [...routes['/api/v1/metric-groups'], { group_uuid: 'g7', name: 'Feedstock', standard: 'OPC UA' }]
        : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))

  const chooseSecondManufacturer = async () => {
    mockVocabularies()
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'OPC UA' } })
    fireEvent.change(dataPointSelect(), { target: { value: AM_KEY } })
  }

  it('shows the second specification\'s point as the one chosen', async () => {
    await chooseSecondManufacturer()

    expect(dataPointSelect().value).toBe(AM_KEY)
    expect(within(namePreview()).getByText('Feedstock/Manufacturer')).toBeTruthy()
    expect(semanticIdInput().value).toBe(AM_MANUFACTURER.semantic_id)
  })

  it('keeps the point and its suggested id when the group is set back to the point\'s own', async () => {
    await chooseSecondManufacturer()
    fireEvent.change(groupSelect(), { target: { value: '' } })
    fireEvent.change(groupSelect(), { target: { value: 'Feedstock' } })

    expect(dataPointSelect().value).toBe(AM_KEY)
    expect(within(namePreview()).getByText('Feedstock/Manufacturer')).toBeTruthy()
    expect(semanticIdInput().value).toBe(AM_MANUFACTURER.semantic_id)
    expect(screen.getByText('Suggested')).toBeTruthy()
  })

  it('clears the point when the group is the other specification\'s', async () => {
    // Machine is where Machinery's Manufacturer files, not the feedstock's.
    await chooseSecondManufacturer()
    fireEvent.change(groupSelect(), { target: { value: 'Machine' } })

    expect(dataPointSelect().value).toBe('')
    expect(semanticIdInput().value).toBe('')
  })

  it('arrives from the Vocabulary page on the second specification\'s point', async () => {
    mockVocabularies()
    render(
      <MetricsTab
        showToast={vi.fn()}
        hasPermission={() => true}
        pendingVocabularyEntry={{ standard: 'OPC UA', companionSpec: 'OPC 40540 Additive Manufacturing', name: 'Manufacturer' }}
        onConsumeVocabularyEntry={vi.fn()}
      />
    )
    await waitForCatalog()

    await waitFor(() => expect(dataPointSelect().value).toBe(AM_KEY))
    expect(semanticIdInput().value).toBe(AM_MANUFACTURER.semantic_id)
  })
})

// 223P is the one vocabulary that names things rather than readings, and a reference here, so its
// prefill says which concept but neither the semantic id nor how the value is encoded. Before #455
// that undefined datatype was posted as-is (a NOT NULL violation the screen contradicted by showing
// "Double") and the Standard selector offered 223P with no picker behind it.
describe('Metric builder — ASHRAE 223P', () => {
  it('swaps the picker to concepts, offering classes and not relations', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ASHRAE 223P' } })

    expect(screen.getByText('Concept')).toBeTruthy()
    expect(screen.queryByText('Data Item Type')).toBeNull()
    expect(screen.queryByText('Sub Type')).toBeNull()

    const offered = [...conceptSelect().querySelectorAll('option')].map(o => o.value)
    expect(offered).toContain('TemperatureSensor')
    expect(offered).toContain('Fan')
    // `BMS/hasProperty` would name nothing: a relation is a predicate, not a thing.
    expect(offered).not.toContain('hasProperty')
  })

  it('sections the picker by superclass, as the Vocabulary page does', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ASHRAE 223P' } })

    const groups = [...conceptSelect().querySelectorAll('optgroup')].map(g => g.label)
    expect(groups).toContain('Sensor (1)')
    expect(groups).toContain('Equipment (1)')
  })

  it('fills the group from a concept and leaves the semantic id and the datatype to the operator', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ASHRAE 223P' } })
    fireEvent.change(conceptSelect(), { target: { value: 'TemperatureSensor' } })

    // A class names the sensor, not its reading, so nothing is suggested.
    expect(semanticIdInput().value).toBe('')
    expect(referenceTypeSelect().value).toBe('')
    expect(screen.queryByText('Suggested')).toBeNull()
    expect(useSuggestedButton()).toBeNull()
    expect(within(namePreview()).getByText('BMS/TemperatureSensor')).toBeTruthy()

    // Nothing chosen, and the control says so rather than reading "Double".
    expect(datatypeSelect().value).toBe('')
    expect(screen.getByText(/Choose a Sparkplug datatype/)).toBeTruthy()
    refusesToAdd('Choose a Sparkplug datatype')
  })

  it('becomes addable once a datatype is chosen, and posts that datatype and the id typed', async () => {
    await openForm()
    api.post.mockResolvedValue({})
    fireEvent.change(standardSelect(), { target: { value: 'ASHRAE 223P' } })
    fireEvent.change(conceptSelect(), { target: { value: 'TemperatureSensor' } })
    fireEvent.change(datatypeSelect(), { target: { value: '10' } })
    // The reading's own id, a QUDT quantity kind, as the seeded BMS metrics carry.
    fireEvent.change(semanticIdInput(), { target: { value: 'http://qudt.org/vocab/quantitykind/Temperature' } })

    expect(screen.queryByText(/Choose a Sparkplug datatype/)).toBeNull()
    fireEvent.click(addMetricButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog',
      expect.objectContaining({
        name: 'BMS/TemperatureSensor',
        datatype: 10,
        standard: 'ASHRAE 223P',
        semantic_id: 'http://qudt.org/vocab/quantitykind/Temperature',
        semantic_id_type: 'IRI'
      })
    ))
    // The datatype travelled as a number, never as undefined or ''.
    const body = api.post.mock.calls.find(([path]) => path === '/api/v1/metric-catalog')[1]
    expect(Number.isInteger(body.datatype)).toBe(true)
  })

  it('offers the 223P group under its standard, not under Local', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ASHRAE 223P' } })

    const groupSelect = screen.getByLabelText('Group')
    const bms = [...groupSelect.querySelectorAll('option')].find(o => o.value === 'BMS')
    expect(bms.closest('optgroup').label).toBe('ASHRAE 223P (1)')
  })
})

describe('Metric builder — semantic id', () => {
  it('infers the reference type from a pasted IRI', async () => {
    await openForm()
    fireEvent.change(semanticIdInput(), { target: { value: 'https://example.org/concept/Torque' } })
    expect(referenceTypeSelect().value).toBe('IRI')
  })

  it('holds no reference type without an id, which would export as a Reference with no key', async () => {
    await openForm()
    api.post.mockResolvedValue({})
    fireEvent.change(screen.getByLabelText('Data Item Type'), { target: { value: 'ANGLE' } })
    fireEvent.change(semanticIdInput(), { target: { value: '' } })

    expect(referenceTypeSelect().disabled).toBe(true)
    expect(referenceTypeSelect().value).toBe('')
    // Forced past the disabled select, a type still does not attach to the blank id.
    fireEvent.change(referenceTypeSelect(), { target: { value: 'IRDI' } })
    fireEvent.click(addMetricButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog',
      expect.objectContaining({ name: 'ANGLE', semantic_id: '', semantic_id_type: '' })
    ))
  })

  it('leaves a metric addable once it has an id', async () => {
    await openForm()
    fireEvent.change(screen.getByLabelText('Data Item Type'), { target: { value: 'ANGLE' } })
    await canBeAdded()
  })

  it('offers IRI, IRDI and ExpandedNodeId only', async () => {
    await openForm()
    expect([...referenceTypeSelect().querySelectorAll('option')].map(o => o.value))
      .toEqual(['', 'IRI', 'IRDI', 'ExpandedNodeId'])
  })

  it('says an Administrator can correct the id later with Edit, not that anyone can', async () => {
    await openForm()
    fireEvent.change(screen.getByLabelText('Data Item Type'), { target: { value: 'ANGLE' } })
    expect(namePreview().textContent).toMatch(/unlike the name, an Administrator can correct it later with Edit/)
  })

  it('retypes a prefilled IRI as an IRDI when an IRDI replaces it', async () => {
    // The shown type was the guess for the old id, so it follows the new one rather than staying
    // IRI beside an IRDI.
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    fireEvent.change(screen.getByLabelText('KPI'), { target: { value: 'AVAILABILITY' } })
    expect(referenceTypeSelect().value).toBe('IRI')

    fireEvent.change(semanticIdInput(), { target: { value: '0173-1#02-ABI218#003/0173-1#01-AGZ672#004' } })
    expect(referenceTypeSelect().value).toBe('IRDI')
  })

  it('stays addable when the operator clears the derived id entirely', async () => {
    // Unmapped must remain a legitimate state — nothing forces a semantic id on a metric.
    await openForm()
    fireEvent.change(screen.getByLabelText('Data Item Type'), { target: { value: 'ANGLE' } })
    fireEvent.change(semanticIdInput(), { target: { value: '' } })

    expect(semanticIdInput().value).toBe('')
    await canBeAdded()
  })
})

/**
 * The values a discrete metric may report. The schema builders copy them into `enum`, which a device
 * set to Enforce is held to, so the field refuses what the datatype cannot carry rather than storing
 * a list no reading could ever match.
 */
describe('Metric builder — permitted values', () => {
  const valuesInput = () => screen.getByRole('textbox', { name: 'Permitted Values' })

  const fillAngle = async (datatype) => {
    await openForm()
    api.post.mockResolvedValue({ metric_uuid: 'new' })
    fireEvent.change(screen.getByLabelText('Data Item Type'), { target: { value: 'ANGLE' } })
    fireEvent.change(datatypeSelect(), { target: { value: String(datatype) } })
  }

  it('sends the typed values as a list, repeats removed', async () => {
    await fillAngle(12)
    fireEvent.change(valuesInput(), { target: { value: 'READY, ACTIVE, , READY' } })
    fireEvent.click(addMetricButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog', expect.objectContaining({ name: 'ANGLE', permitted_values: ['READY', 'ACTIVE'] })
    ))
  })

  it('sends none for a blank field, which allows any value', async () => {
    await fillAngle(12)
    fireEvent.click(addMetricButton())
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog', expect.objectContaining({ permitted_values: null })
    ))
  })

  it('takes whole numbers for a Double, in one spelling, and refuses a fraction', async () => {
    await fillAngle(10)
    fireEvent.change(valuesInput(), { target: { value: '1.5' } })
    expect(screen.getByRole('alert').textContent).toMatch(/whole numbers\. "1\.5" is not one/)
    refusesToAdd(/whole numbers\. "1\.5" is not one/)

    fireEvent.change(valuesInput(), { target: { value: '0, 2.0, 02' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(addMetricButton())
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog', expect.objectContaining({ permitted_values: ['0', '2'] })
    ))
  })

  it('takes true and false for a Boolean, and nothing else', async () => {
    await fillAngle(11)
    fireEvent.change(valuesInput(), { target: { value: 'yes' } })
    expect(screen.getByRole('alert').textContent).toMatch(/true and false\. "yes" is neither/)

    fireEvent.change(valuesInput(), { target: { value: 'TRUE' } })
    fireEvent.click(addMetricButton())
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog', expect.objectContaining({ permitted_values: ['true'] })
    ))
  })

  it('waits for a datatype, since that decides what a value may be', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ASHRAE 223P' } })
    fireEvent.change(conceptSelect(), { target: { value: 'TemperatureSensor' } })
    expect(screen.queryByRole('textbox', { name: 'Permitted Values' })).toBeNull()

    fireEvent.change(datatypeSelect(), { target: { value: '12' } })
    expect(valuesInput()).toBeTruthy()
  })
})

describe('Edit Metric — permitted values', () => {
  const withValues = (values) => CATALOG.map(m => (m.metric_uuid === 'm2' ? { ...m, permitted_values: values } : m))

  const setup = async (catalog) => {
    api.get.mockImplementation((path) => Promise.resolve(
      path.startsWith('/api/v1/metric-catalog') ? catalog
        : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))
    const showToast = vi.fn()
    render(<MetricsTab showToast={showToast} hasPermission={() => true} />)
    await waitForCatalog()
    return showToast
  }

  const openEdit = (name) => {
    selectMetric(catalogTable(), name)
    fireEvent.click(drawerButton('Edit'))
    return within(document.querySelector('.modal'))
  }

  it('shows them in the drawer', async () => {
    await setup(withValues(['READY', 'ACTIVE']))
    const inDrawer = selectMetric(catalogTable(), 'Controller/EXECUTION')
    expect(inDrawer.getByText('READY, ACTIVE')).toBeTruthy()
  })

  it('sends only the values when only they change, and says so', async () => {
    api.put.mockResolvedValue({ id: 'm2' })
    const showToast = await setup(withValues(['READY', 'ACTIVE']))
    const modal = openEdit('Controller/EXECUTION')
    const field = modal.getByRole('textbox', { name: 'Permitted Values' })
    expect(field.value).toBe('READY, ACTIVE')
    refusesToSave(modal, 'Nothing has changed.')

    fireEvent.change(field, { target: { value: 'READY, ACTIVE, STOPPED' } })
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledWith(
      '/api/v1/metric-catalog/m2', { permitted_values: ['READY', 'ACTIVE', 'STOPPED'] }
    ))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      "Permitted values of 'Controller/EXECUTION' saved", 'success', { to: metricUrl('m2') }
    ))
  })

  it('clears them to none, which allows any value', async () => {
    api.put.mockResolvedValue({ id: 'm2' })
    const showToast = await setup(withValues(['READY']))
    const modal = openEdit('Controller/EXECUTION')
    fireEvent.change(modal.getByRole('textbox', { name: 'Permitted Values' }), { target: { value: '' } })
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/v1/metric-catalog/m2', { permitted_values: null }))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/cleared; it may report any value/), 'success', expect.anything()))
  })

  it('sends the pair and the values together when both change', async () => {
    api.put.mockResolvedValue({ id: 'm2' })
    const showToast = await setup(withValues(null))
    const modal = openEdit('Controller/EXECUTION')
    fireEvent.change(modal.getByRole('textbox', { name: /Semantic ID/ }), { target: { value: 'urn:example:execution' } })
    fireEvent.change(modal.getByRole('textbox', { name: 'Permitted Values' }), { target: { value: 'READY' } })
    fireEvent.click(modal.getByRole('button', { name: 'Save Metric' }))

    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/api/v1/metric-catalog/m2', {
      semantic_id: 'urn:example:execution', semantic_id_type: 'IRI', permitted_values: ['READY']
    }))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("Metric 'Controller/EXECUTION' saved", 'success', expect.anything()))
  })

  it('never counts an untouched field as an edit, even when a stored value holds a comma', async () => {
    await setup(withValues(['A,B']))
    const modal = openEdit('Controller/EXECUTION')
    refusesToSave(modal, 'Nothing has changed.')
  })

  it('refuses a value the datatype cannot carry', async () => {
    await setup(CATALOG)
    const modal = openEdit('safety_interlock')
    fireEvent.change(modal.getByRole('textbox', { name: 'Permitted Values' }), { target: { value: 'maybe' } })

    expect(modal.getByRole('alert').textContent).toMatch(/"maybe" is neither/)
    refusesToSave(modal, /"maybe" is neither/)
  })
})

describe('Metric builder — MTConnect semantic id derivation', () => {
  const typePicker = () => screen.getByLabelText('Data Item Type')

  it('derives the data item type vocabulary id, in the local namespace', async () => {
    await openForm()
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'Axes' } })

    expect(semanticIdInput().value).toBe('https://aber.local/semantics/mtconnect/v2.0/DataItemType/ANGLE')
    expect(referenceTypeSelect().value).toBe('IRI')
  })

  it('derives nothing until a type is chosen', async () => {
    // With only a group picked the composed name is `Axes`, which names a group, not a metric.
    await openForm()
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'Axes' } })
    expect(semanticIdInput().value).toBe('')
  })

  it('keeps the concept id as the rest of the name is filled in', async () => {
    // The instance names the data item, not the concept: Axes/C/ANGLE and Axes/A/ANGLE share one
    // id, which is what lets a consumer group them (#457).
    await openForm()
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    expect(semanticIdInput().value).toBe('https://aber.local/semantics/mtconnect/v2.0/DataItemType/ANGLE')

    fireEvent.change(screen.getByPlaceholderText('e.g. C'), { target: { value: 'C' } })
    expect(semanticIdInput().value).toBe('https://aber.local/semantics/mtconnect/v2.0/DataItemType/ANGLE')
  })

  it('derives nothing for a custom type, which no vocabulary defines', async () => {
    await openForm()
    fireEvent.change(typePicker(), { target: { value: '__custom__' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. VIBRATION_RMS'), { target: { value: 'VIBRATION_RMS' } })

    expect(within(namePreview()).getByText('VIBRATION_RMS')).toBeTruthy()
    expect(semanticIdInput().value).toBe('')
    expect(referenceTypeSelect().value).toBe('')
  })

  it('stops deriving once the operator types their own', async () => {
    // A derivation that overwrote a hand-entered crosswalk on the next keystroke would be worse
    // than no prefill at all.
    await openForm()
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    fireEvent.change(semanticIdInput(), { target: { value: '0173-1#02-AAO677#002' } })
    expect(referenceTypeSelect().value).toBe('IRDI')

    fireEvent.change(screen.getByPlaceholderText('e.g. C'), { target: { value: 'C' } })
    expect(semanticIdInput().value).toBe('0173-1#02-AAO677#002')
  })

  it('does not derive for the other standards, which bring their own', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'OPC UA' } })
    expect(semanticIdInput().value).toBe('')

    fireEvent.change(
      screen.getByLabelText('Data Point'),
      { target: { value: 'OPC 40010 Robotics::ActualPosition' } }
    )
    expect(semanticIdInput().value).toBe('nsu=http://opcfoundation.org/UA/Robotics/;i=16662')
  })
})

/**
 * The suggestion is what the metric's own standard gives it. It shows until the operator replaces
 * it and Use suggested brings it back. The latch users hit: touching Reference Type or the field
 * before choosing a type ended the derivation until Cancel, so the form suggested nothing.
 */
describe('Metric builder — the suggested semantic id', () => {
  const ACCELERATION_ID = 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/ACCELERATION'
  const ANGLE_ID = 'https://aber.local/semantics/mtconnect/v2.0/DataItemType/ANGLE'
  const ECLASS = '0173-1#02-AAO677#002'
  const groupSelect = () => screen.getByLabelText('Group')
  const typePicker = () => screen.getByLabelText('Data Item Type')
  const chooseActuatorAcceleration = () => {
    fireEvent.change(groupSelect(), { target: { value: 'Actuator' } })
    fireEvent.change(typePicker(), { target: { value: 'ACCELERATION' } })
  }

  it('suggests the data item type id after IRI was chosen over an empty field', async () => {
    await openForm()
    // Disabled while the id is blank, so only a forced change reaches it now.
    expect(referenceTypeSelect().disabled).toBe(true)
    fireEvent.change(referenceTypeSelect(), { target: { value: 'IRI' } })
    chooseActuatorAcceleration()

    expect(semanticIdInput().value).toBe(ACCELERATION_ID)
    expect(referenceTypeSelect().value).toBe('IRI')
    await canBeAdded()
  })

  it('suggests it after a keystroke in the field that was then deleted', async () => {
    await openForm()
    fireEvent.change(semanticIdInput(), { target: { value: 'h' } })
    fireEvent.change(semanticIdInput(), { target: { value: '' } })
    chooseActuatorAcceleration()

    expect(semanticIdInput().value).toBe(ACCELERATION_ID)
  })

  it('marks the suggestion while it is shown, with nothing to restore', async () => {
    await openForm()
    chooseActuatorAcceleration()

    expect(tooltipOf(screen.getByText('Suggested'))).toMatch(/ACCELERATION data item type's id/)
    expect(useSuggestedButton()).toBeNull()
  })

  it('puts the suggestion back with Use suggested once the operator has replaced it', async () => {
    await openForm()
    chooseActuatorAcceleration()
    fireEvent.change(semanticIdInput(), { target: { value: ECLASS } })
    expect(screen.queryByText('Suggested')).toBeNull()

    fireEvent.click(useSuggestedButton())

    expect(semanticIdInput().value).toBe(ACCELERATION_ID)
    expect(referenceTypeSelect().value).toBe('IRI')
    expect(useSuggestedButton()).toBeNull()
  })

  it('offers Use suggested after the suggestion was cleared, which stays legitimate until then', async () => {
    await openForm()
    chooseActuatorAcceleration()
    fireEvent.change(semanticIdInput(), { target: { value: '' } })

    fireEvent.click(useSuggestedButton())
    expect(semanticIdInput().value).toBe(ACCELERATION_ID)
    fireEvent.change(semanticIdInput(), { target: { value: '' } })
    await canBeAdded()
  })

  it('keeps a typed id across a change of type, and suggests the new type', async () => {
    // A hand-entered crosswalk is never overwritten; the new type's id is one click away.
    await openForm()
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    fireEvent.change(semanticIdInput(), { target: { value: ECLASS } })
    chooseActuatorAcceleration()

    expect(semanticIdInput().value).toBe(ECLASS)
    expect(referenceTypeSelect().value).toBe('IRDI')
    fireEvent.click(useSuggestedButton())
    expect(semanticIdInput().value).toBe(ACCELERATION_ID)
  })

  it('follows the type again once the suggestion is restored', async () => {
    await openForm()
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    fireEvent.change(semanticIdInput(), { target: { value: ECLASS } })
    fireEvent.click(useSuggestedButton())
    expect(semanticIdInput().value).toBe(ANGLE_ID)

    fireEvent.change(typePicker(), { target: { value: 'ACCELERATION' } })
    expect(semanticIdInput().value).toBe(ACCELERATION_ID)
  })

  it('restores the id an ISO 22400 KPI carries', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    fireEvent.change(screen.getByLabelText('KPI'), { target: { value: 'AVAILABILITY' } })
    fireEvent.change(semanticIdInput(), { target: { value: 'urn:example:availability' } })

    fireEvent.click(useSuggestedButton())
    expect(semanticIdInput().value).toBe('https://aber.local/semantics/iso22400/AVAILABILITY')
  })

  it('suggests nothing for a Custom metric, and posts its blank id as blank', async () => {
    // An invented id would only restate the name, and would hide the metric from the unmapped count.
    await openForm()
    api.post.mockResolvedValue({})
    fireEvent.change(standardSelect(), { target: { value: '' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. VIBRATION_RMS'), { target: { value: 'VIBRATION_RMS' } })

    expect(semanticIdInput().value).toBe('')
    expect(screen.queryByText('Suggested')).toBeNull()
    expect(useSuggestedButton()).toBeNull()
    fireEvent.click(addMetricButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog',
      expect.objectContaining({ name: 'VIBRATION_RMS', standard: '', semantic_id: '', semantic_id_type: '' })
    ))
  })
})

/**
 * Every concept the platform holds an id for can be chosen rather than typed: the four vocabularies
 * and the IDTA template elements, which the AAS exporter matches by semantic id, so a typo there
 * fails silently.
 */
describe('Metric builder — choosing a semantic id from the vocabularies', () => {
  const MANUFACTURER_NAME = '0112/2///61987#ABA565#009'
  const openSearch = () => fireEvent.click(screen.getByRole('button', { name: 'Search Vocabularies' }))
  const search = (text) =>
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the vocabularies and templates' }), { target: { value: text } })
  const options = () => within(screen.getByRole('list', { name: 'Matching concepts' })).getAllByRole('button')
  const typePicker = () => screen.getByLabelText('Data Item Type')

  it('lists matches from every source with their standard and id', async () => {
    await openForm()
    openSearch()
    search('manufacturer')

    const listed = options().map(o => o.textContent)
    expect(listed.some(t => t.includes('ManufacturerName') && t.includes('IDTA Digital Nameplate 3.0') && t.includes(MANUFACTURER_NAME))).toBe(true)
    expect(listed.some(t => t.includes('Manufacturer') && t.includes('OPC UA') && t.includes('nsu=http://opcfoundation.org/UA/Machinery/;i=6002'))).toBe(true)
  })

  it('sets the id and the reference type the template records, and closes', async () => {
    await openForm()
    openSearch()
    search('ManufacturerName')
    fireEvent.click(options()[0])

    expect(semanticIdInput().value).toBe(MANUFACTURER_NAME)
    expect(referenceTypeSelect().value).toBe('IRDI')
    expect(screen.queryByRole('textbox', { name: 'Search the vocabularies and templates' })).toBeNull()
  })

  it('says what a cross-standard choice costs, and keeps the metric MTConnect', async () => {
    await openForm()
    api.post.mockResolvedValue({})
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    openSearch()
    expect(screen.getByText(/A metric carries one semantic id: another standard's concept replaces the MTConnect one/)).toBeTruthy()
    search('ManufacturerName')
    fireEvent.click(options()[0])

    expect(screen.getByRole('note').textContent)
      .toMatch(/ManufacturerName comes from IDTA Digital Nameplate 3\.0\. A metric carries\s+one semantic id, so it replaces any MTConnect id; the metric stays MTConnect/)
    expect(useSuggestedButton()).toBeTruthy()
    fireEvent.click(addMetricButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-catalog',
      expect.objectContaining({
        name: 'ANGLE', standard: 'MTConnect', semantic_id: MANUFACTURER_NAME, semantic_id_type: 'IRDI'
      })
    ))
  })

  it('makes no cost note for the metric\'s own concept, which is its suggestion', async () => {
    await openForm()
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    fireEvent.change(semanticIdInput(), { target: { value: '' } })
    openSearch()
    search('ANGLE')
    fireEvent.click(options()[0])

    expect(semanticIdInput().value).toBe('https://aber.local/semantics/mtconnect/v2.0/DataItemType/ANGLE')
    expect(screen.getByText('Suggested')).toBeTruthy()
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('maps a Custom metric to a standard concept without minting one', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: '' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. VIBRATION_RMS'), { target: { value: 'VIBRATION_RMS' } })
    openSearch()
    search('availability')
    fireEvent.click(options()[0])

    expect(semanticIdInput().value).toBe('https://aber.local/semantics/iso22400/AVAILABILITY')
    expect(referenceTypeSelect().value).toBe('IRI')
    // A local extension has no standard of its own for the choice to replace.
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('offers no 223P concept, since a class names equipment rather than a reading', async () => {
    await openForm()
    openSearch()
    search('TemperatureSensor')

    expect(screen.queryByRole('list', { name: 'Matching concepts' })).toBeNull()
    expect(screen.getByText(/Nothing matches “TemperatureSensor”/)).toBeTruthy()

    search('hasProperty')
    expect(screen.getByText(/Nothing matches “hasProperty”/)).toBeTruthy()
  })

  it('keeps free text: an id no source holds is typed as before', async () => {
    await openForm()
    openSearch()
    fireEvent.click(screen.getByRole('button', { name: 'Close Search' }))
    fireEvent.change(semanticIdInput(), { target: { value: 'urn:example:torque' } })

    expect(semanticIdInput().value).toBe('urn:example:torque')
    expect(referenceTypeSelect().value).toBe('IRI')
  })

  it('reads each reference table once per visit, not again after a change to the catalog', async () => {
    await openForm()
    api.post.mockResolvedValue({})
    fireEvent.change(typePicker(), { target: { value: 'ANGLE' } })
    fireEvent.click(addMetricButton())
    await waitFor(() => expect(api.get.mock.calls.filter(([p]) => p === '/api/v1/metric-catalog').length).toBe(2))

    for (const table of ['/api/v1/mtconnect-vocabulary', '/api/v1/idta-submodel-templates']) {
      expect(api.get.mock.calls.filter(([p]) => p === table)).toHaveLength(1)
    }
  })
})

describe('Metric Catalog table — standard and semantic id columns', () => {
  it('shows the standard a metric was named from, and names the absence of one', async () => {
    renderTab()
    await waitForCatalog()

    const mtconnectRow = screen.getByText('Axes/DISPLACEMENT').closest('tr')
    expect(within(mtconnectRow).getByText('MTConnect')).toBeTruthy()

    const localRow = screen.getByText('safety_interlock').closest('tr')
    expect(within(localRow).getAllByText('Local extension').length).toBeGreaterThan(0)
    // The Standard column is the one place a local extension is marked: nothing follows its name.
    expect(localRow.querySelector('td:first-child').textContent).toBe('safety_interlock')
  })

  it('renders an unmapped metric as a dash rather than an empty cell', async () => {
    renderTab()
    await waitForCatalog()

    const row = screen.getByText('Axes/DISPLACEMENT').closest('tr')
    expect(row.querySelectorAll('td')[5]).toHaveTextContent(/^—$/)
  })

  it('renders a semantic id as a copyable value that keeps its end', async () => {
    const mapped = [{
      metric_uuid: 'm5', name: 'OEE/AVAILABILITY', metric_group: 'OEE', datatype: 10,
      category: 'SAMPLE', units: 'PERCENT', standard: 'ISO 22400', deprecated: false,
      semantic_id: 'https://aber.local/semantics/iso22400/AVAILABILITY',
      semantic_id_type: 'IRI'
    }]
    api.get.mockImplementation((path) =>
      Promise.resolve(path.startsWith('/api/v1/metric-catalog')
        ? mapped
        : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))

    renderTab()
    const catalog = () => within(catalogTable())
    // Groups start collapsed, so the row has to be revealed before it can be read.
    await waitForCatalog()
    await waitFor(() => expect(catalog().getByText('OEE/AVAILABILITY')).toBeTruthy())

    const row = catalog().getByText('OEE/AVAILABILITY').closest('tr')
    const chip = within(row).getByRole('button', { name: /Copy semantic id \(IRI\)/ })
    // Cut in the middle: every id shares the prefix, so the end is what tells two apart.
    expect(chip.querySelector('.copyable-id-tail').textContent).toBe('cs/iso22400/AVAILABILITY')
  })

  it('writes Standard, Category and Datatype as plain text in the row\'s one meta style', async () => {
    renderTab()
    await waitForCatalog()

    const row = screen.getByText('Axes/DISPLACEMENT').closest('tr')
    expect(row.querySelector('.badge')).toBeNull()
    for (const text of ['MTConnect', 'SAMPLE', 'Double', 'mm (MILLIMETER)']) {
      expect(within(row).getByText(text).closest('td')).toHaveClass('cell-meta')
    }
  })

  it('shares one fixed column set between the two tabs', async () => {
    renderTab()
    await waitForCatalog()

    // A col's width class; its `fit-N` step is held by tablesFitTheirCards.test.jsx.
    const cols = (table) => [...table.querySelectorAll(':scope > colgroup > col')]
      .map(c => [...c.classList].filter(k => !k.startsWith('fit-')).join(' '))
    const catalogCols = cols(catalogTable())
    const deprecatedCols = cols(cardTable('Deprecated Metrics'))
    expect(catalogCols).toHaveLength(7)
    expect(deprecatedCols.slice(0, 7)).toEqual(catalogCols)
    expect(deprecatedCols[7]).toBe('metric-col-superseded')
    // Fixed layout: the widths come from the colgroup, not from the rows that happen to be open.
    expect(APP_CSS).toMatch(/\n\.metric-table \{ table-layout: fixed;/)
    for (const c of catalogCols.filter(Boolean)) {
      expect(APP_CSS).toMatch(new RegExp(`\\n\\.${c} \\{ width: \\d+px; \\}`))
    }
  })
})

describe('Vocabulary handover — arriving from the Vocabulary page', () => {
  // The panel lives on the Vocabulary page (see VocabularyTab.test.jsx). This page owns the rule
  // that turns a vocabulary row into a metric, so the handover is resolved here.
  const renderWith = (entry, onConsume = vi.fn()) => render(
    <MetricsTab
      showToast={vi.fn()}
      hasPermission={() => true}
      pendingVocabularyEntry={entry}
      onConsumeVocabularyEntry={onConsume}
    />
  )

  it('opens the dialog on an ISO 22400 KPI, resolved from its name', async () => {
    renderWith({ standard: 'ISO 22400', name: 'AVAILABILITY' })
    await waitForCatalog()

    expect(standardSelect().value).toBe('ISO 22400')
    expect(semanticIdInput().value).toBe('https://aber.local/semantics/iso22400/AVAILABILITY')
    expect(within(namePreview()).getByText('OEE/AVAILABILITY')).toBeTruthy()
  })

  it('opens the dialog on an OPC UA point, resolved from spec and name together', async () => {
    renderWith({ standard: 'OPC UA', companionSpec: 'OPC 40010 Robotics', name: 'ActualPosition' })
    await waitForCatalog()

    expect(standardSelect().value).toBe('OPC UA')
    expect(within(namePreview()).getByText('MotionDevice/ActualPosition')).toBeTruthy()
  })

  it('opens the dialog on an MTConnect data item type', async () => {
    renderWith({ standard: 'MTConnect', type: 'ANGLE' })
    await waitForCatalog()

    expect(standardSelect().value).toBe('MTConnect')
  })

  it('opens the dialog on a 223P concept and waits for a datatype before it can be added', async () => {
    // The path #455 was found on: the form arrived filled, showed "Double", and posted no datatype.
    renderWith({ standard: 'ASHRAE 223P', name: 'TemperatureSensor' })
    await waitForCatalog()

    expect(standardSelect().value).toBe('ASHRAE 223P')
    expect(conceptSelect().value).toBe('TemperatureSensor')
    expect(within(namePreview()).getByText('BMS/TemperatureSensor')).toBeTruthy()
    // Use starts a metric under the 223P group; the class is not adopted as its id.
    expect(semanticIdInput().value).toBe('')
    expect(datatypeSelect().value).toBe('')
    refusesToAdd('Choose a Sparkplug datatype')

    fireEvent.change(datatypeSelect(), { target: { value: '12' } })
    await canBeAdded()
  })

  it('consumes the handover so returning here later does not reopen the dialog', async () => {
    const onConsume = vi.fn()
    renderWith({ standard: 'ISO 22400', name: 'AVAILABILITY' }, onConsume)
    await waitForCatalog()

    await waitFor(() => expect(onConsume).toHaveBeenCalled())
  })

  it('ignores an entry naming something no vocabulary has', async () => {
    // A stale handover -- a KPI removed between pages -- must not open a form half-filled with
    // whatever survived, which is what applying an unresolved entry would do.
    renderWith({ standard: 'ISO 22400', name: 'NO_SUCH_KPI' })
    await waitForCatalog()

    expect(screen.queryByText(/Devices will publish this metric as/)).toBeNull()
  })
})

// The Group picker follows the Standard selector: offering ISO 22400's KPI families under MTConnect
// invites a group that contradicts the metric's provenance, and `standard` is what an AAS export
// reads to choose a namespace.
describe('Add Metric — Group picker follows the Standard', () => {
  const openForm = async () => {
    renderTab()
    await waitForCatalog()
    fireEvent.click(screen.getByRole('button', { name: /Add Metric/ }))
  }
  const groupSelect = () => screen.getByLabelText('Group')
  // The catalog table also has a Standard column header, so match the form control's own text.
  const standardSelect = () => screen.getByLabelText('Standard')
  const groupNames = () =>
    [...groupSelect().querySelectorAll('option')].map(o => o.textContent)

  it('offers MTConnect groups and local ones, but not another standard\'s', async () => {
    await openForm()

    expect(groupNames()).toContain('Axes')
    expect(groupNames()).toContain('Hydraulic')   // local: always available
    expect(groupNames()).not.toContain('OEE')
    expect(groupNames()).not.toContain('Machine')
  })

  it('swaps the options when the standard changes', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })

    expect(groupNames()).toContain('OEE')
    expect(groupNames()).toContain('Hydraulic')
    expect(groupNames()).not.toContain('Axes')
  })

  it('leaves only local groups for a custom metric', async () => {
    await openForm()
    fireEvent.change(standardSelect(), { target: { value: '' } })

    expect(groupNames()).toContain('Hydraulic')
    expect(groupNames()).not.toContain('Axes')
    expect(groupNames()).not.toContain('OEE')
  })

  // Without this the selected group survives into a standard that does not offer it: the select
  // renders blank while the composed name keeps the old prefix.
  it('clears a group the new standard does not offer', async () => {
    await openForm()
    fireEvent.change(groupSelect(), { target: { value: 'Axes' } })
    expect(groupSelect().value).toBe('Axes')

    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    expect(groupSelect().value).toBe('')
  })

  it('keeps a group the new standard still offers', async () => {
    await openForm()
    fireEvent.change(groupSelect(), { target: { value: 'Hydraulic' } })

    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    // Local groups appear under every standard, so re-picking would be pointless friction.
    expect(groupSelect().value).toBe('Hydraulic')
  })

  it('records the standard on a group it registers, so the group files under it', async () => {
    // api.js used to drop `standard` here, so every group created through this form landed as
    // Local -- invisible while the picker merely bucketed, wrong once it filters.
    await openForm()
    api.post.mockResolvedValue({})

    fireEvent.change(groupSelect(), { target: { value: '__new__' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. Hydraulic'), { target: { value: 'Coolant' } })
    fireEvent.change(screen.getByLabelText('Data Item Type'), { target: { value: 'ANGLE' } })
    fireEvent.click(addMetricButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      '/api/v1/metric-groups',
      expect.objectContaining({ name: 'Coolant', standard: 'MTConnect' })
    ))
  })
})

/**
 * Sorting by a column (#801). The catalog sorts inside each group, the groups keeping their order;
 * the Deprecated Metrics tab adds Superseded By. A column sorts on what its cell shows: a datatype
 * by its name, a local extension as "Local extension", a replacement by its name, and a "—" last.
 */
describe('Metrics — sorting by a column (#801)', () => {
  // Datatype codes in another order from their names: 3 Int32, 7 UInt32, 10 Double, 11 Boolean,
  // 12 String.
  const SORT_CATALOG = [
    { metric_uuid: 's1', name: 'Spindle/SPEED', metric_group: 'Spindle', datatype: 10, units: 'REVOLUTION/MINUTE', standard: 'MTConnect', deprecated: false },
    { metric_uuid: 's2', name: 'Spindle/LOAD', metric_group: 'Spindle', datatype: 3, units: 'PERCENT', standard: null, deprecated: false },
    { metric_uuid: 's3', name: 'Spindle/STATE', metric_group: 'Spindle', datatype: 12, units: null, standard: 'ISO 22400', deprecated: false },
    { metric_uuid: 's4', name: 'Spindle/ENABLED', metric_group: 'Spindle', datatype: 11, units: null, standard: 'OPC UA', deprecated: false },
    { metric_uuid: 'a1', name: 'Axes/POSITION', metric_group: 'Axes', datatype: 12, standard: 'MTConnect', deprecated: false },
    { metric_uuid: 'a2', name: 'Axes/ANGLE', metric_group: 'Axes', datatype: 10, standard: 'MTConnect', deprecated: false },
    { metric_uuid: 'u1', name: 'counter', metric_group: null, datatype: 7, standard: null, deprecated: false },
    { metric_uuid: 'u2', name: 'alarm', metric_group: null, datatype: 11, standard: null, deprecated: false },
    // The replacements' uuids sort the other way from their names (s1 Spindle/SPEED, u2 alarm).
    { metric_uuid: 'd3', name: 'old_three', metric_group: null, datatype: 10, deprecated: true, superseded_by: null },
    { metric_uuid: 'd1', name: 'old_one', metric_group: null, datatype: 10, deprecated: true, superseded_by: 's1' },
    { metric_uuid: 'd2', name: 'old_two', metric_group: null, datatype: 10, deprecated: true, superseded_by: 'u2' }
  ]

  const withSortCatalog = () => api.get.mockImplementation((path) =>
    Promise.resolve(path.startsWith('/api/v1/metric-catalog')
      ? SORT_CATALOG
      : (routes[Object.keys(routes).find(r => path.startsWith(r))] || [])))

  /** The metric names the table on show lists, in order, group header rows left out. */
  const listed = () =>
    [...document.querySelector('.card table').querySelectorAll('tbody tr:not(.table-group-row) td:first-child .mono')]
      .map(el => el.textContent)
  const sortBy = (name) => fireEvent.click(screen.getByRole('button', { name }))
  const header = (name) => screen.getByRole('columnheader', { name })
  const sortInAddress = () => new URLSearchParams(window.location.search).get('sort')

  it('sorts the catalog by Datatype\'s name inside each group, the groups keeping their order either way', async () => {
    withSortCatalog()
    renderTab()
    await waitForCatalog()
    expect(listed()).toEqual([
      'Axes/ANGLE', 'Axes/POSITION',
      'Spindle/ENABLED', 'Spindle/LOAD', 'Spindle/SPEED', 'Spindle/STATE',
      'alarm', 'counter'
    ])

    sortBy('Datatype')
    // Boolean, Double, Int32, String: by the code, Int32 would lead the Spindle group.
    expect(listed()).toEqual([
      'Axes/ANGLE', 'Axes/POSITION',
      'Spindle/ENABLED', 'Spindle/SPEED', 'Spindle/LOAD', 'Spindle/STATE',
      'alarm', 'counter'
    ])
    expect(header('Datatype')).toHaveAttribute('aria-sort', 'ascending')
    expect(sortInAddress()).toBe('datatype')

    sortBy('Datatype')
    expect(listed()).toEqual([
      'Axes/POSITION', 'Axes/ANGLE',
      'Spindle/STATE', 'Spindle/LOAD', 'Spindle/SPEED', 'Spindle/ENABLED',
      'counter', 'alarm'
    ])
    expect(header('Datatype')).toHaveAttribute('aria-sort', 'descending')
    expect(sortInAddress()).toBe('-datatype')
    expect([...catalogTable().querySelectorAll('.table-group-label')].map(el => el.textContent))
      .toEqual(['Axes', 'Spindle', 'Ungrouped'])
  })

  it('sorts a local extension under its label rather than last, and a metric with no units last either way', async () => {
    withSortCatalog()
    renderTab()
    await waitForCatalog()
    const spindle = () => listed().filter(name => name.startsWith('Spindle/'))

    sortBy('Standard')
    expect(spindle()).toEqual(['Spindle/STATE', 'Spindle/LOAD', 'Spindle/SPEED', 'Spindle/ENABLED'])
    sortBy('Standard')
    expect(spindle()).toEqual(['Spindle/ENABLED', 'Spindle/SPEED', 'Spindle/LOAD', 'Spindle/STATE'])

    // ENABLED and STATE have no units, and keep their default order below the others.
    sortBy('Units')
    expect(spindle()).toEqual(['Spindle/LOAD', 'Spindle/SPEED', 'Spindle/ENABLED', 'Spindle/STATE'])
    expect(header('Standard')).not.toHaveAttribute('aria-sort')
    sortBy('Units')
    expect(spindle()).toEqual(['Spindle/SPEED', 'Spindle/LOAD', 'Spindle/ENABLED', 'Spindle/STATE'])
  })

  it('sorts Deprecated Metrics by the replacement\'s name, not its uuid, with a metric that names none last either way', async () => {
    withSortCatalog()
    renderTab()
    await waitFor(() => expect(cardTable('Deprecated Metrics')).toBeTruthy())
    expect(listed()).toEqual(['old_three', 'old_one', 'old_two'])

    sortBy('Superseded By')
    expect(listed()).toEqual(['old_two', 'old_one', 'old_three'])
    expect(header('Superseded By')).toHaveAttribute('aria-sort', 'ascending')
    expect(window.location.pathname).toBe('/metrics/deprecated')
    expect(sortInAddress()).toBe('superseded_by')

    sortBy('Superseded By')
    expect(listed()).toEqual(['old_one', 'old_two', 'old_three'])
    expect(header('Superseded By')).toHaveAttribute('aria-sort', 'descending')
    expect(sortInAddress()).toBe('-superseded_by')
  })

  it('opens Deprecated Metrics sorted when the address names a sort, which the hidden catalog table leaves in place', async () => {
    // Superseded By is not a column of the catalog, whose table is not on show.
    withSortCatalog()
    window.history.replaceState(null, '', '/metrics/deprecated?sort=-superseded_by')
    renderTab()

    await waitFor(() => expect(listed()).toEqual(['old_one', 'old_two', 'old_three']))
    expect(tabLink('Deprecated Metrics')).toHaveAttribute('aria-current', 'page')
    expect(header('Superseded By')).toHaveAttribute('aria-sort', 'descending')
    expect(window.location.pathname + window.location.search).toBe('/metrics/deprecated?sort=-superseded_by')
  })
})

/** #1349: a metric's drawer shows its UUID and opens its Audit Trail, and the search takes a UUID. */
describe('a metric\'s id', () => {
  it('is in the drawer, mono and copyable, as a device\'s or a schema\'s is', async () => {
    renderTab()
    await waitForCatalog()
    selectMetric(catalogTable(), 'Controller/EXECUTION')
    const label = [...drawer().querySelectorAll('.context-panel-fields dt')].find(dt => dt.textContent.trim() === 'Metric UUID')
    expect(label).toBeTruthy()
    // CopyableId draws the id in its own mono chip, with a copy button.
    const value = label.nextElementSibling
    expect(value).toHaveTextContent('m2')
    expect(within(value).getByRole('button', { name: /copy/i })).toBeInTheDocument()
  })

  it('opens the Audit Trail filtered to the metric, on both tabs', async () => {
    renderTab()
    await waitForCatalog()
    selectMetric(catalogTable(), 'Controller/EXECUTION')
    expect(within(drawer()).getByRole('link', { name: /View in Audit Trail/ }))
      .toHaveAttribute('href', '/audit-trail?search=m2&type=METRIC')
    selectMetric(cardTable('Deprecated Metrics'), 'temperature')
    expect(within(drawer()).getByRole('link', { name: /View in Audit Trail/ }))
      .toHaveAttribute('href', '/audit-trail?search=m9&type=METRIC')
  })

  it('offers no View in Audit Trail to a reader who may not open the Audit Trail', async () => {
    renderTab({ hasPermission: (p) => p !== PERMISSION_UUIDS.AUDIT_TRAIL_READ })
    await waitForCatalog()
    selectMetric(catalogTable(), 'Controller/EXECUTION')
    expect(within(drawer()).queryByRole('link', { name: /View in Audit Trail/ })).toBeNull()
  })

  it('finds a metric by its UUID in the catalog\'s search', async () => {
    renderTab()
    await waitForCatalog()
    const search = screen.getByLabelText('Search the metric catalog')
    expect(search).toHaveAttribute('placeholder', 'Search name or UUID…')
    fireEvent.change(search, { target: { value: 'M3' } })
    await waitFor(() => expect(within(catalogTable()).getByText('Controller/FIRMWARE')).toBeInTheDocument())
    expect(within(catalogTable()).queryByText('Controller/EXECUTION')).toBeNull()
    expect(within(catalogTable()).queryByText('Axes/DISPLACEMENT')).toBeNull()
  })
})

describe('Add Metric: Reference Type says why it waits for an id', () => {
  it('is a control with its reason in words beside it, until there is an id', async () => {
    await openForm()
    expect(semanticIdInput().value).toBe('')
    expect(referenceTypeSelect()).toBeDisabled()
    const column = referenceTypeSelect().closest('.metric-form-row')
    expect(column.textContent).toContain('Needs a semantic id first.')
    fireEvent.change(semanticIdInput(), { target: { value: 'https://example.org/term' } })
    expect(referenceTypeSelect()).toBeEnabled()
    expect(screen.queryByText('Needs a semantic id first.')).toBeNull()
  })
})

describe('Add Metric: Units is a label where the type takes none', () => {
  const unitsFacts = () => [...document.querySelectorAll('.static-field')]
    .find(el => el.querySelector('.form-label')?.textContent === 'Units')
  const chooseType = (value) => fireEvent.change(screen.getByLabelText(/Data Item Type/), { target: { value } })

  it('is a select for a SAMPLE, which carries a unit', async () => {
    await openForm()
    chooseType('ANGLE')
    expect(screen.getByRole('combobox', { name: 'Units' })).toBeEnabled()
    expect(unitsFacts()).toBeUndefined()
  })

  it('reads None as text for an EVENT, with the reason, and offers no greyed select', async () => {
    await openForm()
    chooseType('EXECUTION')
    expect(screen.queryByRole('combobox', { name: 'Units' })).toBeNull()
    expect(document.getElementById('metric-units')).toBeNull()
    const facts = unitsFacts()
    expect(facts).toBeDefined()
    expect(facts.textContent).toContain('None')
    expect(facts.textContent).toContain('Only a SAMPLE data item has a unit; this type\'s category is EVENT.')
  })

  it('goes back to asking for a type when the type is cleared', async () => {
    await openForm()
    chooseType('EXECUTION')
    fireEvent.change(screen.getByLabelText(/Data Item Type/), { target: { value: '' } })
    expect(unitsFacts().textContent).toContain('Choose a Data Item Type first')
  })

  it('says to choose a type first while none is chosen', async () => {
    await openForm()
    expect(unitsFacts().textContent).toContain('Choose a Data Item Type first.')
  })

  it('brings the select back when the type changes to a SAMPLE, and is a select for another standard', async () => {
    await openForm()
    chooseType('EXECUTION')
    expect(unitsFacts()).toBeDefined()
    chooseType('ANGLE')
    expect(unitsFacts()).toBeUndefined()
    expect(screen.getByRole('combobox', { name: 'Units' })).toBeInTheDocument()
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    expect(screen.getByRole('combobox', { name: 'Units' })).toBeEnabled()
  })

  it('adds an EVENT metric with no unit', async () => {
    api.post.mockResolvedValue({ metric_uuid: 'new' })
    await openForm()
    chooseType('EXECUTION')
    fireEvent.click(addMetricButton())
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog', expect.objectContaining({ category: 'EVENT', units: '' })))
  })

  it('adds a SAMPLE metric with its category and unit', async () => {
    api.post.mockResolvedValue({ metric_uuid: 'new' })
    await openForm()
    chooseType('ANGLE')
    fireEvent.change(screen.getByRole('combobox', { name: 'Units' }), { target: { value: 'MILLIMETER' } })
    fireEvent.click(addMetricButton())
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog', expect.objectContaining({
      category: 'SAMPLE', units: 'MILLIMETER', standard: 'MTConnect'
    })))
  })
})

describe('Add Metric: a custom MTConnect type asks for its category', () => {
  const unitsFacts = () => [...document.querySelectorAll('.static-field')]
    .find(el => el.querySelector('.form-label')?.textContent === 'Units')
  const chooseCustomType = (name = 'VIBRATION_RMS') => {
    fireEvent.change(screen.getByLabelText(/Data Item Type/), { target: { value: '__custom__' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. VIBRATION_RMS'), { target: { value: name } })
  }
  const categorySelect = () => screen.getByRole('combobox', { name: 'Category' })
  const categoryOptions = () => [...categorySelect().querySelectorAll('option')].map(o => o.value)
  const add = () => fireEvent.click(addMetricButton())

  it('offers SAMPLE, EVENT and CONDITION in that order, once the custom type is picked, with SAMPLE chosen', async () => {
    await openForm()
    expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull()
    chooseCustomType()
    expect(categoryOptions()).toEqual(['SAMPLE', 'EVENT', 'CONDITION'])
    expect(categorySelect().value).toBe('SAMPLE')
  })

  it('is not asked for a type MTConnect defines, nor for the Custom standard', async () => {
    await openForm()
    fireEvent.change(screen.getByLabelText(/Data Item Type/), { target: { value: 'ANGLE' } })
    expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull()
    fireEvent.change(standardSelect(), { target: { value: '' } })
    expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull()
  })

  it('offers Units for a SAMPLE and saves the metric with its unit and category', async () => {
    api.post.mockResolvedValue({ metric_uuid: 'new' })
    await openForm()
    chooseCustomType()
    expect(screen.getByRole('combobox', { name: 'Units' })).toBeEnabled()
    expect(unitsFacts()).toBeUndefined()
    fireEvent.change(screen.getByRole('combobox', { name: 'Units' }), { target: { value: 'MILLIMETER' } })
    add()
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog', expect.objectContaining({
      name: 'VIBRATION_RMS', category: 'SAMPLE', units: 'MILLIMETER', standard: ''
    })))
  })

  it.each(['EVENT', 'CONDITION'])('takes no unit for a %s, says why, and saves its category', async (category) => {
    api.post.mockResolvedValue({ metric_uuid: 'new' })
    await openForm()
    chooseCustomType()
    fireEvent.change(screen.getByRole('combobox', { name: 'Units' }), { target: { value: 'MILLIMETER' } })
    fireEvent.change(categorySelect(), { target: { value: category } })

    expect(screen.queryByRole('combobox', { name: 'Units' })).toBeNull()
    expect(unitsFacts().textContent).toContain('None')
    expect(unitsFacts().textContent).toContain(`Only a SAMPLE data item has a unit; this type's category is ${category}.`)
    expect(unitsFacts().textContent).not.toContain('has no category')
    add()
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog', expect.objectContaining({
      name: 'VIBRATION_RMS', category, units: '', standard: ''
    })))
  })

  it('says in the name line which category was chosen', async () => {
    await openForm()
    chooseCustomType()
    fireEvent.change(categorySelect(), { target: { value: 'CONDITION' } })
    const line = namePreview().closest('.form-hint')
    expect(line.textContent).toContain('Category CONDITION, as you chose it.')
    expect(line.textContent).not.toContain('from the MTConnect standard')
  })

  it('starts on SAMPLE again after the form is cleared by a change of standard', async () => {
    await openForm()
    chooseCustomType()
    fireEvent.change(categorySelect(), { target: { value: 'EVENT' } })
    fireEvent.change(standardSelect(), { target: { value: 'ISO 22400' } })
    fireEvent.change(standardSelect(), { target: { value: 'MTConnect' } })
    chooseCustomType()
    expect(categorySelect().value).toBe('SAMPLE')
  })
})

describe('the catalogue shows a stored category whatever the standard', () => {
  it('lists a local extension’s category in its row and its drawer', async () => {
    renderTab()
    await waitForCatalog()
    const row = within(catalogTable()).getByText('safety_interlock').closest('tr')
    expect(within(row).getByText('EVENT').closest('td')).toHaveClass('cell-meta')
    const panel = selectMetric(catalogTable(), 'safety_interlock')
    expect(panel.getByText('Category').nextElementSibling).toHaveTextContent('EVENT')
  })
})

describe('Deprecate Metric: the replacement is picked from the schema builder’s list', () => {
  const open = async (name) => {
    renderTab()
    await waitForCatalog()
    selectMetric(catalogTable(), name)
    fireEvent.click(drawerButton('Deprecate'))
    return document.querySelector('.modal')
  }
  const rowOf = (modal, name) => [...modal.querySelectorAll('label')].find(l => l.querySelector('.mono')?.textContent === name)
  const listed = (modal) => [...modal.querySelectorAll('label .mono')].map(el => el.textContent)

  it('lists every other metric that is not deprecated, with the search and the standard filter, as radio buttons', async () => {
    const modal = await open('Axes/DISPLACEMENT')
    expect(listed(modal)).toEqual(['Controller/EXECUTION', 'Controller/FIRMWARE', 'safety_interlock'])
    expect(modal.querySelectorAll('input[type="radio"]')).toHaveLength(3)
    expect(modal.querySelector('select#deprecate-superseded-by')).toBeNull()
    expect(within(modal).getByLabelText('Search catalog metrics')).toBeInTheDocument()
    expect(within(modal).getByLabelText('Standard')).toBeInTheDocument()
    expect(modal.textContent).toContain('No replacement chosen.')
  })

  it('narrows the list by search and by standard', async () => {
    const modal = await open('Axes/DISPLACEMENT')
    fireEvent.change(within(modal).getByLabelText('Search catalog metrics'), { target: { value: 'firm' } })
    expect(listed(modal)).toEqual(['Controller/FIRMWARE'])
    fireEvent.change(within(modal).getByLabelText('Search catalog metrics'), { target: { value: '' } })
    fireEvent.change(within(modal).getByLabelText('Standard'), { target: { value: 'MTConnect' } })
    expect(listed(modal)).toEqual(['Controller/EXECUTION', 'Controller/FIRMWARE'])
  })

  it('sends the chosen metric, and replaces it when another is chosen', async () => {
    api.post.mockResolvedValue({})
    const modal = await open('Axes/DISPLACEMENT')
    fireEvent.click(rowOf(modal, 'Controller/EXECUTION').querySelector('input'))
    expect(modal.textContent).toContain('Replaced by Controller/EXECUTION')
    fireEvent.click(rowOf(modal, 'Controller/FIRMWARE').querySelector('input'))
    expect(modal.textContent).toContain('Replaced by Controller/FIRMWARE')
    expect(rowOf(modal, 'Controller/EXECUTION').querySelector('input').checked).toBe(false)

    fireEvent.click(within(modal).getByRole('button', { name: 'Deprecate Metric' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog/m1/deprecate', { superseded_by: 'm3' }))
  })

  it('keeps the choice when a search hides it, and sends none once it is cleared', async () => {
    api.post.mockResolvedValue({})
    const modal = await open('Axes/DISPLACEMENT')
    fireEvent.click(rowOf(modal, 'Controller/EXECUTION').querySelector('input'))
    fireEvent.change(within(modal).getByLabelText('Search catalog metrics'), { target: { value: 'safety' } })
    expect(modal.textContent).toContain('Replaced by Controller/EXECUTION')

    fireEvent.click(within(modal).getByRole('button', { name: 'No Replacement' }))
    expect(modal.textContent).toContain('No replacement chosen.')
    fireEvent.click(within(modal).getByRole('button', { name: 'Deprecate Metric' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/metric-catalog/m1/deprecate', { superseded_by: null }))
  })
})
