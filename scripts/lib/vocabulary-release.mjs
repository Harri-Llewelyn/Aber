/**
 * A seeded vocabulary row takes a later release (0370). supabase/README.md's "A seeded row takes a later release"
 * is the rule, and the IDTA templates took it first (scripts/lib/idta-template.mjs, 0354).
 *
 * Each row of the six vocabulary tables carries `seed_release`. A released block names none, so its rows are
 * release 1, the column's default. A LATER RELEASE is a block of its own, in the migration that brings it: every
 * row names the release, and the block ends with a DELETE of its scope's rows of older releases.
 * vocabulary_row_as_released() (0370) skips a row of a release older than the one its scope holds, and an UPDATE
 * that keeps the release of a row a later release seeded. So a released block's replay, its upsert or its UPDATE
 * (0301's, 0305's), writes nothing over a later release and brings back no row it dropped.
 *
 * A SCOPE is what one release covers: a companion specification of the OPC UA vocabulary, whose rows are read
 * from one NodeSet, and the whole table of each other vocabulary. A later release seeds every row of its scope,
 * the rows it keeps as well as the ones it corrects, since whatever it leaves out is deleted.
 *
 * A GENERATOR NAMES ITS RELEASES. A later one is `{ release, revises, since, file }`: its number, the release
 * before it, and the migration whose block seeds it. releaseChain() refuses one that names no release it revises,
 * or names another, or is not a greater number, or sits in a migration that does not run later. The generator
 * writes the latest release's block and leaves every earlier block, released, as it is. The OPC UA generator puts
 * them on a companion specification's entry in SPECS; the other generators read LATER_RELEASES here.
 *
 * WHILE A BLOCK IS UNRELEASED, an edit of it reaches a database that already holds its release only under a new
 * number: the trigger takes an UPDATE that keeps a later release for a released block's. Give it the next number
 * and the same `revises`.
 *
 * The pure half (the chain, the statements, what a block must hold) reads no file, so
 * scripts/lib/vocabulary-release.test.mjs holds it to the rules. laterReleaseBlocks() reads the migrations for the
 * seed-sync checks.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

export const RELEASE_COLUMN = 'seed_release';
export const FIRST_RELEASE = 1;

/** The six tables: the key a row is upserted on, and the column a release's scope is (null for the whole table). */
export const VOCABULARIES = {
  opcua_vocabulary: { key: ['companion_spec', 'name'], scope: 'companion_spec' },
  mtconnect_vocabulary: { key: ['kind', 'name'], scope: null },
  iso22400_vocabulary: { key: ['name'], scope: null },
  qudt_quantity_kinds: { key: ['semantic_id'], scope: null },
  ashrae223_vocabulary: { key: ['name'], scope: null },
  vda5050_vocabulary: { key: ['name'], scope: null },
};

/**
 * The later releases of the vocabularies one generator seeds whole, oldest first. Each is
 * `{ release, revises, since, file }`, its block marked as the first release's is. None yet: release 1 is every
 * row a released block seeds. ISO 22400 has no generator, so its rows are not here: drift check 764 holds a
 * statement that writes them to the rule.
 */
export const LATER_RELEASES = {
  mtconnect_vocabulary: [],
  qudt_quantity_kinds: [],
  ashrae223_vocabulary: [],
  vda5050_vocabulary: [],
};

export const sqlString = (value) => `'${String(value).replace(/'/g, "''")}'`;

/** The migration whose block holds a vocabulary's latest release: `first` until a later release is named. */
export const latestReleaseFile = (table, first) => LATER_RELEASES[table]?.at(-1)?.file ?? first;

/**
 * A scope's releases, the first included and oldest first: `first` is `{ since, file }` of the block that seeds
 * release 1, and `releases` the later ones. Throws on one that does not follow the release before it.
 */
export function releaseChain(releases = [], { what, first }) {
  const chain = [{ release: FIRST_RELEASE, since: first.since, file: first.file }];
  for (const entry of releases) {
    const before = chain[chain.length - 1];
    if (entry.revises === undefined) {
      throw new Error(`${what}: release ${entry.release} names no release it revises. A later release names the one it replaces: revises: ${before.release}`);
    }
    if (entry.revises !== before.release) {
      throw new Error(`${what}: release ${entry.release} revises ${entry.revises}, but the release before it is ${before.release}`);
    }
    if (!Number.isInteger(entry.release) || entry.release <= entry.revises) {
      throw new Error(`${what}: release ${entry.release} is not a greater number than the ${entry.revises} it revises`);
    }
    if (!/^\d{4}$/.test(String(entry.since)) || entry.since <= before.since) {
      throw new Error(`${what}: release ${entry.release} is seeded by migration ${entry.since}, which does not run after ${before.since}, the release before it`);
    }
    if (!entry.file || !basename(entry.file).startsWith(`${entry.since}_`)) {
      throw new Error(`${what}: release ${entry.release} names ${entry.file}, which is not migration ${entry.since}`);
    }
    chain.push(entry);
  }
  return chain;
}

/**
 * One row's statement in a block that names its release. `values` are SQL already written (a quoted string,
 * NULL, an ARRAY[...]), in `columns` order. `keep` are columns a conflict leaves as they are. A row is written
 * only where it differs, so a settled database writes nothing.
 */
export function releaseRowStatement({ table, columns, values, release, keep = [] }) {
  const { key } = VOCABULARIES[table];
  if (values.length !== columns.length) throw new Error(`${table}: ${values.length} values for ${columns.length} columns`);
  const updated = [...columns.filter((column) => !key.includes(column) && !keep.includes(column)), RELEASE_COLUMN];
  return `INSERT INTO public.${table} (${[...columns, RELEASE_COLUMN].join(', ')}) VALUES (${[...values, String(release)].join(', ')})\n` +
    `ON CONFLICT (${key.join(', ')}) DO UPDATE SET ${updated.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}\n` +
    ` WHERE (${updated.map((column) => `${table}.${column}`).join(', ')}) IS DISTINCT FROM (${updated.map((column) => `EXCLUDED.${column}`).join(', ')});`;
}

/** The statement a later release's block ends with: its scope's rows of every older release. */
export function olderReleasesDelete({ table, release, scope = null }) {
  const { scope: column } = VOCABULARIES[table];
  if (Boolean(column) !== (scope !== null)) throw new Error(`${table}: a release's scope is ${column ?? 'the whole table'}`);
  return `DELETE FROM public.${table}\n` +
    ` WHERE ${column ? `${column} = ${sqlString(scope)} AND ` : ''}${RELEASE_COLUMN} < ${release};`;
}

/** An INSERT's column list and VALUES list, after `INSERT INTO public.<table> `. */
const INSERT_REST = /^\(([^)]*)\) VALUES \((.*)\)$/;
/** A scoped DELETE's scope and release, after ` WHERE <scope column> = '`. */
const SCOPED_DELETE_REST = /^((?:[^']|'')*)' AND (\w+) < (\d+);$/;
/** A whole table's DELETE's release, after ` WHERE <release column> < `. */
const WHOLE_DELETE_REST = /^(\d+);$/;

/**
 * What a block's statements that name a release hold, and what is wrong with them. Every INSERT naming the
 * column must name one release for its scope, and a scope of a later release must end with the DELETE of its
 * older ones, as olderReleasesDelete() writes it. `{ rows, releases: Map(scope -> release), problems }`; the
 * scope of a whole table is ''.
 */
export function releaseBlockProblems({ table, body }) {
  const { scope: column } = VOCABULARIES[table];
  const problems = [];
  const releases = new Map();
  const deleted = new Map();
  // Read line by line, each statement's head compared as text, so no pattern is built from a name.
  const lines = body.split('\n');
  const insertHead = `INSERT INTO public.${table} `;
  const deleteHead = `DELETE FROM public.${table}`;
  const whereHead = column ? ` WHERE ${column} = '` : ` WHERE ${RELEASE_COLUMN} < `;
  let rows = 0;
  for (const line of lines) {
    const match = line.startsWith(insertHead) ? line.slice(insertHead.length).match(INSERT_REST) : null;
    if (!match) continue;
    const [, columns, values] = match;
    const names = columns.split(', ');
    if (names[names.length - 1] !== RELEASE_COLUMN) {
      problems.push(`an INSERT into ${table} does not name ${RELEASE_COLUMN} last: (${columns})`);
      continue;
    }
    rows += 1;
    const release = Number(values.slice(values.lastIndexOf(', ') + 2));
    const value = column ? scopeValue(values, names.indexOf(column)) : '';
    if (column && value === null) {
      problems.push(`an INSERT into ${table} names no ${column}`);
      continue;
    }
    if (releases.has(value) && releases.get(value) !== release) {
      problems.push(`${table}${column ? ` (${value})` : ''} is seeded as release ${releases.get(value)} and as ${release} in one block`);
    }
    releases.set(value, release);
  }
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const where = lines[i + 1];
    if (lines[i] !== deleteHead || !where.startsWith(whereHead)) continue;
    const rest = where.slice(whereHead.length);
    if (column) {
      const match = rest.match(SCOPED_DELETE_REST);
      if (match && match[2] === RELEASE_COLUMN) deleted.set(match[1].replace(/''/g, "'"), Number(match[3]));
    } else {
      const match = rest.match(WHOLE_DELETE_REST);
      if (match) deleted.set('', Number(match[1]));
    }
  }
  for (const [value, release] of releases) {
    const label = `${table}${column ? ` (${value})` : ''}`;
    if (release > FIRST_RELEASE && deleted.get(value) !== release) {
      problems.push(`${label} is seeded as release ${release}, but the block does not delete its rows of older releases: ${olderReleasesDelete({ table, release, scope: column ? value : null }).replaceAll('\n', '')}`);
    }
    if (release < FIRST_RELEASE) problems.push(`${label} is seeded as release ${release}, before the first`);
  }
  for (const [value, release] of deleted) {
    if (releases.get(value) !== release) {
      problems.push(`the block deletes ${table}${column ? ` (${value})` : ''} rows older than release ${release}, which it does not seed`);
    }
  }
  return { rows, releases, problems };
}

/** The scope column's value in a row's VALUES list, unquoted; null when it is not a quoted string. */
function scopeValue(values, at) {
  const items = [];
  let rest = values;
  while (rest.length) {
    const match = rest.match(/^(?:'((?:[^']|'')*)'|ARRAY\[[^\]]*\](?:::text\[\])?|[^,]*)(?:, |$)/);
    if (!match || match[0] === '') break;
    items.push(match[0].startsWith("'") ? match[1].replace(/''/g, "'") : null);
    rest = rest.slice(match[0].length);
  }
  return items[at] ?? null;
}

/**
 * A marked region's stamp and the body its digest covers, as every vocabulary generator writes them: the BEGIN
 * line carries `<n> rows, sha256:<16 hex>`, and the body starts after the line that says the digest is checked.
 * Null when the markers are missing; `{ malformed }` when the header is not that.
 */
export function readStampedRegion(text, region) {
  const beginAt = text.indexOf(region.begin);
  const endAt = text.indexOf(region.end);
  if (beginAt < 0 || endAt < beginAt) return null;
  const headerLine = text.slice(beginAt, text.indexOf('\n', beginAt));
  const stamp = headerLine.match(/(\d+) rows, sha256:([0-9a-f]+)/);
  const anchor = text.indexOf('CI verifies the digest above.', beginAt);
  if (!stamp || anchor < 0 || anchor > endAt) return { malformed: headerLine };
  const body = text.slice(text.indexOf('\n', anchor) + 1, endAt).replace(/\n$/, '');
  return { rows: Number(stamp[1]), digest: stamp[2], body, actual: createHash('sha256').update(body).digest('hex').slice(0, 16) };
}

/**
 * The blocks of a vocabulary's later releases, as the migrations after its first block hold them: each file with
 * the region's markers, in the order db-init runs them. `{ blocks: [{ file, rows, releases }], problems }`. The
 * digest a block's BEGIN marker carries is recomputed, and the releases must rise from one block to the next.
 */
export function laterReleaseBlocks({ root, table, region, first }) {
  const migrations = join(root, 'supabase', 'migrations');
  const problems = [];
  const blocks = [];
  let before = FIRST_RELEASE;
  for (const file of readdirSync(migrations).filter((name) => /^\d{4}_.*\.sql$/.test(name)).sort()) {
    if (file.slice(0, 4) <= first) continue;
    const text = readFileSync(join(migrations, file), 'utf8').replace(/\r\n/g, '\n');
    if (!text.includes(region.begin)) continue;
    const read = readStampedRegion(text, region);
    if (!read || read.malformed !== undefined) {
      problems.push(`${file}: the ${table} region's BEGIN marker carries no row-count/digest stamp, or its header is malformed`);
      continue;
    }
    if (read.actual !== read.digest) {
      problems.push(`${file}: the ${table} region has been edited since it was generated (declared sha256:${read.digest}, actual sha256:${read.actual})`);
    }
    const held = releaseBlockProblems({ table, body: read.body });
    problems.push(...held.problems.map((problem) => `${file}: ${problem}`));
    if (held.rows !== read.rows) problems.push(`${file}: the ${table} region declares ${read.rows} rows but ${held.rows} parsed`);
    const release = Math.max(...held.releases.values());
    if (!(release > before)) problems.push(`${file}: release ${release} of ${table} does not come after release ${before}`);
    before = release;
    blocks.push({ file, rows: held.rows, release, releases: held.releases });
  }
  // The generator's entries name each block on disk, and no other.
  const named = (LATER_RELEASES[table] ?? []).map((entry) => `${basename(entry.file)} release ${entry.release}`);
  const found = blocks.map((block) => `${block.file} release ${block.release}`);
  if (LATER_RELEASES[table] && named.join() !== found.join()) {
    problems.push(`LATER_RELEASES.${table} names ${named.join(', ') || 'no later release'}, and the migrations hold ${found.join(', ') || 'none'}`);
  }
  return { blocks, problems };
}
