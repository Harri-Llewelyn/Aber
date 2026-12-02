/**
 * How the server installer and the dev loop download cert-manager's manifest: a failed download is
 * tried again after a growing wait, each failure says what GitHub answered, and nothing is applied
 * until the file's SHA-256 is the pinned one.
 *
 *     node --test scripts/cert-manager-download.test.mjs
 *
 * The installer's half runs deploy/install.sh's prepare_cluster in `sh`, with k3s, curl and sleep
 * replaced by stand-ins on PATH; skipped where there is no POSIX sh that runs on this host's own
 * files. The dev loop's half gives fetchCertManager() a stand-in fetch. The pins agreeing with each
 * other and with the help is drift check 39's.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CERT_MANAGER_SHA256, CERT_MANAGER_WAITS, fetchCertManager } from './dev-cluster.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = readFileSync(join(REPO, 'deploy', 'install.sh'), 'utf8');
const VERSION = SOURCE.match(/^CERT_MANAGER_VERSION=(\S+)$/m)[1];
const PIN = SOURCE.match(/^CERT_MANAGER_SHA256=(\S+)$/m)[1];
const MANIFEST_URL = `https://github.com/cert-manager/cert-manager/releases/download/${VERSION}/cert-manager.yaml`;
const BY_HAND = [`curl -fsSLo cert-manager.yaml ${MANIFEST_URL}`,
  `echo "${PIN}  cert-manager.yaml" | sha256sum -c - && kubectl apply -f cert-manager.yaml`];

/** A stand-in manifest, and its SHA-256 for a pin that matches it. */
const MANIFEST = 'apiVersion: v1\nkind: Namespace\nmetadata:\n  name: cert-manager\n';
const MANIFEST_SUM = createHash('sha256').update(MANIFEST).digest('hex');

// --- The server installer -----------------------------------------------------------------------

/** On Windows the first `sh` may be another system's, whose paths are not these. */
const uname = spawnSync('sh', ['-c', 'uname -s'], { encoding: 'utf8' });
const SKIP = uname.status !== 0 || (process.platform === 'win32' && !/^(MINGW|MSYS|CYGWIN)/.test(uname.stdout))
  ? 'needs a POSIX sh on PATH'
  : false;

/** Forward slashes: these go into a shell script and its environment. */
const posix = (p) => p.replace(/\\/g, '/');

/** Each stand-in, by the command it replaces. STUB_DIR is where they read and leave what the test asks about. */
const STUBS = {
  // `k3s kubectl ...`: Traefik already keeps client addresses, and neither cert-manager nor the CA exists.
  k3s: `
    shift
    echo "$*" >> "$STUB_DIR/kubectl"
    case "$*" in
      *'get svc traefik'*) printf Local ;;
      'get namespace cert-manager') exit 1 ;;
    esac
    exit 0`,
  // One answer per try, from STUB_DIR/answers: a status, or "net" for a download that never reached GitHub.
  curl: `
    while [ $# -gt 0 ]; do
      case $1 in
        -o) out=$2; shift ;;
        --max-time) echo "$2" >> "$STUB_DIR/max-times"; shift ;;
        -w | --connect-timeout) shift ;;
        http*) url=$1 ;;
      esac
      shift
    done
    echo "$url" >> "$STUB_DIR/urls"
    answer=$(sed -n "$(wc -l < "$STUB_DIR/urls" | tr -d ' ')p" "$STUB_DIR/answers")
    case $answer in
      net) echo 'curl: (6) Could not resolve host: github.com' >&2; printf 000; exit 6 ;;
      200) cp "$STUB_DIR/manifest" "$out"; printf 200 ;;
      *) echo 'an error page' > "$out"; printf '%s' "$answer" ;;
    esac`,
  sleep: 'echo "$1" >> "$STUB_DIR/sleeps"',
};

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/**
 * The installer's prepare_cluster on a machine whose k3s is up, with `answers` for each download
 * try. `pin` replaces CERT_MANAGER_SHA256; a dry run starts with no cluster, as a fresh machine's.
 */
function prepareCluster({ answers, pin, dryRun = false }) {
  const dir = posix(mkdtempSync(join(tmpdir(), 'aber-cert-manager-')));
  made.push(dir);
  const [bin, work, src, stubs] = ['bin', 'work', 'src', 'stubs'].map((name) => `${dir}/${name}`);
  for (const folder of [bin, work, src, stubs]) mkdirSync(folder, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(`${bin}/${name}`, `#!/bin/sh\n${body}\n`);
    chmodSync(`${bin}/${name}`, 0o755);
  }
  writeFileSync(`${stubs}/answers`, `${answers.join('\n')}\n`);
  writeFileSync(`${stubs}/manifest`, MANIFEST);

  // The body is functions called on the last line; this calls one step instead, as aber_install would.
  const last = 'aber_install "$@" </dev/null';
  assert.ok(SOURCE.trimEnd().endsWith(last), `deploy/install.sh no longer ends with ${last}`);
  let script = SOURCE.trimEnd().slice(0, -last.length);
  if (pin) script = script.replace(/^CERT_MANAGER_SHA256=.*$/m, `CERT_MANAGER_SHA256=${pin}`);
  script += `set -eu\nWORK=${work} SRC=${src} DRY_RUN=${dryRun ? 1 : 0} CLUSTER_UP=${dryRun ? 0 : 1} STEP=0\nprepare_cluster\n`;
  writeFileSync(`${dir}/install.sh`, script);

  const done = spawnSync('sh', [`${dir}/install.sh`], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, STUB_DIR: stubs },
  });
  const left = (name) => (existsSync(`${stubs}/${name}`) ? readFileSync(`${stubs}/${name}`, 'utf8').split('\n').filter(Boolean) : []);
  return {
    code: done.status,
    said: `${done.stdout}${done.stderr}`,
    file: `${work}/cert-manager.yaml`,
    kubectl: left('kubectl'),
    urls: left('urls'),
    sleeps: left('sleeps').map(Number),
    maxTimes: left('max-times').map(Number),
  };
}

test('the installer tries a failed download again after a growing wait, and applies the file it checked', { skip: SKIP }, () => {
  const run = prepareCluster({ answers: ['618', 'net', '200'], pin: MANIFEST_SUM });
  assert.equal(run.code, 0, run.said);
  assert.deepEqual(run.urls, [MANIFEST_URL, MANIFEST_URL, MANIFEST_URL]);
  assert.deepEqual(run.sleeps, [5, 10]);
  assert.deepEqual(run.maxTimes, [60, 60, 60], 'each try is cut off after 60 s');
  for (const line of ['failed: GitHub answered with HTTP status 618', 'trying again in 5s (try 2 of 5)',
    'failed: curl: (6) Could not resolve host: github.com', 'trying again in 10s (try 3 of 5)', 'done']) {
    assert.ok(run.said.includes(line), `missing "${line}" in:\n${run.said}`);
  }
  assert.ok(run.kubectl.includes(`apply -f ${run.file}`), run.kubectl.join('\n'));
  assert.ok(!run.kubectl.some((call) => call.includes('https://')), 'kubectl applied a URL rather than the checked file');
});

test('the installer stops after five failed tries, with the steps by hand', { skip: SKIP }, () => {
  const run = prepareCluster({ answers: ['503', '503', '503', '503', '503'] });
  assert.notEqual(run.code, 0, run.said);
  assert.equal(run.urls.length, 5);
  assert.deepEqual(run.sleeps, [5, 10, 20, 40]);
  assert.ok(run.said.includes(`could not download cert-manager ${VERSION}'s manifest, after 5 tries`), run.said);
  for (const line of BY_HAND) assert.ok(run.said.includes(`  ${line}`), `missing "${line}" in:\n${run.said}`);
  assert.ok(!run.kubectl.some((call) => call.includes('cert-manager.yaml')), run.kubectl.join('\n'));
});

test('the installer applies no manifest whose SHA-256 is not the pinned one, and names both', { skip: SKIP }, () => {
  const run = prepareCluster({ answers: ['200'] });
  assert.notEqual(run.code, 0, run.said);
  assert.equal(run.urls.length, 1, 'a file that arrived is not downloaded again');
  assert.ok(run.said.includes(`Its SHA-256 is ${MANIFEST_SUM}, and this installer expects ${PIN}.`), run.said);
  assert.ok(!run.kubectl.some((call) => call.includes('cert-manager.yaml')), run.kubectl.join('\n'));
});

test('a dry run downloads and checks the manifest, and applies nothing', { skip: SKIP }, () => {
  const run = prepareCluster({ answers: ['200'], pin: MANIFEST_SUM, dryRun: true });
  assert.equal(run.code, 0, run.said);
  assert.deepEqual(run.urls, [MANIFEST_URL]);
  assert.ok(run.said.includes(`would run: kubectl apply -f ${run.file}`), run.said);
  assert.deepEqual(run.kubectl, []);
});

// --- The dev loop -------------------------------------------------------------------------------

/** A stand-in for fetch giving `answers` in turn: a response, or a function that throws as fetch does. */
function standInFetch(answers) {
  const urls = [];
  const get = async (url) => {
    urls.push(url);
    const answer = answers[urls.length - 1];
    return typeof answer === 'function' ? answer() : answer;
  };
  return { urls, get };
}
const body = (text) => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
const status = (code) => ({ ok: false, status: code });
const unreachable = () => { throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND github.com') }); };

/** fetchCertManager() with the stand-in, recording its waits and what it logs. */
function devLoop(answers, options = {}) {
  const fetched = standInFetch(answers);
  const waits = [];
  const logged = [];
  const call = fetchCertManager({ get: fetched.get, pause: async (ms) => { waits.push(ms); }, log: (line) => logged.push(line), ...options });
  return { call, urls: fetched.urls, waits, logged };
}

test('the dev loop waits the same: five tries, about two minutes in all', () => {
  assert.deepEqual(CERT_MANAGER_WAITS, [5, 10, 20, 40]);
  assert.equal(CERT_MANAGER_SHA256, PIN);
});

test('the dev loop tries a failed download again after a growing wait, and returns the file it checked', async () => {
  const run = devLoop([status(618), unreachable, body(MANIFEST)], { sha256: MANIFEST_SUM });
  assert.equal((await run.call).toString('utf8'), MANIFEST);
  assert.deepEqual(run.urls, [MANIFEST_URL, MANIFEST_URL, MANIFEST_URL]);
  assert.deepEqual(run.waits, [5000, 10000]);
  assert.equal(run.logged.length, 2);
  assert.match(run.logged[0], /\(try 1 of 5\): GitHub answered with HTTP status 618; trying again in 5 s$/);
  assert.match(run.logged[1], /\(try 2 of 5\): getaddrinfo ENOTFOUND github\.com; trying again in 10 s$/);
});

test('the dev loop stops after five failed tries, with the steps by hand', async () => {
  const run = devLoop([status(503), status(503), status(503), status(503), status(502)]);
  const error = await run.call.then(() => assert.fail('it resolved'), (e) => e);
  assert.equal(run.urls.length, 5);
  assert.deepEqual(run.waits, [5000, 10000, 20000, 40000]);
  assert.ok(error.message.startsWith(`could not download cert-manager ${VERSION}'s manifest, after 5 tries (the last: GitHub answered with HTTP status 502)`), error.message);
  for (const line of BY_HAND) assert.ok(error.message.includes(`    ${line}`), `missing "${line}" in:\n${error.message}`);
});

test('the dev loop refuses a manifest whose SHA-256 is not the pinned one, and names both', async () => {
  const run = devLoop([body(MANIFEST)]);
  const error = await run.call.then(() => assert.fail('it resolved'), (e) => e);
  assert.equal(run.urls.length, 1, 'a file that arrived is not downloaded again');
  assert.ok(error.message.includes(`Its SHA-256 is ${MANIFEST_SUM}, and CERT_MANAGER_SHA256 is ${PIN}.`), error.message);
});
