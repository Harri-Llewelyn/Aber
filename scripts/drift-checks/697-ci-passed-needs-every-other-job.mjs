import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 697. ci.yml's ci-passed job, *CI Passed*, needs every other job in the workflow and runs whatever
// they ended. The main ruleset requires that one check by its name, so a job left out of `needs:`
// could fail and the pull request still merge. Without `if: always()` a failed job would skip
// ci-passed, and a skipped required check counts as passed. docs/testing.md, "CI Passed", says why;
// scripts/ci-passed.test.mjs runs its step against each kind of result.
// -------------------------------------------------------------------------------------------------
const WORKFLOW = '.github/workflows/ci.yml';
const GATE = 'ci-passed';

/** The workflow's jobs, { id: the lines of its block }, in order. */
function jobsOf(source) {
  const block = source.slice(source.search(/^jobs:$/m));
  const starts = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)];
  return Object.fromEntries(starts.map((m, i) => [m[1], block.slice(m.index, starts[i + 1]?.index ?? block.length)]));
}

/** The job ids a job's `needs:` names, as a flow list, a block list or one id; null when it has none. */
function needsOf(job) {
  const lines = job.split('\n');
  const at = lines.findIndex((line) => /^ {4}needs:/.test(line));
  if (at < 0) return null;
  const value = lines[at].slice(lines[at].indexOf(':') + 1).trim();
  if (value.startsWith('[')) return value.slice(1, value.lastIndexOf(']')).split(',').map((id) => id.trim()).filter(Boolean);
  if (value) return [value];
  const items = [];
  for (const line of lines.slice(at + 1)) {
    const item = line.match(/^ {6}- ([a-z][a-z0-9-]*)\s*$/);
    if (!item) break;
    items.push(item[1]);
  }
  return items;
}

export default function check() {
  const jobs = jobsOf(read(WORKFLOW));
  const gate = jobs[GATE];
  const others = Object.keys(jobs).filter((id) => id !== GATE);
  const wrong = [];
  if (!gate) {
    wrong.push(`${WORKFLOW} has no ${GATE} job`);
  } else {
    if (!/^ {4}name: CI Passed\s*$/m.test(gate)) wrong.push(`${GATE} is not named "CI Passed", the check the main ruleset requires by name`);
    if (!/^ {4}if: (?:\$\{\{ )?always\(\)(?: \}\})?\s*$/m.test(gate)) {
      wrong.push(`${GATE} does not run \`if: always()\`: a failed job would skip it, and a skipped required check counts as passed`);
    }
    const needs = needsOf(gate) ?? [];
    const missing = others.filter((id) => !needs.includes(id));
    const unknown = needs.filter((id) => !others.includes(id));
    if (missing.length) wrong.push(`${GATE} does not need ${missing.join(', ')}, so a failure there would not stop a merge`);
    if (unknown.length) wrong.push(`${GATE} needs ${unknown.join(', ')}, which ${WORKFLOW} does not define`);
  }
  if (wrong.length) {
    fail(`CI Passed does not gate every job of ${WORKFLOW}:\n` + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(`CI Passed needs all ${others.length} other jobs of ${WORKFLOW} and runs whatever they ended`);
  }
}
