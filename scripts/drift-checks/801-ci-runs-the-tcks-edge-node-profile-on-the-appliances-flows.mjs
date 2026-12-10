import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 801. CI runs the Sparkplug TCK's Edge Node profile on the gateway appliance's flows as an appliance
// runs them, through test-harness/sparkplug_tck_edge.py. The step builds the appliance's image from
// its own folder, renders the flows through the driver, runs that image with docker-compose.yml's
// node-red command on what was rendered, takes HiveMQ from sparkplug_tck.py, and runs all seven
// tests. A second step runs them again on the same image with metric aliases on and readings
// batched, against a HiveMQ of its own. test-harness/README.md names both steps and the second's
// render flags, its results table says what the driver records of each test, and the appliance's
// README names every finding by its tck-id.
// -------------------------------------------------------------------------------------------------
const EDGE = 'test-harness/sparkplug_tck_edge.py';
const APPLIANCE = 'forge/gateway-platform/appliance';
const STEP = '- name: Sparkplug Conformance — Eclipse TCK, Edge Node Profile';
const LINK_STEP = '- name: Sparkplug Conformance — Eclipse TCK, Edge Node Profile With Aliases And Batching';
const HOST_STEP = '- name: Sparkplug Conformance — Eclipse TCK, Host Application Profile';
const SECTION = '### The Edge Node profile';
const JUDGED = "## Judged by Eclipse's Sparkplug TCK";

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
  if (source.startsWith('\nFINDINGS = {}\n', at)) return {};
  const body = source.slice(at, source.indexOf('\n}', at));
  return Object.fromEntries([...body.matchAll(/"(\w+Test)":\s*\(([^)]*)\)/g)]
    .map((m) => [m[1], [...m[2].matchAll(/"([^"]+)"/g)].map((n) => n[1])]));
}

/** `heading`'s section of `text`, up to the next heading of its level or above, or ''. */
function sectionOf(text, heading) {
  const at = text.indexOf(`\n${heading}\n`);
  if (at < 0) return '';
  const level = heading.match(/^#+/)[0].length;
  const next = [...text.slice(at + 1).matchAll(/^(#+) /gm)].find((m) => m.index > 0 && m[1].length <= level);
  return text.slice(at + 1, next ? at + 1 + next.index : undefined);
}

/** Where the step `name` begins in `ci`, and its text up to the next step ('' when there is none). */
function stepOf(ci, name) {
  const at = ci.indexOf(`${name}\n`);
  return { at, text: at < 0 ? '' : ci.slice(at, ci.indexOf('- name:', at + 1)) };
}

/**
 * What `step` gets wrong as a run of the seven tests on `image` (or on the image it builds), with
 * the node-red command `command`, against a HiveMQ it starts. Returns [problems, image, render flags].
 */
function runOf(step, label, image, command) {
  const wrong = [];
  if (!step.includes(`EDGE=${EDGE}`)) wrong.push(`${label} does not run ${EDGE}`);
  if (!/docker run -d --name \S+ [^"]*"\$\(pin HIVEMQ_IMAGE\)"/.test(step)) {
    wrong.push(`${label} does not start a HiveMQ of its own from sparkplug_tck.py's image`);
  }
  if (step.includes('--tests')) wrong.push(`${label} names --tests, so some of the seven do not run`);

  const built = step.match(new RegExp(`docker build (?:-q )?-t (\\S+) ${APPLIANCE}\\n`))?.[1];
  const runs = built ?? image;
  if (!runs) wrong.push(`${label} does not build the appliance's image from ${APPLIANCE}`);
  const render = step.match(/"\$EDGE" render (\S+) (.*)\n/);
  if (!render) wrong.push(`${label} does not render the flows through the driver`);
  if (runs && render && !step.includes(`-v ${render[1]}:/data --entrypoint /bin/sh ${runs}`)) {
    wrong.push(`${label} does not run ${runs} on what the driver rendered into ${render[1]}`);
  }
  if (command && !step.includes(`-c '${command}'`)) {
    wrong.push(`${label}'s container does not run docker-compose.yml's node-red command: ${command}`);
  }
  if (!step.includes('"$EDGE" run ')) wrong.push(`${label} does not run the tests through the driver`);
  return [wrong, runs, render?.[2].match(/--aliases --batch-s [1-9]\d*/)?.[0]];
}

export default function check() {
  const wrong = [];
  const driver = read(EDGE);
  const ci = read('.github/workflows/ci.yml');
  const compose = read(`${APPLIANCE}/docker-compose.yml`);
  const dockerfile = read(`${APPLIANCE}/Dockerfile`);
  const harnessReadme = read('test-harness/README.md');
  const applianceReadme = read(`${APPLIANCE}/README.md`);

  // The node-red service's command: it sources gateway.env, then starts Node-RED on /data.
  const source = compose.match(/^\s*(\. \/data\/gateway\.env)$/m)?.[1];
  const start = compose.match(/^\s*(exec npm .*--userDir \/data)$/m)?.[1];
  const command = source && start ? `${source} && ${start}` : null;
  if (!command) {
    wrong.push(`${APPLIANCE}/docker-compose.yml's node-red command no longer sources /data/gateway.env and execs npm on /data, which the steps copy`);
  }

  const step = stepOf(ci, STEP);
  const linkStep = stepOf(ci, LINK_STEP);
  let image;
  let flags;
  if (!step.text) {
    wrong.push(`ci.yml has no "${STEP.slice('- name: '.length)}" step`);
  } else {
    if (step.at < ci.indexOf(HOST_STEP)) wrong.push('the edge profile\'s step comes before the host profile\'s, which drift check 685 reads as the first');
    const [problems, built] = runOf(step.text, 'the edge profile\'s step', null, command);
    wrong.push(...problems);
    if (/"\$EDGE" render .*--(aliases|batch-s)\b/.test(step.text)) wrong.push('the edge profile\'s step turns on a link setting, and it runs the flows as shipped');
    image = built;
  }
  if (!linkStep.text) {
    wrong.push(`ci.yml has no "${LINK_STEP.slice('- name: '.length)}" step`);
  } else {
    if (step.text && linkStep.at < step.at) wrong.push('the aliases-and-batching step comes before the step that builds its image');
    const [problems, , on] = runOf(linkStep.text, 'the aliases-and-batching step', image, command);
    wrong.push(...problems);
    if (!on) wrong.push('the aliases-and-batching step does not render with --aliases and a --batch-s above 0');
    flags = on;
  }

  const tests = tuple(driver, 'TESTS') ?? [];
  const findings = findingsOf(driver);
  if (tests.length !== 7) wrong.push(`${EDGE}'s TESTS names ${tests.length} tests, and the profile has seven`);
  if (tests.at(-1) !== 'MultipleBrokerTest') wrong.push(`${EDGE}'s TESTS does not end with MultipleBrokerTest, which leaves the TCK's host online`);
  if (!findings) wrong.push(`${EDGE} has no FINDINGS`);

  const section = sectionOf(harnessReadme, SECTION);
  if (!section) wrong.push(`test-harness/README.md has no "${SECTION.replace(/^#+ /, '')}" section`);
  const flat = section.replace(/\s+/g, ' ');
  for (const name of [STEP, LINK_STEP].map((n) => n.slice('- name: '.length))) {
    if (section && !flat.includes(`*${name}*`)) wrong.push(`test-harness/README.md's "${SECTION.replace(/^#+ /, '')}" does not name the step *${name}*`);
  }
  if (section && flags && !flat.includes(`\`render ${flags}\``)) {
    wrong.push(`test-harness/README.md does not give the results with \`render ${flags}\`, which CI runs`);
  }
  const rows = Object.fromEntries([...section.matchAll(/^\| (\w+) \| (.+) \|$/gm)].map((m) => [m[1], m[2]]));
  for (const test of tests) {
    const row = rows[test.replace(/Test$/, '')];
    const found = findings?.[test] ?? [];
    if (!row) {
      wrong.push(`test-harness/README.md's edge results table has no row for ${test}`);
    } else if (found.length && !/^\*\*Fails\b/.test(row)) {
      wrong.push(`test-harness/README.md says ${test} ${row.split(/[,.:]/)[0]}, and the driver records ${found.length} finding(s)`);
    } else if (!found.length && !row.startsWith('Passes')) {
      wrong.push(`test-harness/README.md says ${test} ${row.split(/[,.:]/)[0]}, and the driver records no finding`);
    }
    for (const assertion of found) {
      if (row && !row.includes(`tck-id-${assertion}`)) wrong.push(`test-harness/README.md's ${test} row does not name tck-id-${assertion}`);
    }
  }

  const version = read('test-harness/sparkplug_tck.py').match(/^HIVEMQ_IMAGE = "hivemq\/hivemq-ce:([^@"]+)@/m)?.[1];
  const tck = read('test-harness/sparkplug_tck.py').match(/^TCK_VERSION = "([^"]+)"$/m)?.[1];
  const base = dockerfile.match(/^FROM (\S+)$/m)?.[1];
  if (section && !section.replace(/\s+/g, ' ').includes(`TCK ${tck} on HiveMQ CE ${version}, against the appliance's flows on ${base}`)) {
    wrong.push(`test-harness/README.md's edge results do not say they were measured with TCK ${tck} on HiveMQ CE ${version}, against the appliance's flows on ${base}`);
  }

  const judged = sectionOf(applianceReadme, JUDGED);
  if (!judged) {
    wrong.push(`${APPLIANCE}/README.md has no "${JUDGED.replace(/^#+ /, '')}" section`);
  } else {
    for (const assertion of Object.values(findings ?? {}).flat()) {
      if (!judged.includes(`tck-id-${assertion}`)) wrong.push(`${APPLIANCE}/README.md does not name tck-id-${assertion}, which the driver records as a finding`);
    }
  }

  const count = Object.values(findings ?? {}).flat().length;
  if (wrong.length) {
    fail('CI\'s TCK edge-profile step, the driver and the READMEs disagree:\n' + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(`CI runs the Sparkplug TCK's seven Edge Node tests on ${APPLIANCE}'s flows, as shipped and with ${flags}, in its own image with docker-compose.yml's command, and the READMEs name the ${count} finding(s) the driver records`);
  }
}
