import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 637. The System page's service rows open a drawer, as every list's rows do, so a column a narrow card
// hides (Service Type, Version, Reach) is still in view, and the help and the README say so. Each row is
// a selectable row in the address (`?service=`); the drawer pins what the row's endpoint offers, Open
// Endpoint or Copy Endpoint URL; and the table no longer holds a width of its own to scroll by.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const problems637 = [];
  const flat = (text) => text.replace(/\s+/g, ' ');
  const system = flat(read('frontend/src/components/tabs/SystemTab.jsx'));
  const css = flat(read('frontend/src/App.css'));
  const readme = flat(read('frontend/README.md'));
  const help = flat(read('help/pages/system.md'));

  if (!system.includes("useUrlState('service'") || !system.includes('onClick={rowSelectHandler(() => onSelect(s))}')) {
    problems637.push("SystemTab.jsx's service rows do not open a drawer by ?service=");
  }
  if (!system.includes('<table className="table-fit table-system">')) problems637.push("SystemTab.jsx's service table does not take table-fit");
  const drawer = system.slice(system.indexOf('function ServiceDrawer('), system.indexOf('export function SystemTab('));
  if (!drawer.includes('<ContextPanel')) problems637.push("SystemTab.jsx's ServiceDrawer is not a ContextPanel");
  for (const act of ["label: 'Open Endpoint'", "label: 'Copy Endpoint URL'"]) {
    if (!drawer.includes(act)) problems637.push(`the service drawer has no ${act}`);
  }
  for (const field of ["label: 'Service Type'", "label: 'Version'", "label: 'Reach'", "label: 'Liveness'", "label: 'Endpoint URL'"]) {
    if (!drawer.includes(field)) problems637.push(`the service drawer has no ${field}, which its row has`);
  }
  if (/\.table-system \{[^}]*min-width/.test(css)) problems637.push('App.css gives .table-system a min-width, which scrolls a narrow card sideways');

  if (!readme.includes("A System row opens its service's drawer (`ServiceDrawer`)")) problems637.push("frontend/README.md does not say a System row opens its service's drawer");
  if (!help.includes("**Select a service's row to open its details panel.**")) problems637.push("help/pages/system.md does not say a service's row opens its panel");

  if (problems637.length) {
    fail(`A System service row does not open a drawer as the docs say:\n${problems637.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass('each System service row opens its drawer, which pins Open Endpoint or Copy Endpoint URL, as the help and the README say');
  }
}
