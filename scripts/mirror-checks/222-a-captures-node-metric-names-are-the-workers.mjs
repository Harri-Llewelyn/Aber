import { compare, need, read } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 222. A capture's node_metric_names come from the same messages, whoever writes the manifest. The
// capture worker records the names of the node-level types (_NODE_TYPES in
// ingestion/capture_worker.py), and the browser, for an uploaded file, the names of NODE_MESSAGE_TYPES
// in frontend/src/api.js. A type one has that the other lacks would file a name as the gateway's own
// in a recorded capture and as a device's in an uploaded one.
// -------------------------------------------------------------------------------------------------

export default function check() {
  const worker = need(read('ingestion/capture_worker.py').replace(/\r\n/g, '\n'),
    /\n_NODE_TYPES = \(((?:"[A-Z]+", )*"[A-Z]+")\)\n/, '_NODE_TYPES in ingestion/capture_worker.py');
  const browser = need(read('frontend/src/api.js').replace(/\r\n/g, '\n'),
    /\nconst NODE_MESSAGE_TYPES = \[((?:'[A-Z]+', )*'[A-Z]+')\];\n/, 'NODE_MESSAGE_TYPES in frontend/src/api.js');
  if (!worker || !browser) return;
  const names = (list) => [...list.matchAll(/["']([A-Z]+)["']/g)].map((m) => m[1]).join(', ');
  compare('captureNodeTypes', "the message types whose metric names are a capture's node_metric_names",
    names(browser[1]), names(worker[1]));
}
