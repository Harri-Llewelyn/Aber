import { compare, lastDefinition, need, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 186. The id a device publishes under, one rule in two languages. The dashboard's deviceIds()
// (frontend/src/utils/sparkplugId.js) shows it as the Published ID and puts it in the drawer's topic,
// and device_sparkplug_topics (0346) puts it in the DDATA topic aas-api names in a shell. Both follow
// identity_source, the way ingestion last resolved the device: the issued id, the UUID, or else the id
// the device reported, else the issued id. An arm in one and not the other names two topics.
// -------------------------------------------------------------------------------------------------
const SQL_COLUMN = { sparkplug_id: 'issued', id: 'uuid' };

export default function check() {
  const view = lastDefinition('CREATE OR REPLACE VIEW public.device_sparkplug_topics', ';', 'public.device_sparkplug_topics');
  const js = read('frontend/src/utils/sparkplugId.js');
  const sources = Object.fromEntries([...js.matchAll(/^const (SOURCE_[A-Z_]+) = '([a-z_]+)';?\r?$/gm)].map((m) => [m[1], m[2]]));
  const published = need(js, /const published = source === (SOURCE_[A-Z_]+) \? null\s*: source === (SOURCE_[A-Z_]+) \? uuid\s*: device\.(reported_identity);/,
    "the published id's rule in deviceIds() (frontend/src/utils/sparkplugId.js)");
  const fallback = need(js, /return \{ issued, published: published && published !== issued \? published : null \}/,
    'deviceIds() falling back to the issued id (frontend/src/utils/sparkplugId.js)');
  const arms = view && need(view.body, /CASE d\.identity_source\s+([\s\S]*?)\s+END AS topic_device_id/,
    `the CASE on identity_source in device_sparkplug_topics (${view?.file})`);
  if (!view || !published || !fallback || !arms) return;

  const dashboard = [
    `${sources[published[1]]}=issued`,
    `${sources[published[2]]}=uuid`,
    `else=${published[3]}, then issued`,
  ];
  const sql = [...arms[1].matchAll(/WHEN '([a-z_]+)' THEN d\.([a-z_]+)(?:::text)?/g)]
    .map((m) => `${m[1]}=${SQL_COLUMN[m[2]] ?? m[2]}`);
  const otherwise = /ELSE COALESCE\(NULLIF\(d\.([a-z_]+), ''\), d\.sparkplug_id\)/.exec(arms[1]);
  sql.push(otherwise ? `else=${otherwise[1]}, then issued` : 'else=(not read)');
  compare('topicDeviceId', `the arms deviceIds() and device_sparkplug_topics (${view.file}) name a device's published id by`,
    dashboard.join('; '), sql.join('; '));
}
