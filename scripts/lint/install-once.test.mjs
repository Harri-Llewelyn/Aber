// installOnce() (scripts/lint/load-eslint.mjs): the lint tests load ESLint in parallel processes,
// and only one of them may install it. Each case installs a stand-in into a folder of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { installOnce } from './load-eslint.mjs'

const MODULE = pathToFileURL(join(import.meta.dirname, 'load-eslint.mjs')).href

/** A folder for one case, removed when it ends; the install goes to `<root>/tool`. */
const scratch = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'install-once-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, dir: join(root, 'tool'), lock: join(root, 'tool.lock') }
}

// A process that installs the stand-in: it counts its run, then takes long enough that a second
// process started beside it would install too, were it not made to wait.
const CHILD = `
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { installOnce } = await import(process.env.MODULE)
const ran = installOnce({
  dir: process.env.DIR, stamp: 'v1', pollMs: 20,
  install: () => {
    appendFileSync(process.env.COUNT, 'ran\\n')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600)
    writeFileSync(join(process.env.DIR, 'tool.js'), 'ok')
  },
})
console.log(ran ? 'installed' : 'found')
`

const runChild = (env) => new Promise((done, fail) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD], { env: { ...process.env, ...env } })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { err += d })
  child.on('error', fail)
  child.on('close', (code) => done({ code, out: out.trim(), err }))
})

test('two processes started together install once, and the one that waited finds the install', async (t) => {
  const { root, dir, lock } = scratch(t)
  const env = { MODULE, DIR: dir, COUNT: join(root, 'count') }
  const results = await Promise.all([runChild(env), runChild(env)])
  for (const r of results) assert.equal(r.code, 0, r.err)
  assert.equal(readFileSync(env.COUNT, 'utf8'), 'ran\n')
  assert.deepEqual(results.map((r) => r.out).sort(), ['found', 'installed'])
  assert.equal(readFileSync(join(dir, 'tool.js'), 'utf8'), 'ok')
  assert.equal(existsSync(lock), false)
})

test('a stamp already written runs nothing, though another process holds the lock', (t) => {
  const { dir, lock } = scratch(t)
  installOnce({ dir, stamp: 'v1', install: () => {} })
  writeFileSync(lock, String(process.pid))
  let ran = false
  assert.equal(installOnce({ dir, stamp: 'v1', waitMs: 0, install: () => { ran = true } }), false)
  assert.equal(ran, false)
})

test('a changed stamp installs again', (t) => {
  const { dir } = scratch(t)
  let runs = 0
  installOnce({ dir, stamp: 'v1', install: () => { runs++ } })
  installOnce({ dir, stamp: 'v1', install: () => { runs++ } })
  installOnce({ dir, stamp: 'v2', install: () => { runs++ } })
  assert.equal(runs, 2)
  assert.equal(readFileSync(join(dir, '.installed'), 'utf8'), 'v2')
})

test('a lock left by a process that has gone is taken over', (t) => {
  const { dir, lock } = scratch(t)
  const gone = spawnSync(process.execPath, ['-e', '']).pid
  writeFileSync(lock, String(gone))
  let ran = false
  assert.equal(installOnce({ dir, stamp: 'v1', waitMs: 5000, pollMs: 20, install: () => { ran = true } }), true)
  assert.equal(ran, true)
  assert.equal(existsSync(lock), false)
})

test('a lock still held after the wait is an error that names it, and it is left in place', (t) => {
  const { dir, lock } = scratch(t)
  writeFileSync(lock, String(process.pid))
  let ran = false
  assert.throws(
    () => installOnce({ dir, stamp: 'v1', waitMs: 100, pollMs: 20, install: () => { ran = true } }),
    (e) => e.message.includes(lock) && e.message.includes(`process ${process.pid}`),
  )
  assert.equal(ran, false)
  assert.equal(readFileSync(lock, 'utf8'), String(process.pid))
})

test('an install that fails writes no stamp and releases the lock', (t) => {
  const { dir, lock } = scratch(t)
  assert.throws(() => installOnce({ dir, stamp: 'v1', install: () => { throw new Error('npm ci failed') } }), /npm ci failed/)
  assert.equal(existsSync(join(dir, '.installed')), false)
  assert.equal(existsSync(lock), false)
})
