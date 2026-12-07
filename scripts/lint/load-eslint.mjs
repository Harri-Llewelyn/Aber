/**
 * The pinned ESLint and its plugins, for scripts/lint-js.mjs and the tests of the configuration.
 *
 * The repository root has no node_modules by design, so ESLint and its plugins are pinned in
 * scripts/lint/eslint-deps/ and installed with `npm ci` into .cache/lint/eslint the first time,
 * and again whenever that lockfile changes. Needs npm and network access for that install.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DEPS = join(REPO, 'scripts', 'lint', 'eslint-deps')
const CACHE = join(REPO, '.cache', 'lint', 'eslint')

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** The process id a lock file names, or null while it names none. */
function holder (lock) {
  try {
    const text = readFileSync(lock, 'utf8').trim()
    return /^\d+$/.test(text) ? Number(text) : null
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

function alive (pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/** Takes the lock, or removes it if its process has gone and says it is not taken yet. */
function tryLock (lock) {
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' })
    return true
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const pid = holder(lock)
  // Read again just before removing, so a lock another waiter has just retaken is left alone.
  if (pid !== null && !alive(pid) && holder(lock) === pid) rmSync(lock, { force: true })
  return false
}

/**
 * Runs `install` into `dir` unless `dir/.installed` holds `stamp`, then writes the stamp.
 *
 * `node --test` loads the lint tests in parallel processes, and each loads ESLint. The first takes
 * the lock `<dir>.lock`, which names its process; the others wait, then find the stamp written and
 * run nothing. A lock whose process has gone is taken over. One still held after `waitMs` is an
 * error that names it.
 *
 * @returns {boolean} true when this call ran the install
 */
export function installOnce ({ dir, stamp, install, waitMs = 10 * 60_000, pollMs = 250 }) {
  const stampFile = join(dir, '.installed')
  const installed = () => existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp
  if (installed()) return false
  const lock = `${dir}.lock`
  mkdirSync(dirname(lock), { recursive: true })
  const deadline = Date.now() + waitMs
  while (!tryLock(lock)) {
    if (Date.now() >= deadline) {
      throw new Error(`${lock} is still held by process ${holder(lock) ?? '(unknown)'} after ${Math.round(waitMs / 1000)} s; delete it if no install is running.`)
    }
    sleep(pollMs)
  }
  try {
    if (installed()) return false
    mkdirSync(dir, { recursive: true })
    install()
    writeFileSync(stampFile, stamp)
    return true
  } finally {
    rmSync(lock, { force: true })
  }
}

function install () {
  const lock = readFileSync(join(DEPS, 'package-lock.json'))
  installOnce({
    dir: CACHE,
    stamp: createHash('sha256').update(lock).digest('hex'),
    install: () => {
      console.log('Installing the pinned ESLint into .cache/lint/eslint (npm ci)...')
      copyFileSync(join(DEPS, 'package.json'), join(CACHE, 'package.json'))
      copyFileSync(join(DEPS, 'package-lock.json'), join(CACHE, 'package-lock.json'))
      const r = spawnSync('npm', ['ci', '--no-audit', '--no-fund', '--silent'], {
        cwd: CACHE, stdio: 'inherit', shell: process.platform === 'win32',
      })
      if (r.status !== 0) throw new Error('npm ci failed; ESLint is not installed.')
    },
  })
}

/**
 * ESLint's class, and the configuration (scripts/lint/eslint.config.mjs) built from the plugins.
 *
 * @returns {Promise<{ ESLint: Function, config: object[] }>}
 */
export async function loadEslint () {
  install()
  const load = async (spec, entry) => import(pathToFileURL(join(CACHE, 'node_modules', spec, entry)).href)
  const { ESLint } = await load('eslint', 'lib/api.js')
  const js = (await load('@eslint/js', 'src/index.js')).default
  const react = (await load('eslint-plugin-react', 'index.js')).default
  const hooks = (await load('eslint-plugin-react-hooks', 'index.js')).default
  const a11y = (await load('eslint-plugin-jsx-a11y', 'lib/index.js')).default
  const globals = (await load('globals', 'index.js')).default
  const config = (await import(pathToFileURL(join(REPO, 'scripts', 'lint', 'eslint.config.mjs')).href)).default
  return { ESLint, config: config({ js, react, hooks, a11y, globals }) }
}
