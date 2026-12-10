/**
 * Store and forward's two link-saving settings, METRIC_ALIASES and BATCH_S, run against a clock.
 *
 *     node --test scripts/lib/store-and-forward-aliases-and-batches.test.mjs
 *
 * With aliases on, the births carry each metric's name and alias and the data messages the alias
 * alone (tck-id-payloads-alias-birth-requirement, tck-id-payloads-alias-data-cmd-requirement). With
 * a batching window, a device's readings are held for it and published together, each at its own
 * time, cut at BATCH_MAX_BYTES. Both are off in the template.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CONNECTED, DISCONNECTED, constant, setting, storeAndForward } from './store-and-forward-harness.mjs';

const ROOT = 'spBv1.0/G';
const PRESS = `${ROOT}/DDATA/N/press-01`;
const OVEN = `${ROOT}/DDATA/N/oven-02`;
const nbirth = (rebirth) => ({
  topic: `${ROOT}/NBIRTH/N`,
  payload: { metrics: [{ name: 'Gateway_Status', datatype: 12, string_value: 'ONLINE' }] },
  rebirth,
});
const ndata = () => ({ topic: `${ROOT}/NDATA/N`, payload: { metrics: [{ name: 'Gateway_Status', datatype: 12, string_value: 'ONLINE' }] } });
const dbirth = (device = 'press-01', names = ['Temperature']) => ({
  topic: `${ROOT}/DBIRTH/N/${device}`,
  payload: { metrics: [{ name: 'Device Control/Rebirth', datatype: 11, boolean_value: false },
    ...names.map((name) => ({ name, datatype: 10, double_value: 0 }))] },
});
const reading = (topic, value, ts, name = 'Temperature') => ({
  topic, payload: { timestamp: ts, metrics: [{ name, datatype: 10, double_value: value, timestamp: ts }] },
});
const refresh = (topic, value, ts) => Object.assign(reading(topic, value, ts), { refresh: true });

/** Store and forward with `settings`, connected and born, with no primary host. */
function born(settings, devices = ['press-01']) {
  const a = storeAndForward({ settings });
  a.start();
  a.send(CONNECTED);
  a.send(nbirth());
  for (const d of devices) a.send(dbirth(d));
  return a;
}
const ALIASES = { METRIC_ALIASES: 'true' };
const kinds = (msgs) => msgs.map((m) => m.topic.split('/').slice(2).join('/'));
const values = (msg) => msg.metrics.map((x) => x.double_value);

test('the template sends names, each reading as it comes', () => {
  assert.equal(setting('METRIC_ALIASES'), 'false');
  assert.equal(constant('BATCH_S'), 0);
  assert.equal(setting('BATCH_MAX_BYTES'), '64 * 1024');
  const a = born({});
  const [ddata] = a.published(a.send(reading(PRESS, 21.5, a.clock.t)));
  assert.deepEqual(ddata.metrics.map((x) => [x.name, x.alias]), [['Temperature', undefined]]);
});

// --- Aliases -------------------------------------------------------------------------------------
test('with aliases, a birth gives every metric its name and an alias unique across the node', () => {
  const a = storeAndForward({ settings: ALIASES });
  a.start();
  a.send(CONNECTED);
  const [node] = a.published(a.send(nbirth()));
  const [press] = a.published(a.send(dbirth('press-01', ['Temperature', 'Running'])));
  const [oven] = a.published(a.send(dbirth('oven-02', ['Temperature'])));
  const all = [node, press, oven].flatMap((m) => m.metrics);
  assert.ok(all.every((x) => x.name), 'every metric in a birth is named');
  assert.deepEqual(all.filter((x) => x.alias === undefined).map((x) => x.name),
    ['bdSeq', 'Node Control/Rebirth', 'Device Control/Rebirth', 'Device Control/Rebirth'],
    'only the session\'s own metrics go without one');
  const aliases = all.filter((x) => x.alias !== undefined).map((x) => x.alias);
  assert.equal(new Set(aliases).size, aliases.length, 'no alias is given twice');
  assert.ok(all.every((x) => x.datatype), 'and each declares its datatype');
});

test('with aliases, NDATA and DDATA carry the alias alone', () => {
  const a = storeAndForward({ settings: ALIASES });
  a.start();
  a.send(CONNECTED);
  const [node] = a.published(a.send(nbirth()));
  const [press] = a.published(a.send(dbirth()));
  const aliasOf = (birth, name) => birth.metrics.find((x) => x.name === name).alias;
  const [heartbeat] = a.published(a.send(ndata()));
  const [ddata] = a.published(a.send(reading(PRESS, 21.5, a.clock.t)));
  assert.deepEqual(heartbeat.metrics.map((x) => [x.name, x.alias, x.datatype, x.string_value]),
    [[undefined, aliasOf(node, 'Gateway_Status'), undefined, 'ONLINE']]);
  assert.deepEqual(ddata.metrics.map((x) => [x.name, x.alias, x.datatype, x.double_value]),
    [[undefined, aliasOf(press, 'Temperature'), undefined, 21.5]]);
});

test('an aliased DDATA is the bytes sparkplug_b_pb2 builds', () => {
  const a = storeAndForward({ settings: ALIASES });
  const T = a.clock.t;
  a.start();
  a.send(CONNECTED);
  a.send(nbirth());
  a.send(dbirth());
  a.clock.t = T + 1000;
  const [msg] = a.send(reading(PRESS, 21.5, T + 500))[0];
  // Payload { timestamp: T + 1000, metrics: [{ alias: 7, timestamp: T + 500, double_value: 21.5 }], seq: 2 }
  assert.equal(Buffer.from(msg.payload).toString('hex'), '08e8a4b9f9a5341212100718f4a0b9f9a5346900000000008035401802');
});

test('a metric no birth of this session declared goes by its name', () => {
  const a = born(ALIASES);
  const [unborn] = a.published(a.send(reading(OVEN, 180, a.clock.t)));
  const [undeclared] = a.published(a.send(reading(PRESS, 3, a.clock.t, 'CycleCount')));
  assert.deepEqual([...unborn.metrics, ...undeclared.metrics].map((x) => [x.name, x.alias]),
    [['Temperature', undefined], ['CycleCount', undefined]]);
});

test('a new session declares again, with the same numbers, and names until it has', () => {
  const a = born(ALIASES);
  const before = a.published(a.send(reading(PRESS, 1, a.clock.t)))[0].metrics[0].alias;
  a.send(DISCONNECTED);
  a.clock.t = a.sf().retryAt;
  a.tick();
  a.send(CONNECTED);
  a.send(nbirth());
  const [early] = a.published(a.send(reading(PRESS, 2, a.clock.t)));
  assert.deepEqual(early.metrics.map((x) => [x.name, x.alias]), [['Temperature', undefined]], 'before its DBIRTH');
  const [birth] = a.published(a.send(dbirth()));
  assert.equal(birth.metrics.find((x) => x.name === 'Temperature').alias, before);
  const [later] = a.published(a.send(reading(PRESS, 3, a.clock.t)));
  assert.deepEqual(later.metrics.map((x) => [x.name, x.alias]), [[undefined, before]], 'after it');
});

test('past ALIAS_MAX, a metric keeps its name', () => {
  const a = storeAndForward({ settings: { ...ALIASES, ALIAS_MAX: 7 } });
  a.start();
  a.send(CONNECTED);
  a.send(nbirth());
  const [birth] = a.published(a.send(dbirth('press-01', ['Temperature', 'Pressure'])));
  assert.deepEqual(birth.metrics.map((x) => [x.name, x.alias]),
    [['Device Control/Rebirth', undefined], ['Temperature', 7], ['Pressure', undefined]]);
  const [msg] = a.published(a.send({ topic: PRESS, payload: { metrics: [
    { name: 'Temperature', datatype: 10, double_value: 1 }, { name: 'Pressure', datatype: 10, double_value: 2 }] } }));
  assert.deepEqual(msg.metrics.map((x) => [x.name, x.alias]), [[undefined, 7], ['Pressure', undefined]]);
});

test('a buffered reading is kept by name, and replayed by alias after its DBIRTH', () => {
  const a = born(ALIASES);
  const alias = a.published(a.send(reading(PRESS, 1, a.clock.t)))[0].metrics[0].alias;
  a.send(DISCONNECTED);
  a.clock.t += 1000;
  const kept = a.send(reading(PRESS, 2, a.clock.t))[1];
  assert.equal(JSON.parse(kept[0].payload).metrics[0].name, 'Temperature', 'the buffer holds names');
  a.clock.t = a.sf().retryAt;
  a.tick();
  a.send(CONNECTED);
  a.send(nbirth());
  a.send(dbirth());
  a.clock.t += 2000;
  a.tick();
  a.send({ sf: 'segment', segment: 1, payload: `${kept[0].payload}\n` });
  const replayed = a.published(a.tick()).filter((m) => m.metrics.some((x) => x.is_historical));
  assert.ok(replayed.length, 'something was replayed');
  assert.ok(replayed.flatMap((m) => m.metrics).every((x) => x.alias === alias && x.name === undefined));
});

// --- Batching ------------------------------------------------------------------------------------
test('a window holds a device\'s readings and publishes them as one DDATA, each at its own time', () => {
  const a = born({ BATCH_S: 5 });
  const t0 = a.clock.t;
  for (const [i, dt] of [[1, 0], [2, 1000], [3, 4000]]) {
    a.clock.t = t0 + dt;
    assert.deepEqual(a.published(a.send(reading(PRESS, i, a.clock.t))), [], 'nothing goes at once');
    assert.deepEqual(a.published(a.tick()), [], 'nor on a tick inside the window');
  }
  a.clock.t = t0 + 5000;
  const [msg, ...more] = a.published(a.tick());
  assert.deepEqual(more, []);
  assert.deepEqual([kinds([msg]), values(msg), msg.metrics.map((x) => x.timestamp - t0)],
    [['DDATA/N/press-01'], [1, 2, 3], [0, 1000, 4000]]);
});

test('each device has its own batch, published in the order they began', () => {
  const a = born({ BATCH_S: 1 }, ['press-01', 'oven-02']);
  const t0 = a.clock.t;
  a.send(reading(OVEN, 180, t0));
  a.clock.t += 200;
  a.send(reading(PRESS, 1, a.clock.t));
  a.send(reading(OVEN, 181, a.clock.t));
  a.clock.t = t0 + 1000;
  const first = a.published(a.tick());
  assert.deepEqual([kinds(first), first.map(values)], [['DDATA/N/oven-02'], [[180, 181]]]);
  a.clock.t = t0 + 2000;
  const second = a.published(a.tick());
  assert.deepEqual([kinds(second), second.map(values)], [['DDATA/N/press-01'], [[1]]]);
});

test('a batch is cut before it passes BATCH_MAX_BYTES, and loses nothing', () => {
  const a = born({ BATCH_S: 5, BATCH_MAX_BYTES: 200 });
  const t0 = a.clock.t;
  const sent = [];
  for (let i = 0; i < 40; i += 1) sent.push(...a.send(reading(PRESS, i, t0 + i))[0]);
  a.clock.t = t0 + 5000;
  sent.push(...a.tick()[0]);
  const msgs = sent.filter((m) => m.topic);
  assert.ok(msgs.length > 1, `${msgs.length} message(s)`);
  assert.ok(msgs.every((m) => m.payload.length <= 200), `sizes ${msgs.map((m) => m.payload.length)}`);
  assert.deepEqual(a.published([msgs]).flatMap(values), Array.from({ length: 40 }, (_, i) => i));
});

test('a burst at the template\'s limit makes no message over 64 KiB', () => {
  const a = born({ BATCH_S: 5 });
  const t0 = a.clock.t;
  const sizes = [];
  for (let i = 0; i < 10000; i += 1) {
    const res = a.send({ topic: PRESS, payload: { timestamp: t0 + i, metrics: [
      { name: `Channel_${i % 50}/Temperature`, datatype: 10, double_value: i, timestamp: t0 + i }] } });
    for (const m of res[0]) sizes.push(m.payload.length);
  }
  a.clock.t = t0 + 5000;
  for (const m of a.tick()[0]) sizes.push(m.payload.length);
  assert.ok(sizes.length > 1 && Math.max(...sizes) <= 64 * 1024, `${sizes.length} messages, the largest ${Math.max(...sizes)} bytes`);
});

test('a refresh, a DBIRTH or a rebirth goes after the batch it would overtake', () => {
  for (const [label, next, want] of [
    ['a refresh', (a) => a.send(refresh(PRESS, 9, a.clock.t)), ['DDATA/N/press-01', 'DDATA/N/press-01']],
    ['a DBIRTH', (a) => a.send(dbirth('press-01', ['Temperature', 'Running'])), ['DDATA/N/press-01', 'DBIRTH/N/press-01']],
    ['a rebirth', (a) => a.send(nbirth(true)), ['DDATA/N/press-01', 'NBIRTH/N']],
  ]) {
    const a = born({ BATCH_S: 5 });
    a.send(reading(PRESS, 1, a.clock.t));
    a.clock.t += 1000;
    const msgs = a.published(next(a));
    assert.deepEqual(kinds(msgs), want, label);
    assert.deepEqual(values(msgs[0]), [1], `${label}: the held reading goes first`);
  }
});

test('a batch held when the link drops is buffered, not lost', () => {
  const a = born({ BATCH_S: 5 });
  a.send(reading(PRESS, 1, a.clock.t));
  a.send(reading(PRESS, 2, a.clock.t + 1));
  const lines = a.send(DISCONNECTED)[1].map((m) => JSON.parse(m.payload));
  assert.deepEqual(lines.flatMap((l) => l.metrics.map((x) => x.double_value)).sort(), [1, 2]);
  assert.equal(Object.keys(a.sf().batches).length, 0);
});

test('a batch held across a restart of the flows is buffered for the next session', () => {
  const a = born({ BATCH_S: 5 });
  a.send(reading(PRESS, 1, a.clock.t));
  const lines = a.send({ sf: 'start' })[1].map((m) => JSON.parse(m.payload));
  assert.deepEqual(lines.flatMap((l) => l.metrics.map((x) => x.double_value)), [1]);
  assert.equal(Object.keys(a.sf().batches).length, 0);
});

test('aliases and a window together: one DDATA of aliases', () => {
  const a = born({ ...ALIASES, BATCH_S: 1 });
  a.send(reading(PRESS, 1, a.clock.t));
  a.send(reading(PRESS, 2, a.clock.t + 10));
  a.clock.t += 1000;
  const [msg] = a.published(a.tick());
  assert.deepEqual(msg.metrics.map((x) => [x.name, x.alias === undefined, x.double_value]),
    [[undefined, false, 1], [undefined, false, 2]]);
});
