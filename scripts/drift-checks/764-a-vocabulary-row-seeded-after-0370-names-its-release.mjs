import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fail, pass, read, REPO } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 764. A vocabulary row seeded after 0370 names its release (supabase/README.md, "A seeded row takes a later
// release"). Since 0370, vocabulary_row_as_released() skips a row of a release older than its scope holds,
// and an UPDATE that keeps a later release's row. So a migration after 0370 that writes one of the six
// vocabularies writes each row naming seed_release, deletes the scope's older rows where it brings a later
// release, and corrects no seeded row with an UPDATE: a row of release 1 would be put back by its released
// block on every boot first, and a row of a later release would not be written at all. The generated blocks
// are held further by their seed-sync checks; ISO 22400 has no generator, so this is what holds it. 0370
// itself states the column and the trigger on each of the six.
// -------------------------------------------------------------------------------------------------
const TABLES = ['opcua_vocabulary', 'mtconnect_vocabulary', 'iso22400_vocabulary', 'qudt_quantity_kinds', 'ashrae223_vocabulary',
  'vda5050_vocabulary'];
const RULE = '0370_a_seeded_vocabulary_row_takes_a_later_release.sql';

export default function check() {
  const wrong = [];
  const rule = read(`supabase/migrations/${RULE}`);
  for (const table of TABLES) {
    if (!rule.includes(`ALTER TABLE public.${table}`) || !rule.includes(`BEFORE INSERT OR UPDATE ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.vocabulary_row_as_released()`)) {
      wrong.push(`${RULE} does not give ${table} its seed_release and the trigger`);
    }
  }

  const later = readdirSync(join(REPO, 'supabase', 'migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > RULE).sort();
  let writes = 0;
  for (const file of later) {
    const text = read(`supabase/migrations/${file}`).replace(/\r\n/g, '\n');
    for (const table of TABLES) {
      const releases = new Set();
      for (const [line] of text.matchAll(new RegExp(`^INSERT INTO public\\.${table}\\b.*$`, 'gm'))) {
        writes += 1;
        const columns = line.match(/^INSERT INTO \S+ \(([^)]*)\)/)?.[1].split(', ') ?? [];
        if (!columns.includes('seed_release')) wrong.push(`${file}: an INSERT into ${table} names no seed_release: ${line.slice(0, 90)}`);
        // A row a line, as releaseRowStatement() writes it: the release is the last value.
        const release = line.match(/, (\d+)\)$/);
        if (release) releases.add(Number(release[1]));
      }
      for (const release of [...releases].filter((r) => r > 1)) {
        if (!new RegExp(`^DELETE FROM public\\.${table}\\n WHERE (?:\\w+ = '(?:[^']|'')*' AND )?seed_release < ${release};$`, 'm').test(text)) {
          wrong.push(`${file}: release ${release} of ${table} deletes none of its older rows`);
        }
      }
      if (new RegExp(`^\\s*UPDATE\\s+(?:public\\.)?${table}\\b`, 'im').test(text)) {
        wrong.push(`${file}: an UPDATE corrects ${table} in place; a correction is a later release of the scope`);
      }
    }
  }

  if (wrong.length) {
    fail('a vocabulary row seeded after 0370 does not name its release:\n' + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(`0370 gives the ${TABLES.length} vocabularies their release, and the ${later.length} migrations after it write ${writes} vocabulary rows, each naming one`);
  }
}
