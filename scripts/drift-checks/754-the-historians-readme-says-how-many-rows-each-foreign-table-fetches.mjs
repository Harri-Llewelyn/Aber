import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 754. timescaledb/README.md's table of the rows each of the platform's historian tables brings
// across a round trip is the fetch_size the migration chain leaves on each foreign table: declared
// with the table, or set later by ALTER FOREIGN TABLE. A table the chain gives a size has a row, and
// a row for a table it gives none says postgres_fdw's default. A size moved in a migration and not
// in the table is a reader sizing a read by the wrong number of round trips.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const DOC = 'timescaledb/README.md';
  const HEAD = '| Foreign table | Rows a round trip |';
  const DEFAULT = '100';

  // Each foreign table's size as a replay leaves it: the declaration's, then each later setting.
  const chain = new Map();
  const declared = new Set();
  const files = readdirSync(join(REPO, 'supabase/migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const f of files) {
    const sql = read(`supabase/migrations/${f}`).replace(/\r\n/g, '\n');
    for (const m of sql.matchAll(/CREATE FOREIGN TABLE IF NOT EXISTS timescale\.(\w+) \([\s\S]*?\nOPTIONS \(([\s\S]*?)\);/g)) {
      if (declared.has(m[1])) continue;
      declared.add(m[1]);
      const size = m[2].match(/fetch_size '(\d+)'/)?.[1];
      if (size) chain.set(m[1], { size, file: f });
    }
    for (const m of sql.matchAll(/ALTER FOREIGN TABLE timescale\.(\w+) OPTIONS \((?:SET|ADD) fetch_size '(\d+)'\)/g)) {
      chain.set(m[1], { size: m[2], file: f });
    }
  }

  const doc = read(DOC).replace(/\r\n/g, '\n');
  const at = doc.indexOf(`\n${HEAD}`);
  const rows = new Map();
  const wrong = [];
  if (at < 0) {
    wrong.push(`${DOC} has no table headed "${HEAD}"`);
  } else {
    for (const line of doc.slice(at + 1).split('\n').slice(2)) {
      if (!line.startsWith('|')) break;
      const m = line.match(/^\| `timescale\.(\w+)` \| ([\d,]+) /);
      if (!m) wrong.push(`${DOC}: a row of the fetch sizes' table names no foreign table and size: ${line}`);
      else rows.set(m[1], m[2].replace(/,/g, ''));
    }
  }

  for (const [table, size] of rows) {
    const set = chain.get(table);
    if (!declared.has(table)) wrong.push(`${DOC} gives timescale.${table} a fetch size, and no migration declares it`);
    else if ((set?.size ?? DEFAULT) !== size) {
      wrong.push(`${DOC} says timescale.${table} fetches ${size} rows a round trip, and the chain leaves ${set ? `${set.size} (${set.file})` : `postgres_fdw's default of ${DEFAULT}`}`);
    }
  }
  for (const [table, set] of chain) {
    if (!rows.has(table)) wrong.push(`${DOC}'s fetch sizes' table has no row for timescale.${table}, which ${set.file} sets to ${set.size}`);
  }

  if (wrong.length) {
    fail(`the historian's README does not say how many rows each foreign table fetches as the migrations set it:\n${wrong.map((w) => `        ${w}`).join('\n')}`);
  } else {
    pass(`timescaledb/README.md gives each of the ${rows.size} foreign tables it names the fetch size the migration chain leaves, ${chain.size} of them set`);
  }
}
