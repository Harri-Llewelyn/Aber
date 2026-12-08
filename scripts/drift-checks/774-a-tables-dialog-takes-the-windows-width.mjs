import { allFiles, fail, pass, read } from './lib.mjs';
import { dialogsIn, literalProp, propText } from '../lib/jsx-dialogs.mjs';

// -------------------------------------------------------------------------------------------------
// 774. A dialog whose point is a table takes the window's width, as frontend/README.md's *A dialog's
// width is named by its content* says: `window` in Modal.jsx's SIZES is `.modal-window`, which App.css
// gives no maximum and nothing else of its own (`.modal`'s gutter, height cap and padding stand), and
// App.css, Modal.jsx's `size` and the README name its content and its lack of a maximum in the same
// words. The dialogs below open at it, and no other: every dialog of a table dialog's file, and in a
// drawer's file the one its Expand table button opens. That one draws the drawer's own table, the
// expression the section draws, never a copy. Recent Firings is checked where its file is.
// -------------------------------------------------------------------------------------------------

const COMPONENTS = 'frontend/src/components/';
const CONTENT = 'a table whose columns need the room';
const NO_MAXIMUM = 'with no maximum';

/** Every dialog in these files opens at `window`. A file marked optional is checked where it is. */
const TABLE_DIALOGS = [
  ['modals/DeliveryLogModal.jsx'],
  ['modals/TryAgainstHistoryModal.jsx'],
  ['modals/AssetConfigModal.jsx'],
  ['modals/RecentFiringsModal.jsx', { optional: true }],
];

/** A drawer's table with Expand table: its file, which opens that one dialog at `window`. */
const DRAWER_TABLES = ['tabs/AuditTrailTab.jsx', 'tabs/ApprovalsTab.jsx'];

export default function check() {
  const problems774 = [];
  const flat = (s) => s.replace(/\s+/g, ' ');

  // The step: in SIZES, and a rule of its own that sets no maximum and nothing else.
  const modalSrc = read(`${COMPONENTS}common/Modal.jsx`);
  const sizes = modalSrc.match(/\nconst SIZES = \{([^}]*)\}/)?.[1] ?? '';
  if (!/\bwindow: 'modal-window'/.test(sizes)) problems774.push("Modal.jsx's SIZES has no `window: 'modal-window'`");
  const raw = read('frontend/src/App.css').replace(/\r\n/g, '\n');
  const at = raw.indexOf('\n.modal-window {');
  if (at === -1) {
    problems774.push('frontend/src/App.css has no ".modal-window" rule');
  } else {
    const body = raw.slice(raw.indexOf('{', at) + 1, raw.indexOf('}', at));
    const declared = new Map(body.split(';').map((d) => d.split(':').map((s) => s.trim())).filter(([name]) => name));
    if (declared.get('max-width') !== 'none') problems774.push('".modal-window" in frontend/src/App.css does not set max-width: none');
    for (const prop of ['width', 'height', 'max-height', 'padding']) {
      if (declared.has(prop)) problems774.push(`".modal-window" in frontend/src/App.css sets ${prop}: .modal's must stand`);
    }
    const shut = raw.lastIndexOf('*/', at);
    const comment = shut !== -1 && !raw.slice(shut + 2, at).trim() ? flat(raw.slice(raw.lastIndexOf('/*', shut), shut + 2)).toLowerCase() : '';
    if (!comment.includes(CONTENT) || !comment.includes(NO_MAXIMUM)) problems774.push(`App.css's comment above .modal-window does not say "${CONTENT}" and "${NO_MAXIMUM}"`);
  }
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, selectors] of css.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    for (const selector of selectors.split(',').map((s) => s.trim())) {
      if (/^\.modal-window[\s>]/.test(selector)) problems774.push(`"${selector}" in frontend/src/App.css hangs a rule on the window step, so it reaches every dialog at that step`);
    }
  }

  // The words in Modal.jsx's `size` and in the README's section.
  const param = flat(modalSrc.match(/@param \{'sm'[^}]*\} \[size\]([\s\S]*?)\n \*\n/)?.[1] ?? '').replace(/ \* /g, ' ');
  const readme = flat(read('frontend/README.md').match(/\n### A dialog's width is named by its content\n([\s\S]*?)\n### /)?.[1] ?? '');
  for (const [file, text, label] of [['frontend/src/components/common/Modal.jsx', param, '`window`'], ['frontend/README.md', readme, '`window`']]) {
    if (!text.includes(label) || !text.includes(NO_MAXIMUM) || !text.includes(`for ${CONTENT}`)) {
      problems774.push(`${file} does not say ${label} is "${NO_MAXIMUM}", "for ${CONTENT}", where the width scale is described`);
    }
  }

  // The dialogs at the step, and that none other is.
  const listed = new Set();
  let opened = 0;
  for (const [path, { optional = false } = {}] of TABLE_DIALOGS) {
    const file = COMPONENTS + path;
    if (!allFiles.includes(file)) {
      if (!optional) problems774.push(`${file} is listed as a table's dialog and is gone`);
      continue;
    }
    listed.add(file);
    const dialogs = dialogsIn(read(file).replace(/\r\n/g, '\n')).filter((d) => !d.problem);
    if (!dialogs.length) problems774.push(`${file} opens no dialog this check can read`);
    for (const d of dialogs) {
      if (literalProp(d.tag, 'size') !== 'window') problems774.push(`${file}:${d.line} is a table's dialog and opens at ${literalProp(d.tag, 'size') ?? 'the default step'}, not window`);
      else opened += 1;
    }
  }
  for (const path of DRAWER_TABLES) {
    const file = COMPONENTS + path;
    listed.add(file);
    const src = read(file).replace(/\r\n/g, '\n');
    if (!/<ExpandButton tip="Expand table"[^>]*corner=\{false\}/.test(src)) problems774.push(`${file} has no <ExpandButton tip="Expand table" ... corner={false}> on its drawer's table`);
    const expanded = dialogsIn(src).filter((d) => !d.problem && literalProp(d.tag, 'size') === 'window');
    if (expanded.length !== 1) { problems774.push(`${file} opens ${expanded.length} dialogs at window: its drawer's table opens in one`); continue; }
    opened += 1;
    const [d] = expanded;
    const drawn = d.body.trim();
    const outside = src.slice(0, d.start) + src.slice(d.end);
    if (!/^\{\w+\}$/.test(drawn) || !outside.includes(drawn)) problems774.push(`${file}:${d.line} draws ${drawn.slice(0, 40) || 'nothing'}: the expanded dialog draws the expression the drawer's section draws, never a copy`);
    if (propText(d.tag, 'dismiss') !== 'Close') problems774.push(`${file}:${d.line} is a viewer: its dismiss is Close`);
  }
  for (const file of allFiles.filter((f) => f.startsWith(COMPONENTS) && f.endsWith('.jsx') && !listed.has(f))) {
    for (const d of dialogsIn(read(file).replace(/\r\n/g, '\n')).filter((x) => !x.problem)) {
      if (literalProp(d.tag, 'size') === 'window') problems774.push(`${file}:${d.line} opens at window and is not a table's dialog this check lists: add it here and to frontend/README.md's list`);
    }
  }

  if (problems774.length) {
    fail('A table\'s dialog is not the window\'s width as frontend/README.md says (A dialog\'s width is named by its content):\n' +
      problems774.map((p) => `        ${p}`).join('\n'));
  } else {
    pass(`the window step has no maximum and nothing else of its own, App.css, Modal.jsx and frontend/README.md say so alike, and ${opened} dialogs open at it: the table dialogs and the drawers' tables expanded, each drawing the drawer's own`);
  }
}
