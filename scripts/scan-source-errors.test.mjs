// =================================================================================================
// scripts/scan-source.mjs: judgeErrors(), what the scan says and does about each error in Semgrep's
// report. A file named by any error was not wholly read, so it fails, by name, in one line that says
// why; so does an error that names no file the scan read. The reports are Semgrep 1.140.0's
// `scan --json`, cut to `paths.scanned` and `errors`: the syntax error is its report on
// SiteVocabularyPanel.jsx when a variable there was named `using`, and the timeout and the rule
// error follow its schema for those types.
// =================================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { UNPARSED, judgeErrors } from './scan-source.mjs';

const PANEL = 'frontend/src/components/common/SiteVocabularyPanel.jsx';
const DRIFT = 'scripts/check-docs-drift.mjs';
const SHELL = 'scripts/rehearse-restore.sh';
const TRACKED = new Set([PANEL, DRIFT, SHELL, 'frontend/src/App.jsx']);
const report = (errors, scanned = [...TRACKED]) => ({ paths: { scanned }, errors, results: [] });

const USING = {
  code: 3, level: 'warn', type: 'Syntax error',
  message: `Syntax error at line ${PANEL}:1:\n \`import React, { useCallback, useEffect, useMemo, useState } from 'react'`,
  path: PANEL,
};
const span = (line) => ({ path: SHELL, start: { line, col: 9, offset: 0 }, end: { line, col: 10, offset: 1 } });
const STOPS = (...lines) => ({
  code: 3, level: 'warn', type: ['PartialParsing', lines.map(span)],
  message: `Syntax error at line ${SHELL}:${lines[0]}:\n \`<\` was unexpected`,
  path: SHELL,
  spans: lines.map((line) => ({ file: SHELL, ...span(line) })),
});
const TIMEOUT = (rule) => ({
  code: 3, level: 'warn', type: 'Timeout', rule_id: `javascript.express.security.audit.${rule}.${rule}`,
  message: `Timeout when running javascript.express.security.audit.${rule}.${rule} on ${DRIFT}:`, path: DRIFT,
});
const RULE = { code: 7, level: 'error', type: 'Rule parse error', message: 'Invalid rule schema\n  at rules[3]' };

test('a report with no errors fails nothing, and every file it scanned was read whole', () => {
  assert.deepEqual(judgeErrors(report([]), TRACKED, {}), {
    failing: [], untracked: [], general: [], stale: [], unread: 0, accepted: 0,
  });
});

test('a tracked file Semgrep could not parse fails, named in one line that says why', () => {
  const judged = judgeErrors(report([USING]), TRACKED, {});
  assert.deepEqual(judged.failing, [`${PANEL}: Semgrep could not parse it (Syntax error at line 1)`]);
  assert.equal(judged.unread, 1);
});

test('the lines a parser stopped at are named, and UNPARSED accepts as many as it allows, no more', () => {
  const accepts = (stretches) => ({ [SHELL]: { stretches, reason: 'r' } });
  assert.deepEqual(judgeErrors(report([STOPS(12, 40)]), TRACKED, {}).failing,
    [`${SHELL}: lines 12, 40, where Semgrep's parser stopped (PartialParsing)`]);
  const within = judgeErrors(report([STOPS(12, 40)]), TRACKED, accepts(2));
  assert.deepEqual([within.failing, within.unread, within.accepted], [[], 1, 1]);
  assert.deepEqual(judgeErrors(report([STOPS(12, 40)]), TRACKED, accepts(1)).failing,
    [`${SHELL}: lines 12, 40, where Semgrep's parser stopped (PartialParsing; UNPARSED accepts 1)`]);
});

test('a timeout on a file fails it, with each rule that stopped, in one line', () => {
  const judged = judgeErrors(report([TIMEOUT('express-ssrf'), TIMEOUT('express-open-redirect'), TIMEOUT('express-ssrf')]), TRACKED, {});
  assert.deepEqual(judged.failing,
    [`${DRIFT}: express-ssrf stopped on it (Timeout); express-open-redirect stopped on it (Timeout)`]);
  assert.deepEqual(judged.general, []);
});

test('an error on a file that UNPARSED accepts stops still fails that file', () => {
  const late = { ...TIMEOUT('express-ssrf'), path: SHELL, message: `Timeout on ${SHELL}:` };
  const judged = judgeErrors(report([STOPS(12), late]), TRACKED, { [SHELL]: { stretches: 1, reason: 'r' } });
  assert.deepEqual(judged.failing, [
    `${SHELL}: line 12, where Semgrep's parser stopped (PartialParsing; UNPARSED accepts 1); express-ssrf stopped on it (Timeout)`,
  ]);
  assert.equal(judged.accepted, 0);
});

test('an error that names no file fails the scan, and so does one on a file the scan did not read', () => {
  const elsewhere = { ...RULE, path: '/tmp/rules.yaml' };
  const judged = judgeErrors(report([RULE, elsewhere]), TRACKED, {});
  assert.deepEqual(judged.failing, []);
  assert.deepEqual(judged.general, [
    'Rule parse error: Invalid rule schema',
    'Rule parse error: Invalid rule schema (on /tmp/rules.yaml, which it did not scan)',
  ]);
  assert.equal(judged.unread, 0);
});

test('an untracked file is reported in the same words and fails nothing', () => {
  const draft = { ...USING, path: 'draft.jsx', message: 'Syntax error at line draft.jsx:12:\n `x`' };
  const slow = { ...TIMEOUT('express-ssrf'), path: 'draft.jsx' };
  const judged = judgeErrors(report([draft, slow], [...TRACKED, 'draft.jsx']), TRACKED, {});
  assert.deepEqual(judged.failing, []);
  assert.deepEqual(judged.untracked, ['draft.jsx: Semgrep could not parse it (Syntax error at line 12); express-ssrf stopped on it (Timeout)']);
  assert.equal(judged.accepted, 0);
});

test('with no list of tracked files, every file counts as tracked', () => {
  assert.equal(judgeErrors(report([USING]), null, {}).failing.length, 1);
});

test("the repository's own exceptions are what it judges by when none are given", () => {
  const { stretches } = UNPARSED[SHELL];
  const at = (n) => STOPS(...Array.from({ length: n }, (_, i) => 10 + i));
  assert.deepEqual(judgeErrors(report([at(stretches)]), TRACKED).failing, []);
  assert.equal(judgeErrors(report([at(stretches + 1)]), TRACKED).failing.length, 1);
});
