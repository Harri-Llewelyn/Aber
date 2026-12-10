/**
 * Store and forward's reconnect schedule, run against a clock and a random source the test sets.
 *
 *     node --test scripts/lib/store-and-forward-reconnect.test.mjs
 *
 * The appliance's `aber-sf` function connects again after a drop with full jitter: each wait is
 * drawn from 0 up to RECONNECT_BASE_MS doubled once for every attempt that has failed since the last
 * session, and never above RECONNECT_CAP_MS. An attempt with no session after CONNECT_TIMEOUT_MS has
 * failed. The load harness models a fleet's return on these values, so the first test pins them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE = join(REPO, 'forge', 'gateway-platform', 'appliance', 'flows.template.json');
const FUNC = JSON.parse(readFileSync(TEMPLATE, 'utf8')).find((n) => n.id === 'aber-sf').func;

const constant = (name) => Number((FUNC.match(new RegExp(`^const ${name} = (\\d+);$`, 'm')) || [])[1]);
const BASE = constant('RECONNECT_BASE_MS');
const CAP = constant('RECONNECT_CAP_MS');
const TIMEOUT = constant('CONNECT_TIMEOUT_MS');

const HOST = 'Test-Site';
const CONNECTED = { status: { text: 'node-red:common.status.connected' } };
const DISCONNECTED = { status: { text: 'node-red:common.status.disconnected' } };
const STATE = (online, ts) => ({ topic: `spBv1.0/STATE/${HOST}`, payload: JSON.stringify({ online, timestamp: ts }) });
const NBIRTH = { topic: 'spBv1.0/G/NBIRTH/N', payload: { metrics: [] } };
// Just under 1: Math.floor(limit * NEARLY_ONE) is limit - 1 for every limit up to the cap.
const NEARLY_ONE = 1 - 2 ** -20;

/** One appliance's store and forward, its clock at `t`, every Math.random() answered by `random`. */
function appliance({ random = () => 0, host = '' } = {}) {
  const clock = { t: Date.UTC(2026, 11, 10, 9) };
  class At extends Date {
    static now() { return clock.t; }
  }
  const draws = [];
  const rng = Object.assign(Object.create(Math), { random: () => { const r = random(); draws.push(r); return r; } });
  const store = () => { const m = new Map(); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };
  const flowCtx = store();
  const stub = { warn: () => {}, status: () => {}, log: () => {}, error: () => {} };
  const fn = new vm.Script(`(function (msg, node, context, flow, global, env, RED) {\n${FUNC}\n})`)
    .runInNewContext({ Date: At, Math: rng, Number, Object, JSON, String, Buffer });
  const env = { get: (k) => (k === 'GATEWAY_PRIMARY_HOST_ID' ? host : undefined) };
  // Arrays made inside the sandbox have its prototypes; these are copied out so they compare.
  const send = (msg) => Array.from(fn(msg, stub, store(), flowCtx, store(), env, {}),
    (p) => (p == null ? [] : Array.from(Array.isArray(p) ? p : [p])));
  const actions = (res) => res[0].filter((m) => m.action).map((m) => m.action);
  const tick = () => actions(send({ sf: 'tick' }));
  const sf = () => flowCtx.get('sf');
  /** The flow's start, its (absent) state files read, and the first CONNECT's tick. */
  const start = () => {
    send({ sf: 'start' });
    send({ sf: 'tick' });
    send({ sf: 'state', error: 'ENOENT' });
    send({ sf: 'state', error: 'ENOENT' });
    return tick();
  };
  /** The tick on which the node next connects, and how long after `from` that was. */
  const waitForConnect = () => {
    const from = clock.t;
    const at = sf().retryAt;
    clock.t = at - 1;
    assert.deepEqual(tick(), [], `no CONNECT a millisecond before the wait is over (${at - from} ms)`);
    clock.t = at;
    assert.deepEqual(tick(), ['connect'], 'the CONNECT once it is');
    return at - from;
  };
  /** An attempt that never gets a session: abandoned on the first tick past CONNECT_TIMEOUT_MS. */
  const timeOut = () => {
    clock.t += TIMEOUT;
    assert.deepEqual(tick(), [], 'the attempt is not abandoned at CONNECT_TIMEOUT_MS');
    clock.t += 1;
    assert.deepEqual(tick(), ['disconnect'], 'it is abandoned past it');
  };
  return { clock, draws, send, tick, sf, start, waitForConnect, timeOut };
}

test('the schedule is the one the load harness models', () => {
  assert.deepEqual([BASE, CAP, TIMEOUT], [5000, 60000, 15000]);
  assert.equal(constant('BIRTH_RETRY_MS'), 10000);
  assert.equal(constant('REPLAY_START_JITTER_S'), 30);
});

test('a flow start connects at once, drawing nothing', () => {
  const a = appliance({ random: () => NEARLY_ONE });
  assert.deepEqual(a.start(), ['connect']);
  assert.deepEqual(a.draws, []);
});

test('the first attempt after a drop waits up to RECONNECT_BASE_MS', () => {
  for (const [r, want] of [[0, 0], [0.5, BASE / 2], [NEARLY_ONE, BASE - 1]]) {
    const a = appliance({ random: () => r });
    a.start();
    a.send(CONNECTED);
    a.clock.t += 60000;
    a.send(DISCONNECTED);
    assert.equal(a.sf().failures, 0);
    if (want === 0) {
      assert.deepEqual(a.tick(), ['connect'], 'a draw of 0 connects on the next tick');
    } else {
      assert.equal(a.waitForConnect(), want, `a draw of ${r}`);
    }
  }
});

test('each failed attempt doubles the limit, up to RECONNECT_CAP_MS', () => {
  for (const [r, waits] of [
    [NEARLY_ONE, [BASE - 1, 2 * BASE - 1, 4 * BASE - 1, 8 * BASE - 1, CAP - 1, CAP - 1, CAP - 1]],
    [0.5, [BASE / 2, BASE, 2 * BASE, 4 * BASE, CAP / 2, CAP / 2, CAP / 2]],
  ]) {
    const a = appliance({ random: () => r });
    a.start();
    a.send(CONNECTED);
    a.send(DISCONNECTED);
    const got = [a.waitForConnect()];
    for (let n = 1; n < waits.length; n += 1) {
      a.timeOut();
      assert.equal(a.sf().failures, n);
      got.push(a.waitForConnect());
    }
    assert.deepEqual(got, waits, `a draw of ${r}`);
  }
});

test('a session starts the schedule again', () => {
  const a = appliance({ random: () => NEARLY_ONE });
  a.start();
  for (let n = 0; n < 4; n += 1) {
    a.timeOut();
    a.waitForConnect();
  }
  assert.equal(a.sf().failures, 4);
  a.send(CONNECTED);
  assert.equal(a.sf().failures, 0, 'a CONNACK resets the count');
  a.send(DISCONNECTED);
  assert.equal(a.waitForConnect(), BASE - 1, 'and the next drop waits up to RECONNECT_BASE_MS');
});

test('the primary host going offline backs off as a drop does', () => {
  const a = appliance({ random: () => NEARLY_ONE, host: HOST });
  a.start();
  a.send(CONNECTED);
  a.send(STATE(true, 1000));
  a.send(NBIRTH);
  assert.equal(a.sf().birthed, true);
  const left = a.send(STATE(false, 2000));
  assert.deepEqual(left[0].filter((m) => m.action).map((m) => m.action), ['disconnect']);
  assert.equal(a.waitForConnect(), BASE - 1);
});

test('a fleet that dropped together comes back spread over the window', () => {
  // A seeded source, so the spread is the same on every run.
  let seed = 1924;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const waits = Array.from({ length: 100 }, () => {
    const a = appliance({ random });
    a.start();
    a.send(CONNECTED);
    a.send(DISCONNECTED);
    return a.sf().retryAt - a.clock.t;
  });
  assert.ok(waits.every((w) => w >= 0 && w < BASE));
  const perSecond = Array.from({ length: BASE / 1000 }, (_, s) => waits.filter((w) => Math.floor(w / 1000) === s).length);
  assert.ok(Math.max(...perSecond) < 40, `no second takes most of the fleet: ${perSecond}`);
});
