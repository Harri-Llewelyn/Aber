import { TABS } from '../navigation'
import { corpusFile, inlineCorpus } from 'virtual:help-corpus'
import { HELP_SECTIONS, THIS_PAGE_SECTION } from './sections'

export { HELP_SECTIONS, THIS_PAGE_SECTION }

/**
 * The help corpus: every Markdown file in the repository's top-level help/, as frontend/helpCorpus.js
 * parses it when the bundle is built. A file's key is its path under help/ without `.md`: `README`
 * (the contents), `guides/tutorial`, `pages/<page>` (pageHelpFile), `site/install`.
 * `scripts/check-docs-drift.mjs` holds the page files to the pages, and the contents to the folder.
 * The image build reaches help/ through a named build context, so this path holds in both trees
 * (see frontend/README.md, Contextual help).
 *
 * Two halves. Each file's title is in the bundle (the `?help` glob below). The token trees are a
 * file of their own, fetched in the background once the first page is drawn (prefetchHelp), and
 * kept in memory, so help opens on an air-gapped terminal whose connection has since failed.
 */
const files = import.meta.glob('../../../help/**/*.md', { query: '?help', import: 'default', eager: true })

/** A glob key's file key: the part after `help/`, without `.md`. */
const keyOf = (path) => path.slice(path.lastIndexOf('/help/') + '/help/'.length, -'.md'.length)

/** `{ [file]: { title, titleId } }`, every file in help/. */
export const HELP_FILES = Object.fromEntries(Object.entries(files).map(([path, parsed]) => [keyOf(path), parsed]))

/** The file the contents view draws. */
export const CONTENTS_FILE = 'README'

/** The help file for a page of the dashboard: named for the page, or as its entry's `help` says. */
export const pageHelpFile = (tabId) => `pages/${TABS.find((t) => t.id === tabId)?.help ?? tabId}`

/**
 * The section of help `file` sits in, `{ title, heading }` (./sections.js): This page for the help of
 * the page `tabId`, else its folder's. Null for a file in no section, such as the contents.
 */
export function helpSection(file, tabId = null) {
  if (tabId && HELP_FILES[file] && file === pageHelpFile(tabId)) return THIS_PAGE_SECTION
  const slash = file.indexOf('/')
  return slash === -1 ? null : HELP_SECTIONS.find((s) => s.folder === file.slice(0, slash)) ?? null
}

/**
 * What a file is called: its leading `# ` heading, or for a page file the page's own name, as the
 * sidebar shows it. A page file has no title of its own because the drawer already names the page.
 */
export function helpTitle(file) {
  const parsed = HELP_FILES[file]
  if (parsed?.title) return parsed.title
  const tab = TABS.find((t) => pageHelpFile(t.id) === file)
  return tab ? tab.label : file
}

/**
 * Where the token trees stand: `{ trees, failed }`. `trees` is `{ [file]: tokens }` once loaded,
 * else null; `failed` is true after a load that did not arrive, until the next one starts.
 * Replaced, never changed, so it can be a store's snapshot (useHelpCorpus).
 */
let state = { trees: null, failed: false }
let pending = null
const listeners = new Set()
const setState = (next) => {
  state = next
  listeners.forEach((listener) => listener())
}

async function fetchTrees() {
  if (inlineCorpus !== null) return JSON.parse(inlineCorpus)
  const response = await fetch(`${import.meta.env.BASE_URL}${corpusFile}`)
  if (!response.ok) throw new Error(`help/: the corpus answered ${response.status}`)
  return JSON.parse(await response.text())
}

/** The current state, and a subscription to its changes (returns the unsubscribe). */
export const helpCorpusState = () => state
export function onHelpCorpus(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Loads the token trees, once: resolves to `{ [file]: tokens }`. A failure is not kept, so the next
 * call fetches again.
 */
export function loadHelp() {
  if (state.trees) return Promise.resolve(state.trees)
  if (!pending) {
    if (state.failed) setState({ trees: null, failed: false })
    pending = fetchTrees().then(
      (trees) => { pending = null; setState({ trees, failed: false }); return trees },
      (error) => { pending = null; setState({ trees: null, failed: true }); throw error },
    )
  }
  return pending
}

/**
 * Starts loading the trees once the browser is idle after the first page is drawn (main.jsx).
 * A failure is quiet here: the panel says so, and offers a retry.
 */
export function prefetchHelp() {
  const start = () => { loadHelp().catch(() => {}) }
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 2000 })
  else window.setTimeout(start, 500)
}

/** Exported for tests: forget the trees, so a case can start before they are loaded. */
export function __resetHelpCorpus() {
  pending = null
  setState({ trees: null, failed: false })
}
