/**
 * The IDTA submodel templates seeded in `idta_template_elements`: which they are, and the marked block
 * the rows are written in. A template's JSON is read into one row per element by
 * frontend/src/utils/submodelTemplate.js, the reader the Templates tab's Add Template uses too, so a
 * seeded template and a site's are read by the same rules.
 *
 * scripts/generate-idta-template.mjs writes the blocks and scripts/check-idta-seed-sync.mjs verifies
 * them. Nothing here reads the network or a file, so scripts/lib/idta-template.test.mjs can hold it to
 * its rules with a small synthetic template.
 *
 * A TEMPLATE IS A FILE PLUS ONE LINE of TEMPLATES: the JSON in scripts/vocabularies/ (made with
 * `generate-idta-template.mjs --vendor`, below) and its entry. `since` is the migration whose block
 * seeds it. A block is written only while its migration is unreleased, as the OPC UA blocks are
 * (scripts/lib/opcua-seed-blocks.mjs): after the release it is only verified, so the next template
 * goes in a new migration's block, with a BLOCKS entry and a marker pair of its own.
 *
 * NO DICTIONARY TEXT. A template cites IEC CDD and ECLASS for most of its concepts, and its file
 * carries their definitions as ConceptDescriptions. An element's description can quote one too. Those
 * texts are the dictionaries', not IDTA's, so a vendored file holds none of them:
 * `withoutDictionaryText()` takes them out, and a file that still has one is refused. The identifiers
 * stay, because an identifier is only a value.
 */
import { DIGEST_ANCHOR, digestOf, sqlString } from './opcua-seed-blocks.mjs';
import { dictionaryConcepts, quotedDefinitions, withoutDictionaryText } from '../../frontend/src/utils/submodelTemplate.js';

export {
  CARDINALITIES, MODEL_TYPES, dictionaryConcepts, englishText, quotedDefinitions, semanticIdType, templateRows,
  withoutDictionaryText,
} from '../../frontend/src/utils/submodelTemplate.js';

/**
 * The templates, in the order their rows are written. `name` and `number` are IDTA's, `version` the
 * bug-fix release of the pinned file. `samples` are texts the file uses as a filler where a
 * definition would be.
 */
export const TEMPLATES = [
  { file: 'scripts/vocabularies/idta-02006-3-0-3-digital-nameplate.json', sha256: '25ff717b34183f9fc572eae8d42ac05e3533fe4e9dd9d87560188a7e8c383c1f', name: 'Digital Nameplate', number: 'IDTA 02006', version: '3.0.3', since: '0320' },
  { file: 'scripts/vocabularies/idta-02017-1-0-1-asset-interfaces-description.json', sha256: 'f1fdfe4c253512a8a5169b5acd2774c52890b614a3e24c697934937e5915e0dc', name: 'Asset Interfaces Description', number: 'IDTA 02017', version: '1.0.1', since: '0320', samples: ['Current counter value'] },
  { file: 'scripts/vocabularies/idta-02002-1-0-4-contact-information.json', sha256: 'ffe399d712636a0d40fd6b73fab6bf281e4815351451f35c4cfedf305e525d4c', name: 'Contact Information', number: 'IDTA 02002', version: '1.0.4', since: '0324' },
];

export const BLOCKS = [
  { since: '0320', file: 'supabase/migrations/0320_an_idta_template_is_seeded_with_its_nested_elements.sql' },
  { since: '0324', file: 'supabase/migrations/0324_a_nameplate_holds_the_manufacturer_s_address_and_order_code.sql' },
];

/** The marked region of a block's file. The pair appears once in it. */
export const REGION = {
  label: 'idta_template_elements',
  begin: '-- >>> BEGIN GENERATED idta_template_elements',
  end: '-- <<< END GENERATED idta_template_elements',
};

/** The columns of a row, in the order the table declares them after the template's own four. */
export const COLUMNS = [
  'path', 'parent_path', 'ordinal', 'id_short', 'model_type', 'value_type', 'semantic_id', 'semantic_id_type',
  'supplemental_semantic_ids', 'cardinality', 'definition', 'example_value',
];
export const TEMPLATE_COLUMNS = ['template_id', 'template_name', 'template_number', 'template_version'];

/** JSON with two spaces, which is how IDTA's newer files are written. */
const written = (environment) => JSON.stringify(environment, null, 2);

/**
 * The text to vendor for a template's downloaded one. A file with no dictionary text is kept byte for
 * byte. Otherwise it is written again without it. `reformatted` says that upstream's layout is not this
 * one, so the copy's diff against upstream is more than the texts that were taken out.
 */
export function vendoredText(text) {
  const environment = JSON.parse(text);
  if (dictionaryConcepts(environment).length === 0 && quotedDefinitions(environment).length === 0) return { text, reformatted: false };
  return { text: written(withoutDictionaryText(environment)), reformatted: written(environment) !== text };
}

const sqlValue = (column, value) => {
  if (column === 'supplemental_semantic_ids') return `ARRAY[${value.map(sqlString).join(', ')}]::text[]`;
  if (value === null) return 'NULL';
  return column === 'ordinal' ? String(value) : sqlString(value);
};

/**
 * A release as numbers, so two are put in order: 1.0.10 after 1.0.9, and 1.0 before 1.0.0. Null for a
 * version that is not numbers joined by dots. idta_template_release() (0354) is the same rule in the
 * database, which compares the arrays as this does.
 */
export const releaseOrder = (version) =>
  (/^\d{1,9}(\.\d{1,9})*$/.test(String(version)) ? String(version).split('.').map(Number) : null);

/** Whether release `a` comes before release `b`. Null when either is not a release releaseOrder() reads. */
export function releaseBefore(a, b) {
  const [x, y] = [releaseOrder(a), releaseOrder(b)];
  if (!x || !y) return null;
  for (let at = 0; at < Math.min(x.length, y.length); at += 1) {
    if (x[at] !== y[at]) return x[at] < y[at];
  }
  return x.length < y.length;
}

/**
 * The statement that seeds one template, a row to a line so a regeneration is a clean diff. A row is
 * rewritten only where something differs: db-init replays the file on every boot, and a settled
 * database should write nothing. The columns are cast, since one that is NULL in every row has no type.
 *
 * A later release of a template a released block seeds (`revises`) is the same statement, then a DELETE
 * of the rows of an earlier release: the elements it had and this one has not. An earlier block's replay
 * writes none of its rows again, because idta_template_element_as_released() (0354) skips a row of a
 * release older than the one the table holds.
 */
export function templateStatement(template, { templateId, rows }) {
  const own = [templateId, template.name, template.number, template.version].map(sqlString).join(', ');
  const updated = [...TEMPLATE_COLUMNS, ...COLUMNS].filter((column) => !['template_id', 'path'].includes(column));
  const table = 'idta_template_elements';
  const cast = (column) => (column === 'ordinal' ? 'e.ordinal::integer' : column === 'supplemental_semantic_ids' ? `e.${column}` : `e.${column}::text`);
  return `INSERT INTO public.${table} (${[...TEMPLATE_COLUMNS, ...COLUMNS].join(', ')})\n` +
    `SELECT ${own},\n` +
    `       ${COLUMNS.map(cast).join(', ')}\n` +
    `  FROM (VALUES\n` +
    rows.map((row) => `(${COLUMNS.map((column) => sqlValue(column, row[column])).join(', ')})`).join(',\n') + '\n' +
    `  ) AS e (${COLUMNS.join(', ')})\n` +
    `ON CONFLICT (template_id, path) DO UPDATE SET\n` +
    updated.map((column) => `  ${column} = EXCLUDED.${column}`).join(',\n') + '\n' +
    ` WHERE (${updated.map((column) => `${table}.${column}`).join(', ')})\n` +
    `       IS DISTINCT FROM (${updated.map((column) => `EXCLUDED.${column}`).join(', ')});` +
    (template.revises
      ? `\nDELETE FROM public.${table}\n` +
        ` WHERE template_id = ${sqlString(templateId)}\n` +
        `   AND public.idta_template_release(template_version) < public.idta_template_release(${sqlString(template.version)});`
      : '');
}

/**
 * What each block holds, in BLOCKS order: `{ block, header, body, rows }`. `read(template)` answers a
 * template's `{ templateId, rows }`.
 *
 * A LATER RELEASE OF A SEEDED TEMPLATE is a file plus one line too: an entry of its own, in the block of the
 * migration that brings it, with `revises` the version of the entry before it, which stays as it is. Its
 * version must be a later release (releaseOrder()), and its block a later one. Two entries for one template
 * that do not say so would each rewrite the other's rows on every boot, so they stop the build.
 * supabase/README.md, "A seeded row takes a later release", is the rule.
 */
export function planBlocks({ read, templates = TEMPLATES, blocks = BLOCKS }) {
  for (const { since, file } of templates) {
    if (!blocks.some((block) => block.since === since)) throw new Error(`${file} is seeded by block ${since}, which BLOCKS does not list`);
  }
  // The latest release of each template so far, by its id, and the block that seeds it.
  const seededBy = new Map();
  return blocks.map((block, at) => {
    const own = templates.filter(({ since }) => since === block.since).map((template) => ({ template, read: read(template) }));
    for (const { template, read: { templateId } } of own) {
      const earlier = seededBy.get(templateId);
      if (earlier && !template.revises) {
        throw new Error(`${template.file} and ${earlier.template.file} are the same template, ${templateId}. A later release names the one it revises: revises: '${earlier.template.version}'`);
      }
      if (!earlier && template.revises) {
        throw new Error(`${template.file} revises ${template.revises} of ${templateId}, which no earlier block seeds`);
      }
      if (earlier) {
        if (earlier.at === at) throw new Error(`${template.file} and ${earlier.template.file} are two releases of ${templateId} in one block`);
        if (template.revises !== earlier.template.version) {
          throw new Error(`${template.file} revises ${template.revises}, but the release before it is ${earlier.template.version}`);
        }
        if (releaseBefore(earlier.template.version, template.version) !== true) {
          throw new Error(`${template.file} is ${template.version}, which is not a later release than ${earlier.template.version}`);
        }
      }
      seededBy.set(templateId, { template, at });
    }
    const body = own.map(({ template, read: made }) => templateStatement(template, made)).join('\n');
    const count = own.reduce((sum, { read: made }) => sum + made.rows.length, 0);
    const header =
      `${REGION.begin} -- ${count} rows, sha256:${digestOf(body)}\n` +
      `-- GENERATED by scripts/generate-idta-template.mjs from\n` +
      own.map(({ template }) => `--   ${template.file} (${template.number}, ${template.name} ${template.version})\n`).join('') +
      `-- Do not edit these rows by hand: change the script and re-run it. ${DIGEST_ANCHOR}`;
    return { block, header, body, rows: count };
  });
}
