import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FIRST_RELEASE, LATER_RELEASES, VOCABULARIES, laterReleaseBlocks, olderReleasesDelete, releaseBlockProblems, releaseChain,
  releaseRowStatement, sqlString,
} from './vocabulary-release.mjs';
import { BLOCKS, digestOf, planBlocks } from './opcua-seed-blocks.mjs';

// -------------------------------------------------------------------------------------------------
// A seeded vocabulary row takes a later release (0370): a release names the one it revises, its block names
// the release on every row and deletes its scope's older rows, and a seed-sync check holds the block to that.
// The fixture test-harness/fixtures/vocabulary-revision.sql is what the db lane replays as a fresh boot and a
// second one (test_a_seeded_vocabulary_row_takes_a_later_release.py).
// -------------------------------------------------------------------------------------------------
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE = 'test-harness/fixtures/vocabulary-revision.sql';
const SPEC = 'OPC 99999 Fixture';
const NS = 'nsu=http://example.com/aber/fixture/0370/;i=';
const FIRST = { since: '0002', file: 'supabase/migrations/0002_seed_data.sql' };
/** A made-up migration's path: the tests' later releases are seeded by numbers no migration has yet. */
const madeUp = (name) => `supabase/migrations/${name}`;

/** A row as a released OPC UA block writes it: no column list, no release (the generator's form, frozen). */
const releasedOpcuaRow = ([name, id, description, datatype, unit]) =>
  `INSERT INTO public.opcua_vocabulary VALUES (${[sqlString(name), sqlString(SPEC), sqlString(`${NS}${id}`), sqlString(description),
    sqlString(datatype), unit ? sqlString(unit) : 'NULL', sqlString(`${NS}${id}`)].join(', ')})\n` +
  `ON CONFLICT (companion_spec, name) DO UPDATE SET\n` +
  `  node_id     = EXCLUDED.node_id,\n` +
  `  description = EXCLUDED.description,\n` +
  `  datatype    = EXCLUDED.datatype,\n` +
  `  unit        = EXCLUDED.unit,\n` +
  `  semantic_id = EXCLUDED.semantic_id;`;

const opcuaRow = (release, spec = SPEC, ns = NS) => ([name, id, description, datatype, unit]) => releaseRowStatement({
  table: 'opcua_vocabulary',
  columns: ['name', 'companion_spec', 'node_id', 'description', 'datatype', 'unit', 'semantic_id'],
  values: [sqlString(name), sqlString(spec), sqlString(`${ns}${id}`), sqlString(description), sqlString(datatype),
    unit ? sqlString(unit) : 'NULL', sqlString(`${ns}${id}`)],
  release,
});

const mtconnectRow = (release) => ([kind, name, category, description]) => releaseRowStatement({
  table: 'mtconnect_vocabulary',
  columns: ['kind', 'name', 'category', 'semantic_id', 'description'],
  values: [sqlString(kind), sqlString(name), category ? sqlString(category) : 'NULL',
    sqlString(`https://aber.local/semantics/mtconnect/v2.0/${kind === 'UNIT' ? 'Unit' : 'DataItemType'}/${name}`),
    description ? sqlString(description) : 'NULL'],
  keep: ['semantic_id'],
  release,
});

/**
 * The made-up releases the db lane replays. A made-up companion specification's three: 2 drops Beta, adds Delta
 * and says more of Alpha; 3 adds Epsilon. A made-up later release of a real specification (Machinery) and of
 * the whole MTConnect vocabulary, so the real released blocks can be replayed over them.
 */
const ALPHA = ['Alpha', 9001, 'The first point.', 'Double', 'MILLIMETER'];
const RELEASES = [
  ['opcua 1', [ALPHA, ['Beta', 9002, 'The second point.', 'String', null], ['Gamma', 9003, 'The third point.', 'Boolean', null]]
    .map(releasedOpcuaRow).join('\n')],
  ['opcua 2', [...[['Alpha', 9001, 'The first point, measured along the axis.', 'Double', 'MILLIMETER'],
    ['Gamma', 9003, 'The third point.', 'Boolean', null], ['Delta', 9004, 'The fourth point.', 'Int32', 'COUNT']].map(opcuaRow(2)),
  olderReleasesDelete({ table: 'opcua_vocabulary', release: 2, scope: SPEC })].join('\n')],
  ['opcua 3', [...[['Alpha', 9001, 'The first point, measured along the axis.', 'Double', 'MILLIMETER'],
    ['Gamma', 9003, 'The third point.', 'Boolean', null], ['Delta', 9004, 'The fourth point.', 'Int32', 'COUNT'],
    ['Epsilon', 9005, 'The fifth point.', 'String', null]].map(opcuaRow(3)),
  olderReleasesDelete({ table: 'opcua_vocabulary', release: 3, scope: SPEC })].join('\n')],
  ['machinery 2', [opcuaRow(2, 'OPC 40001 Machinery', 'nsu=http://opcfoundation.org/UA/Machinery/;i=')(
    ['Manufacturer', 6001, 'Name of the machine manufacturer, as a fixture of a later release says it.', 'LocalizedText', null]),
  olderReleasesDelete({ table: 'opcua_vocabulary', release: 2, scope: 'OPC 40001 Machinery' })].join('\n')],
  ['mtconnect 2', [...[['DATA_ITEM_TYPE', 'POSITION', 'SAMPLE', 'A point along an axis, as a fixture of a later release says it.'],
    ['UNIT', 'MILLIMETER', null, null]].map(mtconnectRow(2)),
  olderReleasesDelete({ table: 'mtconnect_vocabulary', release: 2 })].join('\n')],
  ['mtconnect 3', [...[['DATA_ITEM_TYPE', 'POSITION', 'SAMPLE', 'A point along an axis, as a fixture of a later release says it.'],
    ['UNIT', 'MILLIMETER', null, null], ['DATA_ITEM_TYPE', 'FIXTURE_LEVEL', 'SAMPLE', 'A made-up type release 3 adds.']].map(mtconnectRow(3)),
  olderReleasesDelete({ table: 'mtconnect_vocabulary', release: 3 })].join('\n')],
];

const fixture = () => RELEASES.map(([name, body]) => `-- >>> RELEASE ${name}\n${body}\n`).join('');

test('a later release names the release it revises, a greater number, in a migration that runs later', () => {
  const later = { release: 2, revises: 1, since: '0400', file: madeUp('0400_a_fix.sql') };
  assert.deepEqual(releaseChain([later], { what: 't', first: FIRST }).map((entry) => entry.release), [1, 2]);
  assert.throws(() => releaseChain([{ ...later, revises: undefined }], { what: 't', first: FIRST }), /names no release it revises.*revises: 1/);
  assert.throws(() => releaseChain([{ ...later, revises: 2, release: 3 }], { what: 't', first: FIRST }), /revises 2, but the release before it is 1/);
  assert.throws(() => releaseChain([{ ...later, release: 1 }], { what: 't', first: FIRST }), /not a greater number/);
  assert.throws(() => releaseChain([{ ...later, since: '0002', file: madeUp('0002_x.sql') }], { what: 't', first: FIRST }), /does not run after 0002/);
  assert.throws(() => releaseChain([{ ...later, file: madeUp('0401_a_fix.sql') }], { what: 't', first: FIRST }), (error) => error.message.endsWith(`0401_a_fix.sql, which is not migration ${later.since}`));
  // An unreleased block edited on a database that holds its release takes the next number, revising the same.
  assert.deepEqual(releaseChain([{ ...later, release: 3 }], { what: 't', first: FIRST }).at(-1).release, 3);
});

test('a row of a later release names its release, and a conflict writes only what differs', () => {
  const statement = opcuaRow(2)(ALPHA);
  assert.match(statement, /^INSERT INTO public\.opcua_vocabulary \(name, companion_spec, node_id, description, datatype, unit, semantic_id, seed_release\) VALUES \('Alpha', 'OPC 99999 Fixture', .*, 2\)$/m);
  assert.match(statement, /^ON CONFLICT \(companion_spec, name\) DO UPDATE SET node_id = EXCLUDED\.node_id, .*, seed_release = EXCLUDED\.seed_release$/m);
  assert.match(statement, /^ WHERE \(opcua_vocabulary\.node_id, .*opcua_vocabulary\.seed_release\) IS DISTINCT FROM \(EXCLUDED\.node_id, .*EXCLUDED\.seed_release\);$/m);
  const kept = mtconnectRow(2)(['UNIT', 'MILLIMETER', null, null]);
  assert.doesNotMatch(kept.split('\n')[1], /semantic_id/, 'a conflict leaves the MTConnect semantic_id as it is');
  assert.throws(() => releaseRowStatement({ table: 'vda5050_vocabulary', columns: ['name'], values: [], release: 2 }), /0 values for 1 columns/);
});

test('the DELETE takes its scope only: a companion specification, or the whole table', () => {
  assert.equal(olderReleasesDelete({ table: 'opcua_vocabulary', release: 2, scope: "OPC 1 It's" }),
    "DELETE FROM public.opcua_vocabulary\n WHERE companion_spec = 'OPC 1 It''s' AND seed_release < 2;");
  assert.equal(olderReleasesDelete({ table: 'iso22400_vocabulary', release: 3 }), 'DELETE FROM public.iso22400_vocabulary\n WHERE seed_release < 3;');
  assert.throws(() => olderReleasesDelete({ table: 'opcua_vocabulary', release: 2 }), /scope is companion_spec/);
  assert.throws(() => olderReleasesDelete({ table: 'vda5050_vocabulary', release: 2, scope: 'x' }), /scope is the whole table/);
  assert.deepEqual(Object.keys(VOCABULARIES).sort(), ['ashrae223_vocabulary', 'iso22400_vocabulary', 'mtconnect_vocabulary',
    'opcua_vocabulary', 'qudt_quantity_kinds', 'vda5050_vocabulary']);
});

test('a block of a later release must delete its scope\'s older rows, and name one release a scope', () => {
  const body = RELEASES.find(([name]) => name === 'opcua 3')[1];
  const held = releaseBlockProblems({ table: 'opcua_vocabulary', body });
  assert.deepEqual([held.rows, [...held.releases], held.problems], [4, [[SPEC, 3]], []]);
  const withoutDelete = body.slice(0, body.indexOf('\nDELETE'));
  assert.match(releaseBlockProblems({ table: 'opcua_vocabulary', body: withoutDelete }).problems.join(), /does not delete its rows of older releases/);
  const mixed = `${opcuaRow(2)(ALPHA)}\n${body}`;
  assert.match(releaseBlockProblems({ table: 'opcua_vocabulary', body: mixed }).problems.join(), /seeded as release 3 and as 2 in one block|as release 2 and as 3 in one block/);
  const strayDelete = `${opcuaRow(1)(ALPHA)}\n${olderReleasesDelete({ table: 'opcua_vocabulary', release: 2, scope: SPEC })}`;
  assert.match(releaseBlockProblems({ table: 'opcua_vocabulary', body: strayDelete }).problems.join(), /deletes .* older than release 2, which it does not seed/);
  // Release 1, named by a block written since the rule, deletes nothing.
  assert.deepEqual(releaseBlockProblems({ table: 'opcua_vocabulary', body: opcuaRow(1)(ALPHA) }).problems, []);
  const whole = RELEASES.find(([name]) => name === 'mtconnect 2')[1];
  assert.deepEqual(releaseBlockProblems({ table: 'mtconnect_vocabulary', body: whole }).problems, []);
});

test('a seed-sync check finds a later release\'s block in a migration after the first, and holds it to the rule', () => {
  const root = mkdtempSync(join(tmpdir(), 'aber-0370-'));
  try {
    mkdirSync(join(root, 'supabase', 'migrations'), { recursive: true });
    const region = { begin: '-- >>> BEGIN GENERATED mtconnect_vocabulary', end: '-- <<< END GENERATED mtconnect_vocabulary' };
    const path = (file) => join(root, 'supabase', 'migrations', file);
    const write = (file, body) => writeFileSync(path(file),
      `-- a migration\n${region.begin} -- MTConnect 2.8, release 2, 2 rows, sha256:${digestOf(body)}\n` +
      `-- CI verifies the digest above.\n${body}\n${region.end}\n`);
    const body = RELEASES.find(([name]) => name === 'mtconnect 2')[1];
    write('0002_seed_data.sql', 'not read');
    write('0400_a_fix.sql', body);
    const found = laterReleaseBlocks({ root, table: 'mtconnect_vocabulary', region, first: '0002' });
    assert.deepEqual(found.blocks.map((block) => [block.file, block.release, block.rows]), [['0400_a_fix.sql', 2, 2]]);
    assert.match(found.problems.join(), /LATER_RELEASES\.mtconnect_vocabulary names no later release, and the migrations hold 0400_a_fix\.sql release 2/);
    writeFileSync(path('0400_a_fix.sql'), readFileSync(path('0400_a_fix.sql'), 'utf8').replace(`'POSITION'`, `'POSITIONS'`));
    assert.match(laterReleaseBlocks({ root, table: 'mtconnect_vocabulary', region, first: '0002' }).problems.join(), /edited since it was generated/);
    write('0400_a_fix.sql', body.slice(0, body.indexOf('\nDELETE')));
    assert.match(laterReleaseBlocks({ root, table: 'mtconnect_vocabulary', region, first: '0002' }).problems.join(), /does not delete its rows of older releases/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('no vocabulary takes a later release yet, and every generator\'s list is here', () => {
  assert.deepEqual(LATER_RELEASES, { mtconnect_vocabulary: [], qudt_quantity_kinds: [], ashrae223_vocabulary: [], vda5050_vocabulary: [] });
  assert.equal(FIRST_RELEASE, 1);
});

test('an OPC UA block of a later release ends each revised specification with its DELETE', () => {
  const blocks = [...BLOCKS, { since: '0400', file: madeUp('0400_a_fix.sql') }];
  const row = (spec, name, since, release) => ({ spec, group: 'Machine', since, release, statement: `-- ${spec} ${name} ${release}` });
  const rows = [row('A', 'one', undefined, 1), row('A', 'one', '0400', 2), row('A', 'two', '0400', 2), row('B', 'one', '0400', 1)];
  const plans = planBlocks({ rows, groups: new Map([['Machine', null]]), generatedSpecs: ['A', 'B'], blocks });
  assert.equal(plans.at(-1).vocabulary.body, [
    '-- A one 2', '-- A two 2', olderReleasesDelete({ table: 'opcua_vocabulary', release: 2, scope: 'A' }), '-- B one 1',
  ].join('\n'));
  assert.equal(plans.at(-1).vocabulary.rows, 3, 'the header counts rows, not the DELETE');
  assert.doesNotMatch(plans[0].vocabulary.body, /DELETE/);
});

test('the fixture the db lane replays is the one the rule writes now', () => {
  const path = join(ROOT, FIXTURE);
  // ABER_WRITE_FIXTURE=1 writes it again, after a deliberate change to the statements.
  if (process.env.ABER_WRITE_FIXTURE === '1') writeFileSync(path, fixture(), 'utf8');
  assert.equal(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), fixture());
  // Release 1 is the released form: the generator's own rows in 0002 have it.
  const seed = readFileSync(join(ROOT, 'supabase', 'migrations', '0002_seed_data.sql'), 'utf8').replace(/\r\n/g, '\n');
  const shape = (statement) => statement.replace(/\('(?:[^']|'')*'|, '(?:[^']|'')*'|, NULL/g, '');
  const released = seed.slice(seed.indexOf('INSERT INTO public.opcua_vocabulary VALUES'));
  const end = 'semantic_id = EXCLUDED.semantic_id;';
  assert.equal(shape(releasedOpcuaRow(ALPHA)), shape(released.slice(0, released.indexOf(end) + end.length)));
});
