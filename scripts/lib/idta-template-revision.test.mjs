import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planBlocks, releaseBefore, releaseOrder, templateRows } from './idta-template.mjs';
import { rowsOf, splitStatements } from './idta-template-rows.mjs';

// -------------------------------------------------------------------------------------------------
// A later release of a seeded template (0354): an entry that names the release it revises, in a later
// block, whose statement deletes the earlier releases' rows; and the made-up template whose three releases
// test-harness/fixtures/idta-template-revision.sql seeds, which the db lane replays as a fresh boot and a
// second one (test_a_seeded_template_takes_a_later_release.py).
// -------------------------------------------------------------------------------------------------
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE = 'test-harness/fixtures/idta-template-revision.sql';
const TEMPLATE_ID = 'https://example.com/aber/fixture/0354/Template';

const reference = (value) => ({ type: 'ExternalReference', keys: [{ type: 'GlobalReference', value }] });
const cardinality = (value) => ({ kind: 'TemplateQualifier', type: 'SMT/Cardinality', valueType: 'xs:string', value });
const property = (idShort, more = {}) => ({
  idShort, modelType: 'Property', valueType: 'xs:string', semanticId: reference(`urn:aber:fixture:0354:${idShort}`),
  qualifiers: [cardinality('One')], ...more,
});
const environment = (elements) => ({
  submodels: [{ idShort: 'Fixture', kind: 'Template', semanticId: reference(TEMPLATE_ID), submodelElements: elements }],
  conceptDescriptions: [],
});

/** The made-up template's three releases. 1.0.1 drops Serial, adds Label and says more of Name; 1.0.2 adds Note. */
const RELEASES = {
  '1.0.0': environment([
    property('Name', { description: [{ language: 'en', text: 'The name.' }] }),
    property('Serial', { qualifiers: [cardinality('ZeroToOne')] }),
    { idShort: 'Address', modelType: 'SubmodelElementCollection', semanticId: reference('urn:aber:fixture:0354:Address'),
      qualifiers: [cardinality('One')], value: [property('Street')] },
  ]),
  '1.0.1': environment([
    property('Name', { description: [{ language: 'en', text: 'The name the maker gives it.' }] }),
    { idShort: 'Address', modelType: 'SubmodelElementCollection', semanticId: reference('urn:aber:fixture:0354:Address'),
      qualifiers: [cardinality('One')], value: [property('Street')] },
    property('Label', { modelType: 'MultiLanguageProperty', valueType: undefined }),
  ]),
};
RELEASES['1.0.2'] = environment([...RELEASES['1.0.1'].submodels[0].submodelElements, property('Note', { qualifiers: [cardinality('ZeroToOne')] })]);

const BLOCKS = [
  { since: '9001', file: 'release.sql' },
  { since: '9002', file: 'first-fix.sql' },
  { since: '9003', file: 'second-fix.sql' },
];
const line = { name: 'Fixture Template', number: 'FIXTURE 0354' };
const TEMPLATES = [
  { ...line, file: 'fixture-1-0-0.json', version: '1.0.0', since: '9001' },
  { ...line, file: 'fixture-1-0-1.json', version: '1.0.1', since: '9002', revises: '1.0.0' },
  { ...line, file: 'fixture-1-0-2.json', version: '1.0.2', since: '9003', revises: '1.0.1' },
];
// `release` reads another release's file under the version an entry gives, for an entry that is wrong.
const read = (template) => templateRows(RELEASES[template.release ?? template.version]);
const plan = (templates = TEMPLATES, blocks = BLOCKS) => planBlocks({ read, templates, blocks });

/** The fixture as the generator writes it: each block's body, under a line that names its release. */
const fixture = () => plan().map(({ body }, at) => `-- >>> RELEASE ${TEMPLATES[at].version}\n${body}\n`).join('');

test('a release is put in order by its numbers, and a version that is not one decides nothing', () => {
  assert.deepEqual(releaseOrder('1.0.10'), [1, 0, 10]);
  assert.equal(releaseOrder('1.0-rc1'), null);
  assert.equal(releaseBefore('1.0.9', '1.0.10'), true);
  assert.equal(releaseBefore('1.9.9', '2'), true);
  assert.equal(releaseBefore('1.0', '1.0.0'), true);
  assert.equal(releaseBefore('1.0.1', '1.0.1'), false);
  assert.equal(releaseBefore('1.0.1', 'next'), null);
});

test('a later release is an entry of its own, whose statement deletes the earlier releases\' rows', () => {
  const [release, firstFix, secondFix] = plan();
  assert.doesNotMatch(release.body, /^DELETE/m, 'the first release deletes nothing');
  for (const [{ body }, version] of [[firstFix, '1.0.1'], [secondFix, '1.0.2']]) {
    const [statement] = splitStatements(body);
    assert.equal(rowsOf(statement).template[3], version);
    assert.ok(statement.endsWith(
      `DELETE FROM public.idta_template_elements\n WHERE template_id = '${TEMPLATE_ID}'\n` +
      `   AND public.idta_template_release(template_version) < public.idta_template_release('${version}');`));
  }
  assert.deepEqual(rowsOf(splitStatements(firstFix.body)[0]).rows.map((r) => r.path), ['Name', 'Address', 'Address.Street', 'Label']);
});

test('two entries for one template must say which is the later release, in a later block', () => {
  const [first, second] = TEMPLATES;
  const unnamed = { ...second, revises: undefined };
  assert.throws(() => plan([first, unnamed]), /fixture-1-0-1\.json and fixture-1-0-0\.json are the same template, .*revises: '1\.0\.0'/);
  assert.throws(() => plan([{ ...second, since: '9001' }, first]), /two releases of .* in one block|no earlier block seeds/);
  assert.throws(() => plan([first, { ...second, revises: '0.9' }]), /revises 0\.9, but the release before it is 1\.0\.0/);
  assert.throws(() => plan([first, { ...second, version: '0.9.9', release: '1.0.1', revises: '1.0.0' }]), /0\.9\.9, which is not a later release than 1\.0\.0/);
  assert.throws(() => plan([{ ...second, since: '9001' }]), /revises 1\.0\.0 of .*, which no earlier block seeds/);
});

test('the fixture the db lane replays is the one the generator writes now', () => {
  const path = join(ROOT, FIXTURE);
  // ABER_WRITE_FIXTURE=1 writes it again, after a deliberate change to the generator's statement.
  if (process.env.ABER_WRITE_FIXTURE === '1') writeFileSync(path, fixture(), 'utf8');
  assert.equal(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), fixture());
});
