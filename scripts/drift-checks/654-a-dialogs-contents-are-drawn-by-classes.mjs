import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 654. A dialog's contents are drawn by App.css's classes, not by inline styles, as frontend/README.md
// says. The `style={…}` attributes in components/modals/ and the two parts the dialogs share (MetricPicker,
// SemanticIdField) may not rise above CEILING: what stays inline is computed (a position, a size from
// data, a CSS variable set per row). A change that needs one raises CEILING here and says why beside it.
// Add Metric and Add Derived Metric size their fields with .metric-form's modifiers, and every
// textarea.form-control resizes downwards only.
// -------------------------------------------------------------------------------------------------
const CEILING = 0;

const SHARED = ['frontend/src/components/common/MetricPicker.jsx', 'frontend/src/components/common/SemanticIdField.jsx'];
const code = (src) => src.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
const inline = (file) => (code(read(file)).match(/\sstyle=\{/g) || []).length;

export default function check() {
  const wrong = [];

  const files = [...allFiles.filter((f) => /^frontend\/src\/components\/modals\/[^/]+\.jsx$/.test(f)), ...SHARED];
  const counted = files.map((f) => [f, inline(f)]).filter(([, n]) => n > 0);
  const total = counted.reduce((sum, [, n]) => sum + n, 0);
  if (total > CEILING) {
    wrong.push(`${total} inline style(s), above the ceiling of ${CEILING}: ${counted.map(([f, n]) => `${f.split('/').pop()} ${n}`).join(', ')}. Give each pattern a class in App.css; raise CEILING only for a computed value`);
  }

  const css = read('frontend/src/App.css').replace(/\r\n/g, '\n');
  if (!css.includes('textarea.form-control { resize: vertical; }')) wrong.push('App.css does not give every textarea.form-control `resize: vertical`');
  for (const [file, shared] of [
    ['frontend/src/components/tabs/MetricsTab.jsx', ['metric-form-group', 'metric-form-instance', 'metric-form-name']],
    ['frontend/src/components/modals/AddDerivedMetricModal.jsx', ['metric-form-group', 'metric-form-instance', 'metric-form-name']],
  ]) {
    const src = read(file);
    for (const name of shared) {
      if (!src.includes(`className="form-group ${name}"`)) wrong.push(`${file} does not size a field with .${name}`);
      if (!css.includes(`\n.${name} { flex: `)) wrong.push(`App.css has no .${name} flex basis`);
    }
  }

  if (!read('frontend/README.md').includes('### A dialog is drawn by classes')) wrong.push('frontend/README.md has no section "A dialog is drawn by classes"');

  if (wrong.length) {
    for (const w of wrong) fail(`a dialog's contents: ${w}`);
  } else {
    pass(`a dialog's contents are drawn by App.css's classes: ${total} inline style(s) in components/modals/, MetricPicker and SemanticIdField, at most ${CEILING}; Add Metric and Add Derived Metric share .metric-form's widths`);
  }
}
