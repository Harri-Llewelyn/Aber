import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, fail, pass, read, sectionOf, supabaseReadme } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 678. The evaluator reads a measured metric whole from the number of watched devices its documents
// say. The threshold trigger's read (machine_condition_readings() before 0360,
// threshold_trigger_read() since) keeps a metric's device ids in its remote query below c_whole and
// reads the metric whole from it; docs/automations.md and the migrations' README say the count. A
// count that moved in a migration and not in them is a reader sizing a site by the wrong rule.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const DOC = 'docs/automations.md';
  const READS = ['CREATE OR REPLACE FUNCTION public.machine_condition_readings()', 'CREATE OR REPLACE FUNCTION public.threshold_trigger_read('];
  // The latest declaration of either read that holds the constant: the one a replay leaves.
  const declaring = readdirSync(join(REPO, 'supabase/migrations'))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()
    .flatMap((f) => {
      const sql = read(`supabase/migrations/${f}`);
      return READS.flatMap((head) => {
        const at = sql.indexOf(head);
        if (at < 0) return [];
        const body = sql.slice(at, sql.indexOf('\n$$;', at));
        const value = body.match(/c_whole CONSTANT integer := (\d+);/)?.[1];
        return value ? [{ file: f, value }] : [];
      });
    });
  const latest = declaring.at(-1)?.file;
  const whole = declaring.at(-1)?.value;
  const problems678 = [];
  if (!whole) {
    problems678.push('no migration declares a threshold read that names c_whole');
  } else {
    const words = `${Number(whole).toLocaleString('en-GB')} devices or more`;
    const evaluated = read(DOC).match(/\n## How an automation is evaluated\n([\s\S]*?)(?=\n## )/)?.[1] ?? '';
    if (!evaluated.includes(words)) problems678.push(`${DOC}: "How an automation is evaluated" does not say "${words}", as ${latest} reads it`);
    const section = sectionOf(supabaseReadme(), '### The evaluator reads a metric watched on many devices whole (0351)');
    if (!section) problems678.push('supabase/README.md has no section "The evaluator reads a metric watched on many devices whole (0351)"');
    else if (!section.includes(words)) problems678.push(`supabase/README.md: the 0351 section does not say "${words}", as ${latest} reads it`);
  }
  if (problems678.length) {
    fail(`the count the evaluator reads a metric whole from is not the one its documents say:\n${problems678.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass(`the evaluator reads a metric whole from ${whole} watched devices, as docs/automations.md and the 0351 section say`);
  }
}
