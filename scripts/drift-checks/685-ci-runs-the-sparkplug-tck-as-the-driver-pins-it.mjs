import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 685. CI runs Eclipse's Sparkplug TCK as test-harness/sparkplug_tck.py pins it, and the READMEs state
// what it found. The step downloads the release from the driver's TCK_URL and unpacks it through the
// driver, which checks both sums, takes the HiveMQ image from the driver rather than naming one, and
// runs every test: a `--tests` there would leave the others unrun while the step passed. Each assertion the driver records as a failure of
// ingestion's (FINDINGS) is named by its tck-id in ingestion/README.md and test-harness/README.md,
// and test-harness/README.md states the TCK and HiveMQ versions the driver pins.
// -------------------------------------------------------------------------------------------------
const DRIVER = 'test-harness/sparkplug_tck.py';

/** The quoted strings of the Python literal assigned to `name` at column 0, up to its closing line. */
function literal(source, name) {
  const at = source.indexOf(`\n${name} = `);
  if (at < 0) return null;
  const end = source.indexOf('\n}', at);
  const body = source.slice(at, end < 0 ? undefined : end);
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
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

  const findings = literal(driver, 'FINDINGS');
  if (!findings) wrong.push(`${DRIVER} has no FINDINGS`);
  for (const assertion of (findings ?? []).filter((s) => !s.endsWith('Test'))) {
    for (const [file, text] of [['ingestion/README.md', ingestionReadme], ['test-harness/README.md', harnessReadme]]) {
      if (!text.includes(`tck-id-${assertion}`)) wrong.push(`${file} does not name tck-id-${assertion}, which the driver records as failing`);
    }
  }
  if (version && image && !harnessReadme.includes(`TCK ${version} on HiveMQ CE ${image}`)) {
    wrong.push(`test-harness/README.md does not state "TCK ${version} on HiveMQ CE ${image}", which the driver pins`);
  }

  if (wrong.length) {
    fail('CI\'s Sparkplug TCK step, the driver\'s pins and the READMEs disagree:\n' + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(`CI unpacks the Sparkplug TCK ${version} through ${DRIVER}'s sums, runs it on the HiveMQ CE ${image} the driver pins, runs all six host tests, and both READMEs name the ${findings.filter((s) => !s.endsWith('Test')).length} assertions it records as failing`);
  }
}
