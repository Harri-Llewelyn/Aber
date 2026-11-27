import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 641. The load test's NetworkPolicies reach the cluster with its Job, and leave with it. The Job is
// never part of an install, so its policies are not either: scripts/load-test.mjs run renders
// networkpolicy.yaml beside the Job under the layer, applies what carries the load test's component
// label, and deletes that when the Job is done, and down deletes it too. The chart labels the load
// test's ingress policies with that component and names them as the script's advice does. CI's
// symmetry step holds the rendered policies to the load test's flows and to that label.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const script = read('scripts/load-test.mjs').replace(/\r\n/g, '\n');
  const policy = read('deploy/helm/aber/templates/networkpolicy.yaml').replace(/\r\n/g, '\n');
  const job = read('deploy/helm/aber/templates/jobs/load-test-job.yaml');
  const body = (name) => {
    const start = script.indexOf(`\nfunction ${name} (`);
    return start < 0 ? '' : script.slice(start, script.indexOf('\n}\n', start));
  };
  const wrong = [];
  if (!job.includes('{{- $component := "load-test" -}}')) {
    wrong.push('load-test-job.yaml does not label the Job and its pod with the component load-test');
  }
  if (!script.includes('const OWN = `app.kubernetes.io/component=load-test,app.kubernetes.io/instance=${RELEASE}`;')) {
    wrong.push('load-test.mjs does not select the load test\'s objects by its component and the release');
  }
  if (!/policies \? \['templates\/networkpolicy\.yaml'\] : \[\]/.test(script)) {
    wrong.push('load-test.mjs run does not render templates/networkpolicy.yaml when the release has the layer on');
  }
  if (!body('run').includes("kubectl(['apply', '-l', OWN, '-f', '-']")) {
    wrong.push('load-test.mjs run does not apply by that selector, so the release\'s own policies would be applied over');
  }
  if (!body('withdrawPolicies').includes("kubectl(['delete', 'networkpolicy', '-l', OWN, '--ignore-not-found'])")) {
    wrong.push('withdrawPolicies() does not delete the NetworkPolicies by that selector');
  }
  for (const name of ['run', 'finish', 'down']) {
    if (!body(name).includes('withdrawPolicies();')) wrong.push(`load-test.mjs ${name}() does not delete the load test's policies`);
  }
  if (!/^ {6}"load-test" \.Values\.loadTest\.enabled$/m.test(policy)) {
    wrong.push('networkpolicy.yaml does not render the load test\'s edges with loadTest.enabled');
  }
  if (!/name: \{\{ printf "%s-ingress-%s-from-load-test" \$fullname \$component \}\}\n {2}labels:\n {4}\{\{- include "aber\.componentLabels" \(dict "ctx" \$ "component" "load-test"\)/.test(policy)) {
    wrong.push('networkpolicy.yaml does not name the load test\'s ingress policies <target>-from-load-test and label them as the load test\'s');
  }
  if (!body('explainWait').includes('${FULLNAME}-egress-load-test') || !body('explainWait').includes('${FULLNAME}-ingress-ingestion-from-load-test')) {
    wrong.push('explainWait() does not name the two policies the wait for ingestion needs, as the chart names them');
  }
  if (wrong.length) {
    fail(`the load test's NetworkPolicies would not go with its Job:\n      ${wrong.join('\n      ')}`);
  } else {
    pass("load-test.mjs applies the load test's NetworkPolicies by its label with the Job, under the layer, and deletes them when the run ends and on down");
  }
}
