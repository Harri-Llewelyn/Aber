import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 647. A table's cell that names another record draws it as a chip that opens it, as frontend/README.md's
// *Words and rules* says ("A label that could be a link is one"). What this can see is the usual way a
// cell names one: it looks the record up by id and prints its name, `{cells.find(...)?.cell_name}`,
// `{areaById.get(id)?.area_name}` or `{gatewayName.get(id)}`. Each such lookup written as a cell's text,
// not as a component's attribute (a RecordChip's `name`, a tooltip's words), is named with its file and
// line. A name the row carries itself, or one put in a variable first, is not seen; the README's rule
// and review cover those. Comments and tests are not read.
// -------------------------------------------------------------------------------------------------

const SRC = 'frontend/src/components/';
const RULE_IN_README = '**A label that could be a link is one**';

// A record looked up by id and its name read: `cells.find(...)?.cell_name`, `areaById.get(id)?.area_name`.
const LOOKUP = /\b[A-Za-z_$][\w$]*\.(?:find|get)\([^()]*(?:\([^()]*\)[^()]*)?\)\s*\?\.\s*[a-z]+_name\b/g;
// A map from id to name: `gatewayName.get(...)`, `names.get(...)`.
const NAME_MAP = /\b(?:[a-z][A-Za-z]*Names?|names)\.get\(/g;
// What may wrap a printed name and still print it: the line-breaking helper.
const PRINTS = /\bbreakAfterSeparators\(\s*$/;

/** A source without its comments, each left as blank lines so a line number still holds. */
const code = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, lead) => lead + m.slice(lead.length).replace(/[^\n]/g, ' '));

/** Each `<td ...>...</td>` element in a source, as `{ start, end }` offsets. Cells do not nest. */
function cells(src) {
  const out = [];
  const open = /<td\b/g;
  let m;
  while ((m = open.exec(src))) {
    const close = src.indexOf('</td>', m.index);
    if (close < 0) break;
    out.push({ start: m.index, end: close });
    open.lastIndex = close;
  }
  return out;
}

/**
 * Whether offset `at` of `src` is printed as a cell's text: the innermost brace around it that is not a
 * template literal's `${` opens a JSX child expression, after `>` or another child. One after `=` is an
 * attribute's value, and one after `=>` or `)` a function's body, whose statements print nothing.
 */
function inChildExpression(src, from, at) {
  const stack = [];
  for (let i = from; i < at; i += 1) {
    if (src[i] === '{') stack.push(i);
    else if (src[i] === '}') stack.pop();
  }
  for (let k = stack.length - 1; k >= 0; k -= 1) {
    const brace = stack[k];
    if (src[brace - 1] === '$') continue;
    return !/(=>?|\))\s*$/.test(src.slice(Math.max(from, brace - 8), brace));
  }
  return false;
}

export default function check() {
  const problems647 = [];
  let read647 = 0;
  for (const file of allFiles.filter((f) => f.startsWith(SRC) && f.endsWith('.jsx'))) {
    const src = code(read(file).replace(/\r\n/g, '\n'));
    for (const { start, end } of cells(src)) {
      read647 += 1;
      const body = src.slice(start, end);
      for (const pattern of [LOOKUP, NAME_MAP]) {
        for (const m of body.matchAll(pattern)) {
          if (!inChildExpression(src, start, start + m.index)) continue;
          // An argument to a call, other than the line-breaking helper's, is used, not printed.
          const before = body.slice(0, m.index);
          if (/(,|[\w$]\()\s*$/.test(before) && !PRINTS.test(before)) continue;
          const line = src.slice(0, start + m.index).split('\n').length;
          problems647.push(`${file}:${line} prints a record it looks up (${m[0].replace(/\s+/g, ' ').slice(0, 60)}) as a table cell's text: draw it as a <RecordChip>`);
        }
      }
    }
  }
  if (!read('frontend/README.md').replace(/\s+/g, ' ').includes(RULE_IN_README)) {
    problems647.push(`frontend/README.md does not say: ${RULE_IN_README}`);
  }

  if (problems647.length) {
    fail('A table cell names a record as text where a chip that opens it fits (frontend/README.md, Words and rules):\n' + problems647.map((p) => `        ${p}`).join('\n'));
  } else {
    pass(`the ${read647} table cells in the dashboard's components print no record they look up as text: each is a chip that opens it`);
  }
}
