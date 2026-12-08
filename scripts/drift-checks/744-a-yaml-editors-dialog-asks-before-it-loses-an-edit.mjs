import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 744. A YAML editor's dialog asks before it loses an edit, as frontend/README.md's *Automations and
// its editor* says. Each component under frontend/src/components that draws <AutomationEditor> (the
// Automations page's Edit YAML and the Derived tab's editor) holds its edits in useUnsavedEdits(),
// gives its Modal the hook's `close` for every way out, and draws DiscardChangesModal while the
// hook asks. The hook itself asks the browser before a reload while an edit is unsaved.
// -------------------------------------------------------------------------------------------------
const HOOK = 'frontend/src/hooks/useUnsavedEdits.js';

export default function check() {
  const problems744 = [];
  const editors = allFiles.filter((f) => /^frontend\/src\/components\/.+\.jsx$/.test(f) && /<AutomationEditor\b(?!Modal)/.test(read(f)));
  if (editors.length < 2) problems744.push(`found only ${editors.length} dialogs that draw AutomationEditor; Edit YAML and the Derived tab's editor both do`);
  for (const file of editors) {
    const src = read(file);
    if (!/useUnsavedEdits\(/.test(src)) problems744.push(`${file} draws AutomationEditor and does not hold its edits in useUnsavedEdits()`);
    if (!/onClose=\{unsaved\.close\}/.test(src)) problems744.push(`${file}'s Modal closes without asking: give it onClose={unsaved.close}`);
    if (!/<DiscardChangesModal\b/.test(src)) problems744.push(`${file} never draws DiscardChangesModal, the question its close asks`);
  }
  if (!/addEventListener\('beforeunload'/.test(read(HOOK))) problems744.push(`${HOOK} no longer asks the browser before a reload`);
  if (!read('frontend/README.md').includes('**Closing on an edit nobody saved asks first**')) {
    problems744.push('frontend/README.md does not say a YAML editor asks before it loses an edit');
  }
  if (problems744.length) {
    fail(`A YAML editor's dialog does not ask before it loses an edit:\n${problems744.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass(`the ${editors.length} dialogs that draw the YAML editor ask before they close on an unsaved edit, and a reload asks too`);
  }
}
