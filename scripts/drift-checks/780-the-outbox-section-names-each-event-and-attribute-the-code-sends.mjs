import { fail, pass, read, sectionOf, supabaseReadme } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 780. supabase/README.md's section on the outbox (0373) says what a receiver is sent as the code
// sends it: its vocabulary table lists each type event_outbox_vocabulary() states, in order, and no
// other; its attribute table lists each CloudEvents attribute eventCloudEvent() in
// notification-dispatch/events.ts writes, and no other; and the retention it states is
// event_outbox_retention()'s. A receiver is built from that section, and a type or an attribute it
// lacks is one the receiver drops.
// -------------------------------------------------------------------------------------------------

const HEADING = "### The platform's events leave through an outbox (0373)";

export default function check() {
  const problems780 = [];
  const section = sectionOf(supabaseReadme(), HEADING);
  const sql = read('supabase/migrations/0373_the_platforms_events_leave_through_an_outbox.sql');
  const events = read('supabase/functions/notification-dispatch/events.ts');
  if (!section) {
    fail(`check 780: supabase/README.md, with unreleased/ folded in, has no section "${HEADING.slice(4)}"`);
    return;
  }

  const vocabulary = sql.match(/FUNCTION public\.event_outbox_vocabulary\(\)[\s\S]*?FROM \(VALUES([\s\S]*?)\) AS v\(/)?.[1] ?? '';
  const stated = [...vocabulary.matchAll(/\('([a-z_]+\.[a-z_]+)',/g)].map((m) => m[1]);
  const listed = [...section.matchAll(/^\| `([a-z_]+\.[a-z_]+)` \|/gm)].map((m) => m[1]);
  if (!stated.length) problems780.push("could not read event_outbox_vocabulary()'s VALUES in 0373");
  else if (stated.join() !== listed.join()) {
    problems780.push(`the vocabulary table lists ${listed.join(', ') || 'nothing'}; event_outbox_vocabulary() states ${stated.join(', ')}`);
  }

  const body = events.match(/export function eventCloudEvent\([\s\S]*?\n\}/)?.[0] ?? '';
  // Each key of the returned object: a shorthand `source,` and the spread extension too.
  const sent = [...body.matchAll(/^ {4}(?:\.\.\.\([^\n]*\{ )?([a-z]+)[:,]/gm)].map((m) => m[1]).sort();
  const documented = [...section.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1]).sort();
  if (!sent.length) problems780.push("could not read eventCloudEvent()'s attributes in events.ts");
  else if (sent.join() !== documented.join()) {
    problems780.push(`the attribute table lists ${documented.join(', ')}; eventCloudEvent() writes ${sent.join(', ')}`);
  }

  const days = sql.match(/FUNCTION public\.event_outbox_retention\(\)[\s\S]*?interval '(\d+) days'/)?.[1];
  if (!days) problems780.push("could not read event_outbox_retention()'s interval in 0373");
  else if (!section.includes(`\`event_outbox_retention()\`, ${days} days`)) {
    problems780.push(`the section does not say event_outbox_retention() is ${days} days`);
  }

  if (problems780.length) {
    for (const p of problems780) fail(`check 780: ${p}. supabase/README.md's 0373 section is what a receiver is built from.`);
  } else {
    pass(`supabase/README.md's 0373 section lists the ${stated.length} events, the ${sent.length} CloudEvents attributes and the ${days}-day retention the code has`);
  }
}
