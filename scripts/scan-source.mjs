#!/usr/bin/env node
/**
 * Static analysis of the source with Semgrep's community rulesets (p/default, p/security-audit), in
 * a pinned container with metrics off. Each finding is keyed by rule, file and the text of the line
 * it points at, so it survives unrelated edits; one accepted after review is listed in
 * scripts/lint/semgrep-allowlist.json with its reason, and anything else fails.
 *
 * A tracked file Semgrep cannot parse, whole or in part, fails too. Semgrep only warns about one,
 * and no rule reads what it could not parse, so a finding there would pass unseen. UNPARSED below
 * names the exceptions, with their reasons. Any other error Semgrep reports fails as well: one on a
 * file, such as a timeout, and one that names no file it read, such as a rule it could not load.
 *
 * So does a tracked file Semgrep never read. What the scan leaves out is .semgrepignore's list,
 * which replaces Semgrep's own (that one leaves out every test/ directory), and every other tracked
 * file must be in the report's paths.scanned. The run passes --max-target-bytes 0, no size limit:
 * past its default of 1 MB, Semgrep drops a file from the scan and reports nothing.
 *
 *   node scripts/scan-source.mjs
 *
 * GitHub's CodeQL covers the same ground on the repository, more deeply (docs/static-analysis.md);
 * this scan runs here and in CI. Needs Docker and network access to fetch the rulesets.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const IMAGE = 'semgrep/semgrep:1.140.0'
export const IGNORE_FILE = '.semgrepignore'

// Semgrep's error types for a file, or a stretch of one, that no parser read.
const PARSE_ERRORS = new Set(['Lexical error', 'Syntax error', 'Other syntax error', 'AST builder error', 'PartialParsing'])
// An error's type: PartialParsing comes as [name, spans].
const typeOf = (e) => (Array.isArray(e.type) ? e.type[0] : e.type)

// Tracked files Semgrep parses only in part: how many lines its parser stops at, why, and why the
// lines stay as they are. Each stop is one character Semgrep's bash parser does not read, and it
// reads the rest of the line. A further stop in one of these files, or any other tracked file that
// does not parse, fails the scan. docs/static-analysis.md lists the forms the parser does read.
const SH = "Semgrep's bash parser stops at"
const RW = 'the read-write redirection 3<> that opens a /dev/tcp socket. A one-way < or > would connect too, '
  + 'but offline-check.sh both writes and reads the socket, and each probe opens it the same way.'
export const UNPARSED = {
  'scripts/rehearse-restore.sh': { stretches: 13, reason: `${SH} each < and > in a usage message such as \${1:?usage: backup <dir>}, written as the script's header and usage line write them, and at ${RW}` },
  'supabase/functions/offline-check.sh': { stretches: 2, reason: `${SH} ${RW}` },
}

export const keyOf = (ruleId, path, text) =>
  `${ruleId.split('.').pop()} ${path} ${createHash('sha256').update(text).digest('hex').slice(0, 12)}`

/**
 * The files a Semgrep JSON report's `errors` say were not wholly parsed, each with the lines its
 * parser stopped at. `failing`: tracked, and not in `excused` or with more such lines than it
 * allows. `untracked`: files git does not track, reported but not failed. `stale`: entries of
 * `excused` that now allow more lines than their file has. `tracked` is a Set of paths, or null
 * when git could not list them, and then every file counts as tracked.
 */
export function parseFailures (errors, tracked, excused = UNPARSED) {
  const byPath = new Map()
  for (const e of errors) {
    const type = typeOf(e)
    if (!e.path || !PARSE_ERRORS.has(type)) continue
    const starts = (e.spans ?? []).map((s) => s.start.line)
    if (!starts.length) starts.push(Number(/:(\d+):?$/.exec(e.message.split('\n')[0])?.[1]) || 1)
    const file = byPath.get(e.path) ?? { path: e.path, type, lines: [] }
    file.lines = [...new Set([...file.lines, ...starts])].sort((a, b) => a - b)
    byPath.set(e.path, file)
  }
  const files = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path))
  const isTracked = (p) => !tracked || tracked.has(p)
  const allowed = (f) => excused[f.path]?.stretches ?? 0
  return {
    failing: files.filter((f) => isTracked(f.path) && f.lines.length > allowed(f)),
    untracked: files.filter((f) => !isTracked(f.path)),
    stale: Object.entries(excused)
      .map(([path, { stretches }]) => ({ path, stretches, now: byPath.get(path)?.lines.length ?? 0 }))
      .filter((x) => x.now < x.stretches),
  }
}

/**
 * Every error in a Semgrep JSON report, judged, as one line for each file it names and each error
 * that names no file the scan read. `failing`: tracked files that parseFailures() fails, or that any
 * other error names (a timeout, too many matches). `untracked`: files git does not track, reported
 * but not failed. `general`: errors on no file in paths.scanned, such as a rule Semgrep could not
 * load, which fail. `unread` counts the files not wholly read, the `accepted` ones in UNPARSED among
 * them. `stale` and `tracked` are as parseFailures() has them.
 */
export function judgeErrors (report, tracked, excused = UNPARSED) {
  const errors = report.errors ?? []
  const scanned = new Set(report.paths?.scanned ?? [])
  const isTracked = (p) => !tracked || tracked.has(p)
  const rule = (e) => e.rule_id?.split('.').pop()
  const files = new Map()
  const note = (path, reason, fails) => {
    const f = files.get(path) ?? { reasons: new Set(), fails: false }
    f.reasons.add(reason)
    f.fails ||= fails
    files.set(path, f)
  }
  for (const f of parseFailures(errors, null, {}).failing) {
    const allows = excused[f.path]?.stretches ?? 0
    note(f.path, f.type === 'PartialParsing'
      ? `line${f.lines.length > 1 ? 's' : ''} ${f.lines.join(', ')}, where Semgrep's parser stopped (PartialParsing${allows ? `; UNPARSED accepts ${allows}` : ''})`
      : `Semgrep could not parse it (${f.type} at line ${f.lines.join(', ')})`, f.lines.length > allows)
  }
  const other = errors.filter((e) => !(e.path && PARSE_ERRORS.has(typeOf(e))))
  for (const e of other.filter((e) => scanned.has(e.path))) {
    note(e.path, `${rule(e) ?? 'Semgrep'} stopped on it (${typeOf(e)})`, true)
  }
  const entries = [...files].sort(([a], [b]) => a.localeCompare(b))
  const line = ([path, f]) => `${path}: ${[...f.reasons].join('; ')}`
  return {
    failing: entries.filter(([p, f]) => f.fails && isTracked(p)).map(line),
    untracked: entries.filter(([p]) => !isTracked(p)).map(line),
    general: other.filter((e) => !scanned.has(e.path)).map((e) => `${typeOf(e)}${rule(e) ? ` in ${rule(e)}` : ''}: `
      + `${String(e.message ?? '').split('\n')[0].slice(0, 160)}${e.path ? ` (on ${e.path}, which it did not scan)` : ''}`),
    stale: parseFailures(errors, tracked, excused).stale,
    unread: files.size,
    accepted: entries.filter(([p, f]) => !f.fails && isTracked(p)).length,
  }
}

// Whether one name matches one segment of a pattern: `*` is any run of characters, `?` any one.
const nameMatches = (glob, name) => {
  if (!glob) return !name
  if (glob[0] === '*') return nameMatches(glob.slice(1), name) || (!!name && nameMatches(glob, name.slice(1)))
  return !!name && (glob[0] === '?' || glob[0] === name[0]) && nameMatches(glob.slice(1), name.slice(1))
}

/**
 * An ignore file's patterns as a test of a path: true when the file leaves the path out. Only the
 * part of gitignore's syntax that Semgrep and this test read the same way is accepted: `*` and `?`
 * within a name, a `/` at the start or in the middle to match from the root, and a trailing `/`
 * for a directory. Anything else throws, rather than be read differently from Semgrep.
 */
export function ignoreRules (text) {
  const rules = text.split(/\r?\n/).filter((line) => line && !line.startsWith('#')).map((line) => {
    if (/[\s!\\[\]]|\*\*|^:|\/\//.test(line)) throw new Error(`${IGNORE_FILE}: "${line}" uses syntax this check does not read`)
    const dirOnly = line.endsWith('/')
    const body = dirOnly ? line.slice(0, -1) : line
    return { segments: body.replace(/^\//, '').split('/'), anchored: body.includes('/'), dirOnly }
  })
  // A pattern names the file itself, or a directory above it; a trailing / names only a directory.
  const names = (parts, end, dirOnly) => !(dirOnly && end === parts.length)
  return (path) => {
    const parts = path.split('/')
    return rules.some(({ segments, anchored, dirOnly }) => (anchored
      ? segments.length <= parts.length && names(parts, segments.length, dirOnly)
        && segments.every((glob, i) => nameMatches(glob, parts[i]))
      : parts.some((name, i) => names(parts, i + 1, dirOnly) && nameMatches(segments[0], name))))
  }
}

/**
 * The docker arguments that hide .git from the container, so Semgrep finds no repository and runs
 * no git: in a worktree .git names a host path the container cannot resolve. A mount must match
 * what it covers: /dev/null over a file, which git skips as no gitfile where it refuses an empty
 * one, an empty tmpfs over a folder, and nothing where there is no .git.
 */
export function gitMask (repo) {
  let kind
  try { kind = lstatSync(join(repo, '.git')) } catch { return [] }
  if (kind.isDirectory()) return ['--tmpfs', '/src/.git:ro']
  if (kind.isFile()) return ['-v', '/dev/null:/src/.git:ro']
  return []
}

/**
 * What `docker run` is given. The checkout is walked rather than listed through git: gitMask()
 * covers its .git, so the container has no repository to list and Semgrep runs no git, and
 * --no-git-ignore reads every file the walk finds, .gitignore or not. No time limit per rule:
 * check-docs-drift.mjs takes some taint rules past the default 5 s, and three rules timing out on a
 * file skip it for every rule.
 */
export const dockerArgs = (repo) => ['run', '--rm', '-v', `${repo.replace(/\\/g, '/')}:/src:ro`, ...gitMask(repo), '-w', '/src', IMAGE,
  'semgrep', 'scan', '--config', 'p/default', '--config', 'p/security-audit', '--metrics', 'off',
  '--no-git-ignore', '--json', '--quiet', '--timeout', '0', '--max-target-bytes', '0']

/**
 * The tracked files the scan did not read as its ignore list says. `missing`: outside the list
 * and not in the report's paths.scanned, which Semgrep does without an error (a size limit, an
 * ignore list of its own). `ignoredButRead`: left out by the list as `ignored` reads it, yet read,
 * so this test and Semgrep read the list differently. `tracked` holds only files on disk.
 */
export function unscanned (tracked, scanned, ignored) {
  const read = new Set(scanned)
  const files = [...tracked].sort()
  return {
    missing: files.filter((p) => !ignored(p) && !read.has(p)),
    ignoredButRead: files.filter((p) => ignored(p) && read.has(p)),
  }
}

function main () {
  // Read here for the check after the run, and by Semgrep from /src for the run: no --exclude, so
  // the file is the one list. Without it Semgrep would apply its own.
  if (!existsSync(join(REPO, IGNORE_FILE))) {
    console.error(`${IGNORE_FILE} is missing, and without it Semgrep leaves out every test/ directory.`)
    process.exit(2)
  }
  const ignored = ignoreRules(readFileSync(join(REPO, IGNORE_FILE), 'utf8'))

  const r = spawnSync('docker', dockerArgs(REPO),
    { encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
  let report
  try { report = JSON.parse(r.stdout) } catch {
    console.error(`semgrep did not produce a report:\n${(r.stderr || '').slice(-1500)}`)
    process.exit(2)
  }
  const scanned = report.paths?.scanned?.length ?? 0
  if (!scanned) {
    console.error('semgrep scanned no files; that is not a pass.')
    process.exit(2)
  }

  const lineOf = (path, n) => {
    try { return readFileSync(join(REPO, path), 'utf8').split('\n')[n - 1]?.trim() ?? '' } catch { return '' }
  }
  const findings = report.results.map((x) => ({
    key: keyOf(x.check_id, x.path, lineOf(x.path, x.start.line)),
    where: `${x.path}:${x.start.line}`,
    severity: x.extra.severity,
    message: (x.extra.message || '').split('\n')[0].slice(0, 160),
  }))
  const allow = JSON.parse(readFileSync(join(REPO, 'scripts/lint/semgrep-allowlist.json'), 'utf8'))
  const keys = new Set(findings.map((f) => f.key))
  const fresh = findings.filter((f) => !(f.key in allow))
  for (const f of fresh) console.log(`  NEW   ${f.severity} ${f.where}\n        ${f.message}\n        key: ${f.key}`)
  for (const k of Object.keys(allow).filter((k) => !keys.has(k))) console.log(`  stale allow-list entry no longer found, delete it: ${k}`)

  // Git lists the tracked files on the host, where a worktree's .git resolves.
  const git = spawnSync('git', ['-C', REPO, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 })
  const tracked = git.status === 0 ? new Set(git.stdout.split('\0').filter(Boolean)) : null
  const { failing, untracked, general, stale, unread, accepted } = judgeErrors(report, tracked)
  for (const line of failing) console.log(`  NOT SCANNED ${line}`)
  if (failing.length) {
    console.log('        no rule reads what Semgrep did not: rewrite the construct its parser stops at'
      + ' (docs/static-analysis.md lists the forms it reads), or find why it stopped')
  }
  for (const line of untracked) console.log(`  NOT SCANNED, UNTRACKED ${line}`)
  if (untracked.length) console.log('        git does not track these, so they fail nothing until it does')
  for (const line of general) console.log(`  SEMGREP ERROR ${line}`)
  if (general.length) console.log('        Semgrep did not run as asked, so this scan is not a pass')
  for (const s of stale) console.log(`  stale UNPARSED entry, ${s.path} now stops ${s.now} time(s), not ${s.stretches}: lower or delete it`)

  // Every tracked file on disk, against what Semgrep read. One deleted from the checkout and not
  // yet from git is not there to read.
  const { missing, ignoredButRead } = tracked
    ? unscanned([...tracked].filter((p) => existsSync(join(REPO, p))), report.paths.scanned, ignored)
    : { missing: null, ignoredButRead: [] }
  if (!missing) console.log('  git could not list the tracked files, so nothing shows Semgrep read them all')
  for (const p of missing ?? []) console.log(`  UNSCANNED ${p}`)
  if (missing?.length) {
    console.log(`        tracked and outside ${IGNORE_FILE}, yet Semgrep read none of these and said nothing:`
      + ` find why, or add them to ${IGNORE_FILE} with the reason`)
  }
  for (const p of ignoredButRead) {
    console.log(`  READ ANYWAY ${p}\n        ${IGNORE_FILE} leaves it out, yet Semgrep read it: this script reads the file differently`)
  }
  console.log(`\n${scanned - unread} files read whole, ${unread} not (${accepted} accepted), `
    + `${missing ? missing.length : 'unknown'} tracked not read, ${general.length} Semgrep error(s) on no file read, `
    + `${findings.length} findings: ${findings.length - fresh.length} reviewed, ${fresh.length} new.`)
  process.exit(fresh.length || failing.length || general.length || !missing || missing.length || ignoredButRead.length ? 1 : 0)
}

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
if (process.argv[1] && same(resolve(process.argv[1]), fileURLToPath(import.meta.url))) main()
