import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compare, need, read, ROOT } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 215. A gateway's own metrics. Ingestion keeps the appliance's health figures (GATEWAY_HEALTH_METRICS)
// and its status (Gateway_Status, Node_Status) on the gateway's row rather than in the metric catalog,
// and a capture's drawer lists those names apart, each opening the gateway (GATEWAY_METRIC_NAMES in
// frontend/src/utils/gatewayMetrics.js). A name ingestion adds that the list lacks is a chip that
// searches the catalog and finds nothing; one the list keeps that ingestion dropped opens a gateway
// that shows nothing of it.
// -------------------------------------------------------------------------------------------------

export default async function check() {
  const daemon = read('ingestion/ingestion.py').replace(/\r\n/g, '\n');
  const health = need(daemon, /\nGATEWAY_HEALTH_METRICS = \{\n([\s\S]*?)\n\}/, 'GATEWAY_HEALTH_METRICS in ingestion/ingestion.py');
  const status = need(daemon, /if name in \(("[A-Za-z_]+"(?:, "[A-Za-z_]+")*)\) and metric\.HasField\("string_value"\):/, 'the status metrics heartbeat reads in ingestion/ingestion.py');
  if (!health || !status) return;
  const healthNames = [...health[1].matchAll(/^\s*"([A-Za-z0-9_]+)":/gm)].map((m) => m[1]);
  const statusNames = [...status[1].matchAll(/"([A-Za-z_]+)"/g)].map((m) => m[1]);
  const { GATEWAY_METRIC_NAMES } = await import(pathToFileURL(join(ROOT, 'frontend/src/utils/gatewayMetrics.js')).href);
  compare('gatewayMetrics', "a gateway's own metric names", [...GATEWAY_METRIC_NAMES].sort().join(', '),
    [...healthNames, ...statusNames].sort().join(', '));
}
