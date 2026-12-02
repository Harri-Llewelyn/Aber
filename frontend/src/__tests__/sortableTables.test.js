import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Every table in the dashboard can be sorted by its columns (#801), except the few listed here
 * with the reason they keep one order. Read from the source: a page that adds a table without
 * adopting `hooks/useTableSort.js` fails here rather than shipping a table nobody can sort.
 *
 * Each file names how many of its tables sort, and why each of the others does not. A sortable
 * table takes one of the hooks below, so the file holds one hook call per sortable table.
 *
 * A table loaded a page at a time sorts on the server (`server`): the browser holds only the rows
 * on screen, so it never sorts them, and its read asks for the order. It names each column the
 * server cannot order by, with the reason, and those are its only headers that do not sort.
 */
const TABLES = {
  'components/common/AppApprovalsTable.jsx': {
    sortable: 0,
    fixed: ["Approvals of apps, a handful: newest first, as the sign-in service lists them. The Allowed Apps tab and an app's drawer on Apps both draw it."]
  },
  'components/common/HelpMarkdown.jsx': {
    sortable: 0,
    fixed: ['A table in a help page: its rows in the order the page writes them, as GitHub shows them.']
  },
  'components/common/SessionsTable.jsx': {
    sortable: 0,
    fixed: ['A person\'s sessions, a handful: the one in use first, then the most recently active. The Sessions tab and a person\'s drawer on People both draw it.']
  },
  'components/common/SiteVocabularyPanel.jsx': { sortable: 1 },
  'components/modals/AssetConfigModal.jsx': { sortable: 2 },
  'components/modals/ServiceTokenInventoryModal.jsx': { sortable: 1 },
  'components/modals/StartPlaybackModal.jsx': {
    sortable: 0,
    fixed: ['A form: each device in the capture, in the capture\'s order, mapped onto a target device.']
  },
  'components/tabs/AccessControlTab.jsx': { sortable: 4 },
  'components/tabs/AppsSection.jsx': { sortable: 1 },
  'components/tabs/ApprovalsTab.jsx': {
    sortable: 1,
    fixed: ['A proposal\'s changes: its fields in the order its form lists them, beside their values.']
  },
  'components/tabs/AreasTab.jsx': { sortable: 1 },
  'components/tabs/AuditTrailTab.jsx': {
    sortable: 1,
    fixed: ['An event\'s changes in its drawer: its properties beside their old and new values, by name.'],
    server: {
      Entity: 'A name resolved in the browser from the lookups and the audit snapshots; Filters › Entity chooses the kinds.',
      Category: 'A class among five, which the key above the list chooses; the server orders by time alone.',
      Action: 'One of the actions Filters › Action chooses; the server orders the trail by time alone.',
      Who: 'A person\'s or a machine identity\'s name, resolved in the browser; Filters › Changed by chooses them.',
      'Changed fields': 'Worked out in the browser from the two snapshots, so the server has nothing to order an event by.'
    }
  },
  'components/tabs/AutomationDetail.jsx': {
    sortable: 0,
    fixed: ["An automation's recent firings, newest first, as they happened: a handful, in the order the alerts were raised."]
  },
  'components/tabs/AutomationsTab.jsx': { sortable: 1 },
  'components/tabs/BackupsTab.jsx': {
    sortable: 1,
    server: {
      Holds: 'A list of the components a backup holds, with no order between them; a run\'s panel lists each file.',
      Retention: 'Worked out in the browser from the retention floor (floorIds), so the server has nothing to order a run by.'
    }
  },
  'components/tabs/BuiltInAlerts.jsx': { sortable: 1 },
  'components/tabs/CaptureHistory.jsx': {
    sortable: 1,
    server: {
      'Started by': 'A person\'s display name, resolved in the browser once the jobs are read, so the server has nothing to order a job by.',
      Failure: 'Free text, what a failed job said went wrong: there is no order between two of them.'
    }
  },
  'components/tabs/CaptureTab.jsx': { sortable: 1 },
  'components/tabs/CellsTab.jsx': { sortable: 1 },
  'components/tabs/ColdStorageTab.jsx': { sortable: 1 },
  'components/tabs/DevicesTab.jsx': { sortable: 3 },
  'components/tabs/EntitiesTab.jsx': { sortable: 3 },
  'components/tabs/GatewaysTab.jsx': { sortable: 1 },
  'components/tabs/HistoryAlerts.jsx': { sortable: 1 },
  'components/tabs/HistoryTab.jsx': { sortable: 4 },
  'components/tabs/MetricsTab.jsx': { sortable: 4 },
  'components/tabs/NotificationsPanel.jsx': {
    sortable: 0,
    fixed: ['The delivery log: the newest 50 messages, newest first, as the server returns them up to a limit: a sort in the browser would sort only the rows on screen.']
  },
  'components/tabs/PeopleSection.jsx': { sortable: 1 },
  'components/tabs/ProfileTab.jsx': {
    sortable: 0,
    fixed: ['A form: each setting in its tab\'s order, with its own Save and Discard.']
  },
  'components/tabs/SchemasTab.jsx': { sortable: 1 },
  'components/tabs/SecondFactorSection.jsx': {
    sortable: 0,
    fixed: ['A person\'s own authenticators, one or two: in the order they were added, as the sign-in lists them.']
  },
  'components/tabs/SettingsTab.jsx': {
    sortable: 0,
    fixed: ['A form: each setting in its category\'s order, with its own Save and Discard.']
  },
  'components/tabs/SystemLogs.jsx': {
    sortable: 0,
    fixed: ["A service's newest log lines, newest first, as the log store returns them up to a limit: a sort in the browser would sort only the lines on screen."]
  },
  'components/tabs/SystemTab.jsx': { sortable: 1 }
}

const SRC = path.resolve(__dirname, '..')
const sources = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name)
  if (e.isDirectory()) return e.name === '__tests__' || e.name === 'test' ? [] : sources(p)
  return /\.jsx?$/.test(e.name) ? [p] : []
})
const relative = (p) => path.relative(SRC, p).split(path.sep).join('/')
const count = (text, pattern) => (text.match(pattern) || []).length

// Comments are blanked first, so a table mentioned in one is not counted.
const code = (p) => fs.readFileSync(p, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (c, lead) => lead + ' '.repeat(c.length - lead.length))

const SORT_HOOK = /\buse(?:Local)?(?:SortableRows|TableSort)\(/g

describe('every table can be sorted, or says why it keeps one order', () => {
  const withTables = sources(SRC)
    .map(p => ({ file: relative(p), text: code(p) }))
    .filter(f => count(f.text, /<table\b/g) > 0)

  it('lists every file that draws a table', () => {
    expect(withTables.map(f => f.file).sort()).toEqual(Object.keys(TABLES).sort())
  })

  it('draws every sortable header\'s arrow at rest, so a header that sorts says so without a pointer', () => {
    const css = fs.readFileSync(path.join(SRC, 'App.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const arrowRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) => /\.sort-arrow/.test(selector))
    expect(arrowRules.length).toBeGreaterThan(0)
    for (const [, selector, body] of arrowRules) {
      expect(body, `${selector.trim()} hides the sort arrow`).not.toMatch(/visibility\s*:\s*hidden|display\s*:\s*none|opacity\s*:\s*0(?![.\d])/)
    }
    const header = code(path.join(SRC, 'components/common/SortHeader.jsx'))
    expect(header).toMatch(/!active \? IconChevronsUpDown/)
  })

  it.each(Object.entries(TABLES))('%s: its tables are the sortable ones and the listed exceptions', (file, spec) => {
    const text = code(path.join(SRC, file))
    const fixed = spec.fixed || []
    expect(count(text, /<table\b/g)).toBe(spec.sortable + fixed.length)
    expect(count(text, SORT_HOOK)).toBe(spec.sortable)
    if (spec.sortable > 0) expect(text).toMatch(/<SortHeader\b/)
    for (const reason of fixed) expect(reason.length).toBeGreaterThan(20)
  })

  it.each(Object.entries(TABLES).filter(([, spec]) => spec.server))(
    '%s: is loaded a page at a time, so it sorts on the server and says why each other column does not',
    (file, spec) => {
      const text = code(path.join(SRC, file))
      expect(count(text, /\buseTableSort\(/g)).toBe(spec.sortable)
      expect(text).not.toMatch(/\buse(?:Local)?SortableRows\(|\bsort\.apply\(/)
      const unsorted = [...text.matchAll(/>([^<>{}]+)<\/ColumnHeader>/g)].map(m => m[1].trim())
      expect(unsorted.sort()).toEqual(Object.keys(spec.server).sort())
      for (const reason of Object.values(spec.server)) expect(reason.length).toBeGreaterThan(20)
    }
  )
})
