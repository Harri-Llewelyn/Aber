import React from 'react'
import { render, screen, within, waitFor, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ContextPanel, rowSelectHandler, HelpDrawerContext, ONE_DRAWER_QUERY } from '../components/common/ContextPanel'
import { HelpPanel } from '../components/common/HelpPanel'
import { GatewaysTab } from '../components/tabs/GatewaysTab'
import { DevicesTab } from '../components/tabs/DevicesTab'
import { CellsTab } from '../components/tabs/CellsTab'
import { api } from '../api'
import { getByTooltip, helpTipText } from '../test/tooltips'

/**
 * The right-hand context drawer. Three properties distinguish it from a modal: it pushes rather
 * than covers, so the list stays clickable; it stays live, holding an entity ID and re-resolving it
 * every render; and it does not swallow row buttons.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }
})

vi.mock('../lib/supabaseClient', () => ({
  supabase: { functions: { invoke: vi.fn() }, auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) } }
}))

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')

const NOW = Date.parse('2026-07-28T12:00:00Z')

const gateway = {
  gateway_id: 'gw-1',
  gateway_name: 'Host_Gateway_NodeRED',
  sparkplug_id: 'gwy_aaaabbbbccccdddd',
  cell_id: 'cell-1',
  location_scope: 'cell',
  status: 'ONLINE',
  deployment: 'host',
  is_archived: false,
  last_heartbeat: new Date(NOW - 20_000).toISOString(),
  device_count: 1,
  devices: [{ asset_id: 'dev-1', asset_name: 'Simulated_CNC_01', status: 'ONLINE' }]
}

const device = {
  asset_id: 'dev-1',
  asset_name: 'Simulated_CNC_01',
  status: 'ONLINE',
  sparkplug_id: 'dev_1111222233334444',
  active_gateway_id: 'gw-1',
  cell_id: null,
  location_scope: 'cell',
  effective_cell_id: 'cell-1',
  gateway_cell_id: 'cell-1',
  location_source: 'inherited'
}

const cell = { cell_id: 'cell-1', cell_name: 'Assembly Line 1', is_archived: false, gateways: [gateway], gateway_count: 1 }

const routeGet = (overrides = {}) => (path) => {
  // The sub-routes go first: `/api/v1/devices/dev-1/config` starts with `/api/v1/devices`, so the
  // collection route would answer it with a device object as though it were its config.
  if (path.includes('/telemetry')) return Promise.resolve(overrides.telemetry ?? [])
  if (path.includes('/config')) return Promise.resolve(overrides.config ?? [])
  if (path.startsWith('/api/v1/cells')) return Promise.resolve(overrides.cells ?? [cell])
  if (path.startsWith('/api/v1/gateways')) return Promise.resolve(overrides.gateways ?? [gateway])
  if (path.startsWith('/api/v1/devices')) return Promise.resolve(overrides.devices ?? [device])
  if (path.startsWith('/api/v1/schemas')) return Promise.resolve(overrides.schemas ?? [])
  if (path.startsWith('/api/v1/sparkplug-topics')) return Promise.resolve(overrides.topics ?? [])
  return Promise.resolve([])
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
  api.get.mockImplementation(routeGet())
})

afterEach(() => { vi.useRealTimers() })

const panel = () => document.querySelector('.context-panel')
const isOpen = () => panel()?.classList.contains('context-panel-open')
// Scoped to the list, because an open panel shows the same entity name a second time -- which is
// the point of it, and makes a bare screen.getByText ambiguous the moment it opens.
const list = () => within(document.querySelector('.page-main'))
// The poll is a setTimeout chain (see usePolling), so a fresh api.get mock only reaches the
// component when the clock is advanced past the interval. Runs `open`, then returns the open panel
// element.
const panel_after = (open) => { open(); return document.querySelector('.context-panel') }
const nextPoll = () => act(async () => { await vi.advanceTimersByTimeAsync(4000) })

describe('ContextPanel component', () => {
  const baseProps = {
    type: 'DEVICE',
    title: 'Simulated_CNC_01',
    fields: [{ label: 'Device UUID', value: 'dev-1', mono: true }],
    actions: [{ label: 'Edit Details', onClick: vi.fn() }]
  }

  it('stays mounted while closed, so the width can animate rather than jump', () => {
    render(<ContextPanel {...baseProps} open={false} onClose={vi.fn()} />)

    // Present, but out of the accessibility tree -- a collapsed drawer must not be tab stops
    // between the table and whatever follows it.
    expect(panel()).toBeTruthy()
    expect(isOpen()).toBe(false)
    expect(panel()).toHaveAttribute('aria-hidden', 'true')
  })

  it('is a complementary region, not a dialog', () => {
    // It is deliberately NOT modal: the list behind it stays live. Announcing it as a dialog would
    // tell a screen-reader user the opposite, and imply a focus trap that does not exist.
    render(<ContextPanel {...baseProps} open onClose={vi.fn()} />)

    // The entity kind moved off the header (it restated the page, the table and the row it came
    // from) and into the region label, where it costs nothing and is not otherwise derivable.
    expect(screen.getByRole('complementary', { name: /Simulated_CNC_01 device details/ })).toBeTruthy()
    expect(document.querySelector('.context-panel-type')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on the X and on Escape', () => {
    const onClose = vi.fn()
    render(<ContextPanel {...baseProps} open onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: /close details/i }))
    expect(onClose).toHaveBeenCalledTimes(1)

    // Bound to the document, not to the panel: the panel never takes focus, so the key has to be
    // caught while focus is still in the table.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('does not listen for Escape while closed', () => {
    // Otherwise every page with a drawer swallows Escape from whatever else wanted it -- a modal
    // open over the top of it, most obviously.
    const onClose = vi.fn()
    render(<ContextPanel {...baseProps} open={false} onClose={onClose} />)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('states that a field is unset rather than rendering a blank line', () => {
    // A missing Sparkplug id and an empty row look identical otherwise, and only one is a problem.
    render(
      <ContextPanel
        {...baseProps}
        open
        onClose={vi.fn()}
        fields={[{ label: 'Cell', value: null }]}
      />
    )
    expect(screen.getByText('Not set')).toBeTruthy()
  })

  it('renders an href action as a real link', () => {
    // These open Grafana and Node-RED. Middle-click and "copy link address" have to work.
    render(
      <ContextPanel
        {...baseProps}
        open
        onClose={vi.fn()}
        actions={[{ label: 'Launch UI', href: 'http://localhost:1880' }]}
      />
    )
    const link = screen.getByRole('link', { name: /Launch UI/ })
    expect(link).toHaveAttribute('href', 'http://localhost:1880')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
  })

  it('draws the icon before the title, hidden from assistive technology', () => {
    render(<ContextPanel {...baseProps} open onClose={vi.fn()} icon={<svg data-testid="entity-icon" />} />)
    const icon = screen.getByTestId('entity-icon')
    const holder = icon.closest('.context-panel-icon')
    expect(holder).toHaveAttribute('aria-hidden', 'true')
    const title = document.querySelector('.context-panel-title')
    expect(holder.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('complementary', { name: /Simulated_CNC_01 device details/ })).toBeTruthy()
  })

  it('lists the first primary action first and highlights only it', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ContextPanel
        {...baseProps}
        open
        onClose={vi.fn()}
        actions={[
          { label: 'Request Rebirth' },
          { label: 'Set Up Gateway', primary: true },
          { label: 'Launch UI', primary: true }
        ]}
      />
    )
    const buttons = [...document.querySelectorAll('.context-action')]
    expect(buttons.map(b => b.textContent.trim())).toEqual(['Set Up Gateway', 'Request Rebirth', 'Launch UI'])
    expect(buttons.map(b => b.classList.contains('btn-primary'))).toEqual([true, false, false])
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('keeps an action order with no primary as given', () => {
    render(<ContextPanel {...baseProps} open onClose={vi.fn()} actions={[{ label: 'B' }, { label: 'A' }]} />)
    expect([...document.querySelectorAll('.context-action')].map(b => b.textContent.trim())).toEqual(['B', 'A'])
  })

  it('draws `nav` at its full width under the header, above the fields, outside the scrolling body', () => {
    render(<ContextPanel {...baseProps} open onClose={vi.fn()} nav={<button type="button">Next</button>} />)
    const slot = document.querySelector('.context-panel-nav')
    const header = document.querySelector('.context-panel-header')
    // A sibling of the header, not inside it beside the close button, and before the body.
    expect(slot.parentElement).toBe(document.querySelector('.context-panel-inner'))
    expect(slot.previousElementSibling).toBe(header)
    expect(slot.nextElementSibling).toHaveClass('context-panel-body')
    expect(within(slot).getByRole('button', { name: 'Next' })).toBeInTheDocument()
    // The header gives its rule to the slot, so the two read as one band.
    expect(header).toHaveClass('context-panel-header-nav')
    expect(APP_CSS.match(/\n\.context-panel-nav \{([\s\S]*?)\n\}/)?.[1]).toMatch(/flex-shrink:\s*0/)
  })

  it('draws no slot and keeps the header as it was without `nav`', () => {
    render(<ContextPanel {...baseProps} open onClose={vi.fn()} />)
    expect(document.querySelector('.context-panel-nav')).toBeNull()
    expect(document.querySelector('.context-panel-header')).not.toHaveClass('context-panel-header-nav')
  })

  describe('a group of fields', () => {
    const grouped = (id = 'health-1', extra = {}) => [
      { label: 'Uptime', value: '3h' },
      { group: 'Health', id, summary: 'Disk 3.0 GiB free', tone: 'warning', fields: [{ label: 'Disk Free', value: '3.0 GiB' }, { label: 'Load', value: '0.4' }], ...extra },
      { label: 'Description', value: 'A line' },
    ]
    const heading = () => screen.getByRole('button', { name: /^Health/ })

    it('draws one list for a drawer with no group, as before', () => {
      render(<ContextPanel {...baseProps} open onClose={vi.fn()} />)
      expect(document.querySelectorAll('.context-panel-fields')).toHaveLength(1)
      expect(document.querySelector('.context-field-group')).toBeNull()
    })

    it('stands between the lists of the fields before and after it, in order', () => {
      render(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={grouped()} actions={[]} />)
      const body = document.querySelector('.context-panel-body')
      expect([...body.children].map(el => el.tagName.toLowerCase() + '.' + el.className.split(' ')[0])).toEqual([
        'dl.context-panel-fields', 'section.context-field-group', 'dl.context-panel-fields',
      ])
      expect([...body.querySelectorAll('dt')].map(dt => dt.textContent.trim())).toEqual(['Uptime', 'Disk Free', 'Load', 'Description'])
    })

    it('is a disclosure button naming its rows, closed to start with, that says its summary', () => {
      render(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={grouped()} />)

      expect(heading()).toHaveAttribute('aria-expanded', 'false')
      expect(heading()).toHaveAccessibleName('Health, Disk 3.0 GiB free')
      expect(document.getElementById(heading().getAttribute('aria-controls'))).toBe(screen.getByText('Disk Free').closest('dl'))
      expect(screen.getByText('Disk Free').closest('dl')).not.toBeVisible()

      fireEvent.click(heading())
      expect(heading()).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText('Disk Free').closest('dl')).toBeVisible()
    })

    it('draws a tone as an icon and a class, and none without one', () => {
      const { rerender } = render(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={grouped()} />)
      expect(document.querySelector('.context-field-group')).toHaveClass('context-field-group-warning')
      expect(document.querySelector('.group-heading-icon svg')).not.toBeNull()

      rerender(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={grouped('health-1', { tone: undefined })} />)
      expect(document.querySelector('.context-field-group').className).toBe('context-field-group')
      expect(document.querySelector('.group-heading-icon')).toBeNull()
    })

    it('keeps its state while the same entity refreshes, and starts closed for another', () => {
      const { rerender } = render(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={grouped()} />)
      fireEvent.click(heading())

      rerender(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={grouped('health-1', { summary: 'Disk 2.0 GiB free' })} />)
      expect(heading()).toHaveAttribute('aria-expanded', 'true')
      expect(heading()).toHaveAccessibleName('Health, Disk 2.0 GiB free')

      rerender(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={grouped('health-2')} />)
      expect(heading()).toHaveAttribute('aria-expanded', 'false')
    })

    it('colours a field\'s value amber with `warning`, as `danger` colours it red', () => {
      render(<ContextPanel {...baseProps} open onClose={vi.fn()} fields={[
        { label: 'A', value: '1', warning: true }, { label: 'B', value: '2', danger: true }, { label: 'C', value: '3' },
      ]} />)
      const value = (label) => screen.getByText(label).closest('.context-field').querySelector('dd')
      expect(value('A')).toHaveClass('context-field-warning')
      expect(value('B')).toHaveClass('context-field-danger')
      expect(value('C').className).toBe('context-field-value')
    })
  })
})

describe('A row that opens a panel shows a chevron', () => {
  it('draws it on the last cell of .row-selectable, as a mask rather than text', () => {
    const rule = APP_CSS.match(/tr\.row-selectable > td:last-child::after \{([\s\S]*?)\n\}/)[1]
    expect(rule).toMatch(/mask:\s*url\(/)
    expect(rule).toMatch(/content:\s*""/)
    expect(APP_CSS).toMatch(/tr\.row-selectable > td:last-child \{[^}]*padding-right/)
    expect(APP_CSS).toMatch(/tr\.row-selectable\.row-selected > td:last-child::after/)
  })
})

describe('rowSelectHandler', () => {
  it('ignores clicks that originated on something interactive', () => {
    // A row is both a selector and a container of buttons. Without this, pressing Edit inside a
    // row would also select the row -- an unrelated side effect of a deliberate action.
    const onSelect = vi.fn()
    render(
      <table><tbody>
        <tr onClick={rowSelectHandler(onSelect)}>
          <td>
            <span>Row text</span>
            <button>Edit</button>
            <a href="#x">Link</a>
          </td>
        </tr>
      </tbody></table>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(onSelect).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('link', { name: 'Link' }))
    expect(onSelect).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Row text'))
    expect(onSelect).toHaveBeenCalledTimes(1)
  })
})

describe('Panel layout pushes rather than covers', () => {
  it('puts the list and the drawer in one flex row, with the list able to shrink', () => {
    // `min-width: 0` on the main column is what lets it give up width: a flex item defaults to
    // `min-width: auto` and refuses to shrink below its content.
    const layout = APP_CSS.match(/\n\.page-layout \{([\s\S]*?)\n\}/)[1]
    const main = APP_CSS.match(/\n\.page-main \{([\s\S]*?)\n\}/)[1]
    expect(layout).toMatch(/display:\s*flex/)
    expect(main).toMatch(/min-width:\s*0/)

    // Not an overlay at desktop widths: no fixed positioning, no full-page backdrop.
    const closed = APP_CSS.match(/\.context-panel \{([\s\S]*?)\n\}/)[1]
    expect(closed).not.toMatch(/position:\s*fixed/)
    expect(closed).toMatch(/width:\s*0/)
    /* Scoped to the rule: an unbounded `[\s\S]*?` walked past the desktop block into the
       media-query override. The invariant is that the open panel and its inner shell agree, so both
       are declared once as --context-panel-width and this checks both read it. */
    const openRule  = APP_CSS.match(/\.context-panel-open \{([^}]*)\}/)[1]
    const innerRule = APP_CSS.match(/\.context-panel-inner \{([^}]*)\}/)[1]
    expect(openRule).toMatch(/width:\s*var\(--context-panel-width\)/)
    expect(innerRule).toMatch(/width:\s*var\(--context-panel-width\)/)
    expect(APP_CSS).toMatch(/--context-panel-width:\s*clamp\(/)

    /* The gutter between the two columns belongs to the OPEN drawer, not to the row. As a `gap` it
       applied whether or not the drawer had width, so every page with a drawer ended 16px short of
       the pages without one (Archives, System, Vocabulary) and the card edges disagreed. */
    expect(layout).not.toMatch(/gap:/)
    expect(openRule).toMatch(/margin-left:\s*var\(--stack\)/)
  })

  it('keeps its column down to 800px, and as an overlay below that fills its own width', () => {
    // At half a 1080p screen (about 960px) the drawer stays beside the list rather than over it.
    expect(APP_CSS).not.toMatch(/@media \(max-width: 1100px\) \{\s*\.context-panel-open/)
    const overlay = APP_CSS.match(/@media \(max-width: 800px\) \{([\s\S]*?)\n\}/)[1]
    expect(overlay).toMatch(/\.context-panel-open \{[^}]*position:\s*fixed/)
    // The inner shell fills the overlay; the desktop width left an empty strip on the right.
    expect(overlay).toMatch(/\.context-panel-inner \{[^}]*width:\s*100%/)
  })

  /* The help drawer is part of the app's frame and a page's drawer belongs to its list, and the
     look is what tells the two apart when both are open. */
  it('docks the help drawer like the rail, and leaves a page drawer a floating card', () => {
    const helpInner = APP_CSS.match(/\n\.context-panel-app \.context-panel-inner \{([^}]*)\}/)[1]
    const rail = APP_CSS.match(/\n\.sidebar-panel \{([^}]*)\}/)[1]
    expect(helpInner).toMatch(/background:\s*var\(--bg-surface\)/)
    expect(rail).toMatch(/background:\s*var\(--bg-surface\)/)
    expect(helpInner).toMatch(/border:\s*none;\s*border-left:\s*1px solid var\(--border\)/)
    expect(helpInner).toMatch(/border-radius:\s*0/)
    expect(helpInner).toMatch(/box-shadow:\s*none/)

    const pageInner = APP_CSS.match(/\n\.context-panel-inner \{([^}]*)\}/)[1]
    expect(pageInner).toMatch(/border:\s*1px solid var\(--border\)/)
    expect(pageInner).toMatch(/border-radius:\s*var\(--radius\)/)
    expect(pageInner).toMatch(/box-shadow:\s*var\(--shadow\)/)
  })

  it('draws the help drawer with no margin and no inline style of its own', () => {
    render(<HelpPanel open tabId="cells" onClose={vi.fn()} />)
    const help = document.querySelector('.context-panel-app')
    expect(help).toHaveClass('context-panel-open')
    expect(help.getAttribute('style')).toBeNull()
    expect(help.querySelector('.context-panel-inner').getAttribute('style')).toBeNull()
  })
})

describe('On a narrow screen help replaces the details panel', () => {
  const oneDrawer = APP_CSS.match(/@media (\([^)]*\)) \{\s*(\.app-body:has[^{]*?) \{ display: none; \}\s*\}/)
  const [, query, hiddenSelector] = oneDrawer || []
  const cells = [cell, { cell_id: 'cell-2', cell_name: 'Paint Shop', is_archived: false, gateways: [], gateway_count: 0 }]

  /** The App's drawer wiring: the page in `.content` under the provider, help beside it, the ? above. */
  function Shell({ children }) {
    const [help, setHelp] = React.useState(false)
    const closeHelp = React.useCallback(() => setHelp(false), [])
    return (
      <>
        <button type="button" onClick={() => setHelp(v => !v)}>Help for this page</button>
        <div className="app-body">
          <HelpDrawerContext.Provider value={{ close: closeHelp }}>
            <main className="content">{children}</main>
          </HelpDrawerContext.Provider>
          <HelpPanel open={help} tabId="cells" onClose={closeHelp} />
        </div>
      </>
    )
  }

  const screenIs = (narrow) => {
    window.matchMedia = vi.fn(q => ({ matches: narrow && q === ONE_DRAWER_QUERY, media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  }
  afterEach(() => { delete window.matchMedia })

  const details = () => document.querySelector('.content .context-panel')
  const help = () => document.querySelector('.context-panel-app')
  const toggleHelp = () => fireEvent.click(screen.getByRole('button', { name: 'Help for this page' }))
  const hidden = () => details().matches(hiddenSelector)
  const renderShell = async () => {
    api.get.mockImplementation(routeGet({ cells }))
    render(<Shell><CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} /></Shell>)
    await waitFor(() => expect(list().getByText('Assembly Line 1')).toBeInTheDocument())
  }

  it('hides the page drawer below 1440px while help is open, with a query the code shares', () => {
    expect(query).toBe(ONE_DRAWER_QUERY)
    expect(query).toBe('(max-width: 1439px)')
    expect(hiddenSelector).toBe('.app-body:has(> .context-panel-app.context-panel-open) > .content .context-panel-open')
  })

  it('hides the details without closing them, and shows the same details when help closes', async () => {
    screenIs(true)
    await renderShell()
    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(details()).toHaveClass('context-panel-open'))
    expect(hidden()).toBe(false)

    // The X.
    toggleHelp()
    expect(help()).toHaveClass('context-panel-open')
    expect(details()).toHaveClass('context-panel-open')
    expect(hidden()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close help' }))
    expect(hidden()).toBe(false)
    expect(within(details()).getByText('cell-1')).toBeInTheDocument()

    // Escape: help was opened second, so it closes first.
    toggleHelp()
    expect(hidden()).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(help()).not.toHaveClass('context-panel-open')
    expect(details()).toHaveClass('context-panel-open')
    expect(hidden()).toBe(false)

    // The top bar's ?.
    toggleHelp()
    toggleHelp()
    expect(hidden()).toBe(false)
    expect(document.querySelector('.row-selected')).toHaveTextContent('Assembly Line 1')
  })

  it('closes help when a row is selected, the first time and on the next row', async () => {
    screenIs(true)
    await renderShell()
    toggleHelp()
    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(help()).not.toHaveClass('context-panel-open'))
    expect(details()).toHaveClass('context-panel-open')
    expect(hidden()).toBe(false)

    toggleHelp()
    expect(hidden()).toBe(true)
    fireEvent.click(list().getByText('Paint Shop'))
    await waitFor(() => expect(help()).not.toHaveClass('context-panel-open'))
    expect(within(details()).getByText('cell-2')).toBeInTheDocument()
  })

  it('leaves help open beside the details from 1440px wide', async () => {
    screenIs(false)
    await renderShell()
    toggleHelp()
    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(details()).toHaveClass('context-panel-open'))
    expect(help()).toHaveClass('context-panel-open')
  })
})

describe('Gateways page drawer', () => {
  const renderTab = () => render(
    <GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />
  )

  it('opens on a row click and shows the identifiers the row has no room for', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    expect(isOpen()).toBe(false)
    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))

    await waitFor(() => expect(isOpen()).toBe(true))
    const p = within(panel())
    expect(p.getByText('gw-1')).toBeTruthy()
    // The topic path is the thing a drawer buys that a table column cannot: too long for a cell,
    // and the answer to "what do I subscribe to".
    expect(p.getByText(/spBv1\.0\/\+\/NDATA\/gwy_aaaabbbbccccdddd/)).toBeTruthy()
  })

  it('marks the row it is describing', async () => {
    // With the list still live beside the panel, "which of these am I looking at" is otherwise
    // unanswerable.
    renderTab()
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(document.querySelectorAll('tr.row-selected')).toHaveLength(1))
  })

  it('closes when the same row is clicked again', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(false))
  })

  it('leaves the table rendered and clickable while open', async () => {
    // The whole point of a drawer over a modal. If the list were covered, flicking between two
    // entities would be open-read-close-open-read.
    renderTab()
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    expect(list().getByText('Host_Gateway_NodeRED')).toBeVisible()
    expect(document.querySelector('.page-main table')).toBeTruthy()
  })

  it('follows the entity, not a snapshot of it', async () => {
    // The panel holds an ID and re-resolves it every render. Capturing the object freezes the
    // drawer while the row beside it keeps updating.
    renderTab()
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())
    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    expect(within(panel()).getByText('Host_Gateway_NodeRED')).toBeTruthy()

    // The gateway is renamed underneath the open panel, as a poll would deliver it.
    api.get.mockImplementation(routeGet({
      gateways: [{ ...gateway, gateway_name: 'Renamed_Gateway' }]
    }))
    await nextPoll()

    expect(within(panel()).getByText('Renamed_Gateway')).toBeTruthy()
    expect(isOpen()).toBe(true)
  })

  it('closes itself if the entity disappears', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())
    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    api.get.mockImplementation(routeGet({ gateways: [] }))
    await nextPoll()

    expect(isOpen()).toBe(false)
  })
})

describe('Devices page drawer', () => {
  it('reports the RESOLVED cell and its source, not the raw column', async () => {
    // The fixture device inherits its cell from its gateway and carries no cell_id of its own;
    // showing the raw column would render an empty cell for a device that is plainly located.
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    fireEvent.click(list().getByText('Simulated_CNC_01'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const p = within(panel())
    expect(p.getByText('Assembly Line 1')).toBeTruthy()
    expect(p.getByText('(from gateway)')).toBeTruthy()
    expect(p.getByText('Host_Gateway_NodeRED')).toBeTruthy()
  })
})

describe('Cells page drawer', () => {
  it('opens from the row, and marks the row it opened', async () => {
    // The page is one table, so the whole row is the click target, as on Gateways and Devices.
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const p = within(panel())
    expect(p.getByText('cell-1')).toBeTruthy()
    // With the drawer open and the list still live, "which of these am I looking at" has to have
    // an answer on the list itself.
    expect(document.querySelector('.row-selected')).toBeTruthy()
  })
})

describe('Identifiers in the panel are copyable', () => {
  it('renders every identifier as a copy button, not as plain text', async () => {
    // This panel is where a UUID or a topic path leaves the app; transcribing 36 characters by eye
    // is how the wrong device gets debugged.
    render(
      <ContextPanel
        open
        onClose={vi.fn()}
        type="DEVICE"
        title="Simulated_CNC_01"
        onCopy={vi.fn()}
        fields={[
          { label: 'Device UUID', value: 'dev-1', mono: true, copyable: true },
          { label: 'Connection Method', value: 'Sparkplug B' }
        ]}
      />
    )

    expect(screen.getByRole('button', { name: /Copy device uuid dev-1/i })).toBeTruthy()
    // Only identifiers. A plain fact is not a copy target -- making everything a button would
    // make nothing look like one.
    expect(screen.queryByRole('button', { name: /Copy connection method/i })).toBeNull()
  })

  it('reports a copy through the page toast', async () => {
    // jsdom exposes neither navigator.clipboard nor a working execCommand, so both paths in
    // copyText() would fail and the panel would report the failure branch instead.
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true, writable: true
    })
    const onCopy = vi.fn()
    render(
      <ContextPanel
        open
        onClose={vi.fn()}
        type="CELL"
        title="Assembly Line 1"
        onCopy={onCopy}
        fields={[{ label: 'Cell UUID', value: 'cell-1', mono: true, copyable: true }]}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Copy cell uuid/i }))
    await waitFor(() => expect(onCopy).toHaveBeenCalledWith(expect.stringMatching(/Copied cell uuid/i), 'success'))
  })

  it('wraps rather than truncating, because half a UUID is useless', () => {
    render(
      <ContextPanel
        open
        onClose={vi.fn()}
        type="GATEWAY"
        title="Host_Gateway_NodeRED"
        fields={[{ label: 'Gateway UUID', value: 'gw-1', mono: true, copyable: true }]}
      />
    )
    expect(document.querySelector('.context-field-value .copyable-id').className)
      .toMatch(/copyable-id-wrap/)
  })
})

describe('Tables shed what the panel now carries', () => {
  it('drops the Serving Edge Gateway column and offers the gateway as a link in the panel', async () => {
    // The panel does not carry a gateway picker: a scroll wheel over an inline select in a panel
    // opened to read would silently move a device's data path. Reassignment lives in Edit Details;
    // the field navigates to the gateway.
    const onSelectGateway = vi.fn()
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()}
        onSelectGateway={onSelectGateway} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    expect(screen.queryByText('Serving Edge Gateway')).toBeNull()
    expect(document.querySelector('.page-main select[class*="form-control-sm"]')).toBeNull()

    fireEvent.click(list().getByText('Simulated_CNC_01'))
    await waitFor(() => expect(isOpen()).toBe(true))

    // No picker anywhere in the panel -- the write is gone from the read surface entirely.
    expect(within(panel()).queryByTitle(/Rebind this device/i)).toBeNull()

    const link = getByTooltip('Open Host_Gateway_NodeRED on the Gateways page', panel())
    // An anchor: the Gateways page's address names the gateway, so middle-click and "copy link
    // address" work, and a plain click navigates in place.
    expect(link.tagName).toBe('A')
    expect(link).toHaveAttribute('href', '/gateways?search=gw-1')
    fireEvent.click(link)
    expect(onSelectGateway).toHaveBeenCalledWith('gw-1')
  })

  it('keeps readings out of the narrow panel: View in History opens the device on the History page', async () => {
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    expect(list().queryByText('Attached Document Links')).toBeNull()

    fireEvent.click(list().getByText('Simulated_CNC_01'))
    await waitFor(() => expect(isOpen()).toBe(true))

    // Neither the documents list nor a telemetry table renders inside a 360px column: documents
    // open in their editor from Attached Links, and readings on the History page.
    expect(within(panel()).queryByText('Attached Document Links')).toBeNull()
    expect(within(panel()).queryByRole('table')).toBeNull()
    expect(within(panel()).queryByText('View Telemetry')).toBeNull()
    expect(within(panel()).getByRole('link', { name: /View in History/ }).getAttribute('href')).toMatch(/^\/history\/device\//)
  })

  it('answers WHICH devices a gateway carries, which the row can only count', async () => {
    render(
      <GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const p = within(panel())
    expect(p.getByText('Devices (1)')).toBeTruthy()
    expect(p.getByText('Simulated_CNC_01')).toBeTruthy()
  })

  it('leaves no action buttons on a cell row at all', async () => {
    // The cells are rows, and the per-cell action cluster is in the drawer.
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    const card = document.querySelector('.page-main .card')
    for (const name of [/Archive/i, /^Edit/i, /Docs/i, /Audit Trail/i]) {
      expect(within(card).queryByRole('button', { name })).toBeNull()
    }
    expect(within(card).queryByText('Attached Document Links')).toBeNull()

    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const p = within(panel())
    expect(p.getByText('Edit Details')).toBeTruthy()
    expect(p.getByText('Attached Links')).toBeTruthy()
    expect(p.getByText('View in Audit Trail')).toBeTruthy()
    expect(p.getByText(/Archive Cell/i)).toBeTruthy()
    // The accordion is gone from the drawer too -- it was a cramped list in a 360px column, and
    // Attached Links opens the full editor.
    expect(p.queryByText('Attached Document Links')).toBeNull()
  })
})

describe('The panel is the single home for entity actions', () => {
  it('leaves no ACTIONS column on the gateways table', async () => {
    render(
      <GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    const headers = [...document.querySelectorAll('.page-main th')].map(h => h.textContent)
    expect(headers).not.toContain('Actions')

    const p = within(panel_after(() => fireEvent.click(list().getByText('Host_Gateway_NodeRED'))))
    for (const label of ['Edit Details', 'View in Audit Trail', 'Attached Links']) {
      expect(p.getByText(label)).toBeTruthy()
    }
    expect(p.getByText(/Archive Gateway/i)).toBeTruthy()
    // Launch UI is offered only where there is somewhere to launch. This fixture has no
    // access_url, so its absence here is the assertion.
    expect(p.queryByText('Launch UI')).toBeNull()
  })

  it('leaves no ACTIONS column on the devices table, and lets Metric groups take the width', async () => {
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    const headers = [...document.querySelectorAll('.page-main th')].map(h => h.textContent)
    expect(headers).not.toContain('Actions')
    expect(headers).not.toContain('Serving Edge Gateway')
    // Five columns left, and Metric groups is the one told to absorb the freed width.
    const groupsHeader = [...document.querySelectorAll('.page-main th')].find(h => h.textContent === 'Metric groups')
    expect(groupsHeader.style.width).toBe('auto')
  })

  it('marks a destructive action apart from the reads above it', async () => {
    // A list someone scans should not have a permanently red row in it -- that teaches people to
    // ignore red. The separation is structural; the colour arrives on hover.
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    fireEvent.click(list().getByText('Simulated_CNC_01'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const archive = within(panel()).getByText(/Archive Device/i).closest('button')
    expect(archive.className).toMatch(/context-action-danger/)
  })

  /* jsdom does no layout, so the guard is on the rules. View in Audit Trail is an <a> and the actions
     around it are <button>s; Edit Details is a primary and the rest are ghosts. */
  it('draws every action one height, whatever its element and its variant', () => {
    const btn = APP_CSS.match(/\n\.btn \{([\s\S]*?)\n\}/)[1]
    expect(btn).toMatch(/line-height:\s*1\.25/)
    expect(btn).toMatch(/border:\s*1px solid transparent/)
    // The separation is a margin: padding or a border of its own would make Archive taller.
    const danger = APP_CSS.match(/\n\.context-action-danger \{([\s\S]*?)\n\}/)[1]
    expect(danger).toMatch(/margin-top/)
    expect(danger).not.toMatch(/padding|border/)
  })
})

describe('Links accordion no longer duplicates the panel action', () => {
  /* One way in: the accordion is identified by its heading, which nothing else renders, and the
     Attached Links action by there being exactly one of it. */
  it('leaves one way into link editing, and no accordion beside it', async () => {
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const p = within(panel())
    expect(p.queryByText(/Attached Document Links/i)).toBeNull()
    expect(p.queryByText(/^View Links$/i)).toBeNull()
    expect(p.getAllByText('Attached Links')).toHaveLength(1)
  })

  it('keeps one device figure on a cell, not two ways of counting them', async () => {
    // One device count on a cell: "Located" and "Directly Assigned" differed only in inherited
    // versus pinned, which the Devices page states per device.
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(isOpen()).toBe(true))

    // The label carries the online/total figure because the value beneath it is a list of chips.
    // Still one count, so the match is anchored rather than exact.
    expect(within(panel()).getByText(/^Devices\b/)).toBeTruthy()
    expect(within(panel()).queryByText(/Directly Assigned Devices/i)).toBeNull()
    expect(within(panel()).queryByText(/Explicitly Filed Here/i)).toBeNull()
  })
})

describe('A card is a composition: header, description, toolbar, table', () => {
  /**
   * A card is a title and a description, then the toolbar: the filters that narrow what is below
   * it, and its buttons at the right-hand end, the primary action last. Asserted on every page that
   * has one. `.page-actions` must not come back.
   */
  const composedCard = (label, cardSelector = '.page-main .card') => {
    const card = document.querySelector(cardSelector)
    expect(card).toBeTruthy()

    // The heading says what the page is, in its own description line, and holds no button.
    const header = card.querySelector(':scope > .card-heading')
    expect(header.querySelector('.card-heading-description')).toBeTruthy()
    expect(within(header).queryAllByRole('button')).toHaveLength(0)

    // The toolbar is the next row, and the primary action ends it.
    const bar = card.querySelector(':scope > .card-heading + .filter-bar')
    expect(bar).toBeTruthy()
    const btn = within(bar.querySelector(':scope > .filter-bar-actions')).getByRole('button', { name: label })
    expect(btn.className).toMatch(/btn-primary/)
    expect(btn.parentElement.lastElementChild).toBe(btn)

    // Nothing floats outside the card any more.
    expect(document.querySelector('.page-main > .filter-bar')).toBeNull()
    expect(document.querySelector('.page-actions')).toBeNull()
  }

  it('composes the gateways card', async () => {
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())
    composedCard(/New Gateway/i)
  })

  it('composes the devices card, and still drops Export CSV', async () => {
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())
    // One tabbed card: the heading, the tab bar, then the toolbar, its action at the end.
    const card = document.querySelector('.page-main .card-fill')
    expect(card.querySelector(':scope > .card-heading .card-heading-description')).toBeTruthy()
    const actions = card.querySelector(':scope > .tab-strip + .filter-bar .filter-bar-actions')
    expect(within(actions).getByRole('button', { name: /New Device/i }).className).toMatch(/btn-primary/)
    expect(document.querySelector('.page-main > .filter-bar')).toBeNull()
    expect(screen.queryByRole('button', { name: /Export CSV/i })).toBeNull()
  })

  it('composes the cells card', async () => {
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())
    composedCard(/New Cell/i)
  })
})

describe('The cells table hands its neighbours over, and stays one row tall', () => {
  const renderCells = (props = {}) => render(
    <CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} {...props} />
  )

  const cellsTable = () => document.querySelector('.page-main .card table')

  it('hands a clicked gateway and device over to their own pages, from the drawer', async () => {
    // A gateway or device named against a cell is the same entity as the one on its own page, and
    // the drawer's chips are the one place the hand-over happens.
    const onSelectGateway = vi.fn()
    const onSelectDevice = vi.fn()
    renderCells({ onSelectGateway, onSelectDevice })
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    fireEvent.click(list().getByText('Assembly Line 1'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const p = within(panel())
    fireEvent.click(p.getByText('Host_Gateway_NodeRED'))
    expect(onSelectGateway).toHaveBeenCalledWith('gw-1')

    fireEvent.click(p.getByText('Simulated_CNC_01'))
    expect(onSelectDevice).toHaveBeenCalledWith('dev-1')
  })

  it('carries the six columns and no Actions column', async () => {
    renderCells()
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    const headers = [...cellsTable().querySelectorAll('thead th')].map(h => h.textContent.trim())
    // The icon column's header is a screen-reader label, so it reads as a word here and as an
    // empty cell on screen.
    expect(headers).toEqual(['Icon', 'Cell Name', 'Area', 'Cell UUID', 'Assigned Gateways', 'Devices'])
    expect(headers).not.toContain('Actions')
    expect(within(cellsTable()).queryByRole('button', { name: /Telemetry/i })).toBeNull()
  })

  it('draws a cell\u2019s devices the way the Gateways page draws a gateway\u2019s', async () => {
    // The same question about a different container, so it is deliberately the same column: the
    // devices themselves, a chip each.
    renderCells()
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    expect(within(cellsTable()).getByRole('link', { name: 'Simulated_CNC_01' })).toBeTruthy()
    expect(within(cellsTable()).getByText('Host_Gateway_NodeRED')).toBeTruthy()
  })

  it('renders a cell with nothing in it as one row, its columns saying so', async () => {
    // An empty cell has to say it is empty rather than look like one whose contents failed to load.
    // Its two columns say it, so no Empty badge repeats them.
    api.get.mockImplementation(routeGet({
      cells: [cell, { cell_id: 'cell-empty', cell_name: 'TEST2', is_archived: false, gateways: [], gateway_count: 0 }]
    }))
    renderCells()
    await waitFor(() => expect(screen.getByText('TEST2')).toBeInTheDocument())

    const emptyRow = within(cellsTable()).getByText('TEST2').closest('tr')
    expect(within(emptyRow).queryByText('Empty')).toBeNull()
    // Its Assigned Gateways and Devices are the quiet dash.
    expect([...emptyRow.querySelectorAll('td')].slice(-2).map(td => td.textContent)).toEqual(['—', '—'])
    // Still selectable, and still opens the drawer.
    expect(emptyRow.className).toMatch(/row-selectable/)

    // The populated row is untouched.
    const fullRow = within(cellsTable()).getByText('Assembly Line 1').closest('tr')
    expect(within(fullRow).queryByText('Empty')).toBeNull()
  })

  it('drops the per-cell card layout from the stylesheet with the cards', async () => {
    // Dead CSS outlives the markup it styled unless something says so out loud.
    expect(APP_CSS).not.toMatch(/\.cell-card/)
  })
})

describe('Gateway topic path carries the real Sparkplug group', () => {
  it('uses the recorded group rather than a wildcard', async () => {
    // The edge node address is (group, node), so the topic is the full address the row already
    // knows, ready to paste into an MQTT client.
    api.get.mockImplementation(routeGet({
      gateways: [{ ...gateway, sparkplug_group: 'Wales' }]
    }))
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    expect(within(panel()).getByText('spBv1.0/Wales/NDATA/gwy_aaaabbbbccccdddd')).toBeTruthy()
  })

  it('falls back to a wildcard only where no group is recorded', async () => {
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const topic = within(panel()).getByText(/spBv1\.0\/\+\/NDATA/)
    expect(topic).toBeTruthy()
    // And says why, rather than leaving the wildcard unexplained.
    expect(helpTipText('What Sparkplug Topic Path means', panel())).toMatch(/No Sparkplug group is recorded/)
  })

  it('names the gateway’s devices once, not a count and then a list', async () => {
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const p = within(panel())
    expect(p.getByText('Devices (1)')).toBeTruthy()
    expect(p.getByText('Simulated_CNC_01')).toBeTruthy()
    // The separate "1 (1 online)" metadata row is gone -- the named list already answers it.
    expect(p.queryByText(/^1 \(1 online\)$/)).toBeNull()
  })
})

describe('Context panel layout invariants', () => {
  it('keeps the cells table to one row per cell', async () => {
    // A cell is one row and the detail is in the drawer; this pins that it stayed that way.
    render(<CellsTab showToast={vi.fn()} hasPermission={() => true} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Assembly Line 1')).toBeInTheDocument())

    const table = document.querySelector('.page-main .card table')
    // One table on the page, not one per cell plus two nested in each.
    expect(document.querySelectorAll('.page-main .card table')).toHaveLength(1)
    expect(table.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(table.querySelectorAll('table')).toHaveLength(0)
  })

  it('puts a gateway\'s device list above its actions, not below them', async () => {
    render(<GatewaysTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()} onViewTrail={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Host_Gateway_NodeRED')).toBeInTheDocument())

    fireEvent.click(list().getByText('Host_Gateway_NodeRED'))
    await waitFor(() => expect(isOpen()).toBe(true))

    const facts = panel().querySelector('.context-panel-facts')
    const actions = panel().querySelector('.context-panel-actions')
    expect(within(facts).getByText('Devices (1)')).toBeTruthy()
    // "Which devices" is another thing the panel SAYS, not another thing it does.
    expect(facts.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows the device topic device_sparkplug_topics names, group and all', async () => {
    // A device's address is its edge node's address plus its own id, and the group is the one its
    // gateway publishes under. Printing `+` there threw away a segment we hold.
    api.get.mockImplementation(routeGet({
      gateways: [{ ...gateway, sparkplug_group: 'Wales' }],
      topics: [{
        device_id: 'dev-1', group_id: 'Wales', edge_node_id: 'gwy_aaaabbbbccccdddd',
        topic_device_id: 'dev_1111222233334444',
        ddata_topic: 'spBv1.0/Wales/DDATA/gwy_aaaabbbbccccdddd/dev_1111222233334444'
      }]
    }))
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    fireEvent.click(list().getByText('Simulated_CNC_01'))
    await waitFor(() => expect(isOpen()).toBe(true))

    expect(within(panel()).getByText('spBv1.0/Wales/DDATA/gwy_aaaabbbbccccdddd/dev_1111222233334444')).toBeTruthy()
  })

  it('says why the device topic group is a wildcard when it is', async () => {
    // Only a device with no gateway has wildcards: the view names no group or edge node for it.
    api.get.mockImplementation(routeGet({
      devices: [{ ...device, active_gateway_id: null }],
      topics: [{ device_id: 'dev-1', group_id: null, edge_node_id: null, topic_device_id: 'dev_1111222233334444', ddata_topic: null }]
    }))
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    fireEvent.click(list().getByText('Simulated_CNC_01'))
    await waitFor(() => expect(isOpen()).toBe(true))

    expect(within(panel()).getByText('spBv1.0/+/DDATA/+/dev_1111222233334444')).toBeInTheDocument()
    expect(helpTipText('What Sparkplug Topic Path means', panel())).toMatch(/no serving gateway, so the group and edge node segments are wildcards/)
  })

  /* The model was the last section, after the actions, and on a 1080 screen it started below the
     fold (#1061). It then took a section of its own, the drawer's width, between the fields and the
     actions, and every drawer load and turned it (#1380). It is now one action, which opens the
     model in a dialog: the drawer is the fields, then the actions, and loads nothing of the model. */
  it('has no 3D model section: the fields run into the actions, and the model is one action', async () => {
    render(
      <DevicesTab showToast={vi.fn()} hasPermission={() => true} initialSearchFilter="" onClearFilter={vi.fn()}
        initialSchemaFilter="" onClearSchemaFilter={vi.fn()} onSelectDevice={vi.fn()} onViewTrail={vi.fn()} />
    )
    await waitFor(() => expect(screen.getByText('Simulated_CNC_01')).toBeInTheDocument())

    fireEvent.click(list().getByText('Simulated_CNC_01'))
    await waitFor(() => expect(isOpen()).toBe(true))

    // One stack of fields, nothing beside them.
    const fields = panel().querySelectorAll('.context-panel-body > dl')
    expect(fields).toHaveLength(1)
    expect([...fields[0].querySelectorAll('dt')].map(dt => dt.textContent)).toEqual([
      'Device UUID', 'Description', 'Sparkplug Device ID', 'Sparkplug Topic Path',
      'Serving Gateway', 'Location', 'Unified Namespace Topic', 'Schema', 'Metric groups'
    ])

    // No facts, and nothing of the model in the drawer.
    expect(panel().querySelector('.context-panel-facts')).toBeNull()
    expect(within(panel()).queryByText('3D Model')).toBeNull()
    expect(within(panel()).queryByTestId('model-3d-input')).toBeNull()
    expect(panel().querySelector('.model-viewer-frame, model-viewer')).toBeNull()
    const actions = panel().querySelector('.context-panel-actions')
    expect(fields[0].compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(actions).getByRole('button', { name: /3D Model/ })).toBeInTheDocument()

    // One tool, the Suppression windows, between the fields and the actions.
    const tools = panel().querySelector('.context-panel-extras')
    expect([...tools.children].map(c => c.className)).toEqual(['suppression-windows'])
  })

  it('leaves no rule for the 3D model section it no longer has', () => {
    for (const gone of [/\.model-section(?![\w-])/, /@container model-section/, /\.context-panel-section-label-icon(?![\w-])/]) {
      expect(APP_CSS).not.toMatch(gone)
    }
  })
})

describe('The actions, two to a row', () => {
  it('fill two 200px columns where they fit, and one where they do not, in the grid every section uses', () => {
    const rule = APP_CSS.match(/\n\.context-buttons \{([\s\S]*?)\n\}/)[1]
    expect(rule).toMatch(/display:\s*grid/)
    expect(rule).toMatch(/grid-template-columns:\s*repeat\(auto-fill, minmax\(200px, 1fr\)\)/)
    // The Actions section's own rule rules it off, and lays out nothing.
    expect(APP_CSS.match(/\n\.context-panel-actions \{([\s\S]*?)\n\}/)[1]).not.toMatch(/display:|grid/)
  })

  it('give the label, the primary, a danger action and a lone action the whole row', () => {
    const span = APP_CSS.match(/\n((?:\.context-buttons > [^,{]+,\n)+\.context-buttons > [^{]+) \{ grid-column: 1 \/ -1; \}/)
    expect(span).not.toBeNull()
    const selectors = span[1].split(',\n').map(s => s.trim())
    expect(selectors).toEqual([
      '.context-buttons > .context-panel-section-label',
      '.context-buttons > .btn-primary',
      '.context-buttons > .context-action-danger',
      '.context-buttons > .context-action:only-child',
      '.context-buttons > .context-panel-section-label:first-child + .context-action:last-child',
    ])
  })

  it('wrap a label too long for its column rather than overflowing it', () => {
    const rule = APP_CSS.match(/\n\.context-action \{([\s\S]*?)\n\}/)[1]
    expect(rule).toMatch(/white-space:\s*normal/)
    expect(rule).toMatch(/min-width:\s*0/)
  })
})
