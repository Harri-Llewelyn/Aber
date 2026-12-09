import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dialogsIn, withoutComments } from '../../../scripts/lib/jsx-dialogs.mjs'

/**
 * A page shows one table: a second list opens in a dialog from a toolbar button that counts it, as
 * Delivery Log (n) and Subscriptions (n) do on Settings › Notifications. frontend/README.md, The
 * toolbar.
 *
 * Read from the source, through composition: a page's tables are its own and those of every
 * component it renders, followed by name through the files that declare them, outside a dialog
 * (`<Modal>`, `<ConfirmModal>`) or a drawer (`<ContextPanel>`). So a panel that draws a table of its
 * own beside the table its page hands it as children counts both, which one file's `<table` count
 * cannot see.
 *
 * A page that draws more than one shows them one at a time (one per sub-tab, or one per state), and
 * is listed here with the component that draws each table and why. A component named by a variable
 * or a prop is not followed.
 */

const SRC = path.resolve(__dirname, '..')
const AWAY = ['Modal', 'ConfirmModal', 'ContextPanel']

/** Pages that draw more than one table: each table by the component that draws it, and why only
 *  one shows at a time. */
const PAGES = {
  AccessControlTab: {
    tables: ['AccessControlTab', 'AccessControlTab', 'AccessControlTab', 'AccessControlTab', 'AppsSection', 'PeopleSection'],
    why: 'One per sub-tab: People, Apps, Broker credentials, Machine identities, Broker accounts and Broker roles.',
  },
  ApprovalsTab: { tables: ['ProposalTable', 'ProposalTable'], why: 'One per sub-tab: Awaiting a decision and Decided.' },
  AutomationsTab: {
    tables: ['AutomationList', 'BlueprintsTab', 'BuiltInAlerts'],
    why: 'One per sub-tab: Automations, or Blueprints or Built-in, which the page returns in its place.',
  },
  CaptureTab: {
    tables: ['CaptureTab', 'JobTable', 'JobTable'],
    why: 'One per sub-tab: Gateways and Devices list what to record; Captures and Playbacks list the finished jobs, or one by its id.',
  },
  DevicesTab: { tables: ['DevicesTab', 'DevicesTab', 'DevicesTab'], why: 'One per sub-tab: Registered, Quarantine and Replay.' },
  EntitiesTab: { tables: ['EntitiesTab', 'EntitiesTab', 'EntitiesTab'], why: 'One per sub-tab: Active, Archived and Retired.' },
  HistoryTab: {
    tables: ['AreaPicker', 'CellPicker', 'DevicePicker', 'HistoryAlerts', 'MetricChooser'],
    why: 'One per sub-tab: Area, Cell, Device and Metric list what to choose until one is chosen; Alerts lists the alerts.',
  },
  MetricsTab: {
    tables: ['MetricsTab', 'MetricsTab', 'MetricsTab', 'MetricsTab'],
    why: 'One per sub-tab: Metric Catalog, Derived, Deprecated Metrics and Uncatalogued.',
  },
  ProfileTab: {
    tables: ['AppApprovalsTable', 'ProfileTable', 'ProfileTable', 'ProfileTable', 'SecondFactorSection', 'SessionsTable'],
    why: 'One per sub-tab: Account, Appearance, Notifications, Sessions, MFA and Allowed Apps.',
  },
  SystemTab: { tables: ['ServiceTable', 'SystemLogs'], why: 'One per sub-tab: a group\'s services, or Logs.' },
}

/** A source without its comments, and with every dialog and drawer blanked: what a page shows. */
function onPage(src) {
  let text = withoutComments(src).replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, (m) => m.replace(/[^\n]/g, ' '))
  const away = dialogsIn(text, AWAY)
  const unread = away.filter(e => e.problem)
  if (unread.length) throw new Error(unread.map(e => `line ${e.line}: ${e.problem}`).join('; '))
  for (const { start, end } of away) text = text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end)
  return text
}

const DECLARATION = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let|class)\s+([A-Za-z_$][\w$]*))/gm

/** A file's top-level declarations: each name with its text, to the next one. */
function declarationsIn(text) {
  const starts = [...text.matchAll(DECLARATION)].map(m => ({ name: m[1] || m[2], at: m.index }))
  return new Map(starts.map((d, i) => [d.name, text.slice(d.at, starts[i + 1]?.at ?? text.length)]))
}

/** The names a file imports from another of `files`, each with the file and the name it has there. */
function importsIn(file, text, files) {
  const found = new Map()
  for (const [, clause, spec] of text.matchAll(/^import\s+([^'"]+?)\s+from\s+['"](\.[^'"]+)['"]/gm)) {
    const base = path.posix.join(path.posix.dirname(file), spec)
    const target = ['', '.jsx', '.js', '/index.jsx', '/index.js'].map(e => base + e).find(f => files.has(f))
    if (!target) continue
    const [, deflt, named] = clause.match(/^([\w$]+)?\s*,?\s*(?:\{([^}]*)\})?/) ?? []
    if (deflt) found.set(deflt, { file: target, name: 'default' })
    for (const part of (named ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
      const [name, as = name] = part.split(/\s+as\s+/)
      found.set(as, { file: target, name })
    }
  }
  return found
}

/**
 * Every table a component shows, by the name of the component that draws it, in `files` (a Map of
 * path to source).
 */
function tablesOf(files, file, name) {
  const read = new Map()
  const fileOf = (f) => {
    if (!read.has(f)) {
      const text = onPage(files.get(f))
      read.set(f, { declarations: declarationsIn(text), imports: importsIn(f, text, files), text })
    }
    return read.get(f)
  }
  const defaultOf = (f) => fileOf(f).text.match(/^export\s+default\s+(?:function\s+)?([A-Za-z_$][\w$]*)/m)?.[1]

  const walk = (f, n, seen) => {
    const key = `${f}:${n}`
    const { declarations, imports } = fileOf(f)
    const body = declarations.get(n)
    if (body === undefined || seen.has(key)) return []
    const tables = Array.from(body.matchAll(/<table\b/g), () => n)
    for (const [, used] of body.matchAll(/<([A-Z][\w$]*)\b/g)) {
      const next = declarations.has(used) && used !== n ? { file: f, name: used } : imports.get(used)
      if (!next) continue
      const target = next.name === 'default' ? defaultOf(next.file) : next.name
      tables.push(...walk(next.file, target, new Set([...seen, key])))
    }
    // A helper of the same file the component calls: what it draws is the component's.
    for (const [helper] of declarations) {
      if (/^[a-z]/.test(helper) && new RegExp(`\\b${helper}\\(`).test(body.slice(body.indexOf('\n')))) {
        tables.push(...walk(f, helper, new Set([...seen, key])))
      }
    }
    return tables
  }
  return walk(file, name, new Set()).sort()
}

const sources = new Map(fs.readdirSync(path.join(SRC, 'components'), { recursive: true })
  .map(f => `components/${String(f).replaceAll('\\', '/')}`)
  .filter(f => /\.jsx?$/.test(f))
  .map(f => [f, fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n')]))

/** The pages: the tabs App.jsx loads, each by its file and the component it takes from it. */
const pages = [...fs.readFileSync(path.join(SRC, 'App.jsx'), 'utf8')
  .matchAll(/import\('\.\/(components\/tabs\/\w+)'\)\.then\(m => \(\{ default: m\.(\w+) \}\)\)/g)]
  .map(([, file, name]) => ({ file: `${file}.jsx`, name }))

describe('a page shows one table', () => {
  it('reads every page App.jsx loads', () => {
    expect(pages.length).toBeGreaterThan(15)
    for (const { file } of pages) expect(sources.has(file), file).toBe(true)
  })

  it.each(pages.map(p => [p.name, p]))('%s draws one table, or is listed with why it shows one at a time', (name, { file }) => {
    const tables = tablesOf(sources, file, name)
    const listed = PAGES[name]
    if (tables.length <= 1) {
      expect(listed, `${name} draws ${tables.length} table(s) now: take it off the list`).toBeUndefined()
      return
    }
    expect(listed, `${name} draws ${tables.length} tables outside a dialog or a drawer (${tables.join(', ')}). ` +
      'Open the second from a toolbar button that counts it, or, where one shows at a time, list the page here with why.').toBeDefined()
    expect(tables).toEqual([...listed.tables].sort())
    expect(listed.why).toMatch(/\w/)
  })

  it('lists only pages App.jsx loads', () => {
    expect(Object.keys(PAGES).filter(n => !pages.some(p => p.name === n))).toEqual([])
  })
})

describe('the reading', () => {
  const files = (entries) => new Map(Object.entries(entries))

  it('counts a table a page hands a panel that draws its own', () => {
    const fixture = files({
      'tabs/Page.jsx': [
        "import { Panel } from './Panel'",
        'export function Page() {',
        '  const list = (<table />)',
        '  return <Panel>{list}</Panel>',
        '}',
      ].join('\n'),
      'tabs/Panel.jsx': [
        'function Others() { return <table /> }',
        'export function Panel({ children }) {',
        '  return <div><Others />{children}</div>',
        '}',
      ].join('\n'),
    })
    expect(tablesOf(fixture, 'tabs/Page.jsx', 'Page')).toEqual(['Others', 'Page'])
  })

  it('does not count a table in a dialog or a drawer, or in a comment', () => {
    const fixture = files({
      'tabs/Page.jsx': [
        "import { Log } from '../modals/Log'",
        '/** A <table> named in a comment. */',
        'export function Page() {',
        '  return (<div>',
        '    <table />',
        '    <ContextPanel fields={<table />}><table /></ContextPanel>',
        '    <Modal title="X"><table /></Modal>',
        '    {/* <table /> */}',
        '    <Log />',
        '  </div>)',
        '}',
      ].join('\n'),
      'modals/Log.jsx': 'export function Log() {\n  return <Modal title="Log"><table /></Modal>\n}',
    })
    expect(tablesOf(fixture, 'tabs/Page.jsx', 'Page')).toEqual(['Page'])
  })

  it('follows a default import, and a helper the component calls', () => {
    const fixture = files({
      'tabs/Page.jsx': [
        "import Other from '../common/Other'",
        'function rows() { return <table /> }',
        'export function Page() {',
        '  return <div>{rows()}<Other /></div>',
        '}',
      ].join('\n'),
      'common/Other.jsx': 'export default function Other() {\n  return <table />\n}',
    })
    expect(tablesOf(fixture, 'tabs/Page.jsx', 'Page')).toEqual(['Other', 'rows'])
  })
})
