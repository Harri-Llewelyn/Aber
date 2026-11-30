import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { need, ok, problems, read, ROOT } from './lib.mjs';

// 199. A derived metric's definition in words, in the AAS exporter and the dashboard. The DerivedMetrics
// submodel describes each derived metric with describeDerivation() in _shared/aas/shell.ts, and the
// Metrics page with derivationText() in utils/derivedMetric.js. The exporter's function is cut out of
// shell.ts and run here, by Node's own type stripping, over examples of every kind DERIVATION_KINDS
// offers and of a kind neither knows, whose name both say. A kind with no example here fails: add one.
const EXAMPLES = {
  counter_rate: [{ kind: 'counter_rate', input: 'Controller/PART_COUNT' }],
  time_in_state: [
    { kind: 'time_in_state', input: 'Controller/EXECUTION', states: ['ACTIVE'] },
    { kind: 'time_in_state', input: 'Controller/EXECUTION', states: ['ACTIVE', 'READY'] },
    { kind: 'time_in_state', input: 'Controller/EXECUTION', states: ['ACTIVE', 'READY', 'WAIT'] },
  ],
  sum: [
    { kind: 'sum', inputs: [{ metric: 'Power/A', sign: 1 }, { metric: 'Power/B', sign: 1 }, { metric: 'Power/C', sign: -1 }] },
    { kind: 'sum', inputs: [{ metric: 'Power/A', sign: -1 }, { metric: 'Power/B', sign: 1 }] },
  ],
};
const UNKNOWN_KIND = 'no_such_kind';

export default async function check() {
  const FILE = 'scripts/mirror-checks/199-a-definition-in-words-the-aas-exporter-and-the-dashboard.mjs';
  const { DERIVATION_KINDS, derivationText } = await import(pathToFileURL(join(ROOT, 'frontend/src/utils/derivedMetric.js')).href);
  const source = need(read('supabase/functions/_shared/aas/shell.ts'), /^export function describeDerivation\([\s\S]*?^\}$/m,
    'describeDerivation() in supabase/functions/_shared/aas/shell.ts');
  if (!source) return;

  // The function alone, in a file of its own, so nothing else of the exporter (its imports, Deno) is loaded.
  let exporter;
  const dir = mkdtempSync(join(tmpdir(), 'aber-mirror-199-'));
  try {
    const file = join(dir, 'describeDerivation.ts');
    writeFileSync(file, `${source[0]}\n`);
    ({ describeDerivation: exporter } = await import(pathToFileURL(file).href));
  } catch (error) {
    problems.push(`exporterWords: Node could not run describeDerivation() cut out of shell.ts (${String(error.message).split('\n')[0]}). It must stand alone, with types Node can strip.`);
    return;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const kinds = DERIVATION_KINDS.map((k) => k.id);
  for (const kind of kinds) {
    if (!EXAMPLES[kind]?.length) {
      problems.push(`exporterWords: DERIVATION_KINDS offers ${kind}, and ${FILE} has no example of it. Add one to EXAMPLES, so the AAS exporter's words for it are held to the dashboard's.`);
    }
  }
  for (const kind of Object.keys(EXAMPLES)) {
    if (!kinds.includes(kind)) problems.push(`exporterWords: ${FILE} has examples of ${kind}, which DERIVATION_KINDS does not offer. Remove them.`);
  }
  if (kinds.includes(UNKNOWN_KIND)) problems.push(`exporterWords: ${UNKNOWN_KIND} is a kind now. Choose another name for the kind neither knows.`);

  const cases = [...kinds.flatMap((kind) => EXAMPLES[kind] ?? []), { kind: UNKNOWN_KIND, input: 'Controller/PART_COUNT' }, {}, null];
  const before = problems.length;
  for (const definition of cases) {
    const page = derivationText(definition);
    const shell = exporter(definition);
    if (page !== shell) {
      problems.push(`exporterWords: the dashboard says ${JSON.stringify(definition)} as ${JSON.stringify(page)}, and the AAS exporter as ${JSON.stringify(shell)}`);
    }
  }
  if (!String(exporter({ kind: UNKNOWN_KIND })).includes(UNKNOWN_KIND)) {
    problems.push(`exporterWords: the AAS exporter does not name a kind it does not know (${UNKNOWN_KIND}), so its description of one says nothing`);
  }
  if (problems.length === before) {
    ok.push(`exporterWords: the AAS exporter and the dashboard say ${cases.length} definitions alike, of ${kinds.join(', ')}, a kind neither knows, and none`);
  }
}
