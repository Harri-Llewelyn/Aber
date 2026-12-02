// =================================================================================================
// scripts/dev-cluster.mjs: how a port-forward that does not open says why, what each image's
// build is given, and the annotation that rolls a rebuilt historian during the upgrade
//
// forwardReady() against stand-ins for kubectl (node children that write what kubectl writes),
// forwardOnFreePort()'s second attempt, taken only when the port was taken, and the database relay
// taking it too. The forwards themselves need a cluster: `npm run dev:test` and the rehearsals run
// them. The builds need docker; the order they run in is scripts/lib/build-queue.test.mjs's.
// =================================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DESCRIBE_ARGS, HISTORIAN_IMAGE_ANNOTATION, IMAGES, IMG_NS, dockerBuildArgs, forwardOnFreePort, forwardReady,
  freePort, historianImageSet, openRelay,
} from './dev-cluster.mjs';

/** A node child standing in for kubectl, running `code`, with both outputs piped as the forwards pipe them. */
function standIn(code) {
  return spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}
const READY = "process.stdout.write('Forwarding from 127.0.0.1:1 -> 443\\n'); setInterval(() => {}, 1000)";
const SILENT = 'setInterval(() => {}, 1000)';
const exitsWith = (status, lines) => `process.stderr.write(${JSON.stringify(lines.join('\n'))} + '\\n'); process.exit(${status})`;

test('a forward that opens resolves ok', async () => {
  const child = standIn(READY);
  try {
    assert.deepEqual(await forwardReady(child, 5000), { ok: true });
  } finally {
    child.kill();
  }
});

test('kubectl exiting is named with its code and the last lines of its stderr', async () => {
  const lines = ['line 1', 'line 2', 'line 3', 'E1024 lost connection to pod',
    'error: unable to forward port because pod is not running. Current status=Pending', 'line 6', 'line 7'];
  const ready = await forwardReady(standIn(exitsWith(3, lines)), 5000);
  assert.equal(ready.ok, false);
  assert.match(ready.reason, /^kubectl exited with code 3\. Its stderr ended:\n/);
  for (const line of lines.slice(-5)) assert.ok(ready.reason.includes(`    ${line}`), `missing "${line}"`);
  assert.ok(!ready.reason.includes('line 2'), 'only the last lines are quoted');
  assert.equal(ready.portTaken, false);
});

test('kubectl exiting silently says its stderr was empty', async () => {
  const ready = await forwardReady(standIn('process.exit(1)'), 5000);
  assert.equal(ready.reason, "kubectl exited with code 1; kubectl's stderr was empty");
});

test('no "Forwarding from" in time is named with the wait, and an empty stderr says so', async () => {
  const child = standIn(SILENT);
  try {
    const ready = await forwardReady(child, 300);
    assert.equal(ready.ok, false);
    assert.equal(ready.reason, `no "Forwarding from" after 0.3 s; kubectl's stderr was empty`);
  } finally {
    child.kill();
  }
});

test('no "Forwarding from" in time quotes whatever stderr had arrived', async () => {
  const child = standIn("process.stderr.write('W1024 the API server is slow to answer\\n'); setInterval(() => {}, 1000)");
  try {
    const ready = await forwardReady(child, 1500);
    assert.equal(ready.reason, 'no "Forwarding from" after 1.5 s. kubectl\'s stderr so far:\n    W1024 the API server is slow to answer');
  } finally {
    child.kill();
  }
});

// What kubectl prints when it cannot bind the local port, on Linux and on Windows.
const TAKEN_LINUX = ['Unable to listen on port 41234: Listeners failed to create with the following errors: [unable to create listener: Error listen tcp4 127.0.0.1:41234: bind: address already in use]',
  'error: unable to listen on any of the requested ports: [{41234 443}]'];
const TAKEN_WINDOWS = ['unable to create listener: Error listen tcp4 127.0.0.1:41234: bind: Only one usage of each socket address (protocol/network address/port) is normally permitted.',
  'error: unable to listen on any of the requested ports: [{41234 443}]'];

test('a port another socket holds is told apart from every other failure', async () => {
  for (const lines of [TAKEN_LINUX, TAKEN_WINDOWS]) {
    const ready = await forwardReady(standIn(exitsWith(1, lines)), 5000);
    assert.equal(ready.portTaken, true, lines[0]);
  }
});

test('a taken port is tried once more, on another port from freePort()', async () => {
  const ports = [];
  const children = [];
  const forward = await forwardOnFreePort((port) => {
    ports.push(port);
    const child = standIn(ports.length === 1 ? exitsWith(1, TAKEN_LINUX) : READY);
    children.push(child);
    return child;
  }, 5000);
  try {
    assert.equal(forward.ok, true);
    assert.equal(ports.length, 2);
    assert.equal(forward.port, ports[1]);
    assert.equal(forward.child, children[1]);
  } finally {
    children.forEach((child) => child.kill());
  }
});

test('a port taken twice fails with the second reason, after two attempts only', async () => {
  let calls = 0;
  const forward = await forwardOnFreePort(() => { calls++; return standIn(exitsWith(1, TAKEN_LINUX)); }, 5000);
  assert.equal(calls, 2);
  assert.equal(forward.ok, false);
  assert.match(forward.reason, /^kubectl exited with code 1\. Its stderr ended:\n.*address already in use/s);
});

test('a Service with no ready pod, or a forward that never opens, fails on the first attempt', async () => {
  let calls = 0;
  const gone = await forwardOnFreePort(() => {
    calls++;
    return standIn(exitsWith(1, ['error: unable to forward port because pod is not running. Current status=Pending']));
  }, 5000);
  assert.equal(calls, 1);
  assert.match(gone.reason, /pod is not running/);

  const children = [];
  const silent = await forwardOnFreePort(() => { const child = standIn(SILENT); children.push(child); return child; }, 300);
  children.forEach((child) => child.kill());
  assert.equal(children.length, 1);
  assert.match(silent.reason, /^no "Forwarding from" after 0\.3 s/);
});

/** A stand-in for kubectl that listens on `port` and writes the port to each connection. */
const listensOn = (port) => `require('node:net').createServer((s) => s.write('${port}\\n'))`
  + `.listen(${port}, '127.0.0.1', () => process.stdout.write('Forwarding from 127.0.0.1:${port} -> 5432\\n'))`;

/** Connects through the relay on `local`; resolves with the port the stand-in behind it wrote. */
function reach(local) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: local });
    socket.setEncoding('utf8');
    socket.once('data', (line) => resolve({ port: Number(line.trim()), socket }));
    socket.once('error', reject);
  });
}

test('a relay whose first port is taken opens that forward on a second one', async () => {
  const ports = [];
  const children = [];
  const opened = [];
  let fourth;
  const fourthStarted = new Promise((resolve) => { fourth = resolve; });
  const local = await freePort();
  const relay = await openRelay({ local, service: 'db', remote: 5432, what: 'a stand-in database' }, (port) => {
    ports.push(port);
    const child = standIn(ports.length === 1 ? exitsWith(1, TAKEN_LINUX) : listensOn(port));
    children.push(child);
    opened.push(new Promise((resolve) => child.stdout.once('data', resolve)));
    if (ports.length === 4) fourth();
    return child;
  });
  const sockets = [];
  let timer;
  try {
    // The relay keeps three forwards warm: the first one's second attempt comes before any
    // connection asks for a forward. Bounded, so a relay that never retries fails here and cleans up.
    const gaveUp = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`the relay started ${ports.length} forward(s) and never a second attempt`)), 20_000);
    });
    await Promise.race([fourthStarted.then(() => Promise.all(opened.slice(1, 4))), gaveUp]);
    // Three connections take the three warm forwards: the second attempt's among them.
    const reached = await Promise.all([1, 2, 3].map(() => reach(local)));
    sockets.push(...reached.map((r) => r.socket));
    const byNumber = (a, b) => a - b;
    assert.deepEqual(reached.map((r) => r.port).sort(byNumber), ports.slice(1, 4).sort(byNumber));
    assert.ok(!reached.some((r) => r.port === ports[0]), 'a connection reached the taken port');
  } finally {
    clearTimeout(timer);
    sockets.forEach((socket) => socket.destroy());
    relay.close();
    children.forEach((child) => child.kill());
  }
});

test('every image that waits for another names one the list builds', () => {
  const names = new Set(IMAGES.map((img) => img.name));
  const waiting = IMAGES.filter((img) => img.after);
  assert.deepEqual(waiting.map((img) => [img.name, img.after]), [['test-runner', 'ingestion']]);
  for (const img of waiting) assert.ok(names.has(img.after), `${img.name} waits for ${img.after}, which IMAGES does not build`);
});

test('a build names itself after the release tag, not a later GPL source-mirror tag', () => {
  const repo = mkdtempSync(join(tmpdir(), 'aber-describe-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q');
    const commit = (message) => git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--allow-empty', '-m', message);
    commit('release');
    git('tag', 'v1.7.0');
    commit('mirror');
    git('tag', 'gpl-sources-supabase-postgres-17.6.1.175-postgis');
    commit('after');
    assert.match(git(...DESCRIBE_ARGS), /^v1\.7\.0-2-g[0-9a-f]+$/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the frontend build describes itself with the same arguments', () => {
  const vite = readFileSync(new URL('../frontend/vite.config.js', import.meta.url), 'utf8');
  const call = vite.match(/execFileSync\('git', (\[.*?\]), \{/);
  assert.ok(call, 'frontend/vite.config.js no longer calls git describe through execFileSync');
  assert.deepEqual(JSON.parse(call[1].replace(/'/g, '"')), DESCRIBE_ARGS);
});

test('the build is given the version in a value and never in a name, and the named contexts before the context', () => {
  const byName = Object.fromEntries(IMAGES.map((img) => [img.name, img]));
  assert.deepEqual(dockerBuildArgs(byName['test-runner'], '1.7.0', 'v1.6.0-3-gabc'), [
    'build', '-f', 'test-harness/Dockerfile', '-t', `${IMG_NS}/test-runner:1.7.0`,
    '--build-arg', `INGESTION_IMAGE=${IMG_NS}/ingestion:1.7.0`, '.',
  ]);
  assert.deepEqual(dockerBuildArgs(byName.frontend, '1.7.0', 'v1.6.0-3-gabc'), [
    'build', '-f', 'frontend/Dockerfile', '-t', `${IMG_NS}/frontend:1.7.0`,
    '--build-arg', 'VITE_RUNTIME_CONFIG=true', '--build-arg', 'VITE_APP_VERSION=v1.6.0-3-gabc',
    '--build-context', 'help=./help', '--build-context', 'licenses=./licenses', 'frontend',
  ]);
  assert.deepEqual(dockerBuildArgs(byName.timescaledb, '1.7.0', ''), [
    'build', '-f', 'timescaledb/Dockerfile', '-t', `${IMG_NS}/timescaledb:1.7.0`,
    '--build-context', 'licenses=./licenses', 'timescaledb',
  ]);
});

test('a rebuilt historian rolls on its image id, a missing copy keeps the release\'s, and a first install may carry none', () => {
  const set = (id) => ['--set-string', `timescaledb.podAnnotations.${HISTORIAN_IMAGE_ANNOTATION}=${id}`];
  assert.deepEqual(historianImageSet('sha256:new', 'sha256:old'), set('sha256:new'));
  assert.deepEqual(historianImageSet('', 'sha256:old'), set('sha256:old'));
  assert.deepEqual(historianImageSet('', undefined), []);
  const statefulSet = readFileSync(new URL('../deploy/helm/aber/templates/data/timescaledb-statefulset.yaml', import.meta.url), 'utf8');
  assert.match(statefulSet, /\{\{- with \.Values\.timescaledb\.podAnnotations \}\}\n\s+\{\{- toYaml \. \| nindent 8 \}\}/,
    "the historian's pod template no longer merges timescaledb.podAnnotations, so the annotation rolls nothing");
});
