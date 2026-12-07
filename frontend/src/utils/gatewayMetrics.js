/**
 * The metrics an Aber appliance publishes about the gateway itself: its health figures and its
 * status. Ingestion keeps them as current state on the gateway's row (GATEWAY_HEALTH_METRICS and the
 * two status names in ingestion/ingestion.py), shown in the gateway drawer's Health block, so the
 * metric catalog never holds them. Mirror check 215 holds this list to ingestion's.
 *
 * A capture's manifest names the gateway's own metrics, whatever the edge node, in
 * `node_metric_names`. A capture stored before that list falls back to these names, so there a
 * third-party edge node's own metrics read as its devices'.
 */
export const GATEWAY_METRIC_NAMES = Object.freeze([
  'Gateway_Status',
  'Node_Status',
  'Uptime_s',
  'Load_1m',
  'Mem_Available_Bytes',
  'Disk_Free_Bytes',
  'Cert_Expires_At',
  'Agent_Version',
  'Flow_Hash',
])

/** Whether a metric name is one the appliance publishes about the gateway itself. */
export const isGatewayMetric = (name) => GATEWAY_METRIC_NAMES.includes(name)
