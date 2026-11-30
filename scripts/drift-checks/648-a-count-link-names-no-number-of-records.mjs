import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 648. A label that counts records shows the records, as frontend/README.md's *Words and rules* says
// ("A count shows its records, not a number"): chips, and past a handful "and N more" to the page filtered
// to them. A number of records drawn as a link (`.count-link`) is the form that rule replaced, so a
// count-link whose words are a count, `{rows.length} devices`, `{plural(n, 'cell')}`, `{count}`, is named
// with its file and line. "and N more" passes: it is the rest of a list of chips. The few counts that stay
// are listed below with why; comments and tests are not read.
// -------------------------------------------------------------------------------------------------

const SRC = 'frontend/src/components/';
const RULE_IN_README = '**A count shows its records, not a number.**';

/** The count-links that stay counts, by file and the words they draw, each with why. */
const STAYS = [
  // Alert occurrences have no page or drawer of their own; the Alerts tab lists them over the window.
  { file: 'common/AlertKey.jsx', words: "{count} {count === 1 ? 'alert' : 'alerts'} in this window" },
  // A machine identity's tokens have no page; the button opens the dialog that lists them, to revoke one.
  { file: 'tabs/AccessControlTab.jsx', words: '{status.outstanding} active' },
  // A search's matches on another tab: the link opens that tab, which lists them under the same search.
  { file: 'tabs/EntitiesTab.jsx', words: '{s.count} {s.label.toLowerCase()}' },
];

// Words that are a count: a length, a count, a plural, or the outstanding tokens.
const COUNTS = /\.length\b|\bcount\b|[a-z]Count\b|\bplural\(|\boutstanding\b/;

/** A source without its comments, each left as blank lines so a line number still holds. */
const code = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, lead) => lead + m.slice(lead.length).replace(/[^\n]/g, ' '));

/** Where the opening tag that starts at `from` ends: its `>`, outside any `{...}` attribute value. */
function tagEnd(src, from) {
  let depth = 0;
  for (let i = from; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') depth -= 1;
    else if (src[i] === '>' && depth === 0) return i;
  }
  return -1;
}

export default function check() {
  const problems648 = [];
  let read648 = 0;
  const found = new Set();
  for (const file of allFiles.filter((f) => f.startsWith(SRC) && f.endsWith('.jsx'))) {
    const src = code(read(file).replace(/\r\n/g, '\n'));
    for (const m of src.matchAll(/<(RouteLink|a|button)\b/g)) {
      const end = tagEnd(src, m.index);
      if (end < 0 || src[end - 1] === '/') continue;
      const open = src.slice(m.index, end);
      if (!/\bcount-link\b/.test(open)) continue;
      const close = src.indexOf(`</${m[1]}>`, end);
      if (close < 0) continue;
      read648 += 1;
      const words = src.slice(end + 1, close).replace(/\s+/g, ' ').trim();
      if (/^and\b/.test(words) || !COUNTS.test(words)) continue;
      const short = file.slice(SRC.length);
      const stays = STAYS.find((s) => s.file === short && words.includes(s.words));
      if (stays) { found.add(stays); continue; }
      const line = src.slice(0, m.index).split('\n').length;
      problems648.push(`${file}:${line} draws a count of records as a link ("${words.slice(0, 60)}"): draw the records as chips, and past a handful "and N more" to their list`);
    }
  }
  for (const s of STAYS) {
    if (!found.has(s)) problems648.push(`frontend/src/components/${s.file} no longer draws "${s.words}" as a count-link: take it off this check's list`);
  }
  if (!read('frontend/README.md').replace(/\s+/g, ' ').includes(RULE_IN_README)) {
    problems648.push(`frontend/README.md does not say: ${RULE_IN_README}`);
  }

  if (problems648.length) {
    fail('A count of records is drawn as a number, not as the records (frontend/README.md, Words and rules):\n' + problems648.map((p) => `        ${p}`).join('\n'));
  } else {
    pass(`the ${read648} count-links in the dashboard's components draw no number of records, but the ${STAYS.length} listed with why`);
  }
}
