import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fail, HELP_PAGES, HELP_SYNTAX, pass, read, REPO } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 741. Every folder of help/ is a section in frontend/src/help/sections.js, and each section is a `## `
// heading of help/README.md, the start page Home draws, by its title and its id. The help panel's
// breadcrumb names a document's section, and its section crumb opens Home at that heading: a folder
// with no section would have no crumb, and a heading renamed would leave the crumb landing nowhere.
// This page is drawn by Home itself, so its id must be no heading's of the README's.
// -------------------------------------------------------------------------------------------------
export default async function check() {
  const { HELP_SECTIONS, THIS_PAGE_SECTION } = await import(pathToFileURL(join(REPO, 'frontend/src/help/sections.js')).href);
  const { headingIds } = await import(HELP_SYNTAX);
  const wrong = [];

  const folders = [...new Set(HELP_PAGES.map((f) => f.split('/')).filter((parts) => parts.length > 2).map((parts) => parts[1]))].sort();
  for (const folder of folders) {
    if (!HELP_SECTIONS.some((s) => s.folder === folder)) wrong.push(`help/${folder}/ is no section of frontend/src/help/sections.js, so its pages' breadcrumb has no section`);
  }
  for (const s of HELP_SECTIONS.filter((section) => !folders.includes(section.folder))) {
    wrong.push(`frontend/src/help/sections.js has a section for help/${s.folder}/, which holds no page`);
  }

  // The README's headings with the ids the panel gives them, outside any fenced block.
  const nextId = headingIds();
  const headings = [];
  let fenced = false;
  for (const line of read('help/README.md').replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) headings.push({ depth: m[1].length, text: m[2], id: nextId(m[2]) });
  }
  for (const s of HELP_SECTIONS) {
    const heading = headings.find((h) => h.id === s.heading);
    if (!heading) wrong.push(`help/README.md has no heading with the id ${s.heading}, where the ${s.title} crumb opens Home`);
    else if (heading.depth !== 2 || heading.text !== s.title) wrong.push(`help/README.md's heading ${s.heading} is "${'#'.repeat(heading.depth)} ${heading.text}", and the ${s.title} crumb names "## ${s.title}"`);
  }
  if (headings.some((h) => h.id === THIS_PAGE_SECTION.heading)) {
    wrong.push(`help/README.md has a heading with the id ${THIS_PAGE_SECTION.heading}, which Home gives its This page section`);
  }

  if (wrong.length) {
    fail('the help breadcrumb\'s sections are not help/\'s folders under help/README.md\'s headings:\n' + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(`each of help/'s ${folders.length} folders is a section of the breadcrumb, under its own heading of help/README.md`);
  }
}
