#!/usr/bin/env node
/**
 * The development loop on a local k3d cluster: build, import, install, wait, test.
 *
 *   node scripts/dev-cluster.mjs up        create the cluster if absent, build and import every
 *                                          image, install or upgrade the chart, wait until the stack
 *                                          is consuming, run `helm test`
 *   node scripts/dev-cluster.mjs test      the stack lane and validate.py from the host, through
 *                                          port-forwards on the ports the suites default to
 *   node scripts/dev-cluster.mjs forward   open those port-forwards and hold them until Ctrl+C
 *   node scripts/dev-cluster.mjs reset     uninstall, drop every claim, reinstall -- a blank stack
 *                                          on the same cluster with the same images
 *   node scripts/dev-cluster.mjs status    what is running and where to reach it
 *   node scripts/dev-cluster.mjs down      delete the cluster
 *
 * Options:  --no-build          reuse the images already built (`up`)
 *           --only=a,b          build and import only these images (`up`)
 *           ABER_BUILD_JOBS=<n> an environment variable: how many images build at once, default 4;
 *                               1 builds them one after another, each one's output as it comes (`up`)
 *           ABER_KUBELET_SYNC_FREQUENCY=<n>s  an environment variable: the kubelet's pod sync
 *                               period on a cluster `up` creates, default the kubelet's 1m; CI
 *                               sets 10s, so a projected Secret change reaches a running pod
 *                               sooner (`up`)
 *           --no-tls            skip cert-manager, the broker's TLS listener and the databases' TLS (`up`)
 *           --network-policy    install with the NetworkPolicy layer on (networkPolicy.enabled), as
 *                               values-prod.yaml.example has it; k3s's kube-system holds DNS and
 *                               Traefik, which the namespace values default to (`up`, `reset`)
 *           --e2e               also run the in-cluster conformance Jobs (`up`, `test`); when `up`
 *                               upgrades a release, the Jobs are created suspended and start once
 *                               every workload has rolled out, so they test the new pods
 *           --no-validate       skip validate.py, run the lane only (`test`)
 *           --filter=<text>     only suites whose path contains the text (`test`)
 *           --no-dns-check      run the lane on a machine where the Ingress hosts do not resolve;
 *                               every suite that follows one FAILS rather than skips, so pair it
 *                               with --filter and an override (`test`)
 *           --domain=<base>     the base domain of every host, default localhost: browsers treat
 *                               *.localhost as a secure context, which the Studio and forge
 *                               logins need over plain HTTP. Give <LAN address>.nip.io to reach
 *                               the stack from other machines, where the resolver answers nip.io
 *                               names with private addresses (many home routers refuse to, as
 *                               DNS-rebind protection); those two logins then need TLS (`up`).
 *                               Note that *.localhost is resolved by browsers and by
 *                               systemd-resolved, and by neither Python nor Node -- so the two
 *                               suites that follow an Ingress host need a hosts entry, an
 *                               override, or 127.0.0.1.nip.io (`test` says which, and refuses
 *                               to run rather than let them fail on DNS)
 *
 * It is the sequence CI's k8s-validation job runs, made repeatable on a laptop: the stack lane
 * reaches the cluster through port-forwards, and the suites that reach into containers use kubectl.
 * site-rehearsal.mjs imports the build, import and cluster-preparation steps from here.
 *
 * Node rather than a shell script for the reason stack-reset.mjs gives: on Windows `npm` resolves
 * `bash` to WSL, where Docker is not available by default, and a loop that fails half-way through
 * a teardown is worse than none.
 */
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import dgram from 'node:dgram'
import dns from 'node:dns/promises'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildJobs, runQueue } from './lib/build-queue.mjs'
import { INIT_JOBS, apiPort, createClusterArgs, describeMissing, missingTools } from './lib/k3d.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHART = 'deploy/helm/aber'
const CLUSTER = process.env.ABER_DEV_CLUSTER || 'aber'
const NS = process.env.ABER_DEV_NAMESPACE || 'aber'
const RELEASE = 'aber'
export const IMG_NS = 'ghcr.io/harri-llewelyn/aber'
// The pin help/site/running-the-server.md installs (TLS, step 0). cert-manager is cluster
// administration, installed once, not a chart dependency.
const CERT_MANAGER_VERSION = 'v1.16.2'
// The SHA-256 of that release's cert-manager.yaml, checked before it is applied. It changes with the
// version: download the new release's cert-manager.yaml and run sha256sum on it. check-docs-drift
// holds it to deploy/install.sh's and the help's.
export const CERT_MANAGER_SHA256 = '1d51cdecd442f1f5f89783e9e0169b95d372724da203cc75dd7a5c4e50a10ce6'
const CERT_MANAGER_URL = `https://github.com/cert-manager/cert-manager/releases/download/${CERT_MANAGER_VERSION}/cert-manager.yaml`
// Seconds to wait after each failed download of it before the next: five tries, each cut off after
// 60 s, so about two minutes when GitHub refuses and about 6 when it never answers.
export const CERT_MANAGER_WAITS = [5, 10, 20, 40]

// Every image the chart names, tagged exactly as it pulls them: an empty `image.tag` resolves to
// Chart.appVersion, and any other name means the pod pulls the published image instead of this
// tree. Same list, same contexts, as the runbook and ci.yml.
export const IMAGES = [
  { name: 'edge-runtime', file: 'supabase/functions/Dockerfile', context: '.' },
  { name: 'ingestion', file: 'ingestion/Dockerfile', context: '.' },
  // It and the frontend copy the script that writes the OS packages' licences from licenses/.
  { name: 'node-red', file: 'node-red/Dockerfile', context: 'node-red', contexts: ['licenses=./licenses'] },
  // VITE_APP_VERSION must be passed: the context is `frontend`, so vite.config.js has no .git to
  // read and the account menu reads "unknown". DESCRIBE, not VERSION -- the tag is Chart.appVersion,
  // which on a tree ahead of it would claim a release this bundle is not. `contexts` are named build
  // contexts: help/ holds the pages the bundle's help panel shows, and a help edit needs this rebuild.
  { name: 'frontend', file: 'frontend/Dockerfile', context: 'frontend', contexts: ['help=./help', 'licenses=./licenses'], args: ['VITE_RUNTIME_CONFIG=true', 'VITE_APP_VERSION=DESCRIBE'] },
  { name: 'i3x-service', file: 'i3x/Dockerfile', context: '.' },
  // Both carry their scripts from scripts/, so a script edit needs this rebuild.
  { name: 'gateway-credential', file: 'gateway-credential/Dockerfile', context: '.' },
  { name: 'backup-service', file: 'backup-service/Dockerfile', context: '.' },
  // The historian: timescale/timescaledb with pgBackRest, for timescaledb.physicalBackup. It and the
  // next two copy the licence texts they carry from licenses/, which their contexts do not hold.
  { name: 'timescaledb', file: 'timescaledb/Dockerfile', context: 'timescaledb', contexts: ['licenses=./licenses'] },
  // The platform database: supabase/postgres with pgBackRest and tini, for supabaseDb.physicalBackup.
  { name: 'supabase-db', file: 'supabase/db/Dockerfile', context: 'supabase/db', contexts: ['licenses=./licenses'] },
  { name: 'db-init', file: 'supabase/db-init/Dockerfile', context: 'supabase', contexts: ['licenses=./licenses'] },
  // Carries docs/openapi.yaml and docs/i3x-openapi.yaml, so a spec edit needs this rebuild.
  { name: 'swagger-ui', file: 'swagger-ui/Dockerfile', context: '.' },
  // Extends the ingestion image, so it starts once that one has built, and is told which one.
  { name: 'test-runner', file: 'test-harness/Dockerfile', context: '.', after: 'ingestion', args: [`INGESTION_IMAGE=${IMG_NS}/ingestion:VERSION`] },
]

// The forge's SSH port on the host, values-dev.yaml's gitea.ssh.external.port: the clone URLs `up`
// hands appliances name it, and the load balancer of a cluster `up` creates publishes it.
const FORGE_SSH_PORT = 2222

// The host ports the suites default to, forwarded to the Services that stand behind them, so every
// host-side tool -- validate.py, the stack lane, the provisioning scripts -- keeps its defaults.
// MQTT and the forge's SSH are in LB_FORWARDS below instead: the k3d load balancer publishes them
// when the cluster was created with those ports, and a forward is added only when it was not. The
// two databases are relayed, a forward per connection: `openRelay` says why.
const FORWARDS = [
  { local: 5433, service: 'timescaledb', remote: 5432, what: 'historian', relay: true },
  { local: 54322, service: 'supabase-db', remote: 5432, what: 'Supabase Postgres', relay: true },
  { local: 54321, service: 'supabase-envoy', remote: 8000, what: 'Supabase API (the gateway)' },
  // Only where the gateway has the port: Studio is off unless a developer turns it on.
  { local: 54323, service: 'supabase-envoy', remote: 8001, what: 'Studio, behind the gateway login', optional: true },
  { local: 3003, service: 'supabase-envoy', remote: 8002, what: 'the forge, behind the gateway' },
  { local: 1880, service: 'node-red', remote: 1880, what: 'Node-RED' },
  { local: 3002, service: 'grafana', remote: 3000, what: 'Grafana' },
  { local: 3000, service: 'frontend', remote: 3000, what: 'the dashboard' },
  { local: 8090, service: 'i3x-service', remote: 8090, what: 'i3X' },
  { local: 8088, service: 'swagger-ui', remote: 8080, what: 'API docs' },
  { local: 9090, service: 'prometheus', remote: 9090, what: 'Prometheus' },
  { local: 3100, service: 'loki', remote: 3100, what: 'Loki' },
  { local: 9108, service: 'ingestion-metrics', remote: 9108, what: 'ingestion metrics' },
  { local: 12345, service: 'alloy', remote: 12345, what: 'Alloy' },
]
// Forwarded only when the load balancer does not publish the port. A cluster created before it
// published the forge's SSH port gets the forward to the in-cluster Service, which the appliance
// suites push to with a deploy key.
const LB_FORWARDS = [
  { local: 1883, service: 'mosquitto', remote: 1883, what: 'MQTT' },
  { local: 8883, service: 'mosquitto', remote: 8883, what: 'MQTTS', tlsOnly: true },
  { local: 9001, service: 'mosquitto', remote: 9001, what: 'MQTT over WebSockets' },
  { local: FORGE_SSH_PORT, service: 'gitea', remote: 22, what: 'the forge over SSH' },
]

const c = { dim: s => `\x1b[2m${s}\x1b[0m`, red: s => `\x1b[31m${s}\x1b[0m`,
            green: s => `\x1b[32m${s}\x1b[0m`, bold: s => `\x1b[1m${s}\x1b[0m` }

const argv = process.argv.slice(2)
const command = argv.find(a => !a.startsWith('--')) || 'help'
const flag = name => argv.includes(`--${name}`)
const option = name => {
  const hit = argv.find(a => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : undefined
}

// ---------------------------------------------------------------------------------------------
// Process helpers. `run` streams, `capture` returns stdout, `must` stops the loop on failure with
// the command that failed on screen -- which is the only diagnostic most failures need.
// ---------------------------------------------------------------------------------------------
export function run (cmd, args, opts = {}) {
  return spawnSync(cmd, args, { cwd: REPO, stdio: 'inherit', ...opts })
}
// `run` without blocking the event loop, for a step that runs while this process is relaying
// the database forwards (`openRelay`); resolves like spawnSync's result.
function runAsync (cmd, args, opts = {}) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd: REPO, stdio: 'inherit', ...opts })
    child.on('error', error => resolve({ status: null, error }))
    child.on('exit', (status, signal) => resolve({ status, signal }))
  })
}
export function capture (cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', ...opts })
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }
}
export function must (cmd, args, why, opts = {}) {
  const r = run(cmd, args, opts)
  if (r.status !== 0) die(`${why}\n  ${cmd} ${args.join(' ')} exited ${r.status}`)
}
export function die (message) {
  console.error(`\n${c.red('FAILED')} ${message}`)
  process.exit(1)
}
export function step (title) {
  console.log(`\n${c.bold('==')} ${title}`)
}
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const kubectl = (...args) => capture('kubectl', ['-n', NS, ...args])

function appVersion () {
  const chart = readFileSync(path.join(REPO, CHART, 'Chart.yaml'), 'utf8')
  const m = chart.match(/^appVersion:\s*"?([^"\s]+)"?/m)
  if (!m) die('Chart.yaml has no appVersion')
  return m[1]
}

/**
 * Release tags only: the GPL source-mirror releases are tags too (`gpl-sources-…`), and the nearest
 * of those names no version. frontend/vite.config.js passes the same list; a test holds them equal.
 */
export const DESCRIBE_ARGS = ['describe', '--tags', '--match', 'v[0-9]*', '--always', '--dirty']

/**
 * What this working tree calls itself, for the account menu -- the string `npm run dev` bakes.
 * Empty when git cannot answer, which the frontend renders as "unknown"; never fatal.
 */
function describeVersion () {
  return capture('git', DESCRIBE_ARGS).out
}

// ---------------------------------------------------------------------------------------------
// The cluster
// ---------------------------------------------------------------------------------------------
export function preflight (tools) {
  const missing = missingTools(tools)
  if (missing.length) die(`this needs ${tools.join(', ')}, and these cannot be used:\n${describeMissing(missing)}`)
}

function clusterExists () {
  const r = capture('k3d', ['cluster', 'list', '-o', 'json'])
  if (!r.ok) return false
  return JSON.parse(r.out || '[]').some(cl => cl.name === CLUSTER)
}

// `k3d cluster create` for the dev loop: the shared ports (80 for Traefik, 1883 and 8883 for the
// broker's LoadBalancer) and FORGE_SSH_PORT for gitea-external, which appliances on the LAN clone
// from. The trial hands appliances no address, so the port is not in the shared list.
// `syncFrequency` (ABER_KUBELET_SYNC_FREQUENCY, whole seconds such as 10s) sets the kubelet's pod
// sync period, which bounds how soon a running pod sees a projected Secret change. Unset keeps the
// kubelet's default minute, as a site has; CI's k8s-validation job sets it. Anything else throws.
export function clusterCreateArgs (name = CLUSTER, syncFrequency = process.env.ABER_KUBELET_SYNC_FREQUENCY) {
  const extra = ['--port', `${FORGE_SSH_PORT}:${FORGE_SSH_PORT}@loadbalancer`]
  const sync = (syncFrequency ?? '').trim()
  if (sync !== '') {
    if (!/^[1-9]\d*s$/.test(sync)) {
      throw new Error(`ABER_KUBELET_SYNC_FREQUENCY must be whole seconds such as 10s, the kubelet's pod sync period, not ${JSON.stringify(syncFrequency)}`)
    }
    extra.push('--k3s-arg', `--kubelet-arg=sync-frequency=${sync}@server:*`)
  }
  return createClusterArgs(name, extra)
}

function ensureCluster () {
  step(`cluster ${CLUSTER}`)
  let args
  try {
    args = clusterCreateArgs()
  } catch (e) {
    die(e.message)
  }
  if (clusterExists()) {
    console.log(`  exists`)
    if (process.env.ABER_KUBELET_SYNC_FREQUENCY) console.log('  ABER_KUBELET_SYNC_FREQUENCY applies only to a cluster this creates')
  } else {
    must('k3d', args, 'k3d could not create the cluster')
  }
  // k3d writes the API endpoint as host.docker.internal on Windows and macOS, which some adapters
  // resolve to an address nothing answers on. Loopback always works: the port is published there.
  const port = apiPort(capture('docker', ['port', `k3d-${CLUSTER}-serverlb`, '6443']).out)
  if (port) capture('kubectl', ['config', 'set-cluster', `k3d-${CLUSTER}`, `--server=https://127.0.0.1:${port}`])
  capture('kubectl', ['config', 'use-context', `k3d-${CLUSTER}`])
  const nodes = capture('kubectl', ['get', 'nodes', '-o', 'jsonpath={.items[*].status.conditions[?(@.type=="Ready")].status}'])
  if (!nodes.ok || !nodes.out.includes('True')) die(`the cluster is not answering: ${nodes.err || nodes.out}`)
  console.log(`  context k3d-${CLUSTER}, API on 127.0.0.1:${port}`)
}

// The Traefik setting of help/site/running-the-server.md (Install), applied the same way, so the
// dev loop measures the client address a site gets. k3s's helm controller redeploys Traefik with
// it; the Service changing is the signal.
export async function ensureTraefikConfig () {
  step('Traefik keeps the client address')
  const policy = () => capture('kubectl', ['-n', 'kube-system', 'get', 'svc', 'traefik',
    '-o', 'jsonpath={.spec.externalTrafficPolicy}']).out
  must('kubectl', ['apply', '-f', 'deploy/k8s/traefik-config.yaml'], 'the Traefik HelmChartConfig did not apply')
  for (let i = 0; i < 60; i++) {
    if (policy() === 'Local') { console.log('  externalTrafficPolicy Local'); return }
    await sleep(3000)
  }
  die(`Traefik's Service is on externalTrafficPolicy ${policy() || '(none)'} after 3 minutes, not Local`)
}

function lbPublishes (port) {
  return capture('docker', ['port', `k3d-${CLUSTER}-serverlb`]).out.split('\n').some(l => l.startsWith(`${port}/tcp`))
}

/**
 * cert-manager's manifest, once its SHA-256 is `sha256`. A failed download is tried again after each
 * of `waits` (seconds), and each failure is logged with what GitHub answered. Throws with the steps
 * by hand once every try has failed, and with both sums when the file is not the pinned one.
 */
export async function fetchCertManager ({ get = fetch, pause = sleep, log = console.log,
  sha256 = CERT_MANAGER_SHA256, waits = CERT_MANAGER_WAITS } = {}) {
  const what = `cert-manager ${CERT_MANAGER_VERSION}'s manifest`
  const tries = waits.length + 1
  let manifest
  for (let attempt = 1; ; attempt++) {
    let answer
    try {
      const res = await get(CERT_MANAGER_URL, { signal: AbortSignal.timeout(60_000) })
      if (res.ok) manifest = Buffer.from(await res.arrayBuffer())
      else answer = `GitHub answered with HTTP status ${res.status}`
    } catch (error) {
      // fetch's own message is "fetch failed"; the reason (a DNS error, a reset) is its cause.
      answer = error.cause?.message || error.cause?.code || error.message
    }
    if (manifest) break
    if (attempt === tries) {
      throw new Error(`could not download ${what}, after ${tries} tries (the last: ${answer}).\n` +
        '  Run this again once this machine can reach github.com. Or apply cert-manager by hand, as\n' +
        '  help/site/running-the-server.md (TLS, step 0) does, then run this again:\n' +
        `    curl -fsSLo cert-manager.yaml ${CERT_MANAGER_URL}\n` +
        `    echo "${CERT_MANAGER_SHA256}  cert-manager.yaml" | sha256sum -c - && kubectl apply -f cert-manager.yaml`)
    }
    const wait = waits[attempt - 1]
    log(`  ${what} did not download (try ${attempt} of ${tries}): ${answer}; trying again in ${wait} s`)
    await pause(wait * 1000)
  }
  const sum = createHash('sha256').update(manifest).digest('hex')
  if (sum !== sha256) {
    throw new Error(`${what} is not the file that release published, so nothing was applied.\n` +
      `  Its SHA-256 is ${sum}, and CERT_MANAGER_SHA256 is ${sha256}.`)
  }
  return manifest
}

export async function ensureCertManager () {
  step('cert-manager and the internal CA')
  const ready = () => capture('kubectl', ['get', 'clusterissuer', 'aber-ca',
    '-o', 'jsonpath={.status.conditions[?(@.type=="Ready")].status}']).out === 'True'
  if (ready()) { console.log('  ClusterIssuer aber-ca is Ready'); return }
  if (!capture('kubectl', ['get', 'namespace', 'cert-manager']).ok) {
    let manifest
    try { manifest = await fetchCertManager() } catch (error) { die(error.message) }
    const dir = mkdtempSync(path.join(os.tmpdir(), 'aber-cert-manager-'))
    const file = path.join(dir, 'cert-manager.yaml')
    writeFileSync(file, manifest)
    must('kubectl', ['apply', '-f', file], 'cert-manager did not apply')
    rmSync(dir, { recursive: true, force: true })
  }
  // The webhook validates every Certificate and ClusterIssuer; applying the CA before it answers
  // fails as `no endpoints available for service "cert-manager-webhook"`.
  must('kubectl', ['-n', 'cert-manager', 'wait', '--for=condition=Available', 'deployment', '--all', '--timeout=300s'],
    'cert-manager did not become available')
  must('kubectl', ['apply', '-f', 'deploy/k8s/internal-ca.yaml'], 'the internal CA did not apply')
  must('kubectl', ['-n', 'cert-manager', 'wait', '--for=condition=Ready', 'certificate/aber-ca', '--timeout=120s'],
    'the root certificate was not issued')
  must('kubectl', ['wait', '--for=condition=Ready', 'clusterissuer/aber-ca', '--timeout=120s'],
    'the ClusterIssuer did not become Ready')
}

// ---------------------------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------------------------
/** `docker build`'s arguments for one IMAGES entry, tagged `version`. */
export function dockerBuildArgs (img, version, describe) {
  const args = ['build', '-f', img.file, '-t', `${IMG_NS}/${img.name}:${version}`]
  // Substituted in the value, never the name: `VITE_APP_VERSION` ends in `VERSION`, so replacing
  // across the whole `NAME=value` rewrites the name itself, and Docker only warns at an
  // unrecognised --build-arg.
  for (const a of img.args || []) {
    const eq = a.indexOf('=')
    const value = a.slice(eq + 1).replace('VERSION', version).replace('DESCRIBE', describe)
    args.push('--build-arg', `${a.slice(0, eq)}=${value}`)
  }
  for (const named of img.contexts || []) args.push('--build-context', named)
  args.push(img.context)
  return args
}

/** ABER_BUILD_JOBS as a number; any value but a positive integer stops the run. */
function buildJobsFromEnv () {
  try {
    return buildJobs(process.env.ABER_BUILD_JOBS)
  } catch (e) {
    die(e.message)
  }
}

// One `docker build`. Its output is held and returned, so builds running side by side do not
// interleave; `live` streams it instead, for builds that run one at a time.
function dockerBuild (args, live) {
  const started = Date.now()
  return new Promise(resolve => {
    const chunks = []
    const child = spawn('docker', args, { cwd: REPO, stdio: live ? 'inherit' : ['ignore', 'pipe', 'pipe'] })
    if (!live) for (const out of [child.stdout, child.stderr]) out.on('data', chunk => chunks.push(chunk))
    const end = (status, error) => resolve({
      ok: status === 0, status, seconds: Math.round((Date.now() - started) / 1000),
      output: Buffer.concat(chunks).toString('utf8') + (error ? `${error.message}\n` : ''),
    })
    child.on('error', error => end(null, error))
    child.on('close', status => end(status))
  })
}

/**
 * Builds the images, up to ABER_BUILD_JOBS at once (scripts/lib/build-queue.mjs): an image waits for
 * the one it is `after`, and after a failure the running builds finish and nothing new starts. Each
 * build's output prints as one block when it ends; a failed one's prints last, above the reason.
 */
export async function buildImages (version, only) {
  const describe = describeVersion()
  const jobs = buildJobsFromEnv()
  const images = IMAGES.filter(img => !only || only.includes(img.name))
  const live = jobs === 1
  step(`build ${only ? only.join(', ') : `the ${IMAGES.length} images`} as ${IMG_NS}/<name>:${version}`)
  console.log(`  building ${images.length} image(s), up to ${Math.min(jobs, images.length)} at once`)
  const started = Date.now()
  const argv = new Map(images.map(img => [img.name, dockerBuildArgs(img, version, describe)]))
  const command = name => c.dim(`docker ${argv.get(name).join(' ')}`)
  const head = (name, r) => `\n${c.bold(`-- ${name}`)}${r ? `: ${r.ok ? 'built' : c.red('FAILED')} in ${r.seconds} s` : ''}`
  const block = (name, r) => `${head(name, r)}\n  ${command(name)}\n${r.output}${r.output.endsWith('\n') ? '' : '\n'}`
  let outcome
  try {
    outcome = await runQueue(images, jobs, async img => {
      if (live) console.log(`${head(img.name)}\n  ${command(img.name)}`)
      const r = await dockerBuild(argv.get(img.name), live)
      if (live) console.log(head(img.name, r))
      else if (r.ok) process.stdout.write(block(img.name, r))
      else console.log(`${head(img.name, r)}; its output prints once the builds still running have ended`)
      return r
    })
  } catch (e) {
    die(e.message)
  }
  const { results, failed, notStarted } = outcome
  console.log(`\n  build times, ${Math.round((Date.now() - started) / 1000)} s in all:`)
  for (const { name } of images) {
    const r = results.get(name)
    console.log(`    ${name.padEnd(20)} ${r ? `${String(r.seconds).padStart(4)} s${r.ok ? '' : '  FAILED'}` : '   -    not started'}`)
  }
  if (!failed.length) return
  if (!live) for (const name of failed) process.stdout.write(block(name, results.get(name)))
  const and = names => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  die(`the ${and(failed)} image${failed.length > 1 ? 's' : ''} did not build` +
      `${notStarted.length ? `; ${notStarted.length} did not start (${notStarted.join(', ')})` : ''}\n` +
      failed.map(name => `  docker ${argv.get(name).join(' ')} exited ${results.get(name).status}`).join('\n'))
}

function imagesInNode (cluster = CLUSTER) {
  return capture('docker', ['exec', `k3d-${cluster}-server-0`, 'ctr', '-n', 'k8s.io', 'images', 'ls', '-q']).out
}

export function importImages (version, only, cluster = CLUSTER) {
  const names = IMAGES.map(i => i.name).filter(n => !only || only.includes(n))
  const refs = names.map(n => `${IMG_NS}/${n}:${version}`)
  step(`import ${names.length} image(s) into the cluster`)
  // Verified, not trusted: `k3d image import` can fail per node and still exit 0
  // (docs/incidents.md, "k3d image import reported success it did not achieve").
  for (let attempt = 1; attempt <= 3; attempt++) {
    run('k3d', ['image', 'import', '-c', cluster, ...refs])
    const present = imagesInNode(cluster)
    const missing = refs.filter(r => !present.includes(r))
    if (!missing.length) { console.log(`  all ${refs.length} present in the node`); return }
    console.log(`  not in the node after attempt ${attempt}: ${missing.join(' ')}`)
  }
  die('the node does not hold every image; the cluster would pull the published ones instead')
}

/**
 * A rebuilt image keeps its tag, and a running pod keeps the image it started with, so after an
 * import the workloads that run a rebuilt image are restarted. Without this a code change is
 * built, imported and silently not running. `rolled` names workloads the upgrade itself rolled.
 */
function restartWorkloadsUsing (refs, rolled = []) {
  const r = kubectl('get', 'deploy,statefulset,daemonset', '-o', 'json')
  if (!r.ok) return
  const workloads = JSON.parse(r.out).items.filter(w =>
    !rolled.includes(`${w.kind.toLowerCase()}/${w.metadata.name}`) &&
    (w.spec.template.spec.containers || []).concat(w.spec.template.spec.initContainers || [])
      .some(ct => refs.includes(ct.image)))
  if (!workloads.length) return
  step(`restart the workloads running a rebuilt image`)
  for (const w of workloads) {
    const kind = w.kind.toLowerCase()
    console.log(`  ${kind}/${w.metadata.name}`)
    run('kubectl', ['-n', NS, 'rollout', 'restart', `${kind}/${w.metadata.name}`], { stdio: 'ignore' })
  }
}

// The historian's pod annotation installChart sets to its image's id (timescaledb.podAnnotations).
export const HISTORIAN_IMAGE_ANNOTATION = 'checksum/image'

/**
 * The --set that rolls the historian during `helm upgrade` when its image changed under the same
 * tag, as a new tag rolls it on a real upgrade. The maintenance hook waits for the historian to
 * offer the chart's TimescaleDB, so one restarted only after the upgrade would hold the hook to its
 * timeout. Without a local image id the release's own is kept, so a missing copy rolls nothing.
 */
export function historianImageSet (imageId, released) {
  const id = imageId || released
  return id ? ['--set-string', `timescaledb.podAnnotations.${HISTORIAN_IMAGE_ANNOTATION}=${id}`] : []
}

const E2E_JOBS = [`${RELEASE}-e2e-validate`, `${RELEASE}-e2e-aas-export`]

/**
 * Starts the e2e Jobs an upgrade created suspended (e2e.suspend), once every workload has rolled
 * out. Helm creates them during the upgrade and the rebuilt workloads restart after it; a run
 * started then meets the old pods, and deleting it later does not undo what it did.
 */
function resumeE2eJobs () {
  step('start the e2e Jobs, now that every workload has rolled out')
  for (const job of E2E_JOBS) {
    must('kubectl', ['-n', NS, 'patch', 'job', job, '--type=merge', '-p', '{"spec":{"suspend":false}}'],
      `${job} could not be resumed`)
  }
}

function assertImagesPresent (version) {
  const present = imagesInNode()
  const missing = IMAGES.map(i => `${IMG_NS}/${i.name}:${version}`).filter(r => !present.includes(r))
  if (missing.length) {
    die(`--no-build, but the node lacks ${missing.length} image(s):\n  ${missing.join('\n  ')}\n` +
        'Run without --no-build, or the pods pull the published images -- three of which do not exist.')
  }
}

// ---------------------------------------------------------------------------------------------
// The release
// ---------------------------------------------------------------------------------------------
/**
 * The address of the interface that carries the default route, learned without sending a packet:
 * connecting a UDP socket makes the kernel pick the source address it would use.
 */
function lanAddress () {
  return new Promise(resolve => {
    const s = dgram.createSocket('udp4')
    s.on('error', () => resolve(null))
    try {
      s.connect(53, '8.8.8.8', () => { const a = s.address().address; s.close(); resolve(a) })
    } catch { resolve(null) }
  }).then(a => a || Object.values(os.networkInterfaces()).flat()
    .find(i => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))?.address || null)
}

function releaseValues () {
  const r = capture('helm', ['get', 'values', RELEASE, '-n', NS, '-a', '-o', 'json'])
  return r.ok ? JSON.parse(r.out) : {}
}

/**
 * A secret the dev values leave empty, generated once and carried across upgrades: a value that
 * changed on every `up` would sign every appliance out of the forge sweep it was enrolled under.
 */
function keptSecret (key) {
  return releaseValues().secrets?.[key] || crypto.randomBytes(32).toString('hex')
}

async function installChart ({ tls, e2e, holdE2e = false, networkPolicy = false }) {
  const domain = option('domain') || 'localhost'
  step(`helm upgrade --install ${RELEASE} on ${domain} (${tls ? 'broker TLS on' : 'no TLS'}` +
    `${networkPolicy ? ', NetworkPolicies on' : ''}${e2e ? ', e2e Jobs on' : ''})`)
  must('node', ['scripts/sync-helm-chart-files.mjs'], 'the chart files are not mirrored')
  if (!capture('kubectl', ['get', 'namespace', NS]).ok) must('kubectl', ['create', 'namespace', NS], 'namespace')
  const sets = ['--set', `global.publicBaseDomain=${domain}`,
    // The backup service (the dashboard's Backups page) and its nightly CronJob, taking
    // everything a full backup takes; the stack lane asserts on the set of components.
    '--set', 'backup.enabled=true', '--set', 'backupService.enabled=true',
    '--set', 'backup.includeStorage=true', '--set', 'backup.includeForge=true',
    '--set', 'backup.includeBroker=true', '--set', 'backup.includeGrafana=true',
    // The historian's physical backup, into a volume in the cluster; the stack lane asserts a full
    // backup was taken and WAL is being archived (timescaledb/test_physical_backup.py).
    '--set', 'timescaledb.physicalBackup.enabled=true', '--set', 'timescaledb.physicalBackup.repo.type=posix',
    '--set', 'timescaledb.physicalBackup.repo.posix.size=5Gi',
    // The platform database's, under its own stanza on a claim of its own; the stack lane asserts the
    // same (supabase/migrations/test_platform_physical_backup.py).
    '--set', 'supabaseDb.physicalBackup.enabled=true', '--set', 'supabaseDb.physicalBackup.posix.size=5Gi',
    '--set', `secrets.forgeSweepSecret=${keptSecret('forgeSweepSecret')}`,
    // Empty leaves an archived gateway's broker credential working; the stack lane asserts it stops.
    '--set', `secrets.gatewayRevokeSecret=${keptSecret('gatewayRevokeSecret')}`]
  // What an appliance is told to dial. The browser-facing hosts stay on the loopback domain, which
  // resolves on this machine whatever the resolver does; the two functions that hand an appliance
  // an address refuse loopback, so they get this machine's LAN address instead. An appliance
  // reaches the broker by that address (it is in the certificate); the API and forge hosts it is
  // given resolve only where the resolver returns private nip.io answers, and Traefik routes the
  // API's because ingress.additionalDomains names it.
  const ip = await lanAddress()
  if (ip) {
    sets.push('--set', `supabaseFunctions.gatewayEnrolment.mqttPublicHost=${ip}`,
      '--set', `supabaseFunctions.gatewayEnrolment.supabasePublicUrl=http://api.${ip}.nip.io`,
      '--set', `ingress.additionalDomains={${ip}.nip.io}`,
      // The host the forge's clone URLs name, so the same name as the API's.
      '--set', `gitea.ssh.domain=git.${ip}.nip.io`,
      // The model URL an exported shell carries: the same address, for the same reason.
      '--set', `supabaseFunctions.aas.modelPublicBase=http://api.${ip}.nip.io/storage/v1/object/public/asset-3d-models`)
    if (tls) sets.push('--set', `mosquitto.tls.extraIpSans={${ip}}`)
    console.log(`  appliances are told to dial ${ip}`)
  } else {
    console.log('  no LAN address found: enrolment stays unconfigured, as the dev values leave it')
  }
  // The broker's listener and both databases, from the one internal CA.
  if (tls) sets.push('--set', 'mosquitto.tls.enabled=true', '--set', 'postgresTls.enabled=true',
    // The CA the two listeners are issued from joins the backup (ensureCertManager names it).
    '--set', 'backup.ca.secretName=aber-ca-key-pair')
  if (networkPolicy) {
    sets.push('--set', 'networkPolicy.enabled=true',
      // The off-site destination the backup service's suite starts for itself, a MinIO in a
      // namespace of its own (backup-service/test_backup_service.py, test_08); a site lists its own.
      '--set-json', `backupService.offsiteEgress=${JSON.stringify([{
        to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'rehearsal-offsite' } } }],
        ports: [{ protocol: 'TCP', port: 9000 }],
      }])}`)
  } else {
    // A load run interrupted under the layer leaves its own policies (scripts/load-test.mjs); with the
    // layer off, each would shut its pod to everything but the load test.
    run('kubectl', ['-n', NS, 'delete', 'networkpolicy', '-l',
      `app.kubernetes.io/component=load-test,app.kubernetes.io/instance=${RELEASE}`, '--ignore-not-found'])
  }
  if (e2e) {
    // The validate Job follows browser-facing URLs, which resolve to the pod itself under the dev
    // domain; hostAliases point them at Traefik instead.
    const ip = capture('kubectl', ['-n', 'kube-system', 'get', 'svc', 'traefik', '-o', 'jsonpath={.spec.clusterIP}']).out
    sets.push('--set', 'e2e.enabled=true', '--set', `e2e.ingressIp=${ip}`)
    if (holdE2e) sets.push('--set', 'e2e.suspend=true')
    // Plain Jobs, not hooks, and a Job's pod template is immutable: a completed run left in place
    // makes the next upgrade fail with `field is immutable` the moment their spec changes.
    run('kubectl', ['-n', NS, 'delete', 'job', `${RELEASE}-e2e-validate`, `${RELEASE}-e2e-aas-export`, '--ignore-not-found'])
  }
  const historianId = capture('docker', ['image', 'inspect', '--format', '{{.Id}}', `${IMG_NS}/timescaledb:${appVersion()}`]).out
  sets.push(...historianImageSet(historianId, releaseValues().timescaledb?.podAnnotations?.[HISTORIAN_IMAGE_ANNOTATION]))
  // No --wait: Helm would block on workloads whose initContainers wait for the roles the
  // post-install hooks create. The hooks themselves are waited for regardless.
  must('helm', ['upgrade', '--install', RELEASE, CHART, '-n', NS, '-f', `${CHART}/values-dev.yaml`,
    ...sets, '--timeout', '15m'], 'helm did not install the release')
  return { historianRolls: Boolean(historianId) }
}

async function waitForStack () {
  step('wait for the init hooks')
  for (const job of INIT_JOBS) {
    must('kubectl', ['-n', NS, 'wait', '--for=condition=complete', `job/${RELEASE}-${job}`, '--timeout=10m'],
      `${job} did not complete`)
  }
  step('wait for every workload')
  const workloads = kubectl('get', 'statefulset,deploy,daemonset', '-o', 'name').out.split('\n').filter(Boolean)
  for (const w of workloads) {
    must('kubectl', ['-n', NS, 'rollout', 'status', w, '--timeout=10m'], `${w} did not roll out`)
  }
  step('wait for the ingestion daemon to be consuming')
  // Rolled out is not subscribed: the daemon connects and subscribes after its process starts, and
  // a suite that publishes before then fails a block of checks at once. Same gate as CI's.
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    const r = kubectl('exec', 'deploy/ingestion', '-c', 'ingestion', '--', 'python', '-c',
      "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:9108/metrics',timeout=5).read().decode())")
    // COMPARED AS NUMBERS. A gauge's value is a float in the exposition format, so the same 1 is
    // spelled `1` by one exporter and `1.0` by another; matching the text made this wait depend on
    // which. It read `1.0` as "not subscribed" and timed out against a daemon that was.
    const up = Number(/^aber_ingestion_up (\S+)/m.exec(r.out)?.[1])
    const connected = Number(/^aber_ingestion_mqtt_connected (\S+)/m.exec(r.out)?.[1])
    if (up === 1 && connected === 1) { console.log('  subscribed'); return }
    await sleep(3000)
  }
  die('the ingestion daemon never reported itself subscribed (aber_ingestion_mqtt_connected)')
}

function helmTest () {
  step('helm test (the databases, the API, the broker, ingestion, the dashboard)')
  must('helm', ['test', RELEASE, '-n', NS, '--timeout', '5m'], 'helm test failed')
}

// ---------------------------------------------------------------------------------------------
// Port-forwards
// ---------------------------------------------------------------------------------------------
function portOpen (port) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true) })
    s.on('error', () => resolve(false))
    s.setTimeout(500, () => { s.destroy(); resolve(false) })
  })
}

// A port the OS picks, but never one of the fixed forwards: Linux hands out 32768-60999, which holds
// 54321-54323, and a relay's warm forward that took 54322 left the next relay nowhere to listen.
// Any other socket can take one too; CI reserves them (net.ipv4.ip_local_reserved_ports), and
// docs/testing.md says how on a Linux machine.
export async function freePort () {
  const fixed = new Set([...FORWARDS, ...LB_FORWARDS].map(f => f.local))
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const s = net.createServer()
      s.on('error', reject)
      s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
    })
    if (!fixed.has(port)) return port
  }
}

// kubectl port-forward with stdout and stderr piped. forwardReady reads both and keeps draining
// them for the forward's life: a pipe nobody reads fills, and kubectl stalls writing to it. The pod
// wait stays inside forwardReady's 15 s, so a Service with no running pod exits with kubectl's
// reason rather than timing out silently (kubectl's own default wait is a minute).
export function spawnPortForward (namespace, target, ports) {
  return spawn('kubectl', ['-n', namespace, 'port-forward', '--pod-running-timeout=10s', target, ports],
    { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
}

function spawnForward (f, local) {
  return spawnPortForward(NS, `svc/${f.service}`, `${local}:${f.remote}`)
}

// kubectl's words for a listener it could not bind because another socket holds the port, on
// Linux and macOS, and on Windows.
const PORT_TAKEN = /address already in use|only one usage of each socket address/i

// Resolves { ok: true } once kubectl reports the listener open. Otherwise { ok: false, reason,
// portTaken }: the reason says whether kubectl exited (with the last lines of its stderr) or printed
// no "Forwarding from" in time (with whatever stderr it had printed). Read from stdout rather than
// probed: a probe is a connection the Service behind sees.
export function forwardReady (child, ms = 15_000) {
  return new Promise(resolve => {
    let out = ''
    let err = ''
    let settled = false
    const settle = result => { if (!settled) { settled = true; clearTimeout(timer); resolve(result) } }
    const fail = (what, quoted) => {
      const lines = err.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-5)
      const reason = lines.length
        ? `${what}. ${quoted}:\n${lines.map(l => `    ${l}`).join('\n')}`
        : `${what}; kubectl's stderr was empty`
      settle({ ok: false, reason, portTaken: PORT_TAKEN.test(err) })
    }
    const timer = setTimeout(() => fail(`no "Forwarding from" after ${ms / 1000} s`, 'kubectl\'s stderr so far'), ms)
    child.stdout.on('data', d => { if (!settled) { out += d; if (out.includes('Forwarding from')) settle({ ok: true }) } })
    child.stderr.on('data', d => { if (!settled) err = (err + d).slice(-4096) })
    child.on('error', error => fail(`kubectl did not start (${error.message})`, 'Its stderr'))
    // 'close', not 'exit': it comes after the pipes are read to the end, so the last lines are in.
    child.on('close', (code, signal) => fail(code === null ? `kubectl exited on ${signal}` : `kubectl exited with code ${code}`, 'Its stderr ended'))
  })
}

// A forward on a port freePort() picks, opened once more on another when kubectl found the first
// one taken: freePort() closes its listener before kubectl opens one, and another socket can take
// the port in between. Any other failure is returned at once. `spawnAt(port)` starts kubectl.
export async function forwardOnFreePort (spawnAt, ms) {
  for (let attempt = 1; ; attempt++) {
    const port = await freePort()
    const child = spawnAt(port)
    const ready = await forwardReady(child, ms)
    if (ready.ok) return { ok: true, port, child }
    child.kill()
    if (!ready.portTaken || attempt === 2) return ready
    console.log(`  ${c.dim(`port ${port} was taken before kubectl listened on it; once more on another`)}`)
  }
}

// A libpq session over TLS ends with a Terminate message and then a TLS close_notify. The backend
// exits on the Terminate without reading the alert, the kernel answers the unread bytes with a
// reset, and containerd closes the whole port-forward session on that error: kubectl prints
// "lost connection to pod" and exits, with every other connection on that forward. So once
// postgresTls is on, a forward shared by a test run dies at its first disconnect. The database
// ports are relayed instead: each host connection gets a forward of its own, opened ahead of
// time, and a session that ends with a reset takes down only the forward it used. The relay
// runs on this process's event loop, so whatever runs while it is open must not block that
// loop: the suites run through `runAsync`, not `run`. `spawnAt(port)` starts kubectl.
export async function openRelay (f, spawnAt = port => spawnForward(f, port)) {
  const WARM = 3
  const ready = []
  const waiting = []
  const live = new Set()
  let pending = 0
  let closed = false
  const prepare = async () => {
    pending++
    let port
    const opened = await forwardOnFreePort(at => {
      port = at
      const child = spawnAt(at)
      live.add(child)
      child.on('exit', () => live.delete(child))
      return child
    })
    pending--
    if (!opened.ok || closed) {
      if (!opened.ok && !closed) {
        console.error(`  ${c.red('relay')} a forward for ${f.what} (${port} -> ${f.service}:${f.remote}) did not open: ${opened.reason}`)
      }
      opened.child?.kill()
      while (waiting.length && !pending) waiting.shift()(null)
      return
    }
    const fw = { child: opened.child, port }
    if (waiting.length) waiting.shift()(fw); else ready.push(fw)
  }
  const fill = () => { while (!closed && ready.length + pending < WARM) prepare() }
  const take = () => {
    while (ready.length) { const fw = ready.shift(); if (fw.child.exitCode === null) return Promise.resolve(fw) }
    fill()
    return new Promise(resolve => waiting.push(resolve))
  }
  const handle = async client => {
    const fw = await take()
    fill()
    if (!fw) { client.destroy(); return }
    const up = net.connect({ host: '127.0.0.1', port: fw.port })
    const end = () => { client.destroy(); up.destroy(); fw.child.kill() }
    up.on('connect', () => { client.pipe(up); up.pipe(client) })
    for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    fw.child.on('exit', end)
  }
  const listen = host => new Promise((resolve, reject) => {
    const server = net.createServer({ pauseOnConnect: true }, handle)
    server.on('error', reject)
    server.listen(f.local, host, () => resolve(server))
  })
  // Both loopbacks, as kubectl itself listens: libpq tries ::1 first for `localhost`, and a
  // refused IPv6 connect costs two seconds on Windows.
  const servers = [await listen('127.0.0.1')]
  try { servers.push(await listen('::1')) } catch { /* no IPv6 loopback on this machine */ }
  fill()
  return { close: () => { closed = true; servers.forEach(s => s.close()); for (const ch of live) ch.kill() } }
}

// The forwards to open: every fixed one, and each load-balancer port the cluster does not publish.
export function wantedForwards ({ tls, published }) {
  return [...FORWARDS, ...LB_FORWARDS.filter(f => (tls || !f.tlsOnly) && !published(f.local))]
}

/** The ports a Service declares, or none when it is absent. */
function servicePorts (service) {
  const r = kubectl('get', 'service', service, '-o', 'jsonpath={.spec.ports[*].port}')
  return r.ok ? r.out.split(/\s+/).filter(Boolean).map(Number) : []
}

async function openForwards ({ tls }) {
  const wanted = wantedForwards({ tls, published: lbPublishes })
  const handles = []
  const close = () => handles.forEach(h => h.close())
  const opened = []
  for (const f of wanted) {
    if (f.optional && !servicePorts(f.service).includes(f.remote)) {
      console.log(`  ${c.dim(`${f.service} has no port ${f.remote}; not forwarded (${f.what})`)}`)
      continue
    }
    if (await portOpen(f.local)) {
      console.log(`  ${c.dim(`${f.local} is already listening on this machine; not forwarded (${f.what})`)}`)
      continue
    }
    if (f.relay) {
      handles.push(await openRelay(f))
    } else {
      const child = spawnForward(f, f.local)
      handles.push({ close: () => child.kill() })
      const ready = await forwardReady(child)
      if (!ready.ok) {
        close()
        die(`the port-forward for ${f.what} (${f.local} -> ${f.service}:${f.remote}) did not open: ${ready.reason}`)
      }
    }
    opened.push(f)
  }
  return { opened, close }
}

function printForwards (opened) {
  for (const f of opened) console.log(`  127.0.0.1:${String(f.local).padEnd(6)} -> ${f.service}:${f.remote}  ${c.dim(f.what)}`)
}

// ---------------------------------------------------------------------------------------------
// The environment the host-side suites read
// ---------------------------------------------------------------------------------------------
function clusterSecrets () {
  const r = kubectl('get', 'secret', `${RELEASE}-secrets`, '-o', 'json')
  if (!r.ok) die(`could not read the release Secret: ${r.err}`)
  const data = JSON.parse(r.out).data || {}
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v, 'base64').toString('utf8')]))
}

// The forge's machine-account token, which the forge mints into a Secret of its own rather than the
// release's (forge/README.md). '' when the forge has not written it yet.
function forgeToken () {
  const r = kubectl('get', 'secret', `${RELEASE}-forge-token`, '-o', 'jsonpath={.data.token}')
  return r.ok && r.out ? Buffer.from(r.out, 'base64').toString('utf8') : ''
}

function tlsEnabled () {
  return releaseValues().mosquitto?.tls?.enabled === true
}

// With postgresTls on, both databases refuse plaintext, so a host-side client through the
// port-forwards verifies them like an in-cluster one: libpq reads these two variables, and the
// certificate names `localhost` (values-dev.yaml). The CA comes from the issued Secret.
function dbTlsEnvironment () {
  if (releaseValues().postgresTls?.enabled !== true) return {}
  const r = kubectl('get', 'secret', 'supabase-db-tls', '-o', 'jsonpath={.data.ca\\.crt}')
  if (!r.ok || !r.out) die('postgresTls is on but the supabase-db-tls Secret holds no ca.crt yet; is the Certificate issued?')
  const file = path.join(os.tmpdir(), 'aber-db-ca.crt')
  writeFileSync(file, Buffer.from(r.out, 'base64'))
  return { PGSSLMODE: 'verify-full', PGSSLROOTCERT: file }
}

// The ingestion container's literal env values, by name: {} when the Deployment cannot be read.
// READ OFF THE RUNNING DAEMON, not out of a values file, because validate.py asserts against these
// and a value other than the one the daemon was given would make a check agree with itself:
//   PRIMARY_HOST_ID   check 15 expects the daemon's STATE on `spBv1.0/STATE/<this>`.
//   SPARKPLUG_GROUP   the run publishes under it and seeds its gateway row with it; any other value
//                     would exercise the deprecated single-argument resolution arm and still pass.
//   the windows       check 10 waits out DEVICE_OFFLINE_TIMEOUT_SECONDS only when it is short
//                     enough, and check 9 quotes REBIRTH_REQUEST_INTERVAL_SECONDS.
function ingestionEnv () {
  const r = kubectl('get', 'deploy/ingestion', '-o', 'json')
  if (!r.ok) return {}
  const container = JSON.parse(r.out).spec.template.spec.containers.find(k => k.name === 'ingestion')
  return Object.fromEntries((container?.env || []).filter(e => 'value' in e).map(e => [e.name, e.value]))
}

function testEnvironment () {
  // Every credential from the cluster's own Secret, so a cluster installed with other values
  // fails rather than passes with the dev ones; the suites carry their own defaults for the
  // non-secret settings. Then the topology: the forwards above, on the port numbers the suites
  // default to, except where a suite follows a browser-facing URL, which only the Ingress answers.
  const secrets = clusterSecrets()
  const domain = releaseValues().global?.publicBaseDomain || 'localhost'
  const modelBase = kubectl('get', 'deploy/supabase-functions', '-o',
    'jsonpath={.spec.template.spec.containers[0].env[?(@.name=="AAS_MODEL_PUBLIC_BASE")].value}').out
  const daemon = ingestionEnv()
  return {
    ...process.env,
    ...secrets,
    KUBE_NAMESPACE: NS,
    HELM_RELEASE: RELEASE,
    DB_HOST: 'localhost', DB_PORT: '5433',
    TS_TEST_HOST: 'localhost', TS_TEST_PORT: '5433',
    SUPABASE_DB_HOST: 'localhost', SUPABASE_DB_PORT: '54322',
    SUPABASE_DB_PASSWORD: secrets.POSTGRES_PASSWORD,
    ...dbTlsEnvironment(),
    SUPABASE_URL: 'http://127.0.0.1:54321',
    MQTT_HOST: 'localhost', MQTT_PORT: '1883',
    MQTT_TEST_HOST: '127.0.0.1', MQTT_TEST_PORT: '1883',
    MQTT_USER: secrets.MQTT_VALIDATOR_USER, MQTT_PASSWORD: secrets.MQTT_VALIDATOR_PASSWORD,
    // validate.py signs in to the editor through its OAuth client, whose callback is the Ingress host.
    NODERED_BASE_URL: process.env.NODERED_BASE_URL || `http://nodered.${domain}`,
    // What the exporter embeds, so the suite's loopback judgement is made on the real value.
    AAS_MODEL_PUBLIC_BASE: modelBase,
    PRIMARY_HOST_ID: daemon.PRIMARY_HOST_ID ?? '',
    SPARKPLUG_GROUP: daemon.SPARKPLUG_GROUP ?? '',
    // A window the daemon was not given is left unset (spawn drops an undefined value), so
    // validate.py falls back to its default, which is the daemon's own.
    DEVICE_OFFLINE_TIMEOUT_SECONDS: daemon.DEVICE_OFFLINE_TIMEOUT_SECONDS,
    DEVICE_WATCHDOG_INTERVAL_SECONDS: daemon.DEVICE_WATCHDOG_INTERVAL_SECONDS,
    REBIRTH_REQUEST_INTERVAL_SECONDS: daemon.REBIRTH_REQUEST_INTERVAL_SECONDS,
    // The forge's door is an OAuth flow whose registered callback is the Ingress host.
    GITEA_TEST_URL: process.env.GITEA_TEST_URL || `http://git.${domain}`,
    GITEA_MACHINE_TOKEN: forgeToken(),
    // Where a suite that acts as an appliance clones and pushes from this host: the load
    // balancer's port on a cluster `up` created, the forward on an older one.
    GITEA_TEST_SSH: `ssh://git@127.0.0.1:${FORGE_SSH_PORT}`,
    LOKI_TEST_URL: 'http://127.0.0.1:3100',
    PROMETHEUS_TEST_URL: 'http://127.0.0.1:9090',
    // Skips would otherwise read as passes: here the seed and both stores are guaranteed.
    REQUIRE_SEEDED_ACCOUNTS: '1',
    REQUIRE_LOG_PIPELINE: '1',
    // values-dev.yaml runs the playback worker, so the replay suite has no reason to skip here
    // and every reason not to: a fully-skipped suite reports OK and exits 0.
    REQUIRE_PLAYBACK_REPLAY: '1',
    // The chart installs the forge, so an unreachable one here is a fault and not a configuration.
    // Without this the three forge suites skip as a class -- `OK (skipped=3)`, exit 0 -- and the
    // lane reports every suite passed while none of their assertions ran.
    REQUIRE_FORGE: '1',
  }
}

// A NAME IS NOT AN ADDRESS, and two of the variables above are names: the flows behind them are
// OAuth flows whose registered callback is the Ingress host, so a forward cannot stand in.
// `*.localhost` is resolved by browsers themselves and by systemd-resolved, and by neither Python's
// `getaddrinfo` nor Node's -- which is exactly why this stayed hidden, since a person opening the
// same URL sees it work. Without a resolver for those names the suites behind them fail on DNS, or,
// before #222, SKIPPED on it as a class in a run that still reported OK.
//
// EVERY INGRESS HOST, NOT JUST THE TWO NAMED ABOVE. The door's flow leaves those two: the gateway
// redirects to the OAuth authorize endpoint it is REGISTERED with, which is `api.<domain>`, a host
// no variable mentions. Checking only the variables would clear a machine the door still cannot run
// on. It is all-or-nothing anyway -- a resolver either answers the wildcard or it does not -- and
// the fix is one action either way. Taken from the cluster's own Ingress objects, as CI's hosts
// entry is, so neither can drift from the chart.
async function assertIngressHostsResolve () {
  const r = kubectl('get', 'ingress', '-o',
    'jsonpath={range .items[*]}{range .spec.rules[*]}{.host} {end}{end}')
  // Not the API's names under ingress.additionalDomains: no suite follows them, and `up`'s
  // <LAN address>.nip.io resolves only where the resolver answers nip.io with private addresses.
  const values = releaseValues()
  const appliances = (values.ingress?.additionalDomains || [])
    .filter(d => d !== values.global?.publicBaseDomain).map(d => `api.${d}`)
  const hosts = [...new Set((r.out || '').split(/\s+/).filter(Boolean))].filter(h => !appliances.includes(h))
  if (!hosts.length) return  // no Ingress: nothing follows a name, so nothing to check
  const unresolved = []
  for (const host of hosts) {
    try { await dns.lookup(host) } catch { unresolved.push(host) }
  }
  if (!unresolved.length) return
  const diagnosis =
    `the stack's own hostnames do not resolve from this process:\n` +
    unresolved.map(h => `  ${h}`).join('\n') + '\n\n' +
    'Browsers resolve *.localhost themselves; Python and Node do not, so the suites that follow\n' +
    'a browser-facing URL would fail on DNS rather than on anything they assert. Either:\n' +
    '  * bring the stack up with --domain=127.0.0.1.nip.io, which resolves everywhere and needs\n' +
    '    no privileges (the Studio and forge logins then need TLS -- see --domain above); or\n' +
    `  * add them to ${process.platform === 'win32'
        ? 'C:\\Windows\\System32\\drivers\\etc\\hosts' : '/etc/hosts'} against 127.0.0.1, which is what CI does:\n` +
    `      127.0.0.1 ${hosts.join(' ')}\n`
  // THE ESCAPE IS A FLAG, NOT AN ABSENCE. A subset of the lane is worth running on a machine where
  // neither fix is available -- overriding GITEA_TEST_URL to the forward covers every forge suite
  // except the door -- but it has to be asked for, and it has to say what is being given up.
  // `--no-dns-check` only lets the failures through; it does not make them quiet, because
  // REQUIRE_FORGE still stands and #222 is what quiet cost.
  if (!flag('no-dns-check')) {
    die(diagnosis + '\nOr pass --no-dns-check to run anyway, with:\n' +
        '  GITEA_TEST_URL=http://127.0.0.1:3003, which reaches the forge through the forward and\n' +
        '  covers every forge suite EXCEPT the door -- forge-membership follows the registered\n' +
        '  OAuth callback, so it needs the names whatever that is set to, and will fail here.')
  }
  console.warn(`\n${c.red('WARNING')} --no-dns-check: ${diagnosis}\n` +
               'Every suite that follows one of those names will FAIL, not skip. Use --filter.')
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------
async function up () {
  preflight(['docker', 'k3d', 'kubectl', 'helm'])
  const version = appVersion()
  const tls = !flag('no-tls')
  const only = option('only')?.split(',').map(s => s.trim()).filter(Boolean)
  if (only) {
    const unknown = only.filter(n => !IMAGES.some(i => i.name === n))
    if (unknown.length) die(`--only names no image: ${unknown.join(', ')}. Known: ${IMAGES.map(i => i.name).join(', ')}`)
  }
  // Refused before the cluster, not after minutes of it.
  if (!flag('no-build')) buildJobsFromEnv()
  ensureCluster()
  await ensureTraefikConfig()
  if (tls) await ensureCertManager()
  if (flag('no-build')) {
    assertImagesPresent(version)
  } else {
    await buildImages(version, only)
    importImages(version, only)
  }
  // An upgrade creates the e2e Jobs suspended, to start once the workloads have rolled out. An
  // install has no older pods for them to meet, and creates them running, as CI's does.
  const upgrade = capture('helm', ['status', RELEASE, '-n', NS]).ok
  const holdE2e = flag('e2e') && upgrade
  const { historianRolls } = await installChart({ tls, e2e: flag('e2e'), holdE2e, networkPolicy: flag('network-policy') })
  // Only an upgrade has pods older than the images just imported. After an install every pod
  // started from them, and a restart would only interrupt the e2e Jobs already running. The
  // historian rolled during the upgrade when its image changed, through its image annotation.
  if (upgrade && !flag('no-build')) {
    restartWorkloadsUsing(IMAGES.filter(i => !only || only.includes(i.name)).map(i => `${IMG_NS}/${i.name}:${version}`),
      historianRolls ? ['statefulset/timescaledb'] : [])
  }
  await waitForStack()
  if (holdE2e) resumeE2eJobs()
  helmTest()
  if (flag('e2e')) await waitForE2e()
  status()
}

async function waitForE2e () {
  step('in-cluster conformance Jobs')
  for (const [job, timeoutS] of [['e2e-validate', 1200], ['e2e-aas-export', 900]]) {
    const name = `job/${RELEASE}-${job}`
    const deadline = Date.now() + timeoutS * 1000
    let outcome = 'timeout'
    while (Date.now() < deadline) {
      if (kubectl('get', name, '-o', 'jsonpath={.status.succeeded}').out === '1') { outcome = 'succeeded'; break }
      if (kubectl('get', name, '-o', 'jsonpath={.status.conditions[?(@.type=="Failed")].status}').out === 'True') { outcome = 'failed'; break }
      await sleep(10_000)
    }
    run('kubectl', ['-n', NS, 'logs', name, '--all-containers', '--tail=-1'])
    console.log(`  ${job}: ${outcome}`)
    if (outcome !== 'succeeded') {
      printRestartedContainers()
      die(`${job} ${outcome}`)
    }
  }
}

/**
 * For every container that restarted: how its previous run ended and that run's last lines.
 * `kubectl logs` shows the current container, which after a crash is a fresh start. Exit code 137
 * is SIGKILL, 135 SIGBUS; reason OOMKilled is the memory limit. The same dump as CI's
 * cluster-diagnostics action.
 */
export function printRestartedContainers (ns = NS) {
  const r = capture('kubectl', ['-n', ns, 'get', 'pods', '-o', 'json'])
  if (!r.ok) return
  const restarted = JSON.parse(r.out).items.flatMap(pod =>
    [...(pod.status.initContainerStatuses || []), ...(pod.status.containerStatuses || [])]
      .filter(s => s.restartCount > 0).map(s => ({ pod: pod.metadata.name, s })))
  step(`containers that restarted: ${restarted.length || 'none'}`)
  for (const { pod, s } of restarted) {
    const t = s.lastState?.terminated || {}
    console.log(`\n=== pod/${pod} container ${s.name}: ${s.restartCount} restart(s); the last run ended ` +
      `${t.reason ?? '-'}, exit code ${t.exitCode ?? '-'}, signal ${t.signal ?? '-'}, at ${t.finishedAt ?? '-'}`)
    run('kubectl', ['-n', ns, 'logs', pod, '-c', s.name, '--previous', '--tail', '80'])
  }
}

// validate.py and most stack suites import the Sparkplug binding, which is generated and gitignored,
// so a fresh clone or worktree has none until `npm run proto` writes it.
function ensureSparkplugBinding () {
  if (existsSync(path.join(REPO, 'ingestion', 'sparkplug_b_pb2.py'))) return
  console.log('  ingestion/sparkplug_b_pb2.py is absent; generating it as `npm run proto` does')
  must(process.execPath, ['scripts/generate-proto.mjs'],
    'could not generate ingestion/sparkplug_b_pb2.py, which validate.py and the stack suites import')
}

async function test () {
  preflight(['kubectl', 'helm'])
  ensureSparkplugBinding()
  const tls = tlsEnabled()
  // The preflight before the forwards, so a machine that cannot run the lane says so without first
  // opening seventeen tunnels `die` would leave behind.
  await assertIngressHostsResolve()
  // The in-cluster run first: it and the host's validate.py seed and clean up the same VALIDATE_
  // fixtures, so the two must never overlap. `up --e2e` has already waited; `reset --e2e` has not.
  if (flag('e2e')) await waitForE2e()
  const env = testEnvironment()
  step('port-forwards')
  const forwards = await openForwards({ tls })
  printForwards(forwards.opened)
  const python = process.env.PYTHON || 'python'
  let failed = false
  try {
    if (!flag('no-validate')) {
      step('validate.py')
      const r = await runAsync(python, ['ingestion/validate.py'], { env })
      if (r.status !== 0) { failed = true; console.error(c.red('validate.py failed')) }
    }
    step('the stack lane')
    const args = ['scripts/run-python-suites.mjs', '--lane', 'stack']
    if (option('filter')) args.push('--filter', option('filter'))
    const r = await runAsync('node', args, { env })
    if (r.status !== 0) failed = true
  } finally {
    forwards.close()
  }
  if (failed) die('the stack did not pass')
  console.log(`\n${c.green('PASSED')} ${flag('no-validate') ? 'the stack lane' : 'validate.py and the stack lane'}` +
    `${option('filter') ? ` (filter ${option('filter')})` : ''}, against ${CLUSTER}`)
}

async function forward () {
  preflight(['kubectl'])
  step('port-forwards (Ctrl+C to close)')
  const forwards = await openForwards({ tls: tlsEnabled() })
  printForwards(forwards.opened)
  await new Promise(resolve => { process.on('SIGINT', resolve); process.on('SIGTERM', resolve) })
  forwards.close()
}

async function reset () {
  preflight(['kubectl', 'helm'])
  step(`reset: uninstall ${RELEASE}, drop every claim, reinstall`)
  run('helm', ['uninstall', RELEASE, '-n', NS, '--timeout', '10m'])
  // The chart keeps its claims on uninstall by design (helm.sh/resource-policy: keep); a reset is
  // the one time they go. The namespace goes with them so nothing else lingers either.
  run('kubectl', ['delete', 'namespace', NS, '--ignore-not-found', '--timeout=5m'])
  await installChart({ tls: !flag('no-tls'), e2e: flag('e2e'), networkPolicy: flag('network-policy') })
  await waitForStack()
  helmTest()
  status()
}

function down () {
  preflight(['k3d'])
  step(`delete cluster ${CLUSTER}`)
  must('k3d', ['cluster', 'delete', CLUSTER], 'k3d could not delete the cluster')
}

function status () {
  step('status')
  run('kubectl', ['-n', NS, 'get', 'pods', '-o', 'wide'])
  const base = releaseValues().global?.publicBaseDomain || 'localhost'
  console.log(`
  dashboard  http://app.${base}/         Grafana   http://grafana.${base}/  (admin/admin)
  API        http://api.${base}/         Node-RED  http://nodered.${base}/
  forge      http://git.${base}/         docs      http://docs.${base}/
  MQTT       ${lbPublishes(1883) ? '127.0.0.1:1883' : 'not published by the load balancer; `forward` opens it'}
  forge SSH  ${lbPublishes(FORGE_SSH_PORT) ? `127.0.0.1:${FORGE_SSH_PORT}` : 'not published by the load balancer, so appliances cannot clone; `forward` opens it for this machine'}
  next       node scripts/dev-cluster.mjs test | forward | reset | down`)
}

function help () {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].split('\n').slice(2)
    .map(l => l.replace(/^ \* ?/, '')).join('\n'))
}

// A command only when run as one; an import takes the helpers above and runs nothing.
const invoked = path.resolve(process.argv[1] || '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
if (invoked) {
  if (!existsSync(path.join(REPO, CHART, 'Chart.yaml'))) die('run from the repository checkout')
  const commands = { up, test, forward, reset, down, status, help }
  if (!commands[command]) die(`unknown command ${command}; one of ${Object.keys(commands).join(', ')}`)
  await commands[command]()
}
