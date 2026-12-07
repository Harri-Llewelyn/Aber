import fs from 'node:fs'
import path from 'node:path'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NAMED_BY, PAGES, primeListReads, readmeRows as readmeRowsOf, tableOf } from '../test/listTables'
import { OUTSIDE, outsideRows, outsideTableOf, primeOutsideReads } from './tablesOutsideTheLists'

/**
 * Each list page's table fits its card at every width (frontend/README.md, Table and Row Conventions).
 * jsdom lays nothing out, so what is held here is what the layout is built from: each table takes
 * `table-fit`; each column's header, every cell under it and its `<col>` carry the same `fit-N` step;
 * those steps are the README table's, page by page; and App.css hides each step, below its width, by a
 * query on the scroller, moving the chevron to the last column shown. Whether the columns left fit is
 * measured in a browser at 1920, 1366 and 600px. The tables outside the list pages that read as lists
 * are held the same way, from the README's table of them (tablesOutsideTheLists.jsx).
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
// History's charts draw nothing here: its pickers are tables.
vi.mock('uplot', () => {
  class FakePlot { setSize() {} destroy() {} }
  FakePlot.paths = { stepped: () => () => null }
  return { default: FakePlot }
})

const APP_CSS = fs.readFileSync(path.resolve(__dirname, '../App.css'), 'utf8')
const README = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf8')
const STEPS = [1400, 1280, 1100, 880, 700, 520]

beforeEach(primeListReads)
afterEach(cleanup)

/** Columns a README row names that the page draws only in a state rendered here without them. */
const ONLY_SOMETIMES = {
  // Drawn only on a list narrowed to one entity (`?entity=`).
  'Automations automations': ['Applies because'],
}

const readmeRows = () => readmeRowsOf(README)

/** A cell's fit step, or null for a column that stays. */
const stepOf = (el) => {
  const found = [...el.classList].map(c => /^fit-(\d+)$/.exec(c)?.[1]).filter(Boolean)
  return found.length ? Number(found[0]) : null
}
/** The zero-width characters in `text`, which would change what is copied or searched. */
const zeroWidth = (text) => [...text].filter(ch => [0x200b, 0x200c, 0x200d, 0x2060, 0xad].includes(ch.codePointAt(0)))
const labelOf = (th) => th.textContent.trim()

describe('the README names every list table', () => {
  it('and the steps App.css hides', () => {
    const rows = readmeRows()
    expect(rows.map(r => r.key).sort()).toEqual(Object.keys(PAGES).sort())
    expect(rows[0].headSteps).toEqual(STEPS)
    expect(README).toContain(`The steps are ${STEPS.slice(0, -1).join(', ')} and ${STEPS.at(-1)}`)
  })
})

/** A README row's table takes table-fit, each column carries the README's step, and the name stays. */
function holdsItsSteps(table, key, row) {
  const heads = [...table.querySelector('thead tr').children]
  const named = heads.filter(th => labelOf(th))

  // The README's word for each column, as the page draws it.
  const expected = new Map(row.stays.map(l => [l, null]))
  for (const [n, labels] of Object.entries(row.steps)) for (const l of labels) expected.set(l, Number(n))
  for (const th of named) {
    const label = labelOf(th)
    if (!expected.has(label)) {
      // An icon or a tick-box column has no word; any other column is in the README.
      expect(stepOf(th), `${key}: "${label}" has a step and is not in the README`).toBeNull()
      continue
    }
    expect(stepOf(th), `${key}: "${label}"`).toBe(expected.get(label))
  }
  const drawn = new Set(named.map(labelOf))
  for (const label of expected.keys()) {
    if ((ONLY_SOMETIMES[key] || []).includes(label)) continue
    expect(drawn.has(label), `${key}: the README names "${label}", which the table does not draw`).toBe(true)
  }

  // Every body row's cells, column by column; a group row spans them and is left out.
  const rows = [...table.querySelectorAll('tbody tr')].filter(tr => ![...tr.children].some(td => td.colSpan > 1))
  expect(rows.length).toBeGreaterThan(0)
  for (const tr of rows) {
    expect([...tr.children].map(stepOf)).toEqual(heads.map(stepOf))
  }
  const cols = [...table.querySelectorAll('colgroup > col')]
  if (cols.length) expect(cols.map(stepOf)).toEqual(heads.map(stepOf))

  // The name stays at every width. That it is cut to one line is tableRowsAreOneHeight.test.jsx's.
  expect(row.stays.length).toBeGreaterThan(0)
  const nameHead = NAMED_BY[key] ? named.find(th => labelOf(th) === NAMED_BY[key]) : named[0]
  expect(stepOf(nameHead)).toBeNull()
  expect(zeroWidth(table.textContent)).toEqual([])
}

describe.each(readmeRows().map(r => [r.key, r]))('%s', (key, row) => {
  it('takes table-fit, each column carries the README\'s step, and the name stays', async () => {
    holdsItsSteps(await tableOf(key), key, row)
  })
})

describe('the tables outside the list pages', () => {
  beforeEach(primeOutsideReads)

  it('are each in the README\'s table of them, with the steps App.css hides', () => {
    const rows = outsideRows(README)
    expect(rows.map(r => r.key).sort()).toEqual(Object.keys(OUTSIDE).sort())
    expect(rows[0].headSteps).toEqual(STEPS)
  })

  it.each(outsideRows(README).map(r => [r.key, r]))('%s takes table-fit, each column carries the README\'s step, and the name stays', async (key, row) => {
    holdsItsSteps(await outsideTableOf(key), key, row)
  })
})

describe('App.css', () => {
  const blockOf = (query) => {
    const at = APP_CSS.indexOf(`@container table (${query}) {`)
    return at < 0 ? '' : APP_CSS.slice(at, APP_CSS.indexOf('\n}\n', at))
  }

  it('makes a list table\'s scroller the container the steps are read from', () => {
    expect(APP_CSS).toMatch(/\n\.table-wrap:has\(> \.table-fit\) \{[^}]*container: table \/ inline-size;/)
  })

  it.each(STEPS)('hides fit-%i below it, and moves the chevron to the last column shown', (n) => {
    const block = blockOf(`max-width: ${n - 1}px`)
    expect(block).toContain(`.table-fit:not(:has(.table-group-row)) .fit-${n} { display: none; }`)
    // A group row spans every column, so there the column stays in the grid at no width or height.
    expect(block).toContain(`.table-fit:has(.table-group-row) .fit-${n} { visibility: hidden; width: 0; padding: 0; font-size: 0; line-height: 0; }`)
    expect(block).toContain(`.table-fit:has(.table-group-row) .fit-${n} > * { display: none; }`)
    const wider = STEPS.filter(s => s >= n).map(s => `.fit-${s}`).join(', ')
    expect(block).toContain(`.table-fit tr.row-selectable > td:nth-last-child(1 of :not(${wider})) { --fit-chevron: ""; position: relative; padding-right: 40px; }`)
    // Where the cells have closed up, the last header shown keeps the room its sort arrow hangs in.
    if (n <= 880) expect(block).toContain(`.table-fit thead th:nth-last-child(1 of :not(${wider})) { padding-right: 16px; }`)
  })

  // A table with group rows keeps a hidden cell in its grid, where a wider step's chevron or sort-arrow
  // padding would show as a blank strip.
  it.each(STEPS)('gives a cell hidden below %i back the padding a wider step gave it for the chevron', (n) => {
    expect(blockOf(`max-width: ${n - 1}px`)).toContain(`.table-fit:has(.table-group-row) :is(tr.row-selectable > td, thead th).fit-${n} { padding: 0; }`)
  })

  it('draws the moved chevron only where a step put it', () => {
    expect(APP_CSS).toContain('.table-fit tr.row-selectable > td:not(:last-child)::after {\n  content: var(--fit-chevron, none);')
  })

  it('cuts an id column to its share rather than widen it', () => {
    expect(APP_CSS).toContain('.table-fit td.fit-id { max-width: 0; }')
    expect(APP_CSS).toMatch(/\n\.table-fit \.fit-id \{ width: \d+%; \}/)
  })

  it('gives the Metrics tables no width of their own to scroll by', () => {
    expect(APP_CSS).not.toMatch(/\.metric-table[\w-]* \{[^}]*min-width/)
  })
})
