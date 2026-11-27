import { fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 639. What the dashboard says of a quarantined device is what Aber does with it. Ingestion drops its
// DDATA, so no place says its readings are held, and Reject deletes the device and what its birth
// declared. The Entities page tells a device registered and held again from one nobody registered, in
// the Devices panel's words for each, from `requarantined_at` read off the device's own row. A refused
// or spent enrolment token is answered with a new install command or a new bundle, never a bundle
// alone, as the appliance's own refusal says.
// -------------------------------------------------------------------------------------------------

/** The places that say what becomes of a quarantined device's readings. */
const SAYS_DROPPED = [
  'frontend/src/navigation.jsx', 'frontend/src/utils/entities.js', 'frontend/src/utils/history.js',
  'help/pages/devices.md', 'help/pages/archives.md',
];

/** The Devices panel's words for each kind, which the Entities warning repeats. */
const KINDS = ['this device is registered, and is held again.', 'Aber could not match it to a registered device.'];

/** The places that tell a person what to do with a refused or spent token, and how often each does. */
const ENROLMENT = [
  ['supabase/functions/enroll-gateway/index.ts', 4], ['forge/gateway-platform/appliance/README.md', 2],
  ['forge/gateway-platform/appliance/bootstrap.mjs', 1],
];

export default function check() {
  const problems639 = [];
  const flat = (text) => text.replace(/\s+/g, ' ');

  // Ingestion: a quarantined device's DDATA is dropped before anything is written.
  const ingestion = flat(read('ingestion/ingestion.py'));
  const ddata = ingestion.slice(ingestion.indexOf('def process_ddata('));
  if (!ddata.includes('if device is None or device.get("is_quarantined"): drop( "quarantined_or_unregistered",')) {
    problems639.push("ingestion.py's process_ddata() no longer drops a quarantined device's DDATA as this check reads it");
  }
  for (const path of SAYS_DROPPED) {
    if (/readings (are |were )?held|held readings|readings held/i.test(flat(read(path)))) problems639.push(`${path} says a quarantined device's readings are held`);
  }
  if (!flat(read('frontend/src/navigation.jsx')).includes('Their readings are dropped until someone approves them.')) {
    problems639.push("navigation.jsx's Quarantine tab does not say its readings are dropped until someone approves them");
  }
  if (!flat(read('frontend/src/components/tabs/DevicesTab.jsx')).includes("'? This deletes the device and the metrics its birth declared, and cannot be undone.")
    || !flat(read('help/pages/devices.md')).includes('It deletes the device and the metrics its birth declared, and cannot be undone.')) {
    problems639.push('Reject, or the help, does not say it deletes the device and the metrics its birth declared');
  }

  // Entities: the Devices panel's words for each kind, from the device's own requarantined_at.
  const panel = flat(read('frontend/src/components/tabs/DevicesTab.jsx'));
  const entities = flat(read('frontend/src/utils/entities.js'));
  for (const words of KINDS) {
    if (!panel.includes(words)) problems639.push(`DevicesTab.jsx's panel no longer says "${words}"`);
    if (!entities.includes(words)) problems639.push(`utils/entities.js does not say "${words}", as the Devices panel does`);
  }
  const api = flat(read('frontend/src/api.js'));
  if (!api.includes("supabase.from('devices').select('id, requarantined_at')")
    || (api.match(/return withHeldAgain\(data\);/g) || []).length !== 2) {
    problems639.push("api.js's Entities reads (/api/v1/entities and findEntities) do not take requarantined_at from each device's row");
  }

  // Enrolment: a new install command or a new bundle, and a released token retried with either.
  for (const [path, times] of ENROLMENT) {
    // A sentence split across string pieces, of any quote, is read whole.
    const text = flat(read(path)).replace(/(?:\\n)?["'`] \+ ["'`]/g, '').toLowerCase();
    if (/generate a new bundle|retry with the same bundle\./.test(text)) problems639.push(`${path} answers a refused or spent token with a bundle alone`);
    if (text.split('issue a new install command, or a new bundle').length - 1 < times) {
      problems639.push(`${path} does not say "issue a new install command, or a new bundle" ${times === 1 ? 'once' : `${times} times`}`);
    }
  }

  if (problems639.length) {
    fail(`What the dashboard says of a held device, or of a refused token, is not what Aber does:\n${problems639.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass('a quarantined device\'s readings are said to be dropped, Entities tells the two kinds of held device apart in the Devices panel\'s words, and a refused token is answered with a new install command or a new bundle');
  }
}
