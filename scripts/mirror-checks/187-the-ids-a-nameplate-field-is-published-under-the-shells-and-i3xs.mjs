import { compare, need, problems, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 187. The ids a nameplate field is published under are the shell's and i3X's. buildEnvironment()
// (_shared/aas/shell.ts) takes a field from the metric carrying its OPC 40001 Machinery id
// (OPC_MACHINERY), and SerialNumber and FirmwareVersion from a metric of a literal name after the
// recorded value. i3x/address_space.py resolves its Nameplate from NAMEPLATE_PUBLISHED_UNDER and
// NAMEPLATE_NAMED_METRICS. A field one joins on and the other does not is a value the two nameplates
// of one device disagree about. test-harness/fixtures/nameplate-fields.json holds the order.
// -------------------------------------------------------------------------------------------------
const entries = (text, re) => [...text.matchAll(re)].map((m) => `${m[1]} <- ${m[2]}`).sort();

export default function check() {
  const shell = read('supabase/functions/_shared/aas/shell.ts');
  const python = read('i3x/address_space.py');

  const machinery = need(shell, /export const OPC_MACHINERY = \{([\s\S]*?)\} as const;/, 'OPC_MACHINERY in shell.ts');
  const underIds = need(python, /\nNAMEPLATE_PUBLISHED_UNDER = \{([\s\S]*?)\n\}/, 'NAMEPLATE_PUBLISHED_UNDER in i3x/address_space.py');
  const byName = need(python, /\nNAMEPLATE_NAMED_METRICS = \{([\s\S]*?)\n\}/, 'NAMEPLATE_NAMED_METRICS in i3x/address_space.py');
  if (!machinery || !underIds || !byName) return;
  const ids = new Map([...machinery[1].matchAll(/(\w+): "([^"]+)"/g)].map((m) => [m[1], m[2]]));

  const published = [];
  const named = [];
  const calls = /nameplateElement\(\s*"(\w+)",\s*nameplate\?\.\w+\s*(?:,\s*(?:OPC_MACHINERY\.(\w+)|undefined)\s*)?(?:,\s*valueFor\("([^"]+)"\)\s*)?,?\s*\)/g;
  for (const [, field, member, metric] of shell.matchAll(calls)) {
    if (member) published.push(`${field} <- ${ids.get(member) ?? `OPC_MACHINERY.${member}, which it lacks`}`);
    if (metric) named.push(`${field} <- ${metric}`);
  }
  if (published.length < 6 || named.length < 2) {
    problems.push(`nameplatePublishedUnder: ${published.length} fields joined on an id and ${named.length} by name read out of shell.ts, so this check is no longer checking anything`);
    return;
  }
  compare('nameplatePublishedUnder', 'the Machinery id each nameplate field is published under, in i3X and the shell',
    entries(underIds[1], /"(\w+)": "([^"]+)"/g).join('; '), published.sort().join('; '));
  compare('nameplatePublishedUnder', 'the metric a nameplate field falls back to by name, in i3X and the shell',
    entries(byName[1], /"(\w+)": "([^"]+)"/g).join('; '), named.sort().join('; '));
}
