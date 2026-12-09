import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { allFiles, fail, gitignored, pass, read, REPO } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 800. docs/index.yaml names every document in docs/ and help/, for a tool that retrieves passages:
// its path, what it covers and whether it is current or historical. Every Markdown file in the two
// folders has an entry, the entries are in path order, and none names a file that is not there. A
// historical document opens with `status: historical` front matter, and a document that opens so is
// historical in the index, so a retriever that reads only the file is told too. `yaml` is the
// dashboard's dependency, so this needs `npm ci` in frontend/.
// -------------------------------------------------------------------------------------------------
const INDEX = 'docs/index.yaml';
const STATUSES = ['current', 'historical'];
const KEYS = ['path', 'covers', 'status', 'history'];

/** The front matter a Markdown file opens with, parsed, or null where it opens with none. */
const frontMatter = (YAML, text) => {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  return end === -1 ? null : YAML.parse(lines.slice(1, end).join('\n')) ?? {};
};

export default function check() {
  let YAML;
  try {
    YAML = createRequire(join(REPO, 'frontend', 'package.json'))('yaml');
  } catch {
    fail(`check 800 parses ${INDEX} with yaml, a dependency of the dashboard, and frontend/node_modules has none: run \`npm ci\` in frontend/`);
    return;
  }
  let documents;
  try {
    documents = YAML.parse(read(INDEX))?.documents;
  } catch (error) {
    fail(`${INDEX} could not be read as YAML: ${error.message}`);
    return;
  }
  if (!Array.isArray(documents) || !documents.length) {
    fail(`${INDEX} has no \`documents:\` list`);
    return;
  }

  const wrong = [];
  const paths = [];
  documents.forEach((entry, i) => {
    const at = typeof entry?.path === 'string' ? entry.path : `entry ${i + 1}`;
    if (typeof entry?.path !== 'string') { wrong.push(`${at} has no path`); return; }
    paths.push(entry.path);
    for (const key of Object.keys(entry)) if (!KEYS.includes(key)) wrong.push(`${at} has \`${key}\`, which the index does not define (${KEYS.join(', ')})`);
    if (typeof entry.covers !== 'string' || !entry.covers.trim()) wrong.push(`${at} does not say what it covers`);
    if (!STATUSES.includes(entry.status)) wrong.push(`${at} has status ${JSON.stringify(entry.status)}, not current or historical`);
    if ('history' in entry && (entry.status !== 'current' || typeof entry.history !== 'string' || !entry.history.trim())) {
      wrong.push(`${at}: \`history\` names the part of a current document that is a record, in one line`);
    }
    if (!existsSync(join(REPO, entry.path))) { wrong.push(`${at} is not a file of the repository`); return; }
    if (!entry.path.endsWith('.md')) return;
    let marked;
    try {
      marked = frontMatter(YAML, read(entry.path))?.status;
    } catch (error) {
      wrong.push(`${at} opens with front matter that is not YAML: ${error.message.split('\n')[0]}`);
      return;
    }
    if (entry.status === 'historical' && marked !== 'historical') wrong.push(`${at} is historical and does not open with \`status: historical\` front matter`);
    if (marked !== undefined && marked !== entry.status) wrong.push(`${at} opens with \`status: ${marked}\` and the index says ${entry.status}`);
  });

  const twice = paths.filter((p, i) => paths.indexOf(p) !== i);
  if (twice.length) wrong.push(`named twice: ${[...new Set(twice)].join(', ')}`);
  const outOfOrder = paths.find((p, i) => i > 0 && p < paths[i - 1]);
  if (outOfOrder) wrong.push(`${outOfOrder} is out of path order: an entry goes beside its neighbours`);
  const missing = allFiles.filter((f) => /^(docs|help)\//.test(f) && f.endsWith('.md') && !gitignored(f) && !paths.includes(f));
  if (missing.length) wrong.push(`no entry for ${missing.join(', ')}`);

  if (wrong.length) {
    fail(`${INDEX} does not name every document as it is (CONTRIBUTING.md, "Where a new entry goes"):\n` +
      wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    const historical = documents.filter((d) => d.status === 'historical').length;
    pass(`${INDEX} names all ${documents.length} documents, every Markdown file of docs/ and help/ among them, ${historical} historical, each opening with its front matter`);
  }
}
