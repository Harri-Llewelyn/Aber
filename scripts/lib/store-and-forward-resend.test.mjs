/**
 * Store and forward's resend window, run against a clock.
 *
 *     node --test scripts/lib/store-and-forward-resend.test.mjs
 *
 * Every DDATA published in the last RESEND_MS (1.5 x KEEPALIVE_S + RESEND_MARGIN_S) is kept in
 * memory, and buffered again when the session ends: when the link drops, and when the primary
 * host's STATE goes offline. That STATE is the host's will. A broker that stops publishes every will
 * before it closes the links, and a host that dies has its will published at once, so what the
 * broker still held for the host may never reach it. The node still sends its NDEATH and
 * disconnects (tck-id-operational-behavior-edge-node-termination-host-offline); the window comes
 * back in the next session as a replay, with is_historical. The historian ignores a reading it
 * already holds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CONNECTED, DISCONNECTED, STATE, constant, storeAndForward } from './store-and-forward-harness.mjs';

const RESEND_MS = (constant('KEEPALIVE_S') * 1.5 + constant('RESEND_MARGIN_S')) * 1000;
const HOST = 'Test-Site';
const ROOT = 'spBv1.0/G';
const PRESS = `${ROOT}/DDATA/N/press-01`;
const NBIRTH = { topic: `${ROOT}/NBIRTH/N`, payload: { metrics: [{ name: 'Gateway_Status', datatype: 12, string_value: 'ONLINE' }] } };
const DBIRTH = {
  topic: `${ROOT}/DBIRTH/N/press-01`,
  payload: { metrics: [{ name: 'Device Control/Rebirth', datatype: 11, boolean_value: false }, { name: 'Temperature', datatype: 10, double_value: 0 }] },
};
const reading = (value, ts) => ({ topic: PRESS, payload: { timestamp: ts, metrics: [{ name: 'Temperature', datatype: 10, double_value: value, timestamp: ts }] } });

/** Store and forward with a primary host, connected, its host online, born with one device. */
function born() {
  const a = storeAndForward({ host: HOST });
  a.start();
  a.send(CONNECTED);
  a.send(STATE(HOST, true, 1000));
  a.send(NBIRTH);
  a.send(DBIRTH);
  return a;
}

/** The values a call buffered, line by line. */
const buffered = (res) => res[1].map((m) => JSON.parse(m.payload).metrics.map((x) => x.double_value));

test('the window is the keepalive and a half, and a margin: 60 s', () => {
  assert.equal(RESEND_MS, 60000);
});

test('an offline STATE buffers the window again, as a dropped link does, and still disconnects', () => {
  const a = born();
  const first = a.clock.t;
  a.send(reading(1, first));
  a.clock.t += 10000;
  a.send(reading(2, a.clock.t));
  a.clock.t += 1000;
  const offline = a.send(STATE(HOST, false, 2000));
  assert.deepEqual(a.actions(offline), ['disconnect'], 'the NDEATH and the disconnect, as before');
  assert.deepEqual(buffered(offline), [[1], [2]]);
  assert.equal(a.sf().outage.started, first, 'the outage starts when the oldest was published');
  assert.equal(a.sf().outage.buffered, 2);

  const b = born();
  b.send(reading(1, b.clock.t));
  b.clock.t += 10000;
  b.send(reading(2, b.clock.t));
  b.clock.t += 1000;
  assert.deepEqual(buffered(b.send(DISCONNECTED)), buffered(offline), 'the same as a dropped link');
});

test('a reading older than the window is not buffered again', () => {
  const a = born();
  a.send(reading(1, a.clock.t));
  a.clock.t += RESEND_MS + 1000;
  a.send(reading(2, a.clock.t));
  a.clock.t += 1000;
  assert.deepEqual(buffered(a.send(STATE(HOST, false, 2000))), [[2]]);
});

test('a broker that stops sends the host\'s will, then drops the link: the window is buffered once', () => {
  const a = born();
  a.send(reading(1, a.clock.t));
  a.clock.t += 1000;
  assert.deepEqual(buffered(a.send(STATE(HOST, false, 2000))), [[1]]);
  const dropped = a.send(DISCONNECTED);
  assert.deepEqual([a.actions(dropped), buffered(dropped)], [[], []]);
});

test('an offline STATE before the node has birthed buffers nothing again', () => {
  const a = storeAndForward({ host: HOST });
  a.start();
  a.send(CONNECTED);
  const offline = a.send(STATE(HOST, false, 2000));
  assert.deepEqual([a.actions(offline), buffered(offline)], [[], []]);
});

test('the next session replays the window once, and sends nothing twice', () => {
  const a = born();
  a.send(reading(1, a.clock.t));
  a.clock.t += 1000;
  a.send(reading(2, a.clock.t));
  a.clock.t += 1000;
  const lines = a.send(STATE(HOST, false, 2000))[1].map((m) => m.payload);
  assert.equal(a.sf().sent.length, 0, 'the window is emptied as it is buffered');

  a.clock.t = Math.max(a.clock.t, a.sf().retryAt);
  assert.deepEqual(a.actions(a.tick()), ['connect']);
  a.send(CONNECTED);
  a.send(STATE(HOST, true, 3000));
  a.send(NBIRTH);
  a.send(DBIRTH);
  const sent = [];
  const note = (res) => { for (const m of a.published(res)) if (m.topic === PRESS) sent.push(...m.metrics.map((x) => [x.double_value, Boolean(x.is_historical)])); };
  note(a.send(reading(3, a.clock.t)));
  a.clock.t += 2000;
  note(a.tick());
  note(a.send({ sf: 'segment', segment: 1, payload: `${lines.join('\n')}\n` }));
  for (let i = 0; i < 5; i += 1) {
    a.clock.t += 1000;
    note(a.tick());
  }
  assert.deepEqual(sent, [[3, false], [1, true], [2, true]]);
  assert.equal(a.sf().queue.length, 0, 'the replayed segment is gone');
});
