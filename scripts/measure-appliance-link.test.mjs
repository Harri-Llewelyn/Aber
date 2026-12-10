/**
 * The link-cost table in help/site/remote-gateways.md is what store and forward sends today.
 *
 *     node --test scripts/measure-appliance-link.test.mjs
 *
 * The table is measured, not reasoned about: a change to the encoder, the heartbeat or publish by
 * exception moves it, and this fails until the page moves with it
 * (`node scripts/measure-appliance-link.mjs` prints the new one).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DOC, HEADING, SETTINGS, documented, measure, table } from './measure-appliance-link.mjs';

test(`${DOC}, "${HEADING.replace(/^#+ /, '')}", holds what is measured`, () => {
  assert.equal(documented(), table());
});

test('each setting costs no more than the one it improves on', () => {
  const day = Object.fromEntries(SETTINGS.map((s) => [`${s.aliases}/${s.typed}/${s.batchS}`, measure(s)]));
  for (const typed of [true, false]) {
    for (const batchS of [0, 1, 5]) {
      assert.ok(day[`true/${typed}/${batchS}`].wire < day[`false/${typed}/${batchS}`].wire, 'aliases');
    }
  }
  for (const aliases of [true, false]) {
    for (const batchS of [0, 1, 5]) {
      assert.ok(day[`${aliases}/false/${batchS}`].wire < day[`${aliases}/true/${batchS}`].wire, 'no datatype');
    }
    for (const typed of [true, false]) {
      const [off, one, five] = [0, 1, 5].map((b) => day[`${aliases}/${typed}/${b}`]);
      assert.ok(off.messages > one.messages && one.messages > five.messages, 'fewer messages');
      assert.ok(off.wire > one.wire && one.wire > five.wire, 'fewer bytes');
    }
  }
});
