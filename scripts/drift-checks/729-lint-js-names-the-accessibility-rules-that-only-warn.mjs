import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 729. What the docs say of the dashboard's accessibility checks is what the code does. lint:js loads
// eslint-plugin-jsx-a11y pinned in scripts/lint/eslint-deps/, and docs/static-analysis.md's lint:js
// row names it and each rule A11Y_WARN (scripts/lint/eslint.config.mjs) lets only warn, and no other:
// a rule made an error leaves both lists together. The axe helper is where docs/testing.md says,
// with colour contrast off, and ACCESSIBILITY.md counts both checks as checks, not as gaps.
// -------------------------------------------------------------------------------------------------
const CONFIG = 'scripts/lint/eslint.config.mjs';
const DEPS = 'scripts/lint/eslint-deps/package.json';
const PAGE = 'docs/static-analysis.md';
const HELPER = 'frontend/src/test/axe.js';
const SHARED = 'sharedComponentsAxe.test.jsx';

export default function check() {
  const problems729 = [];
  const lf = (path) => read(path).replace(/\r\n/g, '\n');

  const warned = lf(CONFIG).match(/export const A11Y_WARN = Object\.freeze\(\[([^\]]*)\]\)/)?.[1];
  const rules = warned ? [...warned.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]) : [];
  if (!rules.length && !/export const A11Y_WARN = Object\.freeze\(\[\]\)/.test(lf(CONFIG))) {
    problems729.push(`could not read A11Y_WARN in ${CONFIG}, so this check is no longer checking anything`);
  }
  if (!/load\('eslint-plugin-jsx-a11y', 'lib\/index\.js'\)/.test(lf('scripts/lint/load-eslint.mjs'))) {
    problems729.push('scripts/lint/load-eslint.mjs does not load eslint-plugin-jsx-a11y');
  }
  if (!/^\s*"eslint-plugin-jsx-a11y": "\d+\.\d+\.\d+",$/m.test(lf(DEPS))) problems729.push(`${DEPS} does not pin eslint-plugin-jsx-a11y to one version`);

  const row = lf(PAGE).split('\n').find((line) => line.startsWith('| `lint:js` |')) ?? '';
  if (!row.includes('`eslint-plugin-jsx-a11y`')) problems729.push(`${PAGE}'s lint:js row does not name eslint-plugin-jsx-a11y`);
  const named = [...row.matchAll(/`((?:click|label|no|aria|alt|anchor|role|interactive|mouse|tabindex|heading|html|iframe|img|media|autocomplete|scope)-[a-z-]+)`/g)].map((m) => m[1]);
  for (const rule of rules) if (!named.includes(rule)) problems729.push(`${PAGE}'s lint:js row does not name ${rule}, which only warns`);
  for (const rule of named) if (!rules.includes(rule)) problems729.push(`${PAGE}'s lint:js row names ${rule} as warning, and ${CONFIG} makes it an error`);

  if (!allFiles.includes(HELPER)) problems729.push(`${HELPER} is missing`);
  else {
    const helper = lf(HELPER);
    if (!/'color-contrast': \{ enabled: false \}/.test(helper)) problems729.push(`${HELPER} does not turn colour contrast off, which jsdom cannot judge`);
    if (!/export async function expectNoAxeViolations\(/.test(helper)) problems729.push(`${HELPER} does not export expectNoAxeViolations()`);
  }
  if (!lf('docs/testing.md').includes('src/test/axe.js')) problems729.push('docs/testing.md does not name src/test/axe.js');

  const statement = lf('ACCESSIBILITY.md');
  const checked = statement.slice(statement.indexOf('## What is checked'), statement.indexOf('## Known gaps'));
  for (const name of ['`eslint-plugin-jsx-a11y`', `\`${SHARED}\``]) {
    if (!checked.includes(name)) problems729.push(`ACCESSIBILITY.md's What is checked does not name ${name}`);
  }
  if (/There is no\s+`eslint-plugin-jsx-a11y`/.test(statement)) problems729.push('ACCESSIBILITY.md still says the lint has no eslint-plugin-jsx-a11y');

  if (problems729.length) {
    fail("the docs and the dashboard's accessibility checks disagree:\n" + problems729.map((p) => `        ${p}`).join('\n'));
  } else {
    pass(`lint:js runs jsx-a11y's recommended rules, ${rules.length} only warning as ${PAGE} names them, and ${HELPER} runs axe as docs/testing.md and ACCESSIBILITY.md say`);
  }
}
