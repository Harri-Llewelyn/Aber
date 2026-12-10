/**
 * Store and forward (`aber-sf` in the appliance's flows.template.json), run in a sandbox against a
 * clock and a random source a test sets, for the store-and-forward-*.test.mjs files beside this and
 * scripts/measure-appliance-link.mjs. scripts/check-gateway-flow-template.mjs runs the same
 * function for CI's static checks.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE = join(REPO, 'forge', 'gateway-platform', 'appliance', 'flows.template.json');

/** The template's function nodes' bodies, by id. */
export const FUNCTIONS = Object.fromEntries(JSON.parse(readFileSync(TEMPLATE, 'utf8'))
  .filter((n) => n.type === 'function').map((n) => [n.id, n.func]));

/** Store and forward's body, as the template holds it. */
export const FUNC = FUNCTIONS['aber-sf'];

/** The line `const NAME = <value>;` of the function, or -1, and its value as written. */
const lineOf = (lines, name) => lines.findIndex((l) => l.startsWith(`const ${name} = `) && l.endsWith(';'));
export const setting = (name, func = FUNC) => {
  const lines = func.split('\n');
  const at = lineOf(lines, name);
  return at < 0 ? undefined : lines[at].slice(`const ${name} = `.length, -1);
};
export const constant = (name) => Number(setting(name));

export const CONNECTED = { status: { text: 'node-red:common.status.connected' } };
export const DISCONNECTED = { status: { text: 'node-red:common.status.disconnected' } };
export const CONNECTING = { status: { text: 'node-red:common.status.connecting' } };
export const STATE = (host, online, ts) => ({ topic: `spBv1.0/STATE/${host}`, payload: JSON.stringify({ online, timestamp: ts }) });

/** The function with each of `settings` ({ NAME: 'value' }) in place of the template's value. */
export function withSettings(settings, func = FUNC) {
  const lines = func.split('\n');
  for (const [name, value] of Object.entries(settings)) {
    const at = lineOf(lines, name);
    if (at < 0) throw new Error(`store and forward has no const ${name}`);
    lines[at] = `const ${name} = ${value};`;
  }
  return lines.join('\n');
}

/** A Sparkplug B payload read back: the Payload and Metric fields an appliance sends. */
export function decode(buf) {
  const bytes = Buffer.from(buf);
  const read = (from, to, onField) => {
    let i = from;
    const varint = () => {
      let n = 0;
      let scale = 1;
      for (;;) {
        const b = bytes[i];
        i += 1;
        n += (b % 128) * scale;
        if (b < 128) return n;
        scale *= 128;
      }
    };
    while (i < to) {
      const key = varint();
      const field = Math.floor(key / 8);
      const wire = key % 8;
      if (wire === 0) onField(field, varint());
      else if (wire === 1) { onField(field, bytes.readDoubleLE(i)); i += 8; }
      else if (wire === 5) { onField(field, bytes.readFloatLE(i)); i += 4; }
      else if (wire === 2) {
        const len = varint();
        onField(field, [i, i + len]);
        i += len;
      } else throw new Error(`wire type ${wire} at byte ${i}`);
    }
  };
  const text = (r) => bytes.toString('utf8', r[0], r[1]);
  const METRIC = {
    1: ['name', text], 2: ['alias'], 3: ['timestamp'], 4: ['datatype'], 5: ['is_historical', Boolean],
    7: ['is_null', Boolean], 10: ['int_value'], 11: ['long_value'], 12: ['float_value'], 13: ['double_value'],
    14: ['boolean_value', Boolean], 15: ['string_value', text],
  };
  const payload = { metrics: [] };
  read(0, bytes.length, (field, value) => {
    if (field === 1) payload.timestamp = value;
    else if (field === 3) payload.seq = value;
    else if (field === 2) {
      const metric = {};
      read(value[0], value[1], (f, v) => {
        const [name, as] = METRIC[f] || [];
        if (name) metric[name] = as ? as(v) : v;
      });
      payload.metrics.push(metric);
    }
  });
  return payload;
}

/** A context store, as Node-RED's memory store holds one. */
export const contextStore = () => { const m = new Map(); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };

/**
 * A function node's body run in a sandbox, as Node-RED runs it: Date.now() is `clock.t`, every
 * Math.random() is answered by `random` and recorded in `draws`, and `flowCtx` is the tab's flow
 * context, shared by the nodes given the same one. `send(msg)` returns each output as a list.
 */
export function sandboxed(func, { clock, random = () => 0, draws = [], flowCtx = contextStore(), env = {} }) {
  class At extends Date {
    static now() { return clock.t; }
  }
  const rng = Object.assign(Object.create(Math), { random: () => { const r = random(); draws.push(r); return r; } });
  const nodeCtx = contextStore();
  const stub = { warn: () => {}, status: () => {}, log: () => {}, error: () => {} };
  const fn = new vm.Script(`(function (msg, node, context, flow, global, env, RED) {\n${func}\n})`)
    .runInNewContext({ Date: At, Math: rng, Number, Object, JSON, String, Buffer });
  const vars = { get: (k) => env[k] };
  // Arrays made inside the sandbox have its prototypes; these are copied out so they compare.
  return (msg) => {
    const res = fn(msg, stub, nodeCtx, flowCtx, contextStore(), vars, {});
    if (res == null) return [];
    return Array.from(Array.isArray(res) ? res : [res], (p) => (p == null ? [] : Array.from(Array.isArray(p) ? p : [p])));
  };
}

/**
 * One appliance's store and forward: its clock at `clock.t`, every Math.random() answered by
 * `random`, GATEWAY_PRIMARY_HOST_ID `host`, and `settings` in place of the template's.
 */
export function storeAndForward({ random = () => 0, host = '', settings = {} } = {}) {
  const clock = { t: Date.UTC(2026, 11, 10, 9) };
  const draws = [];
  const flowCtx = contextStore();
  const send = sandboxed(withSettings(settings), { clock, random, draws, flowCtx, env: { GATEWAY_PRIMARY_HOST_ID: host } });
  const actions = (res) => res[0].filter((m) => m.action).map((m) => m.action);
  /** What a call published, each message's topic and its payload read back. */
  const published = (res) => res[0].filter((m) => m.topic).map((m) => ({ topic: m.topic, ...decode(m.payload) }));
  const tick = () => send({ sf: 'tick' });
  const sf = () => flowCtx.get('sf');
  /** The flow's start, its (absent) state files read, and the first CONNECT's tick. */
  const start = () => {
    send({ sf: 'start' });
    send({ sf: 'tick' });
    send({ sf: 'state', error: 'ENOENT' });
    send({ sf: 'state', error: 'ENOENT' });
    return tick();
  };
  return { clock, draws, send, actions, published, tick, sf, start };
}
