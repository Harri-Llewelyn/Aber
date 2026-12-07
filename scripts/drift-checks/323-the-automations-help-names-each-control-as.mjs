import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 323. The Automations help names each control as the page labels it, and each column of the list.
// The help is written to be followed: "select **Save**" in a page whose button says Save Changes
// sends a reader looking for a control that is not there.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const HELP = 'help/pages/automations.md';
  const help = read(HELP);
  const PAGE = 'frontend/src/components/tabs/AutomationsTab.jsx';
  const DRAWER = 'frontend/src/components/tabs/AutomationDrawer.jsx';
  const EDITOR = 'frontend/src/components/modals/AutomationEditorModal.jsx';
  const FIRINGS = 'frontend/src/components/modals/RecentFiringsModal.jsx';
  const DISCARD = 'frontend/src/components/modals/DiscardChangesModal.jsx';
  const DEVICES = 'frontend/src/components/tabs/DevicesTab.jsx';
  const problems323 = [];
  const labels = [
    ['New Automation', PAGE], ['Upload', PAGE], ['Export', PAGE],
    ['Automation', PAGE], ['Watches', PAGE], ['Enabled', PAGE], ['Firing now', PAGE], ['Last fired', PAGE], ['Applies because', PAGE],
    ['Edit YAML', DRAWER], ['Recent Firings', DRAWER], ['Disable', DRAWER], ['Enable', DRAWER], ['View in Audit Trail', DRAWER],
    ['Delete Automation', DRAWER], ['Firing now', 'frontend/src/components/common/FiringNow.jsx'],
    ['Save', EDITOR], ['Try Against History', EDITOR], ['Recent Firings', FIRINGS], ['Discard Changes', DISCARD],
    ['View in Automations', DEVICES],
  ];
  for (const [label, file] of labels) {
    if (!help.includes(`**${label}**`)) problems323.push(`${HELP} does not name **${label}**`);
    if (!read(file).includes(label)) problems323.push(`${file} no longer has a control or column called ${label}, which ${HELP} names`);
  }
  for (const status of ['New', 'Changed', 'Unchanged', 'Refused']) {
    if (!help.includes(`**${status}**`)) problems323.push(`${HELP} does not name the preview's **${status}**`);
  }
  for (const word of ['Named', 'Site-wide']) {
    if (!help.includes(`**${word}**`) || !read('frontend/src/utils/automations.js').includes(`label: '${word}'`)) {
      problems323.push(`${HELP} and utils/automations.js do not both say **${word}** for why an automation applies`);
    }
  }
  if (problems323.length) {
    fail(`the Automations help does not name the page's controls as the code does:\n${problems323.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass(`the Automations help names ${labels.length} controls and columns, the 4 preview statuses and the 2 reasons, as the page labels them`);
  }
}
