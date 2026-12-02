import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compare, lastDefinition, problems, ROOT } from './lib.mjs';

// 208. A derived metric's inputs, SQL and JavaScript (0336). derivation_input_names() names a kind's
// inputs for the schema checks and the export of values; derivationInputs() in utils/derivedMetric.js
// names them for the schema editor's own checks and for how much History reads. Two lists that differ
// are a schema the editor passes and the database refuses, or the reverse. Each arm of the SQL CASE is
// read from the function's last body and applied, in order, to examples of every kind DERIVATION_KINDS
// offers, and of a kind neither knows. A kind with no example here fails: add one.
const EXAMPLES = {
  counter_rate: [{ kind: 'counter_rate', input: 'Controller/PART_COUNT' }],
  time_in_state: [{ kind: 'time_in_state', input: 'Controller/EXECUTION', states: ['ACTIVE', 'READY'] }],
  sum: [
    { kind: 'sum', inputs: [{ metric: 'Power/A', sign: 1 }, { metric: 'Power/B', sign: 1 }, { metric: 'Power/C', sign: -1 }] },
    { kind: 'sum', inputs: [{ metric: 'Power/B', sign: -1 }, { metric: 'Power/A', sign: 1 }] },
  ],
};

// The arms the function's CASE is written in: a kind whose inputs are a list of objects, read in order,
// and a key that holds the one input of any other kind.
const LIST_ARM = /WHEN p_derivation ->> 'kind' = '([a-z_]+)' THEN\s+ARRAY\(SELECT e\.i ->> '([a-z_]+)'\s+FROM jsonb_array_elements\(CASE WHEN jsonb_typeof\(p_derivation -> '([a-z_]+)'\) = 'array'\s+THEN p_derivation -> '\3' ELSE '\[\]'::jsonb END\)\s+WITH ORDINALITY AS e\(i, ord\)\s+ORDER BY e\.ord\)/y;
const ONE_ARM = /WHEN p_derivation ->> '([a-z_]+)' IS NOT NULL THEN ARRAY\[p_derivation ->> '\1'\]/y;
const ARM_START = "WHEN p_derivation ->> '";

export default async function check() {
  const fn = lastDefinition('CREATE OR REPLACE FUNCTION public.derivation_input_names(', '$$;', 'derivation_input_names()');
  const { DERIVATION_KINDS, derivationInputs } = await import(pathToFileURL(join(ROOT, 'frontend/src/utils/derivedMetric.js')).href);
  if (!fn) return;

  const arms = [];
  for (let at = fn.body.indexOf(ARM_START); at >= 0; at = fn.body.indexOf(ARM_START, at + ARM_START.length)) {
    LIST_ARM.lastIndex = at;
    ONE_ARM.lastIndex = at;
    const list = LIST_ARM.exec(fn.body);
    const one = list ? null : ONE_ARM.exec(fn.body);
    if (list) arms.push({ kind: list[1], key: list[2], from: list[3] });
    else if (one) arms.push({ key: one[1] });
    else problems.push(`derivationInputs: an arm of derivation_input_names() (${fn.file}) this check cannot read: "${fn.body.slice(at, at + 60).replace(/\s+/g, ' ')}…". Teach it the arm's shape.`);
  }
  if (!/ELSE ARRAY\[\]::text\[\]\s+END/.test(fn.body)) {
    problems.push(`derivationInputs: derivation_input_names() (${fn.file}) has no empty list for a definition no arm names -- the file's shape changed`);
  }
  if (arms.length === 0) {
    problems.push(`derivationInputs: no arm found in derivation_input_names() (${fn.file}), so this check is checking nothing`);
    return;
  }

  /** What the function answers for `d`, as its CASE does: the first arm that applies, else none. */
  const sqlInputs = (d) => {
    if (d === null || d === undefined) return [];
    for (const arm of arms) {
      if (arm.kind !== undefined) {
        if (d.kind !== arm.kind) continue;
        return Array.isArray(d[arm.from]) ? d[arm.from].map((e) => e?.[arm.key] ?? null) : [];
      }
      if (d[arm.key] !== null && d[arm.key] !== undefined) return [String(d[arm.key])];
    }
    return [];
  };

  const kinds = DERIVATION_KINDS.map((k) => k.id);
  for (const kind of kinds) {
    if (!EXAMPLES[kind]) problems.push(`derivationInputs: DERIVATION_KINDS offers ${kind}, and this check has no example of it. Add one, as the catalogue's CHECK shapes it.`);
  }
  for (const kind of Object.keys(EXAMPLES)) {
    if (!kinds.includes(kind)) problems.push(`derivationInputs: this check has examples of ${kind}, which DERIVATION_KINDS does not offer. Remove them.`);
  }
  const cases = [
    ...kinds.flatMap((kind) => (EXAMPLES[kind] ?? []).map((d, i) => [`a ${kind} (example ${i + 1})`, d, true])),
    ['a definition of a kind neither knows, with an input', { kind: 'no_such_kind', input: 'Controller/PART_COUNT' }, false],
    ['a definition of a kind neither knows, with none', { kind: 'no_such_kind' }, false],
    ['no definition', null, false],
  ];
  for (const [what, definition, names] of cases) {
    const js = derivationInputs(definition);
    compare('derivationInputs', `the inputs of ${what} in the dashboard and in derivation_input_names() (${fn.file})`, JSON.stringify(js), JSON.stringify(sqlInputs(definition)));
    // A kind both sides read nothing of would agree, and say nothing.
    if (names && js.length === 0) problems.push(`derivationInputs: neither side names an input of ${what}`);
  }
}
