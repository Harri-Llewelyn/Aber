#!/usr/bin/env node
/**
 * What an appliance with one representative device sends its broker in a day, for each of the link
 * settings at the top of store and forward: names or aliases (METRIC_ALIASES), a batching window
 * (BATCH_S) of 0, 1 or 5 s, and, for comparison, the datatype in every data message as before 1.12.
 *
 *     node scripts/measure-appliance-link.mjs            (prints the table)
 *     node scripts/measure-appliance-link.mjs --check    (fails if help/site/remote-gateways.md's differs)
 *
 * The flow's own function nodes run as it wires them: the heartbeat (aber-node-msg) every 30 s,
 * publish by exception (aber-rbe) with a reading every second and its refresh every 120 s, and store
 * and forward (aber-sf), which encodes what goes on the wire. The clock moves a second at a time.
 * After the births, one hour is measured and counted 24 times: births are once a session.
 *
 * "On the wire" is each MQTT 3.1.1 PUBLISH whole: its header, topic and payload. TLS and TCP/IP
 * add their own framing to every message, which is why the message count is given too.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONNECTED, FUNCTIONS, contextStore, sandboxed, withSettings } from './lib/store-and-forward-harness.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DOC = 'help/site/remote-gateways.md';
export const HEADING = '### What this costs on the link';

const GROUP = 'plant1';
const NODE = 'line-1-gateway';
const DEVICE = 'press-01';
const HOUR_S = 3600;
const WARM_UP_S = 10;

// Ten metrics, read once a second. Four analogue values move on every reading, two counters every
// ten seconds, and four states once in the hour.
function reading(s) {
  const wave = (period, low, span) => Math.round((low + span * Math.sin((2 * Math.PI * s) / period)) * 100) / 100;
  const flip = s >= HOUR_S / 2;
  return {
    device: DEVICE,
    metrics: {
      Temperature: wave(600, 61, 4),
      Pressure: wave(300, 5.2, 0.4),
      SpindleSpeed: wave(120, 1450, 50),
      PowerConsumption: wave(900, 12.5, 2),
      CycleCount: 1000 + Math.floor(s / 10),
      GoodPartCount: 990 + Math.floor(s / 10) - Math.floor(s / 200),
      Running: !flip,
      AlarmActive: flip,
      Mode: flip ? 'MANUAL' : 'AUTO',
      ProgramName: flip ? 'O1002-FLANGE' : 'O1001-BRACKET',
    },
  };
}

// The datatype in data messages, as store and forward sent it before 1.12.
const TYPED_DATA = ['const typed = type !== \'NDATA\' && type !== \'DDATA\';', 'const typed = true;'];

/** MQTT 3.1.1 PUBLISH at QoS 0: fixed header, remaining length, topic length, topic, payload. */
function publishBytes(topic, payloadBytes) {
  const remaining = 2 + Buffer.byteLength(topic, 'utf8') + payloadBytes;
  let lengthBytes = 1;
  while (remaining >= 128 ** lengthBytes) lengthBytes += 1;
  return 1 + lengthBytes + remaining;
}

/** One day of one setting: { messages, payload, wire }, in messages and bytes. */
export function measure({ aliases, typed, batchS }) {
  const clock = { t: Date.UTC(2026, 11, 10, 0) };
  const flowCtx = contextStore();
  const env = {
    GATEWAY_PRIMARY_HOST_ID: '', GATEWAY_AGENT_VERSION: '1.12.0',
  };
  let sfBody = withSettings({ METRIC_ALIASES: String(aliases), BATCH_S: String(batchS) });
  if (typed) {
    if (!sfBody.includes(TYPED_DATA[0])) throw new Error('store and forward no longer decides `typed` as this script expects');
    sfBody = sfBody.replace(TYPED_DATA[0], TYPED_DATA[1]);
  }
  const run = (func) => sandboxed(func, { clock, flowCtx, env });
  const sf = run(sfBody.replaceAll('__SPARKPLUG_GROUP__', GROUP).replaceAll('__SPARKPLUG_ID__', NODE));
  const heartbeat = run(FUNCTIONS['aber-node-msg'].replaceAll('__SPARKPLUG_GROUP__', GROUP).replaceAll('__SPARKPLUG_ID__', NODE));
  const rbe = run(FUNCTIONS['aber-rbe'].replaceAll('__SPARKPLUG_GROUP__', GROUP).replaceAll('__SPARKPLUG_ID__', NODE));
  // The caches the heartbeat reads, as the flow's other branches fill them.
  flowCtx.set('ca', { not_after_ms: Date.UTC(2036, 0, 1) });
  flowCtx.set('deployed', { flow_sha256: 'c0ffee'.repeat(10).padEnd(64, '0') });

  const count = { messages: 0, payload: 0, wire: 0 };
  const queue = [];
  const to = (target) => (msgs) => { for (const m of msgs || []) queue.push([target, m]); };
  const deliver = (target, msg) => {
    if (target === 'heartbeat') {
      const [toSf, toRbe] = heartbeat(msg);
      to('sf')(toSf);
      to('rbe')(toRbe);
    } else if (target === 'rbe') {
      to('sf')(rbe(msg)[0]);
    } else {
      const outs = sf(msg);
      for (const m of outs[0] || []) {
        if (m.action === 'connect') queue.push(['sf', CONNECTED]);
        if (!m.topic) continue;
        count.messages += 1;
        count.payload += m.payload.length;
        count.wire += publishBytes(m.topic, m.payload.length);
      }
      to('heartbeat')(outs[5]);
    }
  };
  const send = (target, msg) => {
    queue.push([target, msg]);
    while (queue.length) deliver(...queue.shift());
  };

  send('sf', { sf: 'start' });
  send('sf', { sf: 'tick' });
  send('sf', { sf: 'state', error: 'ENOENT' });
  send('sf', { sf: 'state', error: 'ENOENT' });
  const second = (s) => {
    if (s % 60 === 0) flowCtx.set('host', { at: clock.t, load1: 0.4 + (s % 7) / 100, memAvailable: 1.2e9 + s * 1000, diskFree: 2.1e10 - s * 100 });
    send('rbe', { payload: reading(s) });
    if (s % 30 === 0) send('heartbeat', { payload: 'NDATA' });
    if (s % 120 === 0) send('rbe', { payload: 'refresh' });
    send('sf', { sf: 'tick' });
    clock.t += 1000;
  };
  for (let s = 0; s < WARM_UP_S; s += 1) second(s);
  if (!flowCtx.get('sf').birthed) throw new Error('the appliance did not birth in the warm-up');
  Object.assign(count, { messages: 0, payload: 0, wire: 0 });
  for (let s = WARM_UP_S; s < WARM_UP_S + HOUR_S; s += 1) second(s);
  return { messages: count.messages * 24, payload: count.payload * 24, wire: count.wire * 24 };
}

export const SETTINGS = [false, true].flatMap((aliases) => [true, false].flatMap((typed) => [0, 1, 5]
  .map((batchS) => ({ aliases, typed, batchS }))));

const mb = (bytes) => (bytes / 1e6).toFixed(1);
const thousands = (n) => n.toLocaleString('en-GB');

/** The table, as the doc holds it. */
export function table() {
  const rows = SETTINGS.map((s) => {
    const day = measure(s);
    const window = s.batchS ? `${s.batchS} s` : 'off';
    return `| ${s.aliases ? 'aliases' : 'names'} | ${s.typed ? 'yes' : 'no'} | ${window} | ${thousands(day.messages)} `
      + `| ${mb(day.payload)} | ${mb(day.wire)} |`;
  });
  return ['| Metrics by | Datatype in data | Batching window | Messages a day | Payload, MB a day | On the wire, MB a day |',
    '| :--- | :--- | :--- | ---: | ---: | ---: |', ...rows].join('\n');
}

/** The table under HEADING in DOC, or null. */
export function documented(text = readFileSync(join(REPO, DOC), 'utf8')) {
  const at = text.indexOf(`\n${HEADING}\n`);
  if (at < 0) return null;
  const end = text.indexOf('\n#', at + 1);
  const section = text.slice(at, end < 0 ? undefined : end);
  const lines = section.split('\n').filter((l) => l.startsWith('|'));
  return lines.length ? lines.join('\n') : null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const measured = table();
  if (process.argv.includes('--check')) {
    const doc = documented();
    if (doc !== measured) {
      console.error(`${DOC}, "${HEADING.replace(/^#+ /, '')}", does not hold what this measures:\n\n${measured}\n`);
      process.exit(1);
    }
    console.log(`${DOC}'s link-cost table is what store and forward sends.`);
  } else {
    console.log(measured);
  }
}
