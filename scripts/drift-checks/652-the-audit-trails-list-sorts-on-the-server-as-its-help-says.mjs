import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 652. The Audit Trail's List view sorts on the server, as its help says. The list is paged, so its
// Time sorts the whole trail, not only the events loaded. The help's "The List view" section names
// each column the list draws: Time as the one that sorts, and each ColumnHeader as one that does not.
// It says the sort covers every event, and frontend/README.md describes the views where the Audit
// Trail's other notes are.
// -------------------------------------------------------------------------------------------------
const flat = (text) => text.replace(/\s+/g, ' ');

export default function check() {
  const wrong = [];
  const source = read('frontend/src/components/tabs/AuditTrailTab.jsx');
  const sorted = [...source.matchAll(/<SortHeader\b[^>]*?column="\w+"[\s\S]*?>([^<>{}]+)<\/SortHeader>/g)].map((m) => m[1].trim());
  const fixed = [...source.matchAll(/>([^<>{}]+)<\/ColumnHeader>/g)].map((m) => m[1].trim());
  if (sorted.length !== 1 || sorted[0] !== 'Time') {
    wrong.push(`AuditTrailTab.jsx's list sorts by ${sorted.join(', ') || 'nothing'}, not by Time alone`);
  }
  if (fixed.length === 0) wrong.push('AuditTrailTab.jsx draws no ColumnHeader, so this check is checking less than it says');

  const help = read('help/pages/audit-trail.md');
  const section = flat(help.match(/^## The List view\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? '');
  if (!section) {
    wrong.push('help/pages/audit-trail.md has no "## The List view" section');
  } else {
    for (const label of sorted) {
      if (!section.includes(`**Only ${label} sorts.**`)) wrong.push(`the help does not say "**Only ${label} sorts.**"`);
    }
    for (const label of fixed) {
      if (!section.includes(`**${label}**`)) wrong.push(`the help does not name **${label}**, a column that does not sort`);
    }
    if (!/do not sort\./.test(section)) wrong.push('the help does not say which columns do not sort');
    if (!section.includes('The sort covers every event, not only the events loaded')) {
      wrong.push('the help does not say "The sort covers every event, not only the events loaded"');
    }
  }

  const readme = read('frontend/README.md');
  if (!readme.includes("\n### The Audit Trail's views\n")) {
    wrong.push("frontend/README.md has no \"### The Audit Trail's views\" section");
  }

  if (wrong.length) {
    for (const w of wrong) fail(`the Audit Trail's list sort: ${w}`);
  } else {
    pass(`the Audit Trail's list sorts by Time on the server, and its help names Time and the ${fixed.length} columns that do not sort`);
  }
}
