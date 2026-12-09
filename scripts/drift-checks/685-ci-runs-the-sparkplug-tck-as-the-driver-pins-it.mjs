import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 685. CI runs Eclipse's Sparkplug TCK as test-harness/sparkplug_tck.py pins it, and the READMEs state
// what it found. The step downloads the release from the driver's TCK_URL and unpacks it through the
// driver, which checks both sums, takes the HiveMQ image from the driver rather than naming one, and
// runs every test: a `--tests` there would leave the others unrun while the step passed.
// test-harness/README.md's results table has a row for each of the driver's TESTS, which says
// "Fails" for a test with FINDINGS, the assertions the driver records as ingestion's failures, and
// "Passes" for the others. Each finding is named by its tck-id in that row and in
// ingestion/README.md, and the README states the TCK and HiveMQ versions the driver pins.
// -------------------------------------------------------------------------------------------------
const DRIVER = 'test-harness/sparkplug_tck.py';

/** The quoted strings of the parenthesised tuple assigned to `name` at column 0. */
function tuple(source, name) {
  const at = source.indexOf(`\n${name} = (`);
  if (at < 0) return null;
  return [...source.slice(at, source.indexOf(')', at)).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** FINDINGS as { test: [assertion, ...] }, or null when the driver has none. */
function findingsOf(source) {
  const at = source.indexOf('\nFINDINGS = {');
  if (at < 0) return null;
  const line = source.slice(at + 1, source.indexOf('\n', at + 1));
  if (/= \{\}$/.test(line.trim())) return {};
  const body = source.slice(at, source.indexOf('\n}', at));
  return Object.fromEntries([...body.matchAll(/"(\w+Test)":\s*\(([^)]*)\)/g)]
    .map((m) => [m[1], [...m[2].matchAll(/"([^"]+)"/g)].map((n) => n[1])]));
}

/** The rows of test-harness/README.md's "What it found" table, as { test name: result text }. */
function resultRows(readme) {
  const at = readme.indexOf('### What it found');
  if (at < 0) return {};
  const section = readme.slice(at, readme.indexOf('\n### ', at + 1));
  return Object.fromEntries([...section.matchAll(/^\| (\w+) \| (.+) \|$/gm)].map((m) => [m[1], m[2]]));
}

export default function check() {
  const wrong = [];
  const driver = read(DRIVER);
  const ci = read('.github/workflows/ci.yml');
  const ingestionReadme = read('ingestion/README.md');
  const harnessReadme = read('test-harness/README.md');

  const version = driver.match(/^TCK_VERSION = "([^"]+)"$/m)?.[1];
  const image = driver.match(/^HIVEMQ_IMAGE = "hivemq\/hivemq-ce:([^@"]+)@sha256:[0-9a-f]{64}"$/m)?.[1];
  if (!version) wrong.push(`${DRIVER} pins no TCK_VERSION`);
  if (!image) wrong.push(`${DRIVER} pins no HIVEMQ_IMAGE by tag and digest`);
  if (!/^TCK_SHA256 = "[0-9a-f]{64}"$/m.test(driver) || !/^EXTENSION_SHA256 = "[0-9a-f]{64}"$/m.test(driver)) {
    wrong.push(`${DRIVER} does not pin the release and its extension by SHA-256`);
  }

  const step = ci.slice(ci.indexOf('- name: Sparkplug Conformance'), ci.indexOf('- name:', ci.indexOf('- name: Sparkplug Conformance') + 1));
  if (!step.startsWith('- name: Sparkplug Conformance')) {
    wrong.push('ci.yml has no "Sparkplug Conformance" step');
  } else {
    const pins = step.includes('import sparkplug_tck');
    if (!pins || !step.includes('pin TCK_URL') || !step.includes('"$TCK" unpack ') || !step.includes('TCK=test-harness/sparkplug_tck.py')) {
      wrong.push('the CI step does not download the driver\'s TCK_URL and unpack it through the driver');
    }
    if (!pins || !step.includes('pin HIVEMQ_IMAGE')) wrong.push('the CI step does not take the HiveMQ image from the driver');
    if (!step.includes('"$TCK" run ') || !step.includes('-- python3 ingestion/ingestion.py')) wrong.push('the CI step does not run the driver against an ingestion instance of the checkout');
    if (step.includes('--tests')) wrong.push('the CI step names --tests, so some of the six do not run');
  }
  if (/hivemq\/hivemq-ce:/.test(ci)) wrong.push('ci.yml names a HiveMQ image itself, which can drift from the driver\'s');

  const tests = tuple(driver, 'TESTS') ?? [];
  const findings = findingsOf(driver);
  if (tests.length !== 6) wrong.push(`${DRIVER}'s TESTS names ${tests.length} tests, and the profile has six`);
  if (!findings) wrong.push(`${DRIVER} has no FINDINGS`);
  const rows = resultRows(harnessReadme);
  for (const test of tests) {
    const row = rows[test.replace(/Test$/, '')];
    const found = findings?.[test] ?? [];
    if (!row) {
      wrong.push(`test-harness/README.md's results table has no row for ${test}`);
    } else if (found.length && !/^\*\*Fails\b/.test(row)) {
      wrong.push(`test-harness/README.md says ${test} ${row.split(/[,.:]/)[0]}, and the driver records ${found.length} failure(s)`);
    } else if (!found.length && !row.startsWith('Passes')) {
      wrong.push(`test-harness/README.md says ${test} ${row.split(/[,.:]/)[0]}, and the driver records no failure`);
    }
    for (const assertion of found) {
      if (row && !row.includes(`tck-id-${assertion}`)) wrong.push(`test-harness/README.md's ${test} row does not name tck-id-${assertion}`);
      if (!ingestionReadme.includes(`tck-id-${assertion}`)) wrong.push(`ingestion/README.md does not name tck-id-${assertion}, which the driver records as failing`);
    }
  }
  if (version && image && !harnessReadme.includes(`TCK ${version} on HiveMQ CE ${image}`)) {
    wrong.push(`test-harness/README.md does not state "TCK ${version} on HiveMQ CE ${image}", which the driver pins`);
  }

  const failing = Object.values(findings ?? {}).flat().length;
  if (wrong.length) {
    fail('CI\'s Sparkplug TCK step, the driver\'s pins and the READMEs disagree:\n' + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(`CI unpacks the Sparkplug TCK ${version} through ${DRIVER}'s sums, runs it on the HiveMQ CE ${image} the driver pins, runs all six host tests, and test-harness/README.md's table says what the driver records of each (${failing} assertion(s) failing)`);
  }
}
