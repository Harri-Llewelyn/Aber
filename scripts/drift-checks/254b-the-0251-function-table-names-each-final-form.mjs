import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fail, pass, read, REPO, supabaseReadme } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 254b. supabase/README.md's 0251 function table names each function's final form: the last
// migration that declares it. 254 holds which functions are listed and whether each asks
// require_mfa(); this holds the column between them, which a later redeclaration leaves behind
// without a word. A row 254 finds no declaration for is 254's to report.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const files = readdirSync(join(REPO, 'supabase/migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  const last = new Map();
  for (const f of files) {
    const sql = read(`supabase/migrations/${f}`);
    // 254's pattern, so the two checks agree on what declares a function.
    for (const m of sql.matchAll(/CREATE OR REPLACE FUNCTION\s+public\.([a-z0-9_]+)\s*\([\s\S]*?\bAS (\$[a-z_]*\$)([\s\S]*?)\2/g)) {
      last.set(m[1], f.slice(0, 4));
    }
  }
  const readme = supabaseReadme();
  const at = readme.indexOf('### With MFA required, a change to the platform needs a session that gave its code (0251)');
  const section = at < 0 ? '' : readme.slice(at, readme.indexOf('\n### ', at + 10));
  const rows = [...section.matchAll(/^\| `([a-z0-9_]+)\(\)` \| `([^`]+)` \| (?:yes|no) \|/gm)];
  if (!rows.length) {
    fail("check 254b: supabase/README.md has no 0251 function table, so no function's final form is checked.");
    return;
  }
  const stale = rows
    .filter(([, fn, form]) => last.has(fn) && last.get(fn) !== form)
    .map(([, fn, form]) => `${fn}() is given as ${form}, and ${last.get(fn)} declares it last`);
  if (stale.length) {
    for (const s of stale) fail(`check 254b: ${s}. supabase/README.md's 0251 function table names each function's final form.`);
  } else {
    pass(`supabase/README.md's 0251 function table names the final form of all ${rows.length} functions`);
  }
}
