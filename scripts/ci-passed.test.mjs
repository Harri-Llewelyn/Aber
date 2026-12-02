// .github/workflows/ci.yml's ci-passed job: its step, as written there, run against the results a
// workflow run can hand it. It fails on a job that failed or was cancelled, passes on jobs that
// passed or were skipped by their gate, and fails on any result it does not know.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const python = process.env.PYTHON || 'python';

/** The ci-passed job's block of ci.yml. */
function gateJob() {
  const ci = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8');
  const start = ci.indexOf('\n  ci-passed:\n');
  assert.ok(start >= 0, 'ci.yml has no ci-passed job');
  const rest = ci.slice(start + 1);
  const next = rest.slice(1).search(/^ {2}[a-z][a-z0-9-]*:$/m);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** The Python the job's step runs, dedented from its heredoc. */
function gateScript() {
  const lines = gateJob().split('\n');
  const at = lines.findIndex((line) => line.trim() === "python3 - <<'PY'");
  assert.ok(at >= 0, "ci-passed's step runs no python3 - <<'PY' heredoc");
  const indent = lines[at].length - lines[at].trimStart().length;
  const body = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === 'PY') return `${body.join('\n')}\n`;
    body.push(line.slice(indent));
  }
  assert.fail("ci-passed's heredoc has no closing PY line");
}

/** { status, stdout } of the step with `results` ({ job: result }) as the needs context. */
function gate(results) {
  const needs = Object.fromEntries(Object.entries(results).map(([job, result]) => [job, { result, outputs: {} }]));
  const run = spawnSync(python, ['-'], {
    input: gateScript(), encoding: 'utf8', env: { ...process.env, NEEDS: JSON.stringify(needs) },
  });
  assert.equal(run.error, undefined, `could not run ${python}: ${run.error?.message}`);
  return { status: run.status, stdout: run.stdout };
}

const PASSED = {
  changes: 'success', 'frontend-build': 'success', 'k8s-validation': 'success',
  'upgrade-rehearsal': 'success', 'static-analysis': 'success',
};

test('the step reads the needs context whole, and the job runs whatever the jobs it needs ended', () => {
  const job = gateJob();
  assert.match(job, /^ {10}NEEDS: \$\{\{ toJSON\(needs\) \}\}$/m);
  assert.match(job, /^ {4}if: always\(\)$/m);
});

test('every job passed: CI Passed passes, and lists each', () => {
  const { status, stdout } = gate(PASSED);
  assert.equal(status, 0);
  assert.match(stdout, /^k8s-validation: success$/m);
});

test('jobs their gate skipped pass: a documentation-only pull request, the upgrade matrix skipped whole', () => {
  const { status, stdout } = gate({ ...PASSED, 'k8s-validation': 'skipped', 'upgrade-rehearsal': 'skipped', 'static-analysis': 'skipped' });
  assert.equal(status, 0);
  assert.match(stdout, /^upgrade-rehearsal: skipped$/m);
});

test('a job that failed fails it, and the error names the job', () => {
  const { status, stdout } = gate({ ...PASSED, 'upgrade-rehearsal': 'failure' });
  assert.equal(status, 1);
  assert.match(stdout, /^::error::not every job passed or was skipped: upgrade-rehearsal \(failure\)$/m);
});

test('a job that was cancelled fails it, beside one that failed', () => {
  const { status, stdout } = gate({ ...PASSED, changes: 'failure', 'k8s-validation': 'cancelled' });
  assert.equal(status, 1);
  assert.match(stdout, /^::error::not every job passed or was skipped: changes \(failure\), k8s-validation \(cancelled\)$/m);
});

test('a result it does not know fails it rather than passing', () => {
  assert.equal(gate({ ...PASSED, 'static-analysis': '' }).status, 1);
  assert.equal(gate({ ...PASSED, 'static-analysis': 'neutral' }).status, 1);
});
