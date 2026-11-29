import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 638. The Devices page's Quarantine table fits its card, and each row opens a drawer, as the help and
// the README say. The row is a selectable row in the address (`?device=` on that tab, where a link to a
// held device lands); its drawer is a ContextPanel with the row's acts, and the row keeps Approve &
// Onboard alone, in a column the narrowest step hides.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const problems638 = [];
  const flat = (text) => text.replace(/\s+/g, ' ');
  const page = flat(read('frontend/src/components/tabs/DevicesTab.jsx'));
  const readme = flat(read('frontend/README.md'));
  const help = flat(read('help/pages/devices.md'));

  // The table and its rows: table-fit, a selectable row, and Approve & Onboard its one act.
  const queue = page.slice(page.indexOf("{view === 'quarantine' && (<>"), page.indexOf("{view === 'registered' && (<>"));
  if (!queue.includes('<table className="table-fit">')) problems638.push("DevicesTab.jsx's Quarantine table does not take table-fit");
  if (!queue.includes('onClick={rowSelectHandler(() => setSelectedId(id => id === q.asset_id ? null : q.asset_id))}')) {
    problems638.push("DevicesTab.jsx's Quarantine rows do not open a drawer by ?device=");
  }
  if (queue.includes('setRejectTarget(q)') || queue.includes('setArchiveTarget(q)')) problems638.push('a Quarantine row still has Reject or Archive Device of its own');
  if (!queue.includes('<td className="row-actions fit-520"> <ActionButton')) problems638.push("the Quarantine row's Approve & Onboard is not in a column the narrowest step hides");

  // The drawer: a ContextPanel about the device, with the row's acts, open on the Quarantine tab only.
  const drawer = page.slice(page.indexOf('function QuarantineDrawer('), page.indexOf('export function DevicesTab('));
  if (!drawer.includes('<ContextPanel') || !drawer.includes("recordId={item && { label: 'Device UUID', value: item.asset_id }}")) {
    problems638.push("DevicesTab.jsx's QuarantineDrawer is not a ContextPanel that names the device's UUID");
  }
  for (const act of ["label: 'Approve & Onboard'", "label: 'Archive Device'", "label: 'Reject'"]) {
    if (!drawer.includes(act)) problems638.push(`the Quarantine drawer has no ${act}`);
  }
  if (!page.includes("const selectedHeld = (view === 'quarantine' && quarantine.find(q => q.asset_id === selectedId)) || null")
    || !page.includes('<QuarantineDrawer item={selectedHeld}')) {
    problems638.push('the Quarantine drawer does not open on the queue row the address names');
  }
  if (!page.includes("if (isInQueue(a)) { setView('quarantine', { replace: true }); setSelectedId(a.asset_id); return }")) {
    problems638.push('a link to a held device does not open its drawer on the Quarantine tab');
  }

  // The docs: the README's tab row and address table, and the help.
  if (!readme.includes('A Quarantine row opens a drawer of its own (`QuarantineDrawer`')) problems638.push("frontend/README.md's DevicesTab row does not say a Quarantine row opens a drawer");
  if (!readme.includes('Quarantine: `sort`; `device`, the held device whose drawer is open')) problems638.push("frontend/README.md's address table does not name the Quarantine tab's `device`");
  for (const said of ['**Select a row on the Quarantine tab**', '**The Quarantine table fits the window.**', 'The row has **Approve & Onboard** too.']) {
    if (!help.includes(said)) problems638.push(`help/pages/devices.md does not say "${said}"`);
  }

  if (problems638.length) {
    fail(`The Quarantine table does not fit its card or open a drawer as the docs say:\n${problems638.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass('the Devices page\'s Quarantine table fits its card and each row opens a drawer with its acts, as the help and the README say');
  }
}
