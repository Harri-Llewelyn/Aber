import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 744. A YAML editor's dialog asks before it loses an edit, as frontend/README.md's *Automations and
// its editor* says. Each component under frontend/src/components that draws <AutomationEditor> (the
// Automations page's Edit YAML and the Derived tab's editor) holds its edits in useUnsavedEdits(),
// gives its Modal the hook's `close` for every way out, and draws DiscardChangesModal while the
// hook asks. The hook itself asks the browser before a reload while an edit is unsaved. An editor that
// only shows a file, read-only, has no edit to lose: each is listed with why, and every editor it draws
// is `readOnly`.
// -------------------------------------------------------------------------------------------------
const HOOK = 'frontend/src/hooks/useUnsavedEdits.js';

/** The components that draw the editor read-only, and why nothing in them is edited. */
const READ_ONLY = {
  'frontend/src/components/tabs/BlueprintDrawer.jsx': "a blueprint's file in its drawer: a blueprint is changed by uploading its file (0376)",
};

export default function check() {
  const problems744 = [];
  const editors = allFiles.filter((f) => /^frontend\/src\/components\/.+\.jsx$/.test(f) && /<AutomationEditor\b(?!Modal)/.test(read(f)));
  for (const file of Object.keys(READ_ONLY)) if (!editors.includes(file)) problems744.push(`${file} is listed as showing the editor read-only, and no longer draws it`);
  if (editors.length - Object.keys(READ_ONLY).length < 2) problems744.push(`found only ${editors.length} dialogs that draw AutomationEditor; Edit YAML and the Derived tab's editor both do`);
  for (const file of editors) {
    const src = read(file);
    if (READ_ONLY[file]) {
      const tags = src.match(/<AutomationEditor\b(?!Modal)[^>]*>/g) || [];
      if (tags.some((t) => !/\sreadOnly[\s/>]/.test(t))) problems744.push(`${file} is listed as showing the editor read-only, and draws one that is not`);
      continue;
    }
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
    pass(`the ${editors.length - Object.keys(READ_ONLY).length} dialogs that draw the YAML editor ask before they close on an unsaved edit, and a reload asks too; ${Object.keys(READ_ONLY).length} shows a file read-only`);
  }
}
