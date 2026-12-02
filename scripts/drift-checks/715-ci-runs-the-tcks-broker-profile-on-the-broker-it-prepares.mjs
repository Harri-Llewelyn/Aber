import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 715. CI runs the Sparkplug TCK's MQTT Broker profile on the broker test-harness/sparkplug_tck_broker.py
// prepares, so the verdict is the shipped broker's. The step runs the image `prepare` prints (the
// chart's pin) rather than naming one, mounts what `prepare` wrote, takes HiveMQ from the driver, and
// gives `run` the shipped listener and the appended one, whose check is what makes the run judge
// the shipped policy. mosquitto/README.md names each assertion the profile reads by its tck-id and
// says the aware test is not applicable.
// -------------------------------------------------------------------------------------------------
const PROFILE = 'test-harness/sparkplug_tck_broker.py';
const STEP = '- name: Sparkplug Conformance — Eclipse TCK, MQTT Broker Profile';

export default function check() {
  const wrong = [];
  const profile = read(PROFILE);
  const ci = read('.github/workflows/ci.yml');
  const readme = read('mosquitto/README.md');

  const at = ci.indexOf(STEP);
  const step = at < 0 ? '' : ci.slice(at, ci.indexOf('- name:', at + 1));
  if (!step) {
    wrong.push(`ci.yml has no "${STEP.slice('- name: '.length)}" step`);
  } else {
    if (at < ci.indexOf('- name: Sparkplug Conformance — Eclipse TCK, Host Application Profile')) {
      wrong.push('the broker profile\'s step comes before the host profile\'s, which drift check 685 reads as the first');
    }
    if (!step.includes(`PROFILE=${PROFILE}`) || !/MOSQUITTO=\$\(python3 "\$PROFILE" prepare (\S+)\)/.test(step)) {
      wrong.push('the step does not take the broker\'s image from the profile\'s `prepare`');
    } else {
      const into = step.match(/prepare (\S+)\)/)[1];
      if (!step.includes(`-v ${into}:/cfgsrc:ro "$MOSQUITTO"`)) wrong.push(`the step does not run "$MOSQUITTO" on what \`prepare\` wrote to ${into}`);
    }
    if (/eclipse-mosquitto:/.test(step)) wrong.push('the step names a Mosquitto image itself, which can drift from the chart\'s');
    if (!step.includes('pin HIVEMQ_IMAGE')) wrong.push('the step does not take the HiveMQ image from the driver');
    if (!['"$PROFILE" run ', '--shipped ', '--anonymous '].every((part) => step.includes(part))) {
      wrong.push('the step does not give `run` the shipped listener and the appended one to check');
    }
  }

  const assertions = [...(profile.match(/^ASSERTIONS = \(([^)]*)\)/m)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (assertions.length !== 4) wrong.push(`${PROFILE}'s ASSERTIONS names ${assertions.length} assertions, and CompliantBrokerTest has four`);
  const section = readme.slice(readme.indexOf('## Judged by Eclipse\'s Sparkplug TCK'), readme.indexOf('\n## ', readme.indexOf('## Judged by Eclipse\'s Sparkplug TCK') + 1));
  if (!section.startsWith('## Judged')) {
    wrong.push('mosquitto/README.md has no "Judged by Eclipse\'s Sparkplug TCK" section');
  } else {
    for (const assertion of assertions) {
      if (!section.includes(`\n| tck-id-${assertion} | The TCK`)) {
        wrong.push(`mosquitto/README.md's table does not say the TCK checks tck-id-${assertion}`);
      }
    }
    if (!section.includes('AwareBrokerTest is not applicable')) wrong.push('mosquitto/README.md does not say AwareBrokerTest is not applicable');
  }

  if (wrong.length) {
    fail('CI\'s TCK broker-profile step, the profile and mosquitto/README.md disagree:\n' + wrong.map((w) => `        ${w}`).join('\n'));
  } else {
    pass(`CI runs the Sparkplug TCK's CompliantBrokerTest on the broker ${PROFILE} prepares, on the chart's image, after checking both listeners, and mosquitto/README.md names its ${assertions.length} tck-ids as the TCK's`);
  }
}
