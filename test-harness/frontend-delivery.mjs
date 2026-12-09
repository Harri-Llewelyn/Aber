#!/usr/bin/env node
/**
 * How the dashboard's server sends its files (frontend/nginx.conf): the entry chunk and the help
 * corpus gzipped to a client that accepts gzip and whole to one that does not, the same bytes either
 * way, kept a year and varying on Accept-Encoding; a missing asset 404 and not kept; the index page
 * and a route's fallback to it no-cache; /config.js no-store, in one Cache-Control, and never
 * gzipped, since the chart mounts its own over the image's. And that the index page preloads the
 * App's chunk and each chunk it imports (frontend/appPreload.js), so they load with the page.
 *
 *   node test-harness/frontend-delivery.mjs [--base=http://127.0.0.1:3000] [--host=app.localhost]
 *
 * --host is the Host header, for an ingress reached by its address, as CI reaches it. node:http
 * rather than fetch, so the header goes as given and a gzipped body is read as it was sent. Exit 0
 * when every check holds, 1 when one does not, 2 when the server could not be read.
 */
import { request } from 'node:http'
import { gunzipSync } from 'node:zlib'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const BASE = new URL(arg('base', 'http://127.0.0.1:3000'))
const HOST = arg('host', BASE.host)
const YEAR = 'public, max-age=31536000, immutable'

function get(path, { gzip = false } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: HOST, 'Accept-Encoding': gzip ? 'gzip' : 'identity' }
    const req = request({ host: BASE.hostname, port: BASE.port || 80, path, headers, timeout: 10000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) }))
    })
    req.on('timeout', () => req.destroy(new Error(`${path} did not answer in 10 s`)))
    req.on('error', reject)
    req.end()
  })
}

const failures = []
const check = (what, ok, saw) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` (saw ${saw})`}`)
  if (!ok) failures.push(what)
}
const varies = (res) => (res.headers.vary || '').toLowerCase().split(/\s*,\s*/).includes('accept-encoding')
const plain = (res) => (res.headers['content-encoding'] === 'gzip' ? gunzipSync(res.body) : res.body)

/** A hashed file, both ways: gzipped to a client that asks, whole otherwise, and kept a year. */
async function hashed(path, type) {
  const zipped = await get(path, { gzip: true })
  const whole = await get(path)
  check(`${path} answers 200`, zipped.status === 200 && whole.status === 200, `${zipped.status} / ${whole.status}`)
  check(`${path} is ${type}`, (zipped.headers['content-type'] || '').startsWith(type), zipped.headers['content-type'])
  check(`${path} is gzipped for a client that accepts gzip`, zipped.headers['content-encoding'] === 'gzip', zipped.headers['content-encoding'] ?? 'no Content-Encoding')
  check(`${path} is sent whole to a client that does not`, !whole.headers['content-encoding'], whole.headers['content-encoding'])
  check(`${path}'s gzip is the same bytes as the file`, plain(zipped).equals(whole.body), `${plain(zipped).length} against ${whole.body.length} bytes`)
  check(`${path} is kept a year (${YEAR})`, zipped.headers['cache-control'] === YEAR && whole.headers['cache-control'] === YEAR, zipped.headers['cache-control'])
  check(`${path} varies on Accept-Encoding`, varies(zipped) && varies(whole), zipped.headers.vary ?? 'no Vary')
  return whole.body.toString('utf8')
}

let index
try {
  index = await get('/', { gzip: true })
} catch (error) {
  console.error(`frontend-delivery: ${BASE.origin} (Host: ${HOST}) could not be read: ${error.message}`)
  process.exit(2)
}
check('/ answers 200 with the index page', index.status === 200 && (index.headers['content-type'] || '').startsWith('text/html'), `${index.status} ${index.headers['content-type']}`)
check('/ is gzipped', index.headers['content-encoding'] === 'gzip', index.headers['content-encoding'] ?? 'no Content-Encoding')
check('/ is no-cache, so an upgrade is seen at once', index.headers['cache-control'] === 'no-cache', index.headers['cache-control'])

const html = plain(index).toString('utf8')
const entry = /<script type="module"[^>]*\ssrc="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
check('the index page names its entry chunk', !!entry, 'no <script type="module" src="/assets/…">')
if (entry) {
  // The corpus's name is in whichever of the first page's chunks src/help/index.js is built into.
  const entryCode = await hashed(entry, 'application/javascript')
  const preloaded = [...html.matchAll(/<link rel="modulepreload"[^>]*\shref="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1])
  let code = entryCode
  for (const chunk of preloaded) code += (await get(chunk)).body.toString('utf8')
  const corpus = /assets\/help-[\w-]+\.json/.exec(code)?.[0]
  check("the first page's chunks name the help corpus", !!corpus, 'no assets/help-*.json')
  if (corpus) await hashed(`/${corpus}`, 'application/json')

  // main.jsx imports the App through import(): unhinted, its chunks would start once the entry ran.
  const app = /\.\/(App-[\w-]+\.js)/.exec(entryCode)?.[1]
  check("the entry chunk imports the App's chunk", !!app, 'no ./App-*.js in the entry chunk')
  if (app) {
    const appCode = (await get(`/assets/${app}`)).body.toString('utf8')
    const imports = [...appCode.matchAll(/\b(?:from|import)\s*"\.\/([\w.-]+\.js)"/g)].map((m) => m[1])
    const missing = [app, ...imports].map((file) => `/assets/${file}`).filter((path) => path !== entry && !preloaded.includes(path))
    check("the index page preloads the App's chunk and each chunk it imports", !missing.length, `no modulepreload for ${missing.join(', ')}`)
  }

  const gone = await get(entry.replace('/assets/', '/assets/gone-'), { gzip: true })
  check('a missing asset answers 404, not the index page', gone.status === 404, gone.status)
  check('the 404 is not kept', !(gone.headers['cache-control'] || '').includes('max-age'), gone.headers['cache-control'])
}

const route = await get('/devices', { gzip: true })
check("a route answers the index page, no-cache", route.status === 200 && (route.headers['content-type'] || '').startsWith('text/html')
  && route.headers['cache-control'] === 'no-cache', `${route.status} ${route.headers['content-type']} ${route.headers['cache-control']}`)

const config = await get('/config.js', { gzip: true })
check('/config.js answers 200', config.status === 200, config.status)
check('/config.js is never gzipped, so the mounted file is the one sent', !config.headers['content-encoding'], config.headers['content-encoding'])
check('/config.js is no-store', /\bno-store\b/.test(String(config.headers['cache-control'])), config.headers['cache-control'])
// node:http joins a repeated Cache-Control into one value, so the raw headers are counted.
const cacheControls = config.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'cache-control').length
check('/config.js sends one Cache-Control', cacheControls === 1, cacheControls)

if (failures.length) {
  console.error(`frontend-delivery: ${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('frontend-delivery: every check holds')
