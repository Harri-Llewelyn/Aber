import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HistoryTab } from '../components/tabs/HistoryTab'
import { MachineIdentityDrawer } from '../components/tabs/MachineIdentityDrawer'
import { SessionsTable } from '../components/common/SessionsTable'
import { describePrincipal, tokenStatus } from '../utils/serviceIdentities'
import { LED_BY_A_TIME, NAMED_BY, PAGES, primeListReads, readmeRows, tableOf } from '../test/listTables'
import { outsideRows, outsideTableOf, primeOutsideReads } from './tablesOutsideTheLists'

/**
 * Every row of a table is one height, at every card width (frontend/README.md, Table and Row
 * Conventions). jsdom measures no row, so what is held here is what the height is built from: each list
 * table's name column is `fit-name`, its share of the card, and every row's name is one line, cut and
 * sliding (OverflowText), with what follows it whole on that line; a table led by a time gives every
 * row's time the same lines. The tables outside the list pages that read as lists are held too, every
 * other text in their cells one line as well. The heights themselves are measured in a browser.
 */

vi.mock('../api', async () => {
  const actual = await vi.importActual('../api')
  return {
    ...actual,
    api: {
      get: vi.fn(), post: vi.fn(), put: vi.fn(),
      readAutomations: vi.fn(), automationsForEntity: vi.fn(), findEntities: vi.fn(),
      listCaptures: vi.fn(), activeCaptureJob: vi.fn(), recentCaptureJobs: vi.fn(),
      activePlaybackJob: vi.fn(), recentPlaybackJobs: vi.fn(), displayNamesFor: vi.fn(),
      jobHistory: vi.fn(), listBackupRuns: vi.fn(), backupRunSummary: vi.fn(), activeBackupJob: vi.fn(), newestBackupIds: vi.fn(),
      backupOffsiteDestination: vi.fn(), historianBackupState: vi.fn(), platformBackupState: vi.fn(),
      listColdStorage: vi.fn(), coldArchiveBacklog: vi.fn(), rawTelemetryWindow: vi.fn(), archiveCredentialIsSet: vi.fn(),
      enrolmentReadiness: vi.fn(), gatewayHoldsBrokerCredential: vi.fn(),
      ...Object.fromEntries((await vi.importActual('./outsideReads.js')).OUTSIDE_READS.map(name => [name, vi.fn()])),
    },
  }
})
vi.mock('../lib/supabaseClient', () => ({ supabase: { functions: { invoke: vi.fn() } } }))
// The History page's charts draw nothing here: its pickers are tables.
vi.mock('uplot', () => {
  class FakePlot { setSize() {} destroy() {} }
  FakePlot.paths = { stepped: () => () => null }
  return { default: FakePlot }
})

import { api } from '../api'

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
const README = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf8')

beforeEach(primeListReads)
afterEach(cleanup)

const labelOf = (th) => th.textContent.trim()
/** The body rows, a group row (which spans every column) left out. */
const bodyRows = (table) => [...table.querySelectorAll('tbody tr')].filter(tr => ![...tr.children].some(td => td.colSpan > 1))

/**
 * A name cell as the rule draws it: `fit-name`, its first line the name, cut and sliding. A person's
 * picture (PersonPicture) may come before the name, outside the cut.
 */
function expectCutName(cell, what) {
  expect(cell, what).toHaveClass('fit-name')
  const line = cell.querySelector(':scope > .fit-name-line')
  expect(line, `${what}: the name is not on a .fit-name-line`).toBeTruthy()
  const name = [...line.children].find(el => !el.classList.contains('person-picture'))
  const cut = name.classList.contains('overflow-text') ? name : name.querySelector('.overflow-text')
  expect(cut, `${what}: "${name.textContent}" is not cut to one line`).toBeTruthy()
  expect(cut.textContent.trim().length).toBeGreaterThan(0)
}

const NAMED = readmeRows(README).filter(r => !LED_BY_A_TIME.includes(r.key))

describe('the README names a rule for every row', () => {
  it('in Table and Row Conventions', () => {
    const section = README.slice(README.indexOf('\n## Table and Row Conventions\n'))
    expect(section).toContain('**Every row of a table is one height, at every card width**')
    // Every list table is held here or led by a time.
    expect([...NAMED.map(r => r.key), ...LED_BY_A_TIME].sort()).toEqual(Object.keys(PAGES).sort())
  })
})

describe.each(NAMED.map(r => [r.key, r]))('%s', (key, row) => {
  it('names each row in one line, cut and sliding', async () => {
    const table = await tableOf(key)
    const heads = [...table.querySelector('thead tr').children]
    // The README names the column first among those that stay.
    const nameHead = heads.find(th => labelOf(th) === (NAMED_BY[key] || row.stays[0]))
    const rows = bodyRows(table)
    expect(rows.length).toBeGreaterThan(0)
    for (const tr of rows) {
      const cell = tr.children[heads.indexOf(nameHead)]
      if (NAMED_BY[key]) {
        // The Audit Trail's entity, a chip or a lane's label, cut to its own share.
        expect(cell.querySelector('.overflow-text'), `${key}: "${cell.textContent}" is not cut to one line`).toBeTruthy()
      } else {
        expect(nameHead, `${key}: the name's header`).toHaveClass('fit-name')
        expectCutName(cell, key)
      }
    }
  })
})

describe.each(LED_BY_A_TIME.map(key => [key]))('%s', (key) => {
  it('gives every row\'s time the same lines', async () => {
    const table = await tableOf(key)
    const shapes = bodyRows(table).map(tr => [...tr.children[0].children].map(el => el.tagName).join(' '))
    expect(shapes.length).toBeGreaterThan(0)
    expect(new Set(shapes).size).toBe(1)
  })
})

/**
 * What keeps a cell's words to one line: an OverflowText, cut and sliding; a badge, a button, an id
 * chip or a chip line, each one line; or a class App.css holds on one line (NO_WRAP).
 */
const ONE_LINE = '.overflow-text, .badge, button, .copyable-id, .tag-list-line'
/** Classes whose words App.css keeps on one line, whole: a log line's time, a built-in rule's state, a purge date, when an alert started. */
const NO_WRAP = {
  '.cell-log-time': '.table-logs .cell-log-time {', '.built-in-state-cell': '.built-in-state-cell {', '.cell-purge-date': '.cell-purge-date {',
  '.alert-history-time': '.alert-history-time {',
}

/** Every word in a cell other than the name is on one line: in ONE_LINE or NO_WRAP, or a single word. */
function expectOneLineCells(table, key, nameIndex) {
  const keep = [ONE_LINE, ...Object.keys(NO_WRAP)].join(', ')
  for (const tr of bodyRows(table)) {
    ;[...tr.children].forEach((td, i) => {
      if (i === nameIndex) return
      const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const words = node.textContent.trim()
        if (!/\s/.test(words)) continue
        expect(node.parentElement.closest(keep), `${key}: "${words}" may wrap`).toBeTruthy()
      }
    })
  }
}

/**
 * Where a badge may stand in a cell: on a line a line of text high, as App.css draws `.badge-line`, the
 * name's line and a chip line of badges. A badge alone in a cell is a little taller than the text, its
 * border, so its row would be taller than one with a word or a dash in its place.
 */
const BADGE_LINE = '.badge-line, .fit-name-line, .tag-list-shown'

function expectBadgesOnALine(table, key) {
  const heads = [...table.querySelector('thead tr').children].map(labelOf)
  const loose = new Set()
  for (const tr of bodyRows(table)) {
    ;[...tr.children].forEach((td, i) => {
      for (const badge of td.querySelectorAll('.badge')) {
        if (!badge.closest(BADGE_LINE)) loose.add(`${heads[i] || `column ${i + 1}`}: ${badge.textContent.trim()}`)
      }
    })
  }
  expect([...loose], `${key}: badges not on a line a line of text high`).toEqual([])
}

describe('the tables outside the list pages', () => {
  beforeEach(primeOutsideReads)
  const OUTSIDE = outsideRows(README)

  it('keep a log line\'s time and a built-in rule\'s state whole, on one line', () => {
    for (const rule of Object.values(NO_WRAP)) expect(APP_CSS.slice(APP_CSS.indexOf(`\n${rule}`)).split('}')[0]).toContain('white-space: nowrap')
  })

  it.each(OUTSIDE.map(r => [r.key, r]))('%s names each row in one line, cut and sliding, and keeps every other text to one line', async (key, row) => {
    const table = await outsideTableOf(key)
    const heads = [...table.querySelector('thead tr').children]
    const rows = bodyRows(table)
    expect(rows.length).toBeGreaterThan(0)
    // A log line is led by its time, kept whole; its message is cut and slides.
    const nameHead = key === 'System Logs'
      ? heads.find(th => labelOf(th) === 'Message')
      : heads.find(th => labelOf(th) === row.stays[0])
    const at = heads.indexOf(nameHead)
    for (const tr of rows) {
      if (key === 'System Logs') {
        expect(tr.children[at].querySelector('.cut-line > .overflow-text'), `${key}: the message is not cut to one line`).toBeTruthy()
      } else {
        expect(nameHead, `${key}: the name's header`).toHaveClass('fit-name')
        expectCutName(tr.children[at], key)
      }
    }
    expectOneLineCells(table, key, key === 'System Logs' ? -1 : at)
  })
})

/** A row of each place the fixtures' one row does not draw, each a badge: Site-Wide, Area-Wide, no cell, no area. */
const LANE_ROWS = {
  '/api/v1/gateways': (g) => [g,
    { ...g, gateway_id: 'g-site', id: 'g-site', gateway_name: 'Yard_Gateway', name: 'Yard_Gateway', sparkplug_id: 'gwysite', location_scope: 'site_wide', cell_id: null },
    { ...g, gateway_id: 'g-area', id: 'g-area', gateway_name: 'Hall_Gateway', name: 'Hall_Gateway', sparkplug_id: 'gwyarea', location_scope: 'area_wide', area_id: 'area-1', cell_id: null }],
  '/api/v1/devices': (d) => [d,
    { ...d, asset_id: 'd-site', id: 'd-site', asset_name: 'Forklift_01', name: 'Forklift_01', sparkplug_id: 'devsite', location_source: 'site_wide', effective_cell_id: null },
    { ...d, asset_id: 'd-none', id: 'd-none', asset_name: 'Spare_Robot', name: 'Spare_Robot', sparkplug_id: 'devnone', location_source: 'unassigned', effective_cell_id: null }],
  '/api/v1/cells': (c) => [c, { ...c, cell_id: 'cell-2', cell_name: 'Spare Bench', area_id: null }],
}

describe('a badge in a row', () => {
  beforeEach(() => {
    const read = api.get.getMockImplementation()
    api.get.mockImplementation(async (p) => {
      const rows = await read(p)
      const lanes = Object.entries(LANE_ROWS).find(([r]) => p.startsWith(r))
      return lanes && rows.length === 1 ? lanes[1](rows[0]) : rows
    })
  })

  it.each(Object.keys(PAGES).map(key => [key]))('%s stands on a line a line of text high', async (key) => {
    expectBadgesOnALine(await tableOf(key), key)
  })

  describe('outside the list pages', () => {
    beforeEach(primeOutsideReads)
    it.each(outsideRows(README).map(r => [r.key]))('%s stands on a line a line of text high', async (key) => {
      expectBadgesOnALine(await outsideTableOf(key), key)
    })
  })
})

/** A rule's block in App.css, from its selector to its closing brace. */
function cssRule(selector) {
  const at = APP_CSS.indexOf(`\n${selector} {`)
  expect(at, selector).toBeGreaterThanOrEqual(0)
  return APP_CSS.slice(at, APP_CSS.indexOf('}', at))
}
const px = (block, property) => parseFloat(block.slice(block.indexOf(`${property}: `) + property.length + 2))

/**
 * A row's small button in a drawer's table of 12px text is held to a line of that text: its height, by
 * the stylesheet's own numbers, less what `reach`, its rule's negative margin, takes into the padding.
 */
function expectButtonHeldToTheLine(reach) {
  const line = 12 * Number(cssRule('html, body, #root').match(/line-height: ([\d.]+);/)[1])
  const btn = cssRule('.btn')
  const small = cssRule('.btn-sm')
  const button = px(small, 'font-size') * Number(btn.match(/line-height: ([\d.]+);/)[1])
    + 2 * Number(small.match(/padding: (\d+)px/)[1]) + 2 * Number(btn.match(/border: (\d+)px/)[1])
  expect(button + 2 * px(cssRule(reach), 'margin-block'), reach).toBeLessThanOrEqual(line)
}

/**
 * A machine identity's tokens, in its drawer: State is Revoke, a badge (Revoked, Expired) or a dash,
 * and each row is a line of text high whichever it is. Revoke reaches into the cell's padding, so the
 * button is held to the cells' line by the stylesheet's own numbers.
 */
describe('a machine identity\'s tokens', () => {
  const NOW = Date.parse('2026-12-08T12:00:00Z')
  const DAY = 86400000
  const PID = 'b0000000-0000-4000-8000-000000000009'
  const identity = { principal_id: PID, name: 'Line 4 OEE report', permissions: ['telemetry:read'], can_sign_in: false }
  const mint = (jti, issuedDaysAgo, expiresInDays) => ({
    jti, principal_id: PID, issued_at: new Date(NOW - issuedDaysAgo * DAY).toISOString(),
    expires_at: new Date(NOW + expiresInDays * DAY).toISOString(), lastUsedAt: null,
  })
  const status = tokenStatus([mint('live', 10, 20), mint('revoked', 12, 18), mint(null, 14, 16), mint('expired', 40, -5)], NOW, new Set(['revoked']))

  it('puts Revoke, a badge or a dash in State, each badge on a line a line of text high', () => {
    window.history.replaceState(null, '', '/access-control/identities?expired=1')
    render(<MachineIdentityDrawer identity={identity} meta={describePrincipal(PID, identity)} status={status} revocation={null} now={NOW} onClose={() => {}} />)
    const table = document.querySelector('.identity-tokens-table table')
    const states = bodyRows(table).map(tr => tr.lastElementChild)
    expect(states.map(td => (td.querySelector('button') ? 'Revoke' : td.textContent.trim()))).toEqual(['Revoke', 'REVOKED', '—', 'EXPIRED'])
    for (const td of states) expect(td).toHaveClass('row-actions')
    expectBadgesOnALine(table, 'A machine identity\'s tokens')
  })

  it('keeps each cell to one line and holds Revoke to the line, so no state makes its row taller', () => {
    expect(cssRule('.identity-tokens-table td')).toContain('font-size: 12px;')
    expect(APP_CSS).toContain('\n.identity-tokens-table td { white-space: nowrap; }')
    expect(cssRule('.identity-tokens-table td.row-actions > .badge-line')).toContain('justify-content: end;')
    expectButtonHeldToTheLine('.identity-tokens-table td.row-actions .btn-sm')
  })
})

/**
 * A person's sessions, in their People drawer: each row ends with End, which reaches into the cell's
 * padding as a token's Revoke does, so a row is a line of the 12px text high, with End or without.
 */
describe('a person\'s sessions, in their People drawer', () => {
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  const sessions = [
    { id: 's1', created_at: '2026-12-07T09:00:00Z', last_active_at: '2026-12-08T11:00:00Z', user_agent: CHROME, service_name: null, is_current: false },
    { id: 's2', created_at: '2026-12-06T09:00:00Z', last_active_at: '2026-12-08T09:00:00Z', user_agent: null, service_name: 'grafana', is_current: false },
  ]

  it('ends each row with End, every other cell one line', () => {
    render(<SessionsTable sessions={sessions} theirs onEnd={() => {}} className="person-sessions-table" />)
    const table = document.querySelector('.person-sessions-table > table')
    const rows = bodyRows(table)
    expect(rows).toHaveLength(2)
    for (const tr of rows) {
      expect(tr.lastElementChild).toHaveClass('row-actions')
      expect(tr.lastElementChild.querySelector('button')).toHaveClass('btn-sm')
      expectCutName(tr.firstElementChild, 'Where')
    }
    expectOneLineCells(table, 'A person\'s sessions', 0)
    expectBadgesOnALine(table, 'A person\'s sessions')
  })

  it('holds End to a line of the cells\' text, by a rule as specific as a list\'s and later', () => {
    expect(cssRule('.person-sessions-table tr > :is(th, td)')).toContain('font-size: 12px;')
    expectButtonHeldToTheLine('.person-sessions-table td.row-actions .btn-sm')
    expect(APP_CSS.indexOf('\n.person-sessions-table td.row-actions .btn-sm {'))
      .toBeGreaterThan(APP_CSS.indexOf('\n.table-fit td.row-actions .btn-sm {'))
  })
})

/** A selector list's selectors, split at its commas but not at those inside `:is()` or `:not()`. */
function splitSelectors(list) {
  const out = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
    else if (list[i] === ',' && depth === 0) { out.push(list.slice(start, i).trim()); start = i + 1 }
  }
  out.push(list.slice(start).trim())
  return out
}

const bySpecificity = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/**
 * A selector's specificity, [ids, classes, types], for the shapes App.css uses: `:is()`, `:not()` and
 * `:has()` count their most specific argument, `:where()` nothing.
 */
function specificity(selector) {
  const sum = [0, 0, 0]
  const rest = selector.replace(/:(is|not|has|where)\(((?:[^()]|\([^()]*\))*)\)/g, (_, fn, args) => {
    if (fn !== 'where') splitSelectors(args).map(specificity).sort(bySpecificity).at(-1).forEach((n, i) => { sum[i] += n })
    return ' '
  })
  sum[0] += (rest.match(/#[\w-]+/g) || []).length
  sum[1] += (rest.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) || []).length
  sum[2] += (rest.replace(/[.#:][\w-]+|\[[^\]]*\]/g, ' ').match(/[a-z][\w-]*/gi) || []).length
  return sum
}

/** App.css's rules in order, comments out, each `{ selectors, body, at }`; a rule inside an at-rule too. */
const CSS_RULES = [...APP_CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(m => ({ selectors: splitSelectors(m[1].trim()), body: m[2], at: m.index }))

/**
 * A drawer's table of 12px cells keeps its headers at 11px: the header's rule wins the cascade against
 * every rule of the table that gives its header cells 12px, by being more specific, or as specific
 * and later. A header rule a selector short (`.x th` against `.x tr > :is(th, td)`) loses, and its
 * headers are 12px.
 */
describe('a drawer table\'s headers', () => {
  it('reads specificity as the cascade does', () => {
    expect(specificity('.table-fit tr:not(.table-group-row) > :is(th, td)')).toEqual([0, 2, 2])
    expect(specificity('.person-sessions-table tr > :is(th, td)')).toEqual([0, 1, 2])
    expect(specificity('.person-sessions-table th')).toEqual([0, 1, 1])
    expect(specificity('.person-sessions-table td.row-actions .btn-sm')).toEqual([0, 3, 1])
  })

  it.each([['person-sessions-table'], ['app-approvals-table'], ['identity-tokens-table']])('.%s keeps its 11px headers against its 12px cells', (table) => {
    const setting = (size) => CSS_RULES
      .filter(r => r.body.includes(`font-size: ${size};`))
      .flatMap(r => r.selectors
        .filter(s => s.startsWith(`.${table} `) && /\bth\b/.test(s))
        .map(s => ({ s, spec: specificity(s), at: r.at })))
    const heads = setting('11px')
    const cells = setting('12px')
    expect(heads.length, `${table}: no 11px header rule`).toBeGreaterThan(0)
    expect(cells.length, `${table}: no 12px cell rule`).toBeGreaterThan(0)
    for (const head of heads) {
      for (const cell of cells) {
        expect(bySpecificity(head.spec, cell.spec) || head.at - cell.at, `${head.s} loses to ${cell.s}`).toBeGreaterThan(0)
      }
    }
  })
})

describe('History\'s pickers', () => {
  const at = (url) => window.history.replaceState(null, '', url)
  const device = { asset_id: 'd1', asset_name: 'Lathe_With_A_Name_Longer_Than_Its_Column', sparkplug_id: 'dev1', status: 'ONLINE', submodel_schema_ids: ['s1'], cell_id: 'c1', cell_name: 'Bay 1', area_id: 'a1', area_name: 'Hall', effective_cell_id: 'c1' }
  const schema = { schema_uuid: 's1', schema_name: 'Lathe_Schema', status: 'active', schema_definition: { properties: { 'Controller/PARTS_PER_HOUR': { type: 'number' }, 'Spindle/LOAD': { type: 'number' } } } }
  const catalog = [{ metric_uuid: 'd1', name: 'Controller/PARTS_PER_HOUR', units: 'COUNT/HOUR', derivation: { kind: 'counter_rate', input: 'Controller/PART_COUNT' } }]
  beforeEach(() => {
    api.get.mockImplementation((p) => Promise.resolve(
      p.startsWith('/api/v1/devices') ? [device]
        : p.startsWith('/api/v1/schemas') ? [schema]
          : p.startsWith('/api/v1/metric-catalog') ? catalog
            : p.startsWith('/api/v1/cells') ? [{ cell_id: 'c1', cell_name: 'Bay 1', area_id: 'a1' }]
              : p.startsWith('/api/v1/areas') ? [{ area_id: 'a1', area_name: 'Hall' }]
                : []
    ))
  })

  /* Decided for #1770: a metric's name is cut and slides like every other name, rather than breaking
     after its separators, and its Derived tag stays whole beside it. */
  it('cuts a metric\'s name to one line, its Derived tag whole beside it', async () => {
    at('/history/metric')
    render(<HistoryTab showToast={vi.fn()} userRole="Shopfloor_Manager" />)
    const link = await screen.findByRole('link', { name: 'Controller/PARTS_PER_HOUR' })
    expect(link.querySelector('wbr')).toBeNull()
    const cell = link.closest('td')
    expectCutName(cell, 'Metric')
    expect(cell.querySelector('.fit-name-line > .badge')).toHaveTextContent('Derived')
    expect(cell.querySelector('.fit-name-line > .badge')).toHaveClass('derived-tag')
    expect(cell.closest('table').querySelector('thead th')).toHaveClass('fit-name')
    // Its unit, % of the time, is one line too, cut and sliding.
    expect(cell.closest('tr').children[1].querySelector('.cut-line .overflow-text')).toBeTruthy()
  })

  it.each([['/history/device', 'Lathe_With_A_Name_Longer_Than_Its_Column'], ['/history/cell', 'Bay 1'], ['/history/area', 'Hall']])('cuts each name on %s to one line', async (address, name) => {
    at(address)
    render(<HistoryTab showToast={vi.fn()} userRole="Shopfloor_Manager" />)
    const link = await screen.findByRole('link', { name })
    expectCutName(link.closest('td'), address)
  })
})

describe('App.css', () => {
  it('gives the name a quarter of the card, a third below 520px, and cuts it there, a line high whatever badge follows it', () => {
    expect(APP_CSS).toContain('table .fit-name { width: 25%; }')
    expect(APP_CSS.slice(APP_CSS.indexOf('@container table (width < 520px) {'))).toMatch(/^[^}]*table \.fit-name \{ width: 33%; \}/)
    expect(APP_CSS).toContain('table td.fit-name { max-width: 0; }')
    expect(APP_CSS).toMatch(/\.fit-name-line \{[^}]*height: 1lh;/)
  })

  it('keeps four letters of a name, and under 520px makes a tag beside it its icon or its letter', () => {
    expect(APP_CSS).toMatch(/\.fit-name-line > :first-child \{[^}]*min-width: 4ch;/)
    const narrow = APP_CSS.slice(APP_CSS.indexOf('@container table (width < 520px) {'))
    expect(narrow).toContain('.fit-name-line > .badge:has(> svg) { font-size: 0;')
    expect(narrow).toContain(".fit-name-line > .derived-tag::before { content: 'D' / '';")
  })

  it('cuts any other text to the room its column is given, and never widens the table for it', () => {
    expect(APP_CSS).toContain('.cut-line { display: grid; grid-template-columns: minmax(0, max-content); min-width: 0; }')
  })
})
