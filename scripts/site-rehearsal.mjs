#!/usr/bin/env node
/**
 * A site's install and a site's upgrade, rehearsed on a k3d cluster made for the run.
 *
 *   node scripts/site-rehearsal.mjs install   install the checkout as a new site: values from the
 *                                             checkout's setup.mjs, the site.yaml of
 *                                             help/site/running-the-server.md with NetworkPolicies
 *                                             on (values-prod.yaml.example turns them on), the
 *                                             checkout's chart and images
 *   node scripts/site-rehearsal.mjs upgrade   install the last release as a site would (its own
 *                                             setup.mjs, the published chart and images), then
 *                                             `helm upgrade` it to the checkout with the same values,
 *                                             completed first by the checkout's setup.mjs as the
 *                                             installer and the upgrade guide complete them
 *
 * Options:  --cluster=<name>      the k3d cluster to create, default aber-rehearsal; refused if it exists
 *           --kubeconfig=<file>   where the cluster's kubeconfig is written, default a file in the
 *                                 temporary directory; the default kubeconfig is never touched
 *           --from=<tag>          upgrade from this tag instead of the last release (`upgrade`)
 *           --from-signing=hs256  start the upgrade from a site still signing HS256: the release's
 *                                 values with no key pair, supabaseAuth.es256Signing false and their
 *                                 JWTs signed with jwtSecret. es256 (the default) keeps them as that
 *                                 release's setup.mjs wrote them. From a release that signs ES256
 *                                 alone (1.8.0 on) both are the same
 *           --keep                leave the cluster up after a pass (a failure always leaves it)
 *           --i3x-suite=<dir>     then run CESMII's i3X conformance suite from <dir> (the
 *                                 conformance-tests folder of a cesmii/i3X checkout) against
 *                                 https://i3x.<domain>/v1 through Traefik; CORE-05 must pass
 *
 * What both end with: every StatefulSet, Deployment and DaemonSet rolls out, the historian's
 * TimescaleDB extension is the version its image ships, `helm test` passes,
 * every running pod's built image is the checkout's, the first administrator signs in through
 * Traefik with the password from the values file, and admin@aber.local with aber123 is refused.
 * `upgrade` also asserts the upgrade's db-init Job completed, which replays the migration chain
 * onto the last release's database; that every volume claim kept its uid, and a StatefulSet whose
 * claim templates changed was created again and owns its pods; and that the administrator signs in
 * before and after, and that the API takes the session's ES256 token and refuses the same claims
 * signed HS256 with jwtSecret (accepted by the release before 1.8.0, refused after). Both run with
 * NetworkPolicies on and assert the layer is enforced: supabase-db
 * answers a pod labelled as db-init and not a pod no rule admits. `upgrade` keeps them off from a
 * release before 1.1.0, whose chart lacks the edges its own hooks need.
 *
 * The checkout's images are tagged <Chart.yaml version>-ci.g<commit>, which no release carries, and
 * the checkout's chart is packaged with that as its version and appVersion, as release.yml packages
 * a release. Otherwise a tree between releases names the last release's tag, and the node would
 * hold the published and the built image under one name. No host port is published: the sign-in
 * goes through a port-forward to Traefik, with the Host and SNI of api.<domain>.
 *
 * CI's site-install-rehearsal and upgrade-rehearsal jobs run this; docs/testing.md has the rest.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  IMAGES, IMG_NS, buildImages, capture, die, ensureCertManager, ensureTraefikConfig, forwardOnFreePort,
  importImages, must, preflight, printRestartedContainers, run, sleep, spawnPortForward, step,
} from './dev-cluster.mjs'
import { CHART_REF, compareReleases, readChartVersion } from './lib/release-chart.mjs'
import { algorithmOf, decodeJwt, signJwt } from './lib/service-jwt.mjs'
import { SIGNED_JWTS, readSecrets, writeSecrets } from './lib/signing-set.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NS = 'aber'
const RELEASE = 'aber'
// A domain no resolver answers: every request names its host itself, and setup.mjs refuses a
// loopback one. The administrator's address only has to have an email's shape.
const DOMAIN = 'rehearsal.aber.test'
const API_HOST = `api.${DOMAIN}`
const I3X_HOST = `i3x.${DOMAIN}`
const ADMIN_EMAIL = `admin@${DOMAIN}`
const DEMO = { email: 'admin@aber.local', password: 'aber123' }
// The first release whose chart holds every edge its own hooks need under the policy layer. An
// upgrade from an earlier one installs it with NetworkPolicies off, and upgrades with them off.
const POLICY_EDGES_SINCE = '1.1.0'
// The first release that signs ES256 alone and refuses an HS256 site's values.
const ES256_ONLY_SINCE = '1.8.0'

const argv = process.argv.slice(2)
const mode = argv.find(a => !a.startsWith('--'))
const option = name => argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
if (!['install', 'upgrade'].includes(mode)) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].split('\n').slice(2)
    .map(l => l.replace(/^ \* ?/, '')).join('\n'))
  process.exit(mode ? 1 : 0)
}
const CLUSTER = option('cluster') || 'aber-rehearsal'
const FROM_SIGNING = option('from-signing') || 'es256'
if (!['es256', 'hs256'].includes(FROM_SIGNING)) die(`--from-signing takes es256 or hs256, not ${FROM_SIGNING}`)
const I3X_SUITE = option('i3x-suite') && path.resolve(option('i3x-suite'))
if (I3X_SUITE && !existsSync(path.join(I3X_SUITE, 'bin', 'i3x-test.js'))) {
  die(`--i3x-suite=${I3X_SUITE} holds no bin/i3x-test.js: name the conformance-tests folder of a cesmii/i3X checkout`)
}
// The values (credentials included), site.yaml, the packaged chart and, by default, the kubeconfig.
const WORK = mkdtempSync(path.join(os.tmpdir(), 'aber-rehearsal-'))
const KUBECONFIG = path.resolve(option('kubeconfig') || path.join(WORK, 'kubeconfig'))
const VALUES = path.join(WORK, 'values-local.yaml')
const SITE = path.join(WORK, 'site.yaml')

const timings = []
const children = new Set()
let passed = false
let worktree = null

async function phase (title, fn) {
  step(title)
  const start = Date.now()
  const result = await fn()
  timings.push([title, Date.now() - start])
  return result
}

function minutes (ms) {
  return `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`
}

// ---------------------------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------------------------
function git (...args) {
  const r = capture('git', args)
  if (!r.ok) die(`git ${args.join(' ')}: ${r.err}`)
  return r.out
}

/**
 * A tag no release can have, so the node never holds a built and a published image under one name.
 * The `g` keeps the identifier alphanumeric: SemVer refuses an all-digit one with a leading zero, and
 * Helm will not package a chart versioned with it.
 */
function candidateVersion () {
  return `${readChartVersion(REPO)}-ci.g${git('rev-parse', '--short=8', 'HEAD')}`
}

/** The highest release tag by version that is not this commit, or the tag --from names. */
function previousRelease () {
  const head = git('rev-parse', 'HEAD')
  const wanted = option('from')
  const tags = git('tag', '-l', 'v*', '--sort=-v:refname').split('\n')
    .filter(t => /^v\d+\.\d+\.\d+$/.test(t))
    .filter(t => wanted ? t === wanted : git('rev-parse', `${t}^{commit}`) !== head)
  if (!tags.length) {
    die(wanted ? `no release tag ${wanted}` : 'no release tag other than this commit; fetch the tags (git fetch --tags)')
  }
  return { tag: tags[0], version: tags[0].slice(1) }
}

// ---------------------------------------------------------------------------------------------
// The site's values
// ---------------------------------------------------------------------------------------------
/** `npm run setup` as an operator runs it, from the checkout or from a worktree of a release tag. */
function writeValues (tag) {
  let root = REPO
  if (tag) {
    worktree = path.join(WORK, `release-${tag}`)
    must('git', ['worktree', 'add', '--quiet', '--detach', worktree, tag], `could not check out ${tag} into a worktree`)
    root = worktree
  }
  try {
    must('node', [path.join(root, 'scripts', 'setup.mjs'), `--domain=${DOMAIN}`, `--admin-email=${ADMIN_EMAIL}`,
      `--out=${VALUES}`], `${tag || 'the checkout'}'s setup.mjs did not write the values`, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
  } finally {
    removeWorktree()
  }
  console.log(`  ${VALUES}, from ${tag ? `${tag}'s` : "the checkout's"} setup.mjs`)
}

/**
 * The values as a site still signing HS256 holds them: no key pair, supabaseAuth.es256Signing false,
 * and every JWT signed with jwtSecret, its claims unchanged. A site set up before 1.7.0 and upgraded
 * without turning ES256 on has exactly these.
 */
function makeHs256Site () {
  const text = readFileSync(VALUES, 'utf8')
  const secrets = readSecrets(text)
  if (!secrets?.jwtSecret) die(`${VALUES} has no secrets.jwtSecret to sign with`)
  const resigned = Object.fromEntries(SIGNED_JWTS.filter(({ valuesKey }) => secrets[valuesKey])
    .map(({ valuesKey }) => [valuesKey, signJwt(decodeJwt(secrets[valuesKey]), { secret: secrets.jwtSecret }).token]))
  const hs256 = writeSecrets(text, resigned).split('\n')
    .filter(line => !/^\s+jwt(Keys|Jwks):/.test(line))
    .join('\n').replace(/^(\s+)es256Signing:.*$/m, '$1es256Signing: false')
  if (!/^\s+es256Signing: false$/m.test(hs256)) die(`${VALUES} has no supabaseAuth.es256Signing to turn off`)
  writeFileSync(VALUES, hs256)
  console.log(`  ${VALUES}: no key pair, es256Signing false, ${Object.keys(resigned).length} JWTs signed HS256`)
}

/** The upgrade guide's step for a site set up with `npm run setup`, and the installer's: the checkout's setup.mjs completes the values. */
function completeValues () {
  const before = readFileSync(VALUES, 'utf8')
  const r = capture('node', [path.join(REPO, 'scripts', 'setup.mjs'), `--out=${VALUES}`], { cwd: REPO })
  if (!r.ok) die(`the checkout's setup.mjs could not complete the values:\n${r.out}\n${r.err}`)
  console.log(r.out.split('\n').filter(l => /^( {3}- |✅|ℹ)/u.test(l)).map(l => `  ${l.trim()}`).join('\n'))
  const after = readSecrets(readFileSync(VALUES, 'utf8'))
  const stillHs256 = SIGNED_JWTS.filter(({ valuesKey }) => after[valuesKey] && algorithmOf(after[valuesKey]) !== 'ES256')
  if (stillHs256.length) die(`setup.mjs left ${stillHs256.map(k => k.valuesKey).join(', ')} unsigned ES256`)
  if (/"oct"/.test(after.jwtKeys || '') || !after.realtimeJwtSecret || !after.storageJwtSecret) {
    die('setup.mjs did not complete the signing set (an oct key left, or a service secret missing)')
  }
  if (readFileSync(VALUES, 'utf8') === before) console.log('  nothing to add')
}

function removeWorktree () {
  if (!worktree) return
  run('git', ['worktree', 'remove', '--force', worktree], { stdio: 'ignore' })
  run('git', ['worktree', 'prune'], { stdio: 'ignore' })
  worktree = null
}

/**
 * What the runbook's site.yaml says (help/site/running-the-server.md, Install, A): what only a site can say.
 * `hardened` adds the NetworkPolicy layer for k3s: DNS and Traefik in kube-system, and the API
 * server on the node itself, which is where a pod's connection to it lands after the Service's DNAT.
 */
function writeSiteValues (nodeAddress, hardened) {
  writeFileSync(SITE, [
    'global:',
    '  scheme: https',
    'ingestion:',
    '  primaryHostId: rehearsal',
    '  sparkplugGroup: rehearsal',
    'supabaseFunctions:',
    '  aas:',
    `    baseIri: https://${DOMAIN}/ids/asset/`,
    'ingress:',
    '  tls:',
    '    enabled: true',
    '    certManager:',
    '      clusterIssuer: aber-ca',
    'mosquitto:',
    '  tls:',
    '    enabled: true',
    '    clusterIssuer: aber-ca',
    `    extraIpSans: [${nodeAddress}]`,
    ...(hardened
      ? ['networkPolicy:', '  enabled: true', '  dnsNamespace: kube-system',
          '  ingressControllerNamespace: kube-system', `  apiServerCidr: ${nodeAddress}/32`]
      : []),
    '',
  ].join('\n'))
  console.log(`  ${SITE}, the broker certificate naming ${nodeAddress}${hardened ? '; NetworkPolicies on' : ''}`)
}

/** The first administrator and the publishable key, read back out of the file setup.mjs wrote. */
function siteCredentials () {
  const text = readFileSync(VALUES, 'utf8')
  const pick = (re, what) => re.exec(text)?.[1] || die(`${VALUES} has no ${what}`)
  return {
    email: pick(/^supabaseAuth:\s*\n\s+firstAdministrator:\s*\n\s+email:\s*"([^"]+)"/m, 'supabaseAuth.firstAdministrator.email'),
    password: pick(/^\s+firstAdministratorPassword:\s*"([^"]+)"/m, 'secrets.firstAdministratorPassword'),
    apikey: pick(/^\s+publishableKey:\s*"([^"]+)"/m, 'secrets.publishableKey'),
  }
}

// ---------------------------------------------------------------------------------------------
// The cluster
// ---------------------------------------------------------------------------------------------
function createCluster () {
  const list = capture('k3d', ['cluster', 'list', '-o', 'json'])
  if (list.ok && JSON.parse(list.out || '[]').some(c => c.name === CLUSTER)) {
    die(`a cluster named ${CLUSTER} exists. A rehearsal starts from a new one: k3d cluster delete ${CLUSTER}`)
  }
  must('k3d', ['cluster', 'create', CLUSTER, '--agents', '0', '--k3s-arg', '--disable=metrics-server@server:0',
    '--kubeconfig-update-default=false', '--kubeconfig-switch-context=false', '--wait'], 'k3d could not create the cluster')
  // Loopback, not the host name k3d writes on Windows and macOS: the API port is published there.
  const config = capture('k3d', ['kubeconfig', 'get', CLUSTER])
  if (!config.ok) die(`k3d could not print the kubeconfig: ${config.err}`)
  mkdirSync(path.dirname(KUBECONFIG), { recursive: true })
  writeFileSync(KUBECONFIG, config.out.replace(/server: https:\/\/[^\s:]+:(\d+)/, 'server: https://127.0.0.1:$1') + '\n')
  // Every kubectl and helm below, the ones dev-cluster.mjs runs included, inherit this.
  process.env.KUBECONFIG = KUBECONFIG
  const address = capture('kubectl', ['get', 'nodes', '-o', 'jsonpath={.items[0].status.addresses[?(@.type=="InternalIP")].address}'])
  if (!address.ok || !address.out) die(`the cluster is not answering: ${address.err}`)
  console.log(`  kubeconfig ${KUBECONFIG}; node ${address.out}`)
  return address.out
}

// ---------------------------------------------------------------------------------------------
// The candidate: the checkout's chart and images
// ---------------------------------------------------------------------------------------------
/** The chart packaged as release.yml packages it, with the candidate as version and appVersion. */
function packageChart (version) {
  must('node', ['scripts/sync-helm-chart-files.mjs', '--check'], 'the chart\'s mirrored files are stale: run node scripts/sync-helm-chart-files.mjs')
  must('helm', ['package', 'deploy/helm/aber', '--version', version, '--app-version', version, '--destination', WORK],
    'helm could not package the chart')
  const chart = path.join(WORK, `aber-${version}.tgz`)
  if (!existsSync(chart)) die(`helm package wrote no ${chart}`)
  return chart
}

/**
 * A copy of the values as the checkout's setup.mjs completes them, for reading the candidate's
 * render before the release is installed. The site's own file stays as the release wrote it until
 * the upgrade guide's step, which completeValues() takes; the candidate refuses it until then.
 */
function completedCopy () {
  const copy = path.join(WORK, 'values-completed-preview.yaml')
  writeFileSync(copy, readFileSync(VALUES, 'utf8'))
  const r = capture('node', [path.join(REPO, 'scripts', 'setup.mjs'), `--out=${copy}`], { cwd: REPO })
  if (!r.ok) die(`the checkout's setup.mjs could not complete a copy of the values:\n${r.out}\n${r.err}`)
  return copy
}

/** The built images this site pulls, read off the rendered chart; every one must carry the candidate tag. */
function imagesToBuild (chart, version, values = VALUES) {
  const r = capture('helm', ['template', RELEASE, chart, '-n', NS, '-f', values, '-f', SITE], { maxBuffer: 64 * 1024 * 1024 })
  if (!r.ok) die(`the packaged chart does not render with the site's values:\n${r.err}`)
  const refs = [...new Set([...r.out.matchAll(/image:\s*"?([^"\s]+)"?/g)].map(m => m[1]).filter(i => i.startsWith(`${IMG_NS}/`)))]
  const stray = refs.filter(i => !i.endsWith(`:${version}`))
  if (stray.length) die(`the render names built images at another tag; the node would pull them:\n  ${stray.join('\n  ')}`)
  const names = refs.map(i => i.slice(IMG_NS.length + 1).split(':')[0])
  const unknown = names.filter(n => !IMAGES.some(i => i.name === n))
  if (unknown.length) die(`the chart names images dev-cluster.mjs does not build: ${unknown.join(', ')}`)
  console.log(`  ${names.length} of the ${IMAGES.length} built images: ${names.join(', ')}`)
  return names
}

/** The host copies are never read again once imported; the tag is this run's alone. */
function dropHostCopies (names, version) {
  run('docker', ['image', 'rm', ...names.map(n => `${IMG_NS}/${n}:${version}`)], { stdio: 'ignore' })
}

// ---------------------------------------------------------------------------------------------
// Install, upgrade, and the checks
// ---------------------------------------------------------------------------------------------
// No --wait: on the first install it deadlocks (deploy/k8s/README.md). Helm still waits for the
// post-install and post-upgrade hooks, db-init among them.
function helm (verb, chart, extra = []) {
  must('helm', [verb, RELEASE, chart, '-n', NS, ...extra, '-f', VALUES, '-f', SITE, '--timeout', '15m'],
    `helm ${verb} failed`)
}

function rollOut () {
  const workloads = capture('kubectl', ['-n', NS, 'get', 'statefulset,deploy,daemonset', '-o', 'name']).out.split('\n').filter(Boolean)
  if (!workloads.length) die('the release has no workloads')
  for (const w of workloads) {
    must('kubectl', ['-n', NS, 'rollout', 'status', w, '--timeout=10m'], `${w} did not roll out`)
  }
}

function helmTest () {
  must('helm', ['test', RELEASE, '-n', NS, '--timeout', '5m'], 'helm test failed')
}

/** Every running pod's built image carries `version`: the proof that the upgrade replaced them all. */
function assertRunningImages (version) {
  const pods = JSON.parse(capture('kubectl', ['-n', NS, 'get', 'pods', '-o', 'json']).out).items
    .filter(p => p.status.phase === 'Running' && !p.metadata.deletionTimestamp)
  const seen = new Map()
  const wrong = []
  for (const p of pods) {
    for (const c of [...(p.spec.initContainers || []), ...p.spec.containers]) {
      if (!c.image.startsWith(`${IMG_NS}/`)) continue
      seen.set(c.image, (seen.get(c.image) || 0) + 1)
      if (!c.image.endsWith(`:${version}`)) wrong.push(`${p.metadata.name}/${c.name} runs ${c.image}`)
    }
  }
  for (const [image, n] of seen) console.log(`  ${image}  ${n} container(s)`)
  if (!seen.size) die('no running pod runs an image this repository builds')
  if (wrong.length) die(`running pods are not on the checkout's images:\n  ${wrong.join('\n  ')}`)
}

/** Each StatefulSet's uid and claim-template labels, and each claim's uid: what an upgrade must carry. */
function statefulState () {
  const get = kind => JSON.parse(capture('kubectl', ['-n', NS, 'get', kind, '-o', 'json']).out).items
  const sorted = labels => JSON.stringify(Object.fromEntries(Object.entries(labels || {}).sort()))
  return {
    sets: new Map(get('statefulset').map(s => [s.metadata.name, {
      uid: s.metadata.uid,
      claimLabels: (s.spec.volumeClaimTemplates || []).map(t => sorted(t.metadata.labels)).join(';'),
    }])),
    claims: new Map(get('pvc').map(c => [c.metadata.name, c.metadata.uid])),
  }
}

/**
 * The claim-templates pre-upgrade hook's Job, and its log with it, is deleted when it succeeds, so
 * the log is read while it runs, by a process of its own: helm runs synchronously meanwhile.
 */
function followHookLog () {
  const file = path.join(WORK, 'claim-templates-hook.log')
  const script = `
    const { spawnSync } = require('node:child_process')
    const [ns, out] = process.argv.slice(1)
    const deadline = Date.now() + 20 * 60_000
    while (Date.now() < deadline) {
      const pod = spawnSync('kubectl', ['-n', ns, 'get', 'pods', '-l', 'app.kubernetes.io/component=claim-templates',
        '-o', 'jsonpath={.items[0].metadata.name}'], { encoding: 'utf8' }).stdout.trim()
      if (pod) {
        const r = spawnSync('kubectl', ['-n', ns, 'logs', '-f', pod], { encoding: 'utf8' })
        if (r.status === 0 && r.stdout) { require('node:fs').writeFileSync(out, r.stdout); process.exit(0) }
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
    }`
  const child = spawn(process.execPath, ['-e', script, NS, file], { stdio: 'ignore', windowsHide: true })
  children.add(child)
  return {
    read: async () => {
      for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(250)
      child.kill()
      children.delete(child)
      return existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
    },
  }
}

/**
 * Across the upgrade: every claim kept its uid, so no data volume was replaced. A StatefulSet whose
 * claim-template labels changed was created again (a new uid) and owns its running pods; one whose
 * labels did not is the same object.
 */
function assertStatefulSetsCarried (before, hookLog) {
  console.log(hookLog ? hookLog.split('\n').map(l => `  hook: ${l}`).join('\n') : '  hook: no log captured')
  const after = statefulState()
  const pods = JSON.parse(capture('kubectl', ['-n', NS, 'get', 'pods', '-o', 'json']).out).items
  for (const [name, was] of before.sets) {
    const now = after.sets.get(name)
    if (!now) die(`statefulset/${name} is gone after the upgrade`)
    const relabelled = now.claimLabels !== was.claimLabels
    if (relabelled && now.uid === was.uid) die(`statefulset/${name}'s claim templates changed in place, which Kubernetes refuses`)
    if (!relabelled && now.uid !== was.uid) die(`statefulset/${name} was created again although its claim templates did not change`)
    if (relabelled) {
      const owned = pods.filter(p => (p.metadata.ownerReferences || []).some(o => o.kind === 'StatefulSet' && o.name === name))
      if (!owned.length || owned.some(p => !p.metadata.ownerReferences.some(o => o.uid === now.uid))) {
        die(`statefulset/${name} was created again but does not own its pods`)
      }
      console.log(`  statefulset/${name}: created again with stable claim-template labels; owns ${owned.map(p => p.metadata.name).join(', ')}`)
    } else {
      console.log(`  statefulset/${name}: the same object; its claim templates did not change`)
    }
  }
  for (const [name, uid] of before.claims) {
    if (after.claims.get(name) !== uid) die(`persistentvolumeclaim/${name} was replaced: its data did not survive the upgrade`)
  }
  console.log(`  all ${before.claims.size} volume claims kept their uid`)
}

/**
 * The default-deny is enforced, not only rendered. Two probes on the database's own image ask
 * pg_isready about supabase-db:5432 for up to 30s (the policy controller takes a few seconds to admit
 * a new pod): one labelled as db-init, which an edge admits, must be answered; one with no edge must
 * not be. The pair separates a policy refusal from a database that is not listening.
 */
async function probeDatabase (pod, labels, image) {
  const script = 'r=2; for i in 1 2 3 4 5 6 7 8 9 10; do pg_isready -h supabase-db -p 5432 -t 5; r=$?; ' +
    '[ $r -eq 0 ] && break; sleep 3; done; echo "pg_isready exit $r"'
  must('kubectl', ['-n', NS, 'run', pod, '--restart=Never', `--image=${image}`,
    ...(labels ? [`--labels=${labels}`] : []), '--command', '--', 'sh', '-c', script], `the probe pod ${pod} could not be created`)
  let phase = ''
  for (let i = 0; i < 90 && !['Succeeded', 'Failed'].includes(phase); i++) {
    await sleep(2000)
    phase = capture('kubectl', ['-n', NS, 'get', 'pod', pod, '-o', 'jsonpath={.status.phase}']).out
  }
  const out = capture('kubectl', ['-n', NS, 'logs', pod]).out
  run('kubectl', ['-n', NS, 'delete', 'pod', pod, '--wait=false'], { stdio: 'ignore' })
  return /pg_isready exit (\d+)/.exec(out)?.[1] ?? `no result (phase ${phase}): ${out}`
}

async function assertPolicyEnforced () {
  const values = JSON.parse(capture('helm', ['get', 'values', RELEASE, '-n', NS, '-a', '-o', 'json']).out)
  const image = `${values.supabaseDb.image.repository}:${values.supabaseDb.image.tag}`
  const admitted = await probeDatabase('rehearsal-probe-admitted',
    `app.kubernetes.io/name=aber,app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=db-init`, image)
  if (admitted !== '0') die(`a pod labelled as db-init could not reach supabase-db:5432 (pg_isready exit ${admitted})`)
  const denied = await probeDatabase('rehearsal-probe-denied', '', image)
  if (denied !== '2') die(`a pod no rule admits reached supabase-db:5432 (pg_isready exit ${denied}); the default-deny is not enforced`)
  console.log('  supabase-db:5432 answered a pod labelled as db-init and not a pod no rule admits: default-deny is enforced')
}

/**
 * The historian's extension is the version its image ships, the one timescaledb/Dockerfile is built
 * FROM. On an upgrade that moves TimescaleDB, a maintenance hook that ran against the old pod
 * leaves it at the old version under the new binaries.
 */
function assertExtensionCurrent () {
  const dockerfile = readFileSync(path.join(REPO, 'timescaledb', 'Dockerfile'), 'utf8')
  const shipped = /^FROM\s+timescale\/timescaledb:(\d+(?:\.\d+)*)-pg\d+\s*$/m.exec(dockerfile)?.[1]
  if (!shipped) die('timescaledb/Dockerfile names no timescale/timescaledb:<version>-pg<n> base')
  const r = capture('kubectl', ['-n', NS, 'exec', 'statefulset/timescaledb', '-c', 'timescaledb', '--',
    'psql', '-U', 'postgres', '-d', 'postgres', '-tAc',
    "SELECT default_version || ' ' || coalesce(installed_version, 'none') FROM pg_available_extensions WHERE name = 'timescaledb'"])
  if (!r.ok || !r.out) die(`could not read the historian's TimescaleDB versions: ${r.err || 'no row'}`)
  const [offered, installed] = r.out.split(' ')
  if (offered !== shipped) die(`the historian offers TimescaleDB ${offered}, and timescaledb/Dockerfile is built FROM ${shipped}: it is not on the checkout's image`)
  if (installed !== offered) {
    die(`the historian's extension is at ${installed} under TimescaleDB ${offered}'s binaries: the maintenance hook did not update it on the new image`)
  }
  console.log(`  timescaledb ${installed} installed, the version the historian's image ships (timescaledb/Dockerfile: ${shipped})`)
}

/** The upgrade's own db-init: the candidate image, completed. Its pod replayed every migration. */
function assertUpgradeMigrated (version) {
  const r = capture('kubectl', ['-n', NS, 'get', 'job', `${RELEASE}-db-init`, '-o', 'json'])
  if (!r.ok) die(`job/${RELEASE}-db-init is gone: ${r.err}`)
  const job = JSON.parse(r.out)
  const image = job.spec.template.spec.containers[0].image
  if (!image.endsWith(`:${version}`)) die(`job/${RELEASE}-db-init ran ${image}, not the upgrade's db-init`)
  if (!(job.status.succeeded >= 1)) die(`job/${RELEASE}-db-init did not complete: ${JSON.stringify(job.status)}`)
  console.log(`  job/${RELEASE}-db-init completed on ${image}; its last lines:`)
  run('kubectl', ['-n', NS, 'logs', `job/${RELEASE}-db-init`, '--tail', '8'])
}

// ---------------------------------------------------------------------------------------------
// Sign-in, through Traefik
// ---------------------------------------------------------------------------------------------
// A second attempt only when the port was taken (forwardOnFreePort): a Service with no ready pod
// fails on the first.
async function forwardTraefik () {
  const forward = await forwardOnFreePort(port => {
    const child = spawnPortForward('kube-system', 'svc/traefik', `${port}:443`)
    children.add(child)
    child.on('close', () => children.delete(child))
    return child
  })
  if (!forward.ok) die(`the port-forward to Traefik did not open: ${forward.reason}`)
  return { port: forward.port, close: () => forward.child.kill() }
}

function request ({ port, ca, method = 'GET', urlPath, headers = {}, body }) {
  return new Promise(resolve => {
    const req = https.request({
      host: '127.0.0.1', port, servername: API_HOST, ca, method, path: urlPath, timeout: 20_000,
      agent: false, headers: { Host: API_HOST, ...headers },
    }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', d => { data += d })
      res.on('end', () => resolve({ status: res.statusCode, body: data }))
    })
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', error => resolve({ status: 0, body: error.message }))
    if (body) req.write(body)
    req.end()
  })
}

/** The certificate Traefik serves for api.<domain>, issued from the internal CA, verified against it. */
async function reachApi (port, apikey) {
  const deadline = Date.now() + 300_000
  let last = ''
  while (Date.now() < deadline) {
    const ca = capture('kubectl', ['-n', NS, 'get', 'secret', 'aber-tls', '-o', 'jsonpath={.data.ca\\.crt}']).out
    if (ca) {
      const tls = { port, ca: Buffer.from(ca, 'base64') }
      const r = await request({ ...tls, urlPath: '/auth/v1/health', headers: { apikey } })
      if (r.status === 200) return tls
      last = `${r.status} ${r.body}`.slice(0, 200)
    } else {
      last = 'the aber-tls Secret holds no ca.crt yet'
    }
    await sleep(5000)
  }
  die(`https://${API_HOST}/auth/v1/health never answered 200 through Traefik with a certificate from the internal CA: ${last}`)
}

function signIn (tls, apikey, { email, password }) {
  return request({
    ...tls, method: 'POST', urlPath: '/auth/v1/token?grant_type=password',
    headers: { apikey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
}

/** GoTrue answers a wrong password or an unknown address with 400 invalid_credentials. */
async function checkSignIn () {
  const site = siteCredentials()
  const forward = await forwardTraefik()
  const tls = await reachApi(forward.port, site.apikey)
  const admin = await signIn(tls, site.apikey, site)
  const token = admin.status === 200 && /"access_token"\s*:\s*"[^"]+"/.test(admin.body)
  if (!token) die(`${site.email} could not sign in with the password from the values file: ${admin.status} ${admin.body.slice(0, 300)}`)
  console.log(`  ${site.email} signed in through Traefik (https://${API_HOST}, a certificate from the internal CA)`)
  const demo = await signIn(tls, site.apikey, DEMO)
  if (demo.status !== 400 || demo.body.includes('access_token')) {
    die(`${DEMO.email} with the demo password was not refused: ${demo.status} ${demo.body.slice(0, 300)}`)
  }
  console.log(`  ${DEMO.email} with the demo password is refused: ${demo.status} ${demo.body.slice(0, 120)}`)
  forward.close()
}

/**
 * The API takes the session's ES256 token, and `hs256` decides whether it takes the same claims
 * signed HS256 with jwtSecret: true on a release before 1.8.0, false after. null only reports it.
 */
async function checkSigning (hs256) {
  const site = siteCredentials()
  const secrets = readSecrets(readFileSync(VALUES, 'utf8'))
  const forward = await forwardTraefik()
  const tls = await reachApi(forward.port, site.apikey)
  const admin = await signIn(tls, site.apikey, site)
  if (admin.status !== 200) die(`${site.email} could not sign in: ${admin.status} ${admin.body.slice(0, 300)}`)
  const session = JSON.parse(admin.body).access_token
  const read = token => request({
    ...tls, urlPath: '/rest/v1/areas?select=id&limit=1', headers: { apikey: site.apikey, Authorization: `Bearer ${token}` },
  })
  const es = await read(session)
  if (es.status !== 200) die(`the API refused the session's own ${algorithmOf(session)} token: ${es.status} ${es.body.slice(0, 200)}`)
  const forged = signJwt(decodeJwt(session), { secret: secrets.jwtSecret }).token
  const hs = await read(forged)
  forward.close()
  console.log(`  the session's ${algorithmOf(session)} token: ${es.status}; the same claims signed HS256 with jwtSecret: ${hs.status}`)
  if (hs256 === true && hs.status !== 200) die(`the release before the upgrade refused an HS256 token (${hs.status}): it is not the HS256 site this rehearses`)
  if (hs256 === false && hs.status !== 401) die(`the API answered ${hs.status} to a token signed with jwtSecret, not 401: ${hs.body.slice(0, 200)}`)
}

// ---------------------------------------------------------------------------------------------
// CESMII's i3X conformance suite, the way a site's clients reach i3X
// ---------------------------------------------------------------------------------------------
/**
 * The suite from --i3x-suite against https://i3x.<domain>/v1 through Traefik, trusting only the
 * internal CA. The domain resolves nowhere, so resolve-hosts.cjs points the name at the forward.
 * The verdict rule is CI's end-to-end run's, and CORE-05 (served over HTTPS) must pass here.
 */
async function checkI3xConformance () {
  const site = siteCredentials()
  const forward = await forwardTraefik()
  const tls = await reachApi(forward.port, site.apikey)
  const admin = await signIn(tls, site.apikey, site)
  const token = admin.status === 200 ? JSON.parse(admin.body).access_token : null
  if (!token) die(`${site.email} could not sign in for the i3X suite: ${admin.status} ${admin.body.slice(0, 300)}`)
  const caFile = path.join(WORK, 'internal-ca.crt')
  writeFileSync(caFile, tls.ca)
  const endpoint = `https://${I3X_HOST}:${forward.port}/v1`
  const r = capture('node', ['--require', path.join(REPO, 'scripts', 'lib', 'resolve-hosts.cjs'),
    path.join(I3X_SUITE, 'bin', 'i3x-test.js'), 'run', endpoint, '--token', token], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: caFile, ABER_RESOLVE: `${I3X_HOST}=127.0.0.1`, NO_COLOR: '1' },
  })
  forward.close()
  // eslint-disable-next-line no-control-regex
  const out = `${r.out}\n${r.err}`.replace(/\x1b\[[0-9;]*m/g, '')
  console.log(out.split('\n').map(line => `    ${line}`).join('\n'))
  const verdict = /Result: (Full 1\.0 Compliance|1\.0 Compatible)/.exec(out)
  if (!verdict) die(`the i3X suite at ${endpoint} did not reach a passing verdict`)
  if (!/✓\s+\[\s*\d+\/\d+\]\s+CORE-05\b/.test(out)) {
    die('the i3X suite did not pass CORE-05 (served over HTTPS) through Traefik with the internal CA')
  }
  console.log(`  i3X through Traefik over HTTPS: ${verdict[1]}, CORE-05 passed`)
}

// ---------------------------------------------------------------------------------------------
// The two rehearsals
// ---------------------------------------------------------------------------------------------
async function rehearse () {
  const candidate = candidateVersion()
  const from = mode === 'upgrade' ? previousRelease() : null
  const hardened = !from || compareReleases(from.version, POLICY_EDGES_SINCE) >= 0
  let before = null
  let hookLog = ''
  // An HS256 site exists only before the release that ended HS256.
  const hs256Site = Boolean(from) && FROM_SIGNING === 'hs256' && compareReleases(from.version, ES256_ONLY_SINCE) < 0
  console.log(from
    ? `Upgrade rehearsal: ${from.tag}, as published${hs256Site ? ' and signing HS256' : ''}, to the checkout as ${candidate}`
    : `Install rehearsal: the checkout as ${candidate}, as a new site`)
  if (!hardened) console.log(`  NetworkPolicies off: ${from.tag} predates ${POLICY_EDGES_SINCE}, the first release with the edges its hooks need`)
  if (from && FROM_SIGNING === 'hs256' && !hs256Site) console.log(`  --from-signing=hs256: ${from.tag} signs ES256 alone, so the site starts as its setup.mjs wrote it`)

  await phase(`values from ${from ? `${from.tag}'s` : "the checkout's"} setup.mjs`, () => {
    writeValues(from?.tag)
    if (hs256Site) makeHs256Site()
  })
  const nodeAddress = await phase(`cluster ${CLUSTER}`, async () => {
    const address = createCluster()
    await ensureTraefikConfig()
    await ensureCertManager()
    return address
  })
  writeSiteValues(nodeAddress, hardened)
  const chart = packageChart(candidate)
  const names = imagesToBuild(chart, candidate, from ? completedCopy() : VALUES)
  await phase(`build the checkout's images as ${candidate}`, () => buildImages(candidate, names))
  await phase('import them into the node', () => {
    importImages(candidate, names, CLUSTER)
    dropHostCopies(names, candidate)
  })

  if (from) {
    await phase(`helm install ${from.tag}, the published chart`, () =>
      helm('install', CHART_REF, ['--version', from.version, '--create-namespace']))
    await phase(`${from.tag} rolls out and passes helm test`, () => { rollOut(); helmTest() })
    await phase(`the first administrator signs in to ${from.tag}`, checkSignIn)
    await phase(`${from.tag} takes the session's token${hs256Site ? ', and one signed HS256' : ''}`, () => checkSigning(hs256Site ? true : null))
    await phase('the checkout\'s setup.mjs completes the values, as the installer and the upgrade guide do', completeValues)
    before = statefulState()
    const hook = followHookLog()
    await phase(`helm upgrade to ${candidate}, with the completed values`, () => helm('upgrade', chart))
    hookLog = await hook.read()
    await phase('the upgrade\'s db-init replayed the migration chain', () => assertUpgradeMigrated(candidate))
  } else {
    await phase(`helm install ${candidate}`, () => helm('install', chart, ['--create-namespace']))
  }
  await phase('every workload rolls out', rollOut)
  await phase("the historian's TimescaleDB extension is the version its image ships", assertExtensionCurrent)
  if (hardened) await phase('the NetworkPolicy layer is enforced', assertPolicyEnforced)
  if (before) await phase('the StatefulSets and their claims came through the upgrade', () => assertStatefulSetsCarried(before, hookLog))
  await phase('helm test', helmTest)
  await phase('every running pod is on the checkout\'s images', () => assertRunningImages(candidate))
  await phase('the first administrator signs in; the demo account is refused', checkSignIn)
  await phase('the API takes an ES256 token and refuses one signed HS256 with jwtSecret', () => checkSigning(false))
  if (I3X_SUITE) await phase("CESMII's i3X suite through Traefik over HTTPS", checkI3xConformance)
  passed = true
}

function summary () {
  const total = timings.reduce((t, [, ms]) => t + ms, 0)
  console.log('')
  for (const [title, ms] of timings) console.log(`  ${minutes(ms).padStart(7)}  ${title}`)
  console.log(`  ${minutes(total).padStart(7)}  in all`)
}

// A failure leaves the cluster for whoever reads it next (CI's diagnostics step, or a person).
process.on('exit', code => {
  for (const child of children) child.kill()
  removeWorktree()
  summary()
  if (passed && code === 0) {
    if (argv.includes('--keep')) {
      console.log(`\nPASSED. The cluster is kept: KUBECONFIG=${KUBECONFIG}; k3d cluster delete ${CLUSTER} when done.`)
    } else {
      run('k3d', ['cluster', 'delete', CLUSTER], { stdio: 'ignore' })
      rmSync(WORK, { recursive: true, force: true })
      console.log(`\nPASSED. Cluster ${CLUSTER} deleted.`)
    }
    return
  }
  if (process.env.KUBECONFIG === KUBECONFIG) {
    run('kubectl', ['-n', NS, 'get', 'pods', '-o', 'wide'])
    printRestartedContainers(NS)
    console.error(`\nThe cluster is left as it failed: KUBECONFIG=${KUBECONFIG}; the values are in ${WORK}.` +
      `\nDelete it with: k3d cluster delete ${CLUSTER}`)
  } else {
    rmSync(WORK, { recursive: true, force: true })
  }
})

preflight(['git', 'docker', 'k3d', 'kubectl', 'helm'])
await rehearse()
process.exit(0)
