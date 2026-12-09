import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 321. The Automations page's address is stated as the code reads it. frontend/README.md's routing
// table names each query key the page reads and its path forms; the page reads each key through the
// hook that puts it in the address, and routes.js builds the links other pages send there (a device's
// View in Automations, an alert) with the same keys. A key in the table the page does not read is a
// link that opens the unfiltered list. An automation's drawer is its own path, and its two dialogs,
// Edit YAML and Recent Firings, are keys of their own; a built-in rule's Recent Firings is
// the same key on the Built-in tab. `blueprint` narrows the list to the automations made from one,
// and on the Blueprints tab opens that blueprint's drawer; `from` starts New Automation on one (0376).
// -------------------------------------------------------------------------------------------------
export default function check() {
  const TAB = 'frontend/src/components/tabs/AutomationsTab.jsx';
  const readme = read('frontend/README.md');
  const tab = read(TAB);
  const routes = read('frontend/src/routes.js');
  const problems321 = [];
  const row = readme.split('\n').find((l) => /^\| Automations \|/.test(l));
  const reads = {
    search: "useUrlState('search'",
    entity: "useUrlState('entity'",
    blueprint: "useUrlState('blueprint'",
    from: "params.get('from')",
    trigger: "params.get('trigger')",
    sort: 'useSortableRows(',
    edit: "useUrlState('edit'",
    firings: "useUrlState('firings'",
  };
  if (!row) {
    problems321.push('frontend/README.md has no Automations row in its routing table');
  } else {
    for (const [key, needle] of Object.entries(reads)) {
      if (!row.includes(`\`${key}\``)) problems321.push(`the routing table's Automations row does not name \`${key}\``);
      if (!tab.includes(needle)) problems321.push(`${TAB} does not read \`${key}\` (${needle})`);
    }
    for (const form of ['<id>', 'new', 'blueprints', 'built-in']) {
      if (!row.includes(`\`${form}\``)) problems321.push(`the routing table's Automations row does not name the path form \`${form}\``);
    }
  }
  for (const [key, builder] of [['entity', 'automationsForEntityUrl'], ['blueprint', 'automationsForBlueprintUrl'], ['trigger', 'automationForTriggerUrl']]) {
    if (!new RegExp(`export const ${builder} = \\(\\w+\\) => pageUrl\\('automations', \\{ ${key}: \\w+ \\}\\)`).test(routes)) {
      problems321.push(`routes.js's ${builder}() does not build /automations?${key}=<id> through pageUrl()`);
    }
  }
  const automationUrl = "export const automationUrl = (key, params = {}) =>\n  pageUrl('automations', { open: key === 'new' || key === 'blueprints' || key === 'built-in', ...params }, encodeURIComponent(key))";
  if (!routes.includes(automationUrl)) {
    problems321.push("routes.js's automationUrl() no longer sends an automation whose id is `new`, `blueprints` or `built-in` to ?open=1 or the others to /automations/<id>");
  }
  if (!tab.includes("params.has('open')")) problems321.push(`${TAB} does not read ?open=1, which tells an automation called \`new\`, \`blueprints\` or \`built-in\` from the starter and the tabs`);
  // The Blueprints tab opens a blueprint's drawer by the key the list's filter is named by.
  const blueprints = read('frontend/src/components/tabs/BlueprintsTab.jsx');
  if (!blueprints.includes("useUrlState('blueprint'")) problems321.push("BlueprintsTab.jsx does not read `blueprint`, which opens a blueprint's drawer");
  if (!routes.includes('export const blueprintUrl = (key, params = {}) => blueprintsUrl({ ...params, blueprint: key })')) {
    problems321.push("routes.js's blueprintUrl() is no longer /automations/blueprints?blueprint=<id>");
  }
  // The Built-in tab reads its own keys, which the same row names.
  if (row && !row.includes('`rule`')) problems321.push("the routing table's Automations row does not name `rule`, which opens a built-in alert's drawer");
  const builtIn = read('frontend/src/components/tabs/BuiltInAlerts.jsx');
  if (!builtIn.includes("useUrlState('rule'")) problems321.push('BuiltInAlerts.jsx does not read `rule`');
  if (!builtIn.includes("useUrlState('firings'")) problems321.push("BuiltInAlerts.jsx does not read `firings`, a rule's Recent Firings");
  // New Automation opens the starter with the list's own keys, never the address of a saved
  // automation whose id is new: the keys it keeps are the list's, and `open` is none of them.
  if (!routes.includes("export const newAutomationUrl = (params = {}) => pageUrl('automations', params, 'new')\n")) {
    problems321.push("routes.js's newAutomationUrl() is no longer /automations/new with the list's keys");
  }
  if (!tab.includes('navigate(newAutomationUrl(listParams()))')) problems321.push(`${TAB}'s New Automation does not open newAutomationUrl() with the list's keys`);
  if (!tab.includes("const LIST_KEYS = ['search', 'entity', 'blueprint', 'sort']")) problems321.push(`${TAB}'s list keys are not search, entity, blueprint and sort, which New Automation and the drawer keep`);
  if (problems321.length) {
    fail(`the Automations page's address is not stated as the code reads it:\n${problems321.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass(`frontend/README.md's routing table gives the Automations page's ${Object.keys(reads).length} query keys and 4 path forms, each read by ${TAB}, the Blueprints tab's \`blueprint\` and the Built-in tab's \`rule\` and \`firings\` keys, and routes.js builds the entity, blueprint, trigger and \`new\` links with them`);
  }
}
