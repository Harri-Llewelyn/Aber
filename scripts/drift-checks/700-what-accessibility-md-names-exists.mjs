import { allFiles, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 700. What ACCESSIBILITY.md names as holding a fact exists. Each `*.test.js`, `*.test.jsx` or
// `*.test.mjs` it names is one file in the tree, each "drift check NNN" is a module of this
// directory, and each link into frontend/README.md names a heading there by its own words, so a
// section renamed or a test removed fails here rather than leaving the statement citing nothing.
// -------------------------------------------------------------------------------------------------
const DOC = 'ACCESSIBILITY.md';
const README = 'frontend/README.md';

/** frontend/README.md's headings by their anchor, with check 1's slug rule and -N for a repeat. */
function headingsByAnchor() {
  const found = new Map();
  const seen = new Map();
  let fence = false;
  for (const line of read(README).split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const heading = line.match(/^#{1,6}\s+(.*?)\s*$/);
    if (!heading) continue;
    const slug = heading[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const n = seen.get(slug) || 0;
    seen.set(slug, n + 1);
    found.set(n ? `${slug}-${n}` : slug, heading[1]);
  }
  return found;
}

export default function check() {
  if (!allFiles.includes(DOC)) {
    fail(`${DOC} is missing: README.md and CONTRIBUTING.md link it as the accessibility statement`);
    return;
  }
  const doc = read(DOC);
  const problems700 = [];

  const tests = new Set([...doc.matchAll(/`([\w.-]+\.test\.(?:js|jsx|mjs))`/g)].map((m) => m[1]));
  for (const name of tests) {
    const hits = allFiles.filter((f) => f.endsWith(`/${name}`));
    if (hits.length !== 1) problems700.push(`names \`${name}\`, which is ${hits.length ? `${hits.length} files` : 'no file'} in the tree`);
  }

  const modules = allFiles.filter((f) => f.startsWith('scripts/drift-checks/'));
  const checks = new Set([...doc.matchAll(/drift check (\d{3})\b/gi)].map((m) => m[1]));
  for (const number of checks) {
    if (!modules.some((f) => f.startsWith(`scripts/drift-checks/${number}-`))) {
      problems700.push(`names drift check ${number}, and scripts/drift-checks/ has no ${number}-*.mjs`);
    }
  }

  const headings = headingsByAnchor();
  const links = [...doc.matchAll(/\[([^\]]+)\]\(frontend\/README\.md#([^)\s]+)\)/g)];
  for (const [, text, anchor] of links) {
    const heading = headings.get(decodeURIComponent(anchor));
    const words = text.replace(/[*`]/g, '');
    if (!heading) problems700.push(`links ${README}#${anchor}, which names no heading there`);
    else if (heading !== words) problems700.push(`links "${words}" to ${README}#${anchor}, whose heading reads "${heading}"`);
  }

  if (!tests.size || !links.length) {
    problems700.push(`names ${tests.size} test file(s) and ${links.length} section(s) of ${README}, so check 700 compares nothing`);
  }
  for (const p of problems700) fail(`${DOC} ${p}`);
  if (!problems700.length) {
    pass(`${DOC} names ${tests.size} test files, ${checks.size} drift checks and ${new Set(links.map((l) => l[2])).size} sections of ${README}, and each exists`);
  }
}
