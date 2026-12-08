import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, fail, pass, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 680. A platform read of the series rollups (telemetry_1m, telemetry_5m, telemetry_1h) that names
// many devices names their metrics too, as timescaledb/README.md's rule says. Past the 1-minute
// rollup's watermark such a read unions raw telemetry, and one that names devices but no metric may
// walk every named device's entries in the open raw chunk. Each function whose latest declaration
// names a series rollup is listed here with the shape that keeps it bounded: a list of devices with a
// list of metrics, or one device. A new reader fails until it is listed, so its author reads the rule.
// -------------------------------------------------------------------------------------------------
export default function check() {
  const RULE = '**A read that names many devices names their metrics too.**';
  const LISTS = /metric_name\s*=\s*ANY\s*\(/;
  const ONE_DEVICE = /asset_id\s*=\s*\$1\b/;
  const readers = {
    telemetry_carried: ['a list of devices with a list of metrics', LISTS],
    telemetry_changes: ['a list of devices with a list of metrics', LISTS],
    export_telemetry: ['a list of devices with a list of metrics', LISTS],
    threshold_trigger_past_read: ['a list of devices with one metric', /metric_name\s*=\s*v_metric\.name\b/],
    automation_device_intervals: ['a list of devices, or none, with a list of metrics', LISTS],
    frozen_value_trigger_read: ['a list of devices, or none, with a list of metrics', LISTS],
    telemetry_page_start: ['one device, or none', ONE_DEVICE],
    telemetry_rollup_page: ['one device, or none', ONE_DEVICE],
  };

  // Each function's latest declaration: the body between its dollar quotes in the last file to
  // declare it, so a later file's self-check that names a rollup is not read as the function.
  const latest = new Map();
  const files = readdirSync(join(REPO, 'supabase/migrations')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const file of files) {
    const text = read(`supabase/migrations/${file}`);
    for (const m of text.matchAll(/CREATE (?:OR REPLACE )?FUNCTION public\.([a-z_0-9]+)\(/g)) {
      const open = text.slice(m.index).match(/\bAS\s+(\$[a-z_]*\$)/i);
      if (!open) continue;
      const from = m.index + open.index + open[0].length;
      const to = text.indexOf(open[1], from);
      latest.set(m[1], { file, body: text.slice(from, to < 0 ? undefined : to) });
    }
  }

  const problems680 = [];
  const SERIES = /\btelemetry_(?:1m|5m|1h)\b/;
  const found = [...latest].filter(([, { body }]) => SERIES.test(body)).map(([name]) => name).sort();
  for (const name of found) {
    if (!readers[name]) {
      problems680.push(`public.${name}() (${latest.get(name).file}) reads a series rollup and is not listed here: name its metrics when it names many devices, as timescaledb/README.md says, then list it with its shape`);
    }
  }
  for (const [name, [shape, pattern]] of Object.entries(readers)) {
    const fn = latest.get(name);
    if (!fn) problems680.push(`public.${name}() is listed here and no migration declares it`);
    else if (!SERIES.test(fn.body)) problems680.push(`public.${name}() (${fn.file}) no longer reads a series rollup: drop it from this list`);
    else if (!pattern.test(fn.body)) problems680.push(`public.${name}() (${fn.file}) no longer reads ${shape}`);
  }
  if (!read('timescaledb/README.md').includes(RULE)) problems680.push(`timescaledb/README.md does not state the rule ${RULE}`);

  if (problems680.length) {
    fail(`a read of the series rollups may name many devices and no metric:\n${problems680.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass(`the ${found.length} platform functions that read the series rollups each name a list of devices with their metrics, or one device`);
  }
}
