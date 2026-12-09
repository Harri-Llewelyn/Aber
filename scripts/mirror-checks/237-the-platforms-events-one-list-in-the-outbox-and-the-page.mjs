import { compare, lastDefinition, need, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 237. The platform's events, one list in the outbox and on the page (0373): the types
// event_outbox_vocabulary() states, in its order, and the ones the subscription dialog offers and
// the delivery log names. A type the page lacks cannot be subscribed to and shows in the log as its
// raw word; one the page adds is refused by save_event_subscription() on every save that ticks it.
// -------------------------------------------------------------------------------------------------

export default function check() {
  const notifications = read('frontend/src/utils/notifications.js');
  const vocabulary = lastDefinition('CREATE OR REPLACE FUNCTION public.event_outbox_vocabulary(', '$$;',
    'event_outbox_vocabulary()');
  const offered = need(notifications, /export const OUTBOX_EVENTS = \[([\s\S]*?)\n\]/, 'OUTBOX_EVENTS in utils/notifications.js');
  if (!vocabulary || !offered) return;
  const values = need(vocabulary.body, /FROM \(VALUES([\s\S]*?)\) AS v\(/, `event_outbox_vocabulary()'s VALUES (${vocabulary.file})`);
  if (!values) return;
  const sql = [...values[1].matchAll(/\('([a-z_]+\.[a-z_]+)',/g)].map((m) => m[1]).join(', ');
  const js = [...offered[1].matchAll(/type: '([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]).join(', ');
  compare('outboxEvents', `the events the page offers and event_outbox_vocabulary() states, in order (${vocabulary.file})`, js, sql);
}
