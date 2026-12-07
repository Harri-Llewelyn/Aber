import { allFiles, fail, pass, read } from './lib.mjs';
import { propAt, propText, tagEnd } from '../lib/jsx-dialogs.mjs';

// -------------------------------------------------------------------------------------------------
// 726. A held button's reason can be read, as frontend/README.md's *A greyed button's reason can be
// read* says. React drops the pointer's arrival on a `disabled` button and Tab never reaches one, so a
// reason given as its tooltip never shows. Each <button> that is the first child of a <Tooltip>, in a
// .jsx under frontend/src, is read: it may be `disabled` only by work that runs (WORKING), where a
// second press must be refused. A button held for a reason is `aria-disabled`, by hand or as an
// ActionButton, whose own source is read for it too. It does not see a button another component
// draws inside the Tooltip, or a `disabled` spread in from props.
// -------------------------------------------------------------------------------------------------

/** What may disable a button that has a tooltip: its component's work, running. */
const WORKING = ['busy'];

const ACTION_BUTTON = 'frontend/src/components/common/ActionButton.jsx';
const RULE_IN_README = "**A greyed button's reason can be read**";

/** The text of a prop without its braces. */
const inner = (text) => text.replace(/^\{|\}$/g, '').trim();

/** Where the first element after `at` starts, past whitespace and JSX comments. */
function firstChild(src, at) {
  let j = at;
  for (;;) {
    while (/\s/.test(src[j] ?? '')) j++;
    if (!src.startsWith('{/*', j)) return j;
    j = src.indexOf('*/}', j) + 3;
    if (j < 3) return -1;
  }
}

export default function check() {
  const problems726 = [];
  let tipped = 0;
  let working = 0;
  // ActionButton is read below, for the rule it keeps.
  const sources = allFiles.filter((f) => /^frontend\/src\/.*\.jsx$/.test(f) && !f.includes('/__tests__/') && f !== ACTION_BUTTON);

  for (const file of sources) {
    const src = read(file).replace(/\r\n/g, '\n');
    for (const m of src.matchAll(/<Tooltip\b/g)) {
      const end = tagEnd(src, m.index);
      if (end === -1 || src[end - 1] === '/') continue;
      const at = firstChild(src, end + 1);
      if (at === -1 || !/^<button\b/.test(src.slice(at, at + 8))) continue;
      tipped += 1;
      const tag = src.slice(at, tagEnd(src, at) + 1);
      if (propAt(tag, 'disabled') === -1) continue;
      const why = inner(propText(tag, 'disabled'));
      if (WORKING.includes(why)) { working += 1; continue; }
      problems726.push(`${file}:${src.slice(0, at).split('\n').length} disables a button with a tooltip by {${why}}: make it aria-disabled with \`btn-disabled\` and drop the press (or use ActionButton's \`disabled\` and \`title\`), so its tooltip shows`);
    }
  }

  const action = read(ACTION_BUTTON);
  if (!/aria-disabled=\{held\b/.test(action) || !/\sdisabled=\{pending \|\| \(refused && !held\)\}/.test(action)) {
    problems726.push(`${ACTION_BUTTON} no longer makes a held button with a tooltip aria-disabled and keeps \`disabled\` for a pending one`);
  }
  if (!tipped) problems726.push('no <button> was found inside a <Tooltip>: Tooltip moved, or was renamed');
  if (!read('frontend/README.md').replace(/\s+/g, ' ').includes(RULE_IN_README)) problems726.push(`frontend/README.md does not say: ${RULE_IN_README}`);

  if (problems726.length) {
    fail("A held button's reason cannot be read (frontend/README.md, A greyed button's reason can be read):\n" +
      problems726.map((p) => `        ${p}`).join('\n'));
  } else {
    pass(`of the ${tipped} buttons with a tooltip, ${working} are disabled only while their work runs and none for a reason; ActionButton makes a held one with a tooltip aria-disabled`);
  }
}
