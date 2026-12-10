import { supabase, SUPABASE_URL, SUPABASE_GATEWAY_KEY } from './lib/supabaseClient';
import { withActivityTracking } from './lib/apiActivity';
import { isUuid } from './utils/isUuid';
import { deviceSparkplugId, sparkplugGroupProblem } from './utils/sparkplugId';
import { resolveDeviceLocation, normaliseScope, SCOPE_CELL, SCOPE_AREA_WIDE } from './utils/cellResolution';
import { inServiceDevices } from './utils/inService';
import { isSvgFile, readSvgPlan, decodeSvgBytes, areaPlanFileName, areaPlanPath, AREA_PLAN_MAX_BYTES, PLAN_ROTATIONS } from './utils/areaPlans';
import { edgeFunctionErrorMessage, withReference } from './utils/edgeFunctionError';
import { authServerRefusesSession, isSessionRefusal } from './utils/sessionError';
import { reportSessionRefused, SESSION_REFUSED } from './lib/connectionState';
import { AUDIT_TRAIL_ACTIONS, AUDIT_TRAIL_CLASSES, ENTITY_FIND_LIMIT, ENTITY_TABLE_BY_KIND } from './constants';
import { metricNameError } from './utils/metricGroup';
import { judgePayload } from './utils/payloadConformance';
import { derivedSchemaIds } from './utils/derivedMetric';
import { lineageVersionLabel } from './utils/schemaVersion';
import { readSetting } from './config';
import { BACKUP_OFFSITE_SETTING_KEYS } from './utils/backupOffsite';
import { ALLOWED_HOSTS_KEY, DELIVERY_LOG_LIMIT, EMAIL_MIN_SEVERITY_KEY, EMAIL_ROLES_KEY } from './utils/notifications';
import { factorError, normaliseCode } from './utils/secondFactor';
import {
  MODEL_3D_EXTENSIONS,
  isAcceptedModelFile,
  modelContentType,
  modelStoragePath
} from './utils/model3d';
import { PICTURE_BUCKET, picturePath } from './utils/picture';
import { hasNameplateValue, mandatoryNameplatePaths } from './utils/nameplate';

// A device has two relationships to a cell: `devices.gateway_id -> gateways.cell_id` is the data
// path, and `devices.cell_id` is the cell the device is in when its `location_scope` is 'cell'
// (a device that follows its gateway has none). The effective cell is resolved by
// public.device_locations and merged onto each row as `effective_cell_id` / `location_source` /
// `cell_mismatch`; `cell_id` stays the raw column. Read `effective_cell_id` to display, `cell_id`
// to edit. No embed can express "unless the child has a place of its own".
// `asset_id` on a row mapped here is the device UUID, a quarantined device's too. A `telemetry` or
// `asset_config` row's `asset_id` is the `sparkplug_id`: toTelemetryKey() takes one to the other.
/**
 * The IDTA Digital Nameplate template the editor and the AAS exporter both work against.
 * Mirrors NAMEPLATE_TEMPLATE_ID in supabase/functions/_shared/aas/shell.ts; the version is part
 * of the identifier, so the two must move together.
 */
const NAMEPLATE_TEMPLATE_ID = 'https://admin-shell.io/idta/nameplate/3/0/Nameplate';

/** Contact Information, which defines the elements of the nameplate's address. Mirrors shell.ts. */
const CONTACT_INFORMATION_TEMPLATE_ID = 'https://admin-shell.io/zvei/nameplate/1/0/ContactInformations';

/**
 * Which nameplate fields a device can answer for itself, and the OPC 40001 Machinery concept that
 * answers them, by its ExpandedNodeId. Mirrors OPC_MACHINERY and the exporter's resolution order in
 * supabase/functions/_shared/aas/shell.ts (a published value wins over a stored one, and of the
 * metrics a device declared, one carrying the id as its own answers before one carrying it as a
 * further id). Keyed by `device_nameplate` column.
 */
const NAMEPLATE_PUBLISHED_BY = new Map([
  ['uri_of_the_product', 'nsu=http://opcfoundation.org/UA/Machinery/;i=6015'],
  ['manufacturer_name', 'nsu=http://opcfoundation.org/UA/Machinery/;i=6002'],
  ['manufacturer_product_designation', 'nsu=http://opcfoundation.org/UA/Machinery/;i=6008'],
  ['serial_number', 'nsu=http://opcfoundation.org/UA/Machinery/;i=6003'],
  ['year_of_construction', 'nsu=http://opcfoundation.org/UA/Machinery/;i=6004'],
  ['software_version', 'nsu=http://opcfoundation.org/UA/Machinery/;i=6011']
]);

const mapDeviceRow = (d, gateway, location) => {
  const loc = location || resolveDeviceLocation(d, gateway);
  return {
    ...d,
    asset_id: d.id,
    asset_name: d.name,
    sparkplug_id: d.sparkplug_id ?? deviceSparkplugId(d.id),
    active_gateway_id: d.gateway_id ?? gateway?.id ?? null,
    gateway_name: gateway?.name ?? null,
    effective_cell_id: loc.effective_cell_id,
    gateway_cell_id: loc.gateway_cell_id,
    location_scope: loc.location_scope,
    location_source: loc.location_source,
    cell_mismatch: loc.cell_mismatch,
    explicit_area_id: loc.explicit_area_id,
    effective_area_id: loc.effective_area_id
  };
};

const mapGatewayRow = (g, locations) => {
  const devices = (g.devices || []).map(d => mapDeviceRow(d, g, locations?.get(d.id)));
  return {
    ...g,
    gateway_id: g.id,
    gateway_name: g.name,
    devices,
    // Its devices in service (utils/inService.js): `devices` also lists archived ones and replay
    // lanes, so the Playback gateway's count is 0.
    device_count: inServiceDevices(devices).length
  };
};

// PostgREST embeds. Kept as constants so the Cells and Gateways queries stay in step.
// cell_id and location_scope are selected so that local resolution still works when the
// device_locations read fails -- see loadDeviceLocations().
const DEVICE_EMBED =
  'id, name, description, sparkplug_id, reported_identity, identity_source, status, is_quarantined, ' +
  // `shadow_of` (0060) says this device exists to RECEIVE a replay rather than to report a machine.
  // Selected because the Capture page filters on it: a shadow device is not a capture subject, and
  // without the column the filter silently matches nothing. `first_dbirth_at` tells a device that
  // went quiet from one never heard from (isNeverSeen()), for the devices column's summary.
  'is_archived, gateway_id, cell_id, area_id, location_scope, created_at, model_3d_path, shadow_of, ' +
  'first_dbirth_at';
const GATEWAY_EMBED =
  `id, name, description, sparkplug_id, cell_id, area_id, location_scope, access_url, status, last_heartbeat, ` +
  // `enrolled_at`, `forge_repository_at` and `forge_archived_at` decide what
  // GatewayRepositoryPanel renders: whether the gateway has enrolled, whether enrolment got as far
  // as creating its repository, and whether the sweep has since put that repository into the
  // forge's archive. The gateways query selects `*` and carries them either way; an embed names
  // its columns, so a gateway read through one would otherwise arrive with all three undefined and
  // read as never enrolled.
  `enrolled_at, forge_repository_at, forge_archived_at, ` +
  `deployment, is_simulated, is_shadow, is_archived, archived_at, created_at, devices(${DEVICE_EMBED})`;

/**
 * Effective cell per device, keyed by device id, read from public.device_locations.
 * Non-fatal: on failure the callers fall back to resolveDeviceLocation(), the same expression
 * evaluated locally.
 */
async function loadDeviceLocations() {
  const { data, error } = await supabase.from('device_locations').select('*');
  if (error) return null;
  return new Map((data || []).map(row => [row.device_id, row]));
}

/**
 * Directory rows, each quarantined device in service given `requarantined_at` from its own row (0328),
 * which entity_directory does not carry: null for a device nobody registered, the time for one held
 * again. Every role reads `devices`. Non-fatal: on failure the rows come back as they were, and the
 * Entities page words such a device for either kind.
 */
async function withHeldAgain(rows) {
  const list = rows || [];
  const ids = list.filter(r => r?.kind === 'devices' && r.state === 'active' && r.variant === 'quarantined').map(r => r.id);
  if (ids.length === 0) return list;
  const { data, error } = await supabase.from('devices').select('id, requarantined_at').in('id', ids);
  if (error) return list;
  const heldAt = new Map((data || []).map(d => [d.id, d.requarantined_at ?? null]));
  return list.map(r => (heldAt.has(r.id) ? { ...r, requarantined_at: heldAt.get(r.id) } : r));
}

// PostgREST rejects '' for a UUID/foreign-key column; the UI's "unassigned" option
// submits exactly that.
const emptyToNull = (v) => (v === '' || v === undefined ? null : v);

// devices_name_not_blank and gateways_name_not_blank refuse a name of nothing or of spaces. The
// constraint's name says nothing to the person who typed it, so a refusal by either says the rule;
// any other error comes back as it was. Mirror: supabase/migrations/0284.
const BLANK_NAME = {
  device: { constraint: /devices_name_not_blank/, sentence: 'Give the device a name' },
  gateway: { constraint: /gateways_name_not_blank/, sentence: 'Give the gateway a name' }
};
const nameRefusal = (error, kind) =>
  error?.code === '23514' && BLANK_NAME[kind].constraint.test(error.message || '')
    ? new Error(BLANK_NAME[kind].sentence)
    : error;

// gateways_deployment_valid's three values. Anything else reads as 'remote', the type that needs an
// appliance, so a gateway is never created that quietly gets no hardware.
const deploymentFrom = (v) => (v === 'host' || v === 'third_party' ? v : 'remote');

/**
 * `semantic_id` and `semantic_id_type` as every write stores them: the id trimmed, and the type NULL
 * whenever the id is, so the pair is never half-populated. A type with no id would export as an AAS
 * Reference with no key.
 */
const semanticIdPair = (body) => {
  const semanticId = emptyToNull(String(body?.semantic_id ?? '').trim());
  return {
    semantic_id: semanticId,
    semantic_id_type: semanticId ? emptyToNull(body?.semantic_id_type) : null
  };
};

/**
 * `metric_catalog.permitted_values` as the column holds it: a list of strings, or NULL for none.
 * metric_catalog_permitted_values_shape refuses an empty list, a NULL element and an empty string.
 */
const permittedValuesColumn = (values) => {
  const list = Array.isArray(values) ? values.map(v => String(v).trim()).filter(Boolean) : [];
  return list.length > 0 ? list : null;
};

// The UI carries a device's gateway as `active_gateway_id`; the column is `gateway_id`.
const gatewayIdFrom = (body) => emptyToNull(body.active_gateway_id ?? body.gateway_id);

/**
 * The location columns a request is actually trying to set; `{}` when it mentions none, so a
 * partial update cannot blank a field it never sent. The scope decides the other two, as the CHECK
 * constraints do: a wide scope clears the cell, and only area-wide keeps an area.
 */
function locationFieldsFrom(body) {
  const fields = {};
  if ('cell_id' in body) fields.cell_id = emptyToNull(body.cell_id);
  if ('area_id' in body) fields.area_id = emptyToNull(body.area_id);
  if ('location_scope' in body) {
    fields.location_scope = normaliseScope(body.location_scope);
    if (fields.location_scope !== SCOPE_CELL) fields.cell_id = null;
    if (fields.location_scope !== SCOPE_AREA_WIDE) fields.area_id = null;
  }
  return fields;
}

// A place on an area plan is a fraction 0..1 or nothing; the form submits '' or null for nothing.
const planCoordFrom = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
};

/** How many people the Apps table names for each app: the most chips a one-line column shows (TagList). */
export const APP_PEOPLE_SHOWN = 6;

export const TELEMETRY_PAGE_SIZE = 500;
// The most rows one telemetry route asks for. A page is read through telemetry_page() (0315), so the
// historian sends that page and the rows before it, not every row inside the time bound.
const TELEMETRY_MAX_ROWS = 5000;

/**
 * Ceiling on a single CSV export, across every device and metric in it: export_telemetry()'s
 * c_max_rows (0279), which returns the readings up to the minute it is reached and says it was
 * truncated (mirror check 92). Higher than TELEMETRY_MAX_ROWS because an export is a deliberate act,
 * and one call that is bounded in the database.
 */
export const TELEMETRY_EXPORT_MAX_ROWS = 50000;

/**
 * Rollup resolutions a caller may ask for, and the relation each maps to.
 *
 * Continuous aggregates in TimescaleDB (timescaledb/aggregates.sql), exposed over the FDW. A
 * trend over a month is made cheap by there being fewer rows, not by asking for fewer.
 *
 * The CSV export defaults to raw and may ask for these. A bucket average is not a reading any
 * instrument produced, so a rollup is never substituted for raw silently; past the raw retention
 * window it is the only thing that still answers.
 */
const TELEMETRY_RESOLUTIONS = {
  '1m': { relation: 'telemetry_1m', bucketMinutes: 1 },
  '5m': { relation: 'telemetry_5m', bucketMinutes: 5 },
  '1h': { relation: 'telemetry_1h', bucketMinutes: 60 }
};

/**
 * The relation each resolution reads, keyed as `telemetry_horizons` names them. Exported for the
 * test that checks the export dialog's resolution list against it; the app does not read it.
 */
export const TELEMETRY_RESOLUTION_RELATIONS = Object.freeze({
  raw: 'telemetry',
  ...Object.fromEntries(Object.entries(TELEMETRY_RESOLUTIONS).map(([k, v]) => [k, v.relation]))
});

/**
 * The bucket widths History charts at, finest first, and the words the page names each by: the
 * rollups', then a day, which telemetry_carried() (0233) combines from the hourly rollup so that a
 * year of one series fits under the row cap. The row cap picks one per read (utils/history.js).
 */
export const HISTORY_RESOLUTIONS = Object.freeze([
  { id: '1m', minutes: TELEMETRY_RESOLUTIONS['1m'].bucketMinutes, words: '1-minute buckets' },
  { id: '5m', minutes: TELEMETRY_RESOLUTIONS['5m'].bucketMinutes, words: '5-minute buckets' },
  { id: '1h', minutes: TELEMETRY_RESOLUTIONS['1h'].bucketMinutes, words: '1-hour buckets' },
  { id: '1d', minutes: 1440, words: '1-day buckets' },
]);

/** The most rows one History read asks for: the telemetry routes' cap. */
export const HISTORY_MAX_ROWS = TELEMETRY_MAX_ROWS;

/**
 * History's read of every change of a text or a flag, telemetry_changes() (0254), as its bounds
 * are: past HISTORY_MAX_CHANGES changes of one metric, or HISTORY_CHANGE_READINGS readings, a chart
 * shows its buckets instead. At most HISTORY_CHANGE_SERIES series a read.
 */
export const HISTORY_MAX_CHANGES = 2000;
export const HISTORY_CHANGE_READINGS = 20000;
export const HISTORY_CHANGE_SERIES = 50;

/**
 * The most alert occurrences History's Alerts tab lists for one window. It asks
 * alert_occurrences() (0243) for one more, to say when more fired; the function's own bound is
 * 5,000.
 */
export const ALERT_HISTORY_LIMIT = 1000;

/**
 * How many of the newest occurrences of automations' alerts the Automations page reads, for each
 * automation's last firing and its recent firings. An automation whose last firing is older than the
 * newest AUTOMATION_ALERT_LIMIT shows none: the alerts firing now are read apart, so they are never missed.
 */
export const AUTOMATION_ALERT_LIMIT = 2000;

/** How many of a built-in rule's newest occurrences its Recent Firings dialog lists. */
export const BUILT_IN_OCCURRENCE_LIMIT = 20;

/**
 * History's Overview read, telemetry_coverage() (0245), as its bounds are: one row a device, so no
 * LIMIT is involved (see TELEMETRY_MAX_ROWS). At most COVERAGE_MAX_DEVICES a read. More than
 * COVERAGE_SMALL_SELECTION devices read only the device rollups' own widths, 5 minutes and 1 hour,
 * and the page shows them at most COVERAGE_LARGE_MAX_HOURS at once; that many or fewer may take
 * any block width.
 */
export const COVERAGE_MAX_DEVICES = 1000;
export const COVERAGE_SMALL_SELECTION = 40;
export const COVERAGE_LARGE_MAX_HOURS = 169;
export const COVERAGE_ROLLUP_MINUTES = Object.freeze([5, 60]);

/**
 * History's hour-of-day read, telemetry_hour_of_day() (0265): it reads one hourly bucket for each
 * hour of the window for each device, and refuses more than HOUR_OF_DAY_MAX_ROWS of them, as
 * telemetry_carried() does. The page checks the same arithmetic before it asks.
 */
export const HOUR_OF_DAY_MAX_ROWS = 50000;

/**
 * History's group read, telemetry_carried_by_group() (0276): it reads every device's series through
 * telemetry_carried(), which refuses more than HISTORY_GROUP_READ_ROWS buckets times devices, and
 * returns one row per group per bucket, so the row cap (HISTORY_MAX_ROWS) holds what is returned.
 * The page checks both before it asks.
 */
export const HISTORY_GROUP_READ_ROWS = 50000;

/**
 * The lower time bound applied when a caller supplies none.
 *
 * A page read counts every row inside its bounds on the historian before it reads the page, so a
 * query with no time predicate would count an asset's entire history. Every live caller already
 * passes a window; this exists so the next caller cannot reintroduce the unbounded scan by omitting
 * an argument.
 */
export const TELEMETRY_DEFAULT_WINDOW_MINUTES = 60;

/**
 * Resolve the `time >= ...` bound for one telemetry query. Exported for the test that pins the
 * "never unbounded" property; call sites go through queryTelemetry.
 *
 * An explicit `from` is honoured verbatim. When only `to` is given the window is measured back
 * from `to`, not from now.
 */
export function telemetryLowerBound({ minutes, fromTime, toTime } = {}) {
  if (fromTime) return fromTime;

  const window = Number.isFinite(minutes) && minutes > 0 ? minutes : TELEMETRY_DEFAULT_WINDOW_MINUTES;
  const anchor = toTime ? Date.parse(toTime) : Date.now();
  // An unparseable `to` falls back to now rather than producing an Invalid Date, which would
  // serialise as null and drop the predicate entirely -- the exact failure this guards against.
  const end = Number.isFinite(anchor) ? anchor : Date.now();

  return new Date(end - window * 60000).toISOString();
}

/**
 * `telemetry.asset_id` and `asset_config.asset_id` are keyed by the device's immutable
 * `sparkplug_id`; the UI works in device UUIDs. A pure local derivation. A non-UUID value passes
 * through unchanged, so the query comes back empty rather than widening to every device.
 */
function toTelemetryKey(assetId) {
  if (!assetId) return '';
  return isUuid(assetId) ? deviceSparkplugId(assetId) : assetId;
}

/**
 * A page of the `telemetry` view, a postgres_fdw projection of the TimescaleDB hypertable, or of a
 * rollup, newest first. Read through telemetry_page() or telemetry_rollup_page() (0315), which bring
 * across the page's rows, not every row in the window as a read of the view did.
 *
 * @param minutes  Relative window, "the last N minutes"; the primary form.
 * @param from,to  Absolute ISO bounds, for the export dialog. An explicit bound wins over
 *                 `minutes`.
 *
 * Every query leaves here with a lower time bound; see TELEMETRY_DEFAULT_WINDOW_MINUTES.
 */
async function queryTelemetry({ assetId, metricName, minutes, from: fromTime, to: toTime, limit, offset, resolution } = {}) {
  const pageSize = Math.min(
    Number.isFinite(limit) && limit > 0 ? limit : TELEMETRY_PAGE_SIZE,
    TELEMETRY_MAX_ROWS
  );
  const from = Number.isFinite(offset) && offset > 0 ? offset : 0;

  // `resolution` selects a rollup instead of the raw hypertable; the row shape differs (bucket,
  // avg/min/max/last), documented as TelemetryBucket in docs/openapi.yaml. An unknown resolution
  // is refused, not ignored: falling back to raw would scan what the rollup exists to avoid.
  const rollup = TELEMETRY_RESOLUTIONS[resolution];
  if (resolution && !rollup) {
    throw new Error(
      `unknown telemetry resolution '${resolution}'; expected one of ${Object.keys(TELEMETRY_RESOLUTIONS).join(', ')} (or omit it for raw)`
    );
  }

  // Absolute bounds win over the relative window -- see the parameter note above. `to` is
  // applied on its own if that is all the caller gave; the lower bound is never left to them.
  // The floor applies to a rollup too: fewer rows per hour is not the same as few rows.
  const page = {
    p_asset_id: toTelemetryKey(assetId) || null,
    p_metric_name: metricName || null,
    p_from: telemetryLowerBound({ minutes, fromTime, toTime }),
    p_to: toTime || null,
    p_limit: pageSize,
    p_offset: from
  };
  const { data, error } = rollup
    ? await supabase.rpc('telemetry_rollup_page', { p_resolution: resolution, ...page })
    : await supabase.rpc('telemetry_page', page);

  if (error) throw error;
  return data || [];
}

/**
 * The newest sample per (asset, metric), read from `public.telemetry_latest`.
 *
 * The collapse happens in the database: the view's `DISTINCT ON` runs on the TimescaleDB side
 * against the (asset_id, metric_name, time DESC) index and only the answer crosses the FDW, so
 * the cost is bounded by how many series exist. `minutes` is honoured as a staleness bound, so a
 * machine that last reported in March does not reappear with a March reading as current state.
 */
async function queryLatestTelemetry({ assetId, minutes } = {}) {
  const telemetryKey = toTelemetryKey(assetId);

  let query = supabase.from('telemetry_latest').select('*');
  if (telemetryKey) query = query.eq('asset_id', telemetryKey);

  const window = Number.isFinite(minutes) && minutes > 0 ? minutes : TELEMETRY_DEFAULT_WINDOW_MINUTES;
  query = query.gte('time', new Date(Date.now() - window * 60000).toISOString());

  const { data, error } = await query.limit(TELEMETRY_MAX_ROWS);
  if (error) throw error;
  return data || [];
}

/**
 * The oldest timestamp each telemetry resolution holds, as `{ telemetry: Date|null, ... }`.
 *
 * WHAT IS HELD, NOT WHAT THE POLICY PROMISES. `public.telemetry_horizons` reads min() from each
 * relation on the TimescaleDB side; a stack installed three weeks ago reports three weeks of raw
 * however `timescaledb.retention.retainFor` is set. A null means that relation is empty, which the
 * caller must not read as "does not reach that far": an empty stack covers nothing at any
 * resolution, and offering to switch would return nothing either.
 *
 * NEVER THROWS. This decorates the export dialog; a stack whose historian is unreachable must
 * still be able to attempt an export and get the real error from the export itself, rather than a
 * dialog that refuses to open.
 */
async function queryTelemetryHorizons() {
  try {
    const { data, error } = await supabase.from('telemetry_horizons').select('*');
    if (error) throw error;
    const out = {};
    for (const row of data || []) {
      const at = row?.oldest ? new Date(row.oldest) : null;
      out[row.relation] = at && !Number.isNaN(at.getTime()) ? at : null;
    }
    return out;
  } catch {
    return {};
  }
}

const mapAuditTrailRow = (t) => ({
  ...t,
  event_id: t.id || t.event_id,
  timestamp: t.recorded_at || t.timestamp,
  event_type: t.action || t.event_type,
  description: t.description || `Action ${t.action} on ${t.entity_type} [${t.entity_id}]`,
  metadata: t.metadata || { old_data: t.old_data, new_data: t.new_data, changed_by: t.changed_by }
});

/**
 * The 3D-model bucket. Public-read by design: an exported AAS `File` element must be
 * dereferenceable by a viewer with no session. Writes are gated by RLS
 * (supabase/storage-policies.sql). Resolved from the environment, as storage-init.mjs and the
 * policies resolve it; the default is the same name.
 */
const MODEL_3D_BUCKET = readSetting('VITE_MODEL_3D_BUCKET', 'asset-3d-models');

/**
 * Broker captures: recorded Sparkplug traffic, for playback through `ingestion/capture.py`.
 *
 * Private: a capture is a recording of every device id, metric name and value that spoke in the
 * window. Objects live under `<sparkplug_id>/` of the subject that was recorded; the prefix is
 * enforced by RLS (supabase/storage-policies.sql), and the paths here follow the rule.
 */
const CAPTURE_BUCKET = readSetting('VITE_CAPTURE_BUCKET', 'broker-captures');

/** A job's id, the one thing the History's one-job read writes into its filter. */
const JOB_HISTORY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/*
 * The columns a list read a page at a time sorts by, on the server: each sortable header's id, as
 * `?sort=` carries it, and the column of the view the list reads (0347) that holds what the cell
 * shows. Mirror check 190 holds each to a column of its view.
 */
export const BACKUP_RUN_SORT = Object.freeze({
  when: 'sort_when', status: 'sort_status', origin: 'origin', note: 'sort_note', size: 'sort_size', offsite: 'sort_offsite'
});
export const JOB_HISTORY_SORT = Object.freeze({
  started: 'created_at', subject: 'sort_subject', status: 'sort_status', length: 'elapsed_seconds'
});

/**
 * A paged list's order: the column `sort` names ({ column, descending }, or null), its empty cells
 * last either way, then the list's own order, `newest` and then id, newest first. Equal rows keep
 * that order, as in a table sorted in the browser, and the id makes the order total, so a longer
 * read from the top repeats and skips nothing.
 */
const pagedOrder = (query, columns, sort, newest) => {
  const column = sort && Object.hasOwn(columns, sort.column) ? columns[sort.column] : null;
  const sorted = column ? query.order(column, { ascending: !sort.descending, nullsFirst: false }) : query;
  return sorted.order(newest, { ascending: false }).order('id', { ascending: false });
};

/**
 * Area plans. Private, and the name is fixed: scripts/storage-init.mjs and
 * supabase/storage-policies.sql name it too. Objects live under `<area_id>/`, which the write
 * policy confines to an area that exists.
 */
const AREA_PLAN_BUCKET = 'area-plans';

/**
 * Object URLs for downloaded plans, by path. A plan is fetched once per session through the
 * authenticated client and handed to an <img> as a blob URL, so no signed URL expires under a
 * wall display and the SVG never becomes part of the page.
 */
const areaPlanUrls = new Map();

/** The blob URL for a stored plan, downloading it on first use. Null with no path. */
export async function loadAreaPlanUrl(path) {
  if (!path) return null;
  if (areaPlanUrls.has(path)) return areaPlanUrls.get(path);
  const { data, error } = await supabase.storage.from(AREA_PLAN_BUCKET).download(path);
  if (error) throw new Error(error.message || 'Could not load the area plan');
  const blob = data.type === 'image/svg+xml' ? data : new Blob([data], { type: 'image/svg+xml' });
  const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null;
  areaPlanUrls.set(path, url);
  return url;
}

/**
 * The capture-file version this stack reads. Mirrors `CAPTURE_VERSION` in ingestion/capture.py,
 * which is the authority; checked at upload so a file the tool would refuse is refused here.
 */
export const CAPTURE_VERSION = 1;

/**
 * The filename a server offered in Content-Disposition, or null.
 *
 * Read from the header rather than composed here, so the download is named the same as the
 * folder inside it. Only the plain `filename="..."` form is parsed; a null falls back to a name
 * of the caller's own.
 */
function filenameFromDisposition(header) {
  const match = /filename="([^"]+)"/i.exec(header || '');
  return match ? match[1] : null;
}

/** The payload encodings a capture file may name, as ingestion/capture.py reads them. */
export const CAPTURE_ENCODINGS = ['protobuf', 'json'];

/**
 * What an edge node publishes, in capture.py's order; the D types carry a device segment. The N
 * types' metric names are a manifest's `node_metric_names`, as capture_worker._NODE_TYPES has them
 * (mirror check 222).
 */
const NODE_MESSAGE_TYPES = ['NBIRTH', 'NDATA', 'NDEATH'];
const DEVICE_MESSAGE_TYPES = ['DBIRTH', 'DDATA', 'DDEATH'];
const EDGE_NODE_MESSAGE_TYPES = [...NODE_MESSAGE_TYPES, ...DEVICE_MESSAGE_TYPES];

/** The latest a message may come after the first one: 24 hours. */
const MAX_OFFSET_MS = 24 * 60 * 60 * 1000;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** capture.py's _json_kind(): a value's JSON type, for a refusal. A missing key reads as null. */
function jsonKind(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return 'a boolean';
  if (typeof value === 'number') return 'a number';
  if (typeof value === 'string') return 'a string';
  return Array.isArray(value) ? 'an array' : 'an object';
}

/** A value as Python's repr() writes it, so a refusal reads the same here and in capture.py. */
function pyRepr(value) {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value !== 'string') return JSON.stringify(value);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let body = '';
  for (const ch of value) {
    if (ch === '\\') body += '\\\\';
    else if (ch === quote) body += `\\${quote}`;
    else if (ch === '\n') body += '\\n';
    else if (ch === '\r') body += '\\r';
    else if (ch === '\t') body += '\\t';
    else if (ch.codePointAt(0) >= 0xd800 && ch.codePointAt(0) <= 0xdfff) {
      body += `\\u${ch.codePointAt(0).toString(16)}`;
    } else if (ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f) {
      body += `\\x${ch.codePointAt(0).toString(16).padStart(2, '0')}`;
    } else body += ch;
  }
  return quote + body + quote;
}

/**
 * What is wrong with a parsed capture file, or null when nothing is.
 *
 * ingestion/capture.py's check_capture() applies the same rules again before a playback, with the
 * same words: the document's version, epoch and messages; each message's shape, topic, metrics,
 * encoding and offset, a message named by its 0-based index. Whether the file holds a birth
 * certificate is not a rule here: a birthless file stores, and playback refuses it.
 */
export function captureFileProblem(doc) {
  if (Array.isArray(doc)) return 'That looks like a Node-RED flow export, not a capture.';
  if (!isObject(doc)) return 'A capture is a JSON object. This file is not one.';
  const version = doc.aber_capture_version;
  if (version === undefined) {
    return 'That file carries no aber_capture_version, so it is not a broker capture.';
  }
  if (version !== CAPTURE_VERSION) {
    return `That capture is version ${version} and this stack reads version ${CAPTURE_VERSION}. ` +
      'capture.py refuses a version it does not know rather than guessing at the difference.';
  }
  if (!('capture_epoch_ms' in doc)) return 'capture has no capture_epoch_ms; it cannot be rebased';
  if (!isNumber(doc.capture_epoch_ms)) {
    return `capture_epoch_ms is ${jsonKind(doc.capture_epoch_ms)}, not a number; it cannot be rebased`;
  }
  if (!Array.isArray(doc.messages)) {
    return `the capture's messages are ${jsonKind(doc.messages)}, not an array`;
  }
  if (doc.messages.length === 0) {
    return 'That capture contains no messages, so there would be nothing to play back.';
  }
  let previous = 0;
  for (let i = 0; i < doc.messages.length; i += 1) {
    const problem = messageProblem(doc.messages[i], previous);
    if (problem) return `message ${i}: ${problem}`;
    previous = doc.messages[i].offset_ms;
  }
  return null;
}

/** capture.py's _check_message(), in its order. */
function messageProblem(message, previous) {
  if (!isObject(message)) return `it is ${jsonKind(message)}, not an object`;
  if (!('topic' in message)) return 'it has no topic';
  const topic = topicProblem(message.topic);
  if (topic) return topic;
  const payload = message.payload;
  if (!isObject(payload)) return `its payload is ${jsonKind(payload)}, not an object`;
  if ('metrics' in payload) {
    if (!Array.isArray(payload.metrics)) {
      return `its metrics are ${jsonKind(payload.metrics)}, not an array`;
    }
    const index = payload.metrics.findIndex(metric => !isObject(metric));
    if (index !== -1) {
      return `its metric ${index} is ${jsonKind(payload.metrics[index])}, not an object`;
    }
  }
  const encoding = 'encoding' in message ? message.encoding : 'protobuf';
  if (!CAPTURE_ENCODINGS.includes(encoding)) {
    return `its encoding ${pyRepr(encoding)} is neither 'protobuf' nor 'json'`;
  }
  if (!('offset_ms' in message)) return 'it has no offset_ms';
  const offset = message.offset_ms;
  if (!isNumber(offset) || !Number.isInteger(offset)) {
    return `its offset_ms is ${pyRepr(offset)}, not a whole number of milliseconds`;
  }
  if (offset < 0) return `its offset_ms ${offset} is negative`;
  if (offset < previous) {
    return `its offset_ms ${offset} is earlier than the message before it (${previous}): the ` +
      'messages are out of order';
  }
  if (offset > MAX_OFFSET_MS) {
    return `its offset_ms ${offset} is more than 24 hours after the first message, the longest a ` +
      'capture may run';
  }
  return null;
}

/** capture.py's segment_problem(): a group, edge node or device id an edge node may publish. */
function segmentProblem(segment) {
  if (!segment) return 'is empty';
  for (const [ch, name] of [['+', "'+'"], ['#', "'#'"], ['/', "'/'"], ['\0', 'a NUL character']]) {
    if (segment.includes(ch)) return `contains ${name}`;
  }
  const wellFormed = typeof segment.isWellFormed === 'function'
    ? segment.isWellFormed()
    : !LONE_SURROGATE.test(segment);
  return wellFormed ? null : 'is not valid UTF-8';
}

/** capture.py's check_topic(): exactly spBv1.0/<group>/<type>/<edge node>[/<device>]. */
function topicProblem(topic) {
  if (typeof topic !== 'string') return `its topic is ${jsonKind(topic)}, not a string`;
  const parts = topic.split('/');
  if (parts[0] !== 'spBv1.0' || (parts.length !== 4 && parts.length !== 5)) {
    return `topic ${pyRepr(topic)} is not spBv1.0/<group>/<type>/<edge node>[/<device>]`;
  }
  const type = parts[2];
  if (!EDGE_NODE_MESSAGE_TYPES.includes(type)) {
    return `topic ${pyRepr(topic)}: ${type} is not one of the six message types an edge node ` +
      `publishes (${EDGE_NODE_MESSAGE_TYPES.join(', ')})`;
  }
  const hasDevice = parts.length === 5;
  if (hasDevice !== DEVICE_MESSAGE_TYPES.includes(type)) {
    return `topic ${pyRepr(topic)}: a ${type} ${hasDevice ? 'never has' : 'always has'} a device segment`;
  }
  for (const [name, segment] of [['group', parts[1]], ['edge node', parts[3]], ['device', hasDevice ? parts[4] : null]]) {
    const problem = segment !== null && segmentProblem(segment);
    if (problem) return `topic ${pyRepr(topic)}: the ${name} segment ${problem}`;
  }
  return null;
}

/**
 * False for Sparkplug plumbing (bdSeq, Node Control/*, Device Control/*) and the identity metrics,
 * which are not the machine's. capture_worker.is_machine_metric() states the same rule.
 */
export function isMachineMetric(name) {
  return !(name === 'bdSeq' || name.startsWith('Node Control/') || name.startsWith('Device Control/')
    || ['Asset_ID', 'Asset_Name', 'Instance_UUID', 'Schema_UUID'].includes(name));
}

/**
 * The manifest for a capture uploaded through the browser.
 *
 * The other half of a contract `capture_worker._manifest()` writes; the fields are named in
 * `captures.manifest`'s COMMENT, which is the authority. `birth_captured` is computed from the
 * messages, not trusted: false means a playback refuses it: a replay opens with the edge node's
 * NBIRTH. `node_metric_names` is the part of `metric_names` an edge node published about itself.
 * Names are capped by `capped_capture_manifest()` in the database, not here.
 */
export function captureManifest(parsed) {
  const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
  const names = [];
  const seen = new Set();
  const nodeNames = new Set();
  const topics = new Set();
  // The identities in the file, so a playback can be set up without downloading it again. Every
  // captured device id has to be mapped onto a device of the target gateway, and the dialog builds
  // that from dropdowns.
  const edgeNodes = [];
  const devices = [];
  let birth = false;
  let usesAliases = false;

  for (const message of messages) {
    let nodeLevel = false;
    if (message?.topic) {
      topics.add(message.topic);
      // spBv1.0/<group>/<type>/<edge>[/<device>]
      const parts = String(message.topic).split('/');
      const type = parts[2];
      nodeLevel = parts.length === 4 && NODE_MESSAGE_TYPES.includes(type);
      if (type === 'NBIRTH') birth = true;
      if (parts[3] && !edgeNodes.includes(parts[3])) edgeNodes.push(parts[3]);
      if (parts[4] && !devices.includes(parts[4])) devices.push(parts[4]);
    }
    for (const metric of message?.payload?.metrics || []) {
      // See capture_worker._manifest(): a metric with an alias and no name is the only kind that
      // a missing birth certificate actually costs anything.
      if (!metric?.name && metric?.alias !== undefined && metric?.alias !== null) usesAliases = true;
      if (metric?.name && !seen.has(metric.name)) {
        seen.add(metric.name);
        if (isMachineMetric(metric.name)) names.push(metric.name);
      }
      if (nodeLevel && metric?.name && isMachineMetric(metric.name) && !nodeNames.has(metric.name)) {
        nodeNames.add(metric.name);
      }
    }
  }

  const durationMs = Number(parsed?.duration_ms) || 0;
  const lastOffset = Number(messages[messages.length - 1]?.offset_ms) || 0;
  return {
    metric_names: names,
    node_metric_names: [...nodeNames],
    topic_count: topics.size,
    observed_rate_hz: durationMs > 0
      ? Math.round((messages.length / (durationMs / 1000)) * 1000) / 1000
      : 0,
    birth_captured: birth,
    // Absent rather than false: nobody asked this file's gateway for a rebirth, so claiming either
    // way would be inventing a fact about a recording this stack did not make.
    rebirth_requested: null,
    edge_node_ids: edgeNodes,
    device_ids: devices,
    uses_aliases: usesAliases,
    // How long the file spans. No stop reason: this stack did not make the recording.
    duration_ms: lastOffset
  };
}

/**
 * A signed storage URL that a new tab can actually open.
 *
 * The browser requests a signed URL with no headers, and the gateway rejects any request with no
 * `apikey` before storage-api sees the token (401 "No API key found in request"). Putting the
 * anon key in the URL is not a leak: it is in the bundle every visitor downloads, and what
 * authorises the request is the signed token, scoped to one object for sixty seconds.
 */
function withApiKey(signedUrl) {
  if (!signedUrl) return signedUrl;
  return signedUrl + (signedUrl.includes('?') ? '&' : '?') + `apikey=${SUPABASE_GATEWAY_KEY}`;
}

/** The public URL for a stored model path. Composed, never stored -- see archived migration 20260101000035_asset_3d_models.sql. */
export function model3dPublicUrl(path) {
  if (!path) return null;
  return supabase.storage.from(MODEL_3D_BUCKET).getPublicUrl(path).data.publicUrl;
}

/**
 * The same object, asked for as a download rather than a navigation.
 *
 * The bucket is served from the storage origin and the dashboard from its own, so `<a download>`
 * is cross-origin and browsers ignore the attribute. `?download=` makes storage send
 * `Content-Disposition: attachment`, and the filename names the saved file after the model.
 */
export function model3dDownloadUrl(path) {
  if (!path) return null;
  const name = path.split('/').pop() || 'model';
  return supabase.storage.from(MODEL_3D_BUCKET).getPublicUrl(path, { download: name }).data
    .publicUrl;
}

/**
 * Every edge-function call's error passes through here on its way to the caller. An answer that
 * the session no longer exists is checked with the auth server first: the functions give the same
 * answer when they could not reach it, and the strip stays until the next sign-in. Only a confirmed
 * refusal is reported to lib/connectionState, so the strip offers Sign In Again on whichever page
 * made the call, and gives the error SESSION_REFUSED as its code so the page can say so instead of
 * its own reason.
 *
 * @param {Error} error What the call throws.
 *
 * @param {number|undefined} status The answer's HTTP status.
 *
 * @param {unknown} body The answer's parsed body, or null.
 *
 * @returns {Promise<Error>} `error`.
 */
async function functionFailure(error, status, body) {
  if (isSessionRefusal(status, body) && await authServerRefusesSession()) {
    error.code = SESSION_REFUSED;
    reportSessionRefused();
  }
  return error;
}

/** The body of a failed supabase.functions.invoke() answer, which rides on `error.context`. */
async function invokeFailureBody(error) {
  const response = error?.context;
  if (typeof response?.clone !== 'function') return null;
  return response.clone().json().catch(() => null);
}

/**
 * The API surface itself. Exported below as `api`, wrapped so that every call through it is
 * counted by lib/apiActivity. Nothing should import `apiMethods` directly.
 */
const apiMethods = {
  /**
   * Upload a 3D model for a device and record its path on the row.
   *
   * The object goes up first, then `model_3d_path` is set: a row pointing at a missing object
   * would export a dead `File` URL. If the second write fails the upload is rolled back, unless it
   * overwrote the file the row still names. `upsert: true` so replacing a model overwrites rather
   * than no-ops on the same filename. A file of another name is stored beside the one it replaces,
   * which is deleted once the row names the new one. A failed delete is not fatal: the hourly
   * device-model sweep takes it.
   */
  uploadDeviceModel: async (deviceId, file) => {
    if (!isAcceptedModelFile(file?.name)) {
      throw new Error(`Unsupported format. Accepted: ${MODEL_3D_EXTENSIONS.join(', ')}`);
    }

    const path = modelStoragePath(deviceId, file.name);
    const { error: uploadError } = await supabase.storage
      .from(MODEL_3D_BUCKET)
      .upload(path, file, { upsert: true, contentType: modelContentType(file.name) });

    if (uploadError) {
      // RLS rejections arrive as a generic row-level-security message, which tells an operator
      // nothing actionable. Name the actual cause.
      if (/row-level security|Unauthorized/i.test(uploadError.message || '')) {
        throw new Error('You do not have permission to upload a 3D model for this device.');
      }
      throw new Error(uploadError.message || 'Upload failed');
    }

    // What the row names now. Read here, because the page's copy may be old. Unread, nothing is deleted.
    const { data: before, error: beforeError } = await supabase
      .from('devices')
      .select('model_3d_path')
      .eq('id', deviceId)
      .maybeSingle();
    const previous = before?.model_3d_path ?? null;

    const { data, error } = await supabase
      .from('devices')
      .update({ model_3d_path: path })
      .eq('id', deviceId)
      .select();

    if (error || !data?.length) {
      if (!beforeError && previous !== path) await supabase.storage.from(MODEL_3D_BUCKET).remove([path]);
      throw new Error(error?.message || 'Could not attach the model to the device');
    }

    if (previous && previous !== path) {
      await supabase.storage.from(MODEL_3D_BUCKET).remove([previous]).catch(() => {});
    }

    return { path, device: data[0] };
  },

  /**
   * Detach a device's 3D model.
   *
   * The row is cleared before the object is deleted, the reverse of upload: the worst case is an
   * orphaned object rather than an export publishing a broken link. A failed delete is not fatal.
   */
  removeDeviceModel: async (deviceId, path) => {
    const { error } = await supabase
      .from('devices')
      .update({ model_3d_path: null })
      .eq('id', deviceId);

    if (error) {
      if (/row-level security/i.test(error.message || '')) {
        throw new Error('You do not have permission to change this device.');
      }
      throw new Error(error.message || 'Could not detach the model');
    }

    if (path) await supabase.storage.from(MODEL_3D_BUCKET).remove([path]);
  },

  // ===============================================================================================
  // Remote gateway enrolment
  // ===============================================================================================

  /**
   * Download the bootstrap bundle for a Remote gateway.
   *
   * A raw fetch(), not supabase.functions.invoke(): invoke() decodes any response that is neither
   * JSON nor octet-stream as text, which silently corrupts a ZIP. Returns the blob plus the
   * metadata that rides in headers.
   */
  downloadGatewayBundle: async (gatewayId, { ttlMinutes } = {}) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/gateway-bundle`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        // The CALLER's token: gateway-bundle mints the enrolment token as them, through a SECURITY
        // DEFINER RPC that checks has_role() itself. The anon key alone would be refused.
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ gateway_id: gatewayId, ...(ttlMinutes ? { ttl_minutes: ttlMinutes } : {}) })
    });

    if (!res.ok) {
      // The function reports failures as JSON even on this path, so the real reason survives -- a
      // 403 for an Operator, a 400 for a host-run gateway, a 503 for an unconfigured deployment.
      // The status and the details ride on the error: a 503 names the variable to set, and the
      // modal shows that instead of a retry that cannot succeed.
      let message = `Bundle generation failed (${res.status})`;
      let details = null;
      let body = null;
      try {
        body = await res.json();
        message = body?.error || message;
        details = body?.details || null;
      } catch { /* non-JSON body */ }
      const error = await functionFailure(new Error(withReference(message, body)), res.status, body);
      error.status = res.status;
      error.details = details;
      throw error;
    }

    return {
      blob: await res.blob(),
      filename: filenameFromDisposition(res.headers.get('Content-Disposition')),
      expiresAt: res.headers.get('X-Aber-Token-Expires-At'),
      bundleVersion: res.headers.get('X-Aber-Bundle-Version'),
      sparkplugId: res.headers.get('X-Aber-Sparkplug-Id')
    };
  },

  /**
   * The one-liner: mints the enrolment token the way downloadGatewayBundle does and answers
   * JSON naming the command to paste, its expiry, the pin and the installer's address. A 503
   * names why this deployment cannot serve it (plain HTTP, no root mounted), and the caller
   * falls back to the bundle.
   */
  installCommand: async (gatewayId, { ttlMinutes } = {}) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/gateway-bundle`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ gateway_id: gatewayId, format: 'command', ...(ttlMinutes ? { ttl_minutes: ttlMinutes } : {}) })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = await functionFailure(new Error(withReference(body?.error || `The install command could not be minted (${res.status})`, body)), res.status, body);
      error.status = res.status;
      error.details = body?.details || null;
      throw error;
    }
    return {
      command: body.command,
      expiresAt: body.expires_at,
      sparkplugId: body.sparkplug_id,
      bundleVersion: body.bundle_version,
      caPin: body.ca_pin || null,
      caUrl: body.ca_url || null,
      installUrl: body.install_url
    };
  },

  /**
   * Whether this deployment can enrol an appliance: `{ ready, addresses }`, where each address is
   * `{ variable, value, problem }`. gateway-bundle's GET; it mints nothing and any signed-in user
   * may ask. The Gateways page asks before offering a remote gateway, so the answer arrives
   * before a row exists rather than as a refusal after.
   */
  enrolmentReadiness: async () => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/gateway-bundle`, {
      method: 'GET',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`
      }
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw await functionFailure(new Error(withReference(`Could not read enrolment readiness (${res.status})`, body)), res.status, body);
    }
    return res.json();
  },

  /**
   * The machine identities that can reach this stack.
   *
   * Through `list_machine_principals()`, because `auth.users` is not served by PostgREST and
   * `public.user_roles` is not published to clients. Its second column is the permissions a
   * machine holds in its own right. Administrator only at the database, so a Shopfloor_Manager
   * gets a raise rather than an empty list, which the caller surfaces.
   */
  listServicePrincipals: async () => {
    const { data, error } = await supabase.rpc('list_machine_principals');
    if (error) throw new Error(error.message || 'Could not list machine principals');
    // The name and purpose an Administrator gave each one (0125), merged onto the RPC row. A
    // separate read rather than a wider RPC: a changed return type cannot ship under the same
    // function name on a chain that replays. Tolerated to nothing, so a principal whose name
    // cannot be read is still listed, as "Undocumented principal".
    const names = await api.listMachinePrincipalNames().catch(() => new Map());
    return (data || []).map(p => ({ ...p, ...(names.get(p.principal_id) || {}) }));
  },

  /**
   * Principal id -> `{ name, purpose, created_by, created_at }` from `machine_principals` (0125).
   *
   * Administrator and Auditor at the database, matching `list_user_accounts()`: a name here labels
   * audit-trail rows both roles may read. Empty for anybody else.
   */
  listMachinePrincipalNames: async () => {
    const { data, error } = await supabase
      .from('machine_principals')
      .select('principal_id, name, purpose, created_by, created_at');
    if (error) throw new Error(error.message || 'Could not read machine principal names');
    return new Map((data || []).map(r => [r.principal_id, r]));
  },

  /**
   * The people who can reach this stack, as `{ user_id, email, display_name }`; `display_name` is
   * null for a person with none (0203).
   *
   * Through `list_user_accounts()` (0116) for the reason `listServicePrincipals()` goes through an
   * RPC: `auth.users` is not served by PostgREST. Administrator and Auditor only, matching the
   * policy on the audit_trail rows these names label -- so a caller who may not ask is REFUSED
   * rather than given an empty list, and the caller must treat a rejection as "not allowed to
   * know" rather than as "nobody is registered".
   */
  listUserAccounts: async () => {
    const { data, error } = await supabase.rpc('list_user_accounts');
    if (error) throw new Error(error.message || 'Could not list user accounts');
    return data || [];
  },

  /**
   * Every person, for the People tab: `{ user_id, email, role, status, sign_in_blocked,
   * role_on_restore, invited_at, last_sign_in_at, created_at, display_name }` from `list_people()`
   * (0166, 0203). Administrator only; anybody else is refused.
   */
  listPeople: async () => {
    const { data, error } = await supabase.rpc('list_people');
    if (error) throw new Error(error.message || 'Could not list people');
    return data || [];
  },

  /**
   * The signed-in person's own display name, or null for none: their `person_profiles` row (0203),
   * the only one RLS returns them.
   */
  ownDisplayName: async (userId) => {
    const { data, error } = await supabase
      .from('person_profiles')
      .select('display_name')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read your display name');
    return data?.display_name ?? null;
  },

  /**
   * Set a person's display name, or clear it with an empty or null name: your own, or anyone's as
   * an Administrator. Resolves to the name now held, or null. The database's sentence is the error.
   */
  setDisplayName: async (userId, name) => {
    const { data, error } = await supabase.rpc('set_display_name', { p_user_id: userId, p_name: name ?? null });
    if (error) throw new Error(error.message || 'Could not set the display name');
    return data ?? null;
  },

  /**
   * Person id -> display name, for the people the caller can already see on Approvals, Archived
   * Entities and the Capture page's History (`display_names_for()`, 0203, 0213). An id it may not
   * answer, or a person with no name, is absent: show the email alone, or the id with no email.
   */
  displayNamesFor: async (ids) => {
    const unique = [...new Set((ids || []).filter(Boolean))];
    if (unique.length === 0) return new Map();
    const { data, error } = await supabase.rpc('display_names_for', { p_ids: unique });
    if (error) throw new Error(error.message || 'Could not read display names');
    return new Map((data || []).map(r => [r.user_id, r.display_name]));
  },

  /**
   * The signed-in person's own picture (0213) as a blob URL for an <img>, or null for none. Their
   * person_profiles row says whether there is one, so a person with none asks Storage nothing; a
   * row naming an object that is missing or unreadable is no picture, not an error. Downloaded
   * with the session, as loadAreaPlanUrl() downloads a plan, and never from the browser's cache:
   * the name stays the same when the picture changes. The caller revokes the URL.
   */
  ownPictureUrl: async (userId) => {
    const { data, error } = await supabase
      .from('person_profiles')
      .select('avatar_path')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read your picture');
    if (!data?.avatar_path) return null;
    const { data: blob, error: downloadError } = await supabase.storage
      .from(PICTURE_BUCKET)
      .download(data.avatar_path, {}, { cache: 'no-store' });
    if (downloadError || !blob || typeof URL.createObjectURL !== 'function') return null;
    return URL.createObjectURL(blob);
  },

  /**
   * Other people's pictures (0365): user id -> blob URL, or null for a person with none. One
   * request signs every `<id>/avatar` asked for, and storage-api answers no link for a missing
   * one; each picture there is fetched once and handed back as a blob URL, as a plan is, so the
   * CSP's img-src stays as it is. A picture that cannot be fetched is none. Rejects only when the
   * signing fails. The caller keeps and revokes the URLs.
   */
  pictureUrls: async (userIds) => {
    const ids = [...new Set((userIds || []).filter(Boolean))];
    if (ids.length === 0) return new Map();
    const { data, error } = await supabase.storage.from(PICTURE_BUCKET).createSignedUrls(ids.map(picturePath), 60);
    if (error) throw new Error(error.message || 'Could not read pictures');
    const signed = new Map((data || []).map(d => [d.path, d.signedUrl]));
    return new Map(await Promise.all(ids.map(async (id) => {
      const url = signed.get(picturePath(id));
      if (!url) return [id, null];
      try {
        const res = await fetch(withApiKey(url));
        if (!res.ok) return [id, null];
        return [id, URL.createObjectURL(await res.blob())];
      } catch {
        return [id, null];
      }
    })));
  },

  /**
   * Make `blob` (from shrinkPicture()) the person's own picture, replacing any they had: the
   * object first, then set_own_picture() records it. Resolves to a blob URL of what was uploaded.
   * The sentence of a refusal is the error.
   */
  saveOwnPicture: async (userId, blob) => {
    const { error: uploadError } = await supabase.storage
      .from(PICTURE_BUCKET)
      .upload(picturePath(userId), blob, { upsert: true, contentType: blob.type });
    if (uploadError) {
      if (/row-level security|Unauthorized/i.test(uploadError.message || '')) {
        throw new Error('Your account cannot have a picture: it holds no role.');
      }
      throw new Error(uploadError.message || 'Your picture was not uploaded.');
    }
    const { error } = await supabase.rpc('set_own_picture', { p_present: true });
    if (error) throw new Error(error.message || 'Your picture was uploaded but not recorded. Select Save again.');
    return URL.createObjectURL(blob);
  },

  /** Delete the person's own picture, then record that they have none. */
  removeOwnPicture: async (userId) => {
    const { error: removeError } = await supabase.storage.from(PICTURE_BUCKET).remove([picturePath(userId)]);
    if (removeError) throw new Error(removeError.message || 'Your picture was not removed.');
    const { error } = await supabase.rpc('set_own_picture', { p_present: false });
    if (error) throw new Error(error.message || 'Your picture was deleted but is still recorded. Select Remove again.');
  },

  /**
   * The signed-in person's own sessions, in every browser and service: `{ id, service_name,
   * user_agent, created_at, last_active_at, not_after, is_current }` from `list_my_sessions()`
   * (0206). An account with no role is refused, with the database's sentence.
   */
  listMySessions: async () => {
    const { data, error } = await supabase.rpc('list_my_sessions');
    if (error) throw new Error(error.message || 'Could not list your sessions');
    return data || [];
  },

  /**
   * End one of your own sessions (`end_my_session()`, 0206), recorded in the Audit Trail (0211).
   * The database refuses the one in use and answers another person's as not found; its sentence
   * is the error.
   */
  endMySession: async (sessionId) => {
    const { error } = await supabase.rpc('end_my_session', { p_session_id: sessionId });
    if (error) throw new Error(error.message || 'Could not end the session');
  },

  /**
   * End every session you hold but this browser's (`end_my_other_sessions()`, 0211): the rows
   * GoTrue's `scope=others` deletes, recorded in the Audit Trail. Resolves to how many ended. A
   * token naming no session of yours is refused, and its sentence is the error.
   */
  signOutOtherSessions: async () => {
    const { data, error } = await supabase.rpc('end_my_other_sessions');
    if (error) throw new Error(error.message || 'Could not sign out of your other sessions');
    return typeof data === 'number' ? data : 0;
  },

  /*
   * Second factors: the signed-in person's own, through GoTrue's factor API (auth-js
   * `supabase.auth.mfa`), and an Administrator's Reset MFA of someone else's, through manage-people.
   * GoTrue's refusals are thrown as a sentence a person can act on, with GoTrue's `code` kept.
   */

  /** Every factor the person holds, verified or not: `{ id, friendly_name, factor_type, status, created_at }`. */
  listMyFactors: async () => {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) throw factorError(error, 'Could not list your authenticators');
    return data?.all || [];
  },

  /**
   * Start adding an authenticator app named `friendlyName`. An enrolment left unconfirmed earlier
   * is removed first: GoTrue keeps it, and refuses its name again. Resolves to `{ id,
   * friendly_name, qr_code, secret, uri }`; the factor is unverified until verifyFactorCode().
   */
  startFactorEnrolment: async (friendlyName) => {
    const { data: listed, error: listError } = await supabase.auth.mfa.listFactors();
    if (listError) throw factorError(listError, 'Could not start adding an authenticator');
    for (const stale of (listed?.all || []).filter(f => f.status !== 'verified')) {
      await supabase.auth.mfa.unenroll({ factorId: stale.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName });
    if (error) throw factorError(error, 'Could not start adding an authenticator');
    return { id: data.id, friendly_name: data.friendly_name, ...data.totp };
  },

  /**
   * A code from the factor's app, checked by GoTrue: it confirms a new factor, and raises this
   * session to aal2. GoTrue then ends the person's other sessions that are still aal1.
   */
  verifyFactorCode: async (factorId, code) => {
    const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: normaliseCode(code) });
    if (error) throw factorError(error, 'Could not check the code');
    return data;
  },

  /** An enrolment abandoned before its code: removed, so it neither lingers nor holds its name. */
  cancelFactorEnrolment: async (factorId) => {
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) console.warn('[mfa] could not remove an unconfirmed factor:', error.message);
  },

  /**
   * Remove one of your factors. GoTrue needs an aal2 session for a verified one, and lowers the
   * sessions that used it to aal1; the token is renewed at once so the dashboard sees that too.
   */
  removeFactor: async (factorId) => {
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) throw factorError(error, 'Could not remove the authenticator');
    const { error: refreshError } = await supabase.auth.refreshSession();
    if (refreshError) console.warn('[mfa] could not renew the session after removing a factor:', refreshError.message);
  },

  /** getAuthenticatorAssuranceLevel()'s answer: `{ currentLevel, nextLevel, currentAuthenticationMethods }`. */
  assuranceLevel: async () => {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error) throw factorError(error, 'Could not read how this session signed in');
    return data;
  },

  /**
   * Reset MFA: delete every second factor someone else holds, through manage-people, recorded in
   * the Audit Trail. Their sessions stay. Resolves to `{ user_id, factors_removed }`.
   */
  resetPersonMfa: (userId) => api.managePeople({ action: 'reset-mfa', user_id: userId }),

  /**
   * Remove Picture: delete the picture someone else put on their account, through manage-people,
   * recorded in the Audit Trail. They may upload another. Resolves to `{ user_id, picture: null }`.
   */
  removePersonPicture: (userId) => api.managePeople({ action: 'remove-picture', user_id: userId }),

  /**
   * Give a person one of the four roles. The database refuses your own role, a person whose access
   * is removed, and the last Administrator who can sign in, and its sentence is the error.
   */
  setPersonRole: async (userId, role) => {
    const { data, error } = await supabase.rpc('set_person_role', { p_user_id: userId, p_role: role });
    if (error) throw new Error(error.message || 'Could not change the role');
    return data;
  },

  /**
   * Add a person, remove their access or restore it, through manage-people: GoTrue's admin API
   * needs the secret key. `add` returns `password` only when the site has no mail relay; it is
   * shown once and kept nowhere. `details` is preferred over `error`, as for the other functions.
   */
  managePeople: async (body) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/manage-people`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        // The CALLER's token: the function checks the role from it, and every database act it
        // makes runs and is recorded as the caller.
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    let result = null;
    try { result = await res.json(); } catch { /* non-JSON body */ }

    if (!res.ok) {
      throw await functionFailure(new Error(withReference(result?.details || result?.error || `The request failed (${res.status})`, result)), res.status, result);
    }
    return result;
  },

  /**
   * A new email address for someone else, in use at once, through manage-people: GoTrue's admin
   * API needs the secret key. The change ends every session they hold. Resolves to `{ user_id,
   * email, previous_email, sessions_ended }`.
   */
  changePersonEmail: (userId, email) => api.managePeople({ action: 'change-email', user_id: userId, email }),

  /**
   * How many sessions a person holds, and when one was last active: `{ open_sessions,
   * last_active_at }` from `person_session_summary()` (0207). Administrator only. The list is
   * personSessions().
   */
  personSessionSummary: async (userId) => {
    const { data, error } = await supabase.rpc('person_session_summary', { p_user_id: userId })
    if (error) throw new Error(error.message || 'Could not read their sessions')
    const row = Array.isArray(data) ? data[0] : data
    return { open_sessions: row?.open_sessions ?? 0, last_active_at: row?.last_active_at ?? null }
  },

  /**
   * A person's sessions, in every browser and service: `{ id, service_name, user_agent,
   * created_at, last_active_at, not_after }` from `person_sessions()` (0212), what
   * `list_my_sessions()` returns the person but which one is in use. Administrator only.
   */
  personSessions: async (userId) => {
    const { data, error } = await supabase.rpc('person_sessions', { p_user_id: userId })
    if (error) throw new Error(error.message || 'Could not list their sessions')
    return data || []
  },

  /**
   * End one of a person's sessions (`end_person_session()`, 0212), recorded in the Audit Trail.
   * The database refuses your own, and answers a session that is not theirs as not found; its
   * sentence is the error.
   */
  endPersonSession: async (userId, sessionId) => {
    const { error } = await supabase.rpc('end_person_session', { p_user_id: userId, p_session_id: sessionId })
    if (error) throw new Error(error.message || 'Could not end the session')
  },

  /**
   * End every session a person holds, in every browser and service (`end_person_sessions()`,
   * 0207). Resolves to how many ended. The database refuses your own, and its sentence is the error.
   */
  endPersonSessions: async (userId) => {
    const { data, error } = await supabase.rpc('end_person_sessions', { p_user_id: userId })
    if (error) throw new Error(error.message || 'Could not end their sessions')
    return typeof data === 'number' ? data : 0
  },

  // The name is optional; manage-people refuses a bad one before the account exists.
  addPerson: (email, role, displayName) =>
    api.managePeople({ action: 'add', email, role, ...(displayName ? { display_name: displayName } : {}) }),
  removePersonAccess: (userId) => api.managePeople({ action: 'remove', user_id: userId }),
  restorePersonAccess: (userId) => api.managePeople({ action: 'restore', user_id: userId }),

  /**
   * The cold telemetry catalogue: every chunk that has been claimed for archival.
   *
   * Read from the historian over the FDW through a SECURITY DEFINER function. `cold_storage_rows()`
   * gates on role in its body, so an Operator gets zero rows rather than an error; the page says
   * which from the session's role rather than guessing.
   */
  listColdStorage: async () => {
    const { data, error } = await supabase.rpc('cold_storage_rows');
    if (error) throw new Error(error.message || 'Could not read the cold storage catalogue');
    return data || [];
  },

  /**
   * How far the cold archive has fallen behind (`0133`): when the unexported span begins, and how
   * far past `archive.tier_after_days` that has run.
   *
   * ONE ROW, ALWAYS, so a null return means the call failed rather than that nothing is behind.
   * The catalogue above cannot answer this: it lists what HAS been exported, and a stalled
   * archiver's symptom is the absence of rows nobody notices.
   */
  coldArchiveBacklog: async () => {
    const { data, error } = await supabase.rpc('cold_archive_backlog');
    if (error) throw new Error(error.message || 'Could not read the cold archive backlog');
    return Array.isArray(data) ? (data[0] || null) : (data || null);
  },

  /**
   * How long raw telemetry is kept, and whether the archiver last reported archiving on (0138).
   * Null when the historian could not be read, which is not the same as "kept indefinitely".
   */
  rawTelemetryWindow: async () => {
    const { data, error } = await supabase.rpc('raw_telemetry_window');
    if (error) throw new Error(error.message || 'Could not read the raw telemetry window');
    return Array.isArray(data) ? (data[0] || null) : (data || null);
  },

  /**
   * The System page's Prometheus figures, from `directory_figures_fresh` (0345): one row per figure,
   * written every minute by refresh_directory_figures() (0223). A NULL `value` was not observed
   * within the last 3 minutes, and is never the last value.
   */
  systemFigures: async () => {
    const { data, error } = await supabase.from('directory_figures_fresh').select('key,value,observed_at,detail');
    if (error) throw new Error(error.message || 'Could not read the System figures');
    return data || [];
  },

  /** `{ online, enrolled }` gateways, counted as the caller (0223). Counts only, no names. */
  gatewayCounts: async () => {
    const { data, error } = await supabase.rpc('directory_gateway_counts');
    if (error) throw new Error(error.message || 'Could not count the gateways');
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error('The gateway count came back empty');
    return { online: row.online, enrolled: row.enrolled };
  },

  /**
   * How many devices have a reading from the last 5 minutes (0223), read from the historian over
   * the FDW. Throws when the historian cannot be reached, which is not the same as zero.
   */
  devicesReporting: async () => {
    const { data, error } = await supabase.rpc('directory_devices_reporting');
    if (error) throw new Error(error.message || 'Could not count the devices reporting');
    return data;
  },

  /**
   * What Prometheus holds for one gateway's edge node (0303): messages per second over 5 minutes,
   * and the sequence gaps and messages missed in the last hour, from `gateway_arrivals`. Null for a
   * gateway with no row. A NULL figure was not observed within the last 3 minutes, and is never the
   * last value.
   */
  gatewayArrivals: async (gatewayId) => {
    const { data, error } = await supabase
      .from('gateway_arrivals')
      .select('messages_per_second,sequence_gaps_last_hour,messages_missed_last_hour,observed_at')
      .eq('gateway_id', gatewayId)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read what arrives from the gateway');
    return data || null;
  },

  /**
   * Each device of a gateway that is not archived, with the time of its newest reading (0303), read
   * from the historian over the FDW: `[{ device_id, last_reading_at }]`, the time null for a device
   * with no reading. Throws when the historian cannot be reached, which is not the same as none.
   */
  gatewayDevicesLastReading: async (gatewayId) => {
    const { data, error } = await supabase.rpc('gateway_devices_last_reading', { p_gateway_id: gatewayId });
    if (error) throw new Error(error.message || 'Could not read when the devices last reported');
    return data || [];
  },

  /**
   * History's read (0233): every series of `assetIds` times `metricNames` over [from, to), one row
   * per bucket of `bucketMinutes`, a quiet bucket carried forward and marked `is_carried`.
   * `assetIds` are device UUIDs or Sparkplug ids, as the telemetry routes take them. Throws on a
   * refusal (a bound the function will not read) or a historian it cannot reach.
   *
   * @returns {Promise<Array<{ bucket_ts: string, asset_id: string, metric_name: string,
   *   avg_double: ?number, min_double: ?number, max_double: ?number, last_double: ?number,
   *   last_string: ?string, last_bool: ?boolean, n_rows: number, is_carried: boolean }>>}
   */
  readCarriedTelemetry: async ({ from, to, bucketMinutes, assetIds, metricNames }, { signal } = {}) => {
    let call = supabase.rpc('telemetry_carried', {
      from_ts: from,
      to_ts: to,
      bucket: `${bucketMinutes} minutes`,
      asset_ids: assetIds.map(toTelemetryKey),
      metric_names: metricNames
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read the readings');
    return data || [];
  },

  /**
   * History's read of a text or a flag (0254): one row per series of `assetIds` times
   * `metricNames`. `read` is `changes` (every change in [from, to), each at its time, and the value
   * carried in) or why not: `change_cap`, `reading_cap` or `retention`, each with the buckets of
   * `bucketMinutes` that held more than one value and how many, null for a bucket older than raw
   * (0313). Throws on a refusal or a historian it cannot reach.
   *
   * @returns {Promise<Array<{ asset_id: string, metric_name: string, read: string,
   *   change_ts: ?string[], val_string: ?Array<?string>, val_bool: ?Array<?boolean>,
   *   carried_string: ?string, carried_bool: ?boolean, n_changes: ?number, marked_ts: ?string[],
   *   marked_values: ?Array<?number>, raw_from: ?string }>>}
   */
  readTelemetryChanges: async ({ from, to, bucketMinutes, assetIds, metricNames, maxChanges = HISTORY_MAX_CHANGES }, { signal } = {}) => {
    let call = supabase.rpc('telemetry_changes', {
      from_ts: from,
      to_ts: to,
      bucket: `${bucketMinutes} minutes`,
      asset_ids: assetIds.map(toTelemetryKey),
      metric_names: metricNames,
      max_changes: maxChanges
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read the changes');
    return data || [];
  },

  /**
   * History's Overview read (0245): one row per device of `assetIds`, how many readings it sent in
   * each block of `blockMinutes` over [from, to), over every metric, as `counts` (oldest block first,
   * 0 for none, block i starting at `first_block` plus i widths), and the stretch the rollup has
   * counted (`computed_from` to `computed_to`). `assetIds` are device UUIDs or Sparkplug ids, as
   * the telemetry routes take them. Throws on a refusal or a historian it cannot reach.
   *
   * @returns {Promise<Array<{ asset_id: string, first_block: string, block_width: string,
   *   counts: number[], computed_from: string, computed_to: string, complete: boolean }>>}
   */
  readCoverage: async ({ from, to, blockMinutes, assetIds }, { signal } = {}) => {
    let call = supabase.rpc('telemetry_coverage', {
      from_ts: from,
      to_ts: to,
      block: `${blockMinutes} minutes`,
      asset_ids: assetIds.map(toTelemetryKey)
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read where readings arrived');
    return data || [];
  },

  /**
   * History's hour-of-day read (0265): for each device of `assetIds`, the mean of the numeric
   * metric `metricName` at each hour of the day in `timeZone` (an IANA name), across the days of
   * [from, to). One row per device per hour that has a value, `days` being how many local dates the
   * mean spans. A text or a flag metric has no row. `assetIds` are device UUIDs or Sparkplug ids, as
   * the telemetry routes take them. Throws on a refusal (an unknown time zone, more than
   * HOUR_OF_DAY_MAX_ROWS hourly buckets) or a historian it cannot reach.
   *
   * @returns {Promise<Array<{ asset_id: string, hour_of_day: number, mean_value: number, days: number }>>}
   */
  readHourOfDay: async ({ from, to, assetIds, metricName, timeZone }, { signal } = {}) => {
    let call = supabase.rpc('telemetry_hour_of_day', {
      from_ts: from,
      to_ts: to,
      asset_ids: assetIds.map(toTelemetryKey),
      metric_name: metricName,
      tz: timeZone
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read the readings by the hour of the day');
    return data || [];
  },

  /**
   * History's Area read (0276): one numeric metric `metricName` over [from, to), one row per group
   * per bucket of `bucketMinutes`. `assetIds[i]` is in the group `groupKeys[i]`. A row has the mean
   * across the group's devices that have a value, and their total only where every device of the
   * group does (null otherwise); `members` is the group's devices and `with_value` how many had
   * one, `measured` how many had a reading rather than a carried value. A text or a flag metric has
   * no row. `assetIds` are device UUIDs or Sparkplug ids, as the telemetry routes take them. Throws
   * on a refusal (HISTORY_GROUP_READ_ROWS buckets times devices, two lists of another length) or a
   * historian it cannot reach.
   *
   * @returns {Promise<Array<{ group_key: string, bucket_ts: string, mean_double: number,
   *   total_double: ?number, members: number, with_value: number, measured: number }>>}
   */
  readCarriedByGroup: async ({ from, to, bucketMinutes, assetIds, groupKeys, metricName }, { signal } = {}) => {
    let call = supabase.rpc('telemetry_carried_by_group', {
      from_ts: from,
      to_ts: to,
      bucket: `${bucketMinutes} minutes`,
      asset_ids: assetIds.map(toTelemetryKey),
      group_keys: groupKeys,
      metric_name: metricName
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read the readings by group');
    return data || [];
  },

  /**
   * History's read of a derived metric (0282): `metricNames`, derived ones only, for `assetIds` over
   * [from, to), one row per device, metric and bucket of `bucketMinutes` that has a value, computed from
   * the minutes. The columns are readCarriedTelemetry()'s where they mean the same, so chartSeries()
   * draws both: `avg_double` is the value, `min_double`, `max_double` and `last_double` are a sum's
   * lowest, highest and last minute (the value, for a rate and a share), `n_rows` counts the inputs'
   * readings and `is_carried` says there were none. `assetIds` are device UUIDs or Sparkplug ids. Throws
   * on a refusal (a metric that is not derived, more than HISTORY_MAX_ROWS rows, more minutes of input
   * than DERIVED_MAX_MINUTES) or a historian it cannot reach.
   *
   * @returns {Promise<Array<{ bucket_ts: string, asset_id: string, metric_name: string,
   *   avg_double: number, min_double: number, max_double: number, last_double: number,
   *   n_rows: number, is_carried: boolean }>>}
   */
  readDerivedSeries: async ({ from, to, bucketMinutes, assetIds, metricNames }, { signal } = {}) => {
    let call = supabase.rpc('derived_series', {
      from_ts: from,
      to_ts: to,
      bucket: `${bucketMinutes} minutes`,
      asset_ids: assetIds.map(toTelemetryKey),
      metric_names: metricNames
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read the derived readings');
    return data || [];
  },

  /**
   * The current value of each derived metric of `metricNames` for `assetIds` (0282): a counter rate
   * and a time in state over the last hour, a sum at the last whole minute, `observed_at` being the minute
   * that window ends at and `window_minutes` 60 or 0. A device with no value has no row. `assetIds` are
   * device UUIDs or Sparkplug ids. Throws on a metric that is not derived or a historian it cannot reach.
   *
   * @returns {Promise<Array<{ asset_id: string, metric_name: string, value: number,
   *   observed_at: string, window_minutes: number }>>}
   */
  readDerivedCurrent: async ({ assetIds, metricNames }, { signal } = {}) => {
    let call = supabase.rpc('derived_current', {
      asset_ids: assetIds.map(toTelemetryKey),
      metric_names: metricNames
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read the derived values');
    return data || [];
  },

  /**
   * History's export (0279): the readings of `assetIds` (device UUIDs or Sparkplug ids) times
   * `metricNames` over [from, to) as one document, at `resolution` (raw, 1m, 5m or 1h, never one in
   * another's place). Only an Administrator or a Shopfloor Manager, for a window no longer than
   * history.export_max_days; the database refuses otherwise, in a sentence that is shown as it came.
   * An export that returns rows is recorded in the Audit Trail, and `audit_id` is that row's id.
   *
   * @returns {Promise<{ audit_id: ?number, resolution: string, columns: string[],
   *   rows: Array<[string, string, string, (number|string|boolean|null), ?string]>, row_count: number,
   *   max_rows: number, truncated: boolean, read_from: string, read_to: string, raw_from: ?string }>}
   */
  exportTelemetry: async ({ from, to, assetIds, metricNames, resolution = 'raw' }) => {
    const { data, error } = await supabase.rpc('export_telemetry', {
      from_ts: from,
      to_ts: to,
      asset_ids: assetIds.map(toTelemetryKey),
      metric_names: metricNames,
      resolution
    });
    if (error) throw new Error(error.message || 'Could not export the readings');
    return data;
  },

  /**
   * Whether an S3 credential is in the vault (`0134`). Never what it is — nothing reads it back to
   * a browser, so this is the only question a page can ask about it.
   *
   * False for a caller who is not an Administrator, which reads as "not configured" and is correct
   * for somebody who cannot configure it.
   */
  archiveCredentialIsSet: async () => {
    const { data, error } = await supabase.rpc('archive_credential_is_set');
    if (error) throw new Error(error.message || 'Could not check the cold archive credential');
    return data === true;
  },

  /**
   * Put the S3 secret key in the vault. Administrator only, enforced in the function rather than
   * here: a check in the browser is a suggestion.
   *
   * WRITE-ONLY. There is no counterpart that reads it back, which is why the page shows "set" or
   * "not set" and never a masked value it would have to have fetched to mask.
   */
  setArchiveCredential: async (secret) => {
    const { error } = await supabase.rpc('set_archive_credential', { p_secret: secret });
    if (error) {
      // PostgREST maps the function's insufficient_privilege to 403; anything else is a fault.
      // `status` lets CredentialField name the refusal.
      throw Object.assign(new Error(error.code === '42501'
        ? 'Only an Administrator can set the archive credential'
        : (error.message || 'Could not set the archive credential')), error.code === '42501' ? { status: 403 } : {});
    }
    return true;
  },

  /**
   * Every TOKEN_MINTED row, grouped by the principal it was signed for.
   *
   * All of them, not the latest per principal: a re-mint does not invalidate the previous token,
   * so two mints are two live credentials. tokenStatus() counts the unexpired ones. Only
   * TOKEN_MINTED rows and only the columns the status derivation reads, since `audit_trail`
   * cannot be pruned.
   *
   * Each token also carries `principal_id` and `lastUsedAt`: the start of the latest UTC hour in
   * which the i3X server accepted it (`service_token_last_use`, 0209), null when it never has, and
   * undefined when that read failed, which the dialog must not show as Never. Read beside the mints,
   * not after them, and its failure does not fail the list.
   */
  listServiceTokens: async () => {
    const [minted, used] = await Promise.all([
      supabase
        .from('audit_trail')
        .select('entity_id,recorded_at,new_data')
        .eq('action', 'TOKEN_MINTED')
        .eq('entity_type', 'service_principals')
        .order('recorded_at', { ascending: false }),
      supabase.from('service_token_last_use').select('jti,last_used_at'),
    ]);
    const { data, error } = minted;

    if (error) throw new Error(error.message || 'Could not read token history');

    const lastUse = used.error ? null : new Map((used.data || []).map(r => [r.jti, r.last_used_at]));
    const byPrincipal = new Map();
    for (const row of data || []) {
      if (!byPrincipal.has(row.entity_id)) byPrincipal.set(row.entity_id, []);
      const jti = row.new_data?.jti || null;
      byPrincipal.get(row.entity_id).push({
        issued_at: row.new_data?.issued_at || row.recorded_at,
        expires_at: row.new_data?.expires_at || null,
        jti,
        principal_id: row.entity_id,
        lastUsedAt: lastUse ? ((jti && lastUse.get(jti)) || null) : undefined,
      });
    }
    return byPrincipal;
  },

  /**
   * One audit row by id, read from `audit_trail` as the reads beside it are, so its policies
   * decide; null when the row is absent or hidden from the caller.
   *
   * An approval's row (PROPOSAL_APPLIED, `change_proposals.applied_trail_id`) carries no
   * `old_data`: the values it replaced are on the UPDATE the target's own trigger wrote in the
   * same transaction. For that row `replaced` is that UPDATE's `old_data`, or null where it
   * cannot be read.
   */
  getAuditTrailRow: async (id) => {
    const { data, error } = await supabase
      .from('audit_trail')
      .select('id,entity_type,entity_id,action,old_data,new_data,recorded_at,causation_id')
      .eq('id', id)
      .limit(1);
    const row = !error && data?.[0];
    if (!row) return null;
    if (row.action !== 'PROPOSAL_APPLIED' || row.causation_id == null) return row;

    const { data: change, error: changeError } = await supabase
      .from('audit_trail')
      .select('old_data')
      .eq('causation_id', row.causation_id)
      .eq('entity_type', row.entity_type)
      .eq('entity_id', row.entity_id)
      .eq('action', 'UPDATE')
      // A nameplate approval can INSERT the row before it UPDATEs it; the UPDATE is the later one.
      .order('id', { ascending: false })
      .limit(1);
    return { ...row, replaced: (!changeError && change?.[0]?.old_data) || null };
  },

  /**
   * One Audit Trail event by id, with its entity's events around it, for a link to an event the page
   * has not loaded. Read through the page's own read, so each has what a loaded row has (its class, its
   * transaction's size), under the caller's own policies, deleted entities included. `events` is the
   * entity's newest page when that holds the event, else the event and the page older than it;
   * `olderUnread` and `newerUnread` say the entity's history goes on past them. Null when no row has
   * the id or the caller may not read it.
   */
  auditTrailEvent: async (id) => {
    if (!/^\d{1,18}$/.test(String(id))) return null;
    const { data, error } = await supabase
      .from('audit_trail')
      .select('id,entity_id,recorded_at')
      .eq('id', id)
      .limit(1);
    if (error) throw new Error(error.message || 'Could not read the event');
    const row = data?.[0];
    if (!row) return null;
    const lane = `/api/v1/audit-trail?limit=200&include_purged=true&entity_ids=${encodeURIComponent(row.entity_id)}`;
    const holds = (page) => page.find(e => String(e.event_id) === String(row.id));
    let page = await api.get(lane);
    let newerUnread = false;
    if (!holds(page)) {
      // More of the entity's history is newer than the event than one page holds: the page that ends at it.
      page = await api.get(`${lane}&before_recorded_at=${encodeURIComponent(row.recorded_at)}&before_id=${Number(row.id) + 1}`);
      newerUnread = true;
    }
    const event = holds(page);
    return event ? { event, events: [...page], olderUnread: Boolean(page.nextCursor), newerUnread } : null;
  },

  /**
   * The jtis `auth_pre_request()` is currently refusing, as a Set.
   *
   * Separate from listServiceTokens(): that is the permanent history, this reads
   * `revoked_service_tokens`, which is pruned once a token has expired. An empty set means
   * "nothing is currently being refused", which is also what a caller who cannot read the table
   * gets. Failure is swallowed to an empty set so the principal list still renders.
   */
  listRevokedServiceTokens: async () => {
    const { data, error } = await supabase
      .from('revoked_service_tokens')
      .select('jti,revoked_at,revoked_by,expires_at');

    if (error) return new Set();
    return new Set((data || []).map(r => r.jti).filter(Boolean));
  },

  /**
   * The service principals `auth_pre_request()` is refusing by subject, keyed by id.
   *
   * A Map, because the row carries when it was withdrawn and why. Not self-pruning, so an empty
   * map really does mean none revoked. Same swallow-to-empty on a refusal.
   */
  listRevokedServicePrincipals: async () => {
    const { data, error } = await supabase
      .from('revoked_service_principals')
      .select('principal_id,revoked_at,revoked_by,reason');

    if (error) return new Map();
    return new Map((data || []).map(r => [r.principal_id, r]));
  },

  /**
   * Withdraw a whole identity: every token naming it is refused, including ones issued later.
   * It cascades, and the RPC also denylists each outstanding token individually, which is what
   * makes reinstatement safe.
   */
  revokeServicePrincipal: async (principalId, reason) => {
    const { data, error } = await supabase.rpc('revoke_service_principal', {
      p_principal_id: principalId,
      p_reason: reason || null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Lift the flag. Restores the identity, not its credentials: revoke_service_token() has no
   * inverse, so a new token must be minted.
   */
  reinstateServicePrincipal: async (principalId) => {
    const { data, error } = await supabase.rpc('reinstate_service_principal', {
      p_principal_id: principalId,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Create a machine identity that cannot sign in, with the name the page will list it by.
   *
   * Through `create_machine_principal()` (0125, 0146), which is SECURITY DEFINER and checks
   * has_role() itself. It takes permissions from an allow-list, not a role, so widening `Operator`
   * does not widen the identity. Machines propose, people decide: three reads (`telemetry:read`,
   * `quarantine:view`, `audit_trail:read`) and three writes (`archive:manage`,
   * `proposal:create`, `schema:manage`). Anything else is refused, and the message thrown gives
   * the reason. No token is issued here: the identity reaches nothing until `mintServiceToken()`
   * signs one, which the page offers next.
   *
   * @returns {{ principal_id: string, permissions: string[] }} 0080's shape; the name is the
   *          caller's own argument
   */
  createServicePrincipal: async (name, permissions, purpose) => {
    const { data, error } = await supabase.rpc('create_machine_principal', {
      p_name: name,
      p_permissions: Array.isArray(permissions) ? permissions : [permissions],
      p_purpose: purpose || null,
    });
    if (error) throw new Error(error.message || 'Could not create the machine principal');
    return Array.isArray(data) ? data[0] : data;
  },

  /**
   * Rename a principal created from the page, or change its purpose (0126).
   *
   * Through `describe_machine_principal()`, Administrator only and the one write path to
   * `machine_principals` after creation. Refuses a pinned identity, which has no row. Resolves to
   * the audit row id, or null when nothing changed.
   */
  describeServicePrincipal: async (principalId, name, purpose) => {
    const { data, error } = await supabase.rpc('describe_machine_principal', {
      p_principal_id: principalId,
      p_name: name,
      p_purpose: purpose || null,
    });
    if (error) throw new Error(error.message || 'Could not describe the machine principal');
    return data;
  },

  /**
   * Every gateway with what the platform knows about its broker credential.
   *
   * Two reads, not a join: `gateway_status` carries `enrolled_at` and `credential_revoked_at`
   * for a remote gateway; a host-run one has only the CREDENTIAL_ISSUED row in `audit_trail`,
   * whose `entity_id` carries no foreign key by design. Only CREDENTIAL_ISSUED rows are selected
   * and only the newest per gateway is kept.
   */
  listGatewayCredentials: async () => {
    const [gatewaysRes, issuedRes] = await Promise.all([
      supabase
        .from('gateway_status')
        // `is_shadow` so the credential dialog can tell an operator where the password actually
        // goes: a playback gateway has no Node-RED broker node, so the .env pairing it would
        // otherwise print is advice that cannot be followed. `sparkplug_group` is one of the
        // settings the dialog gives a Third-party gateway's engineer.
        .select('id,name,sparkplug_id,sparkplug_group,deployment,is_shadow,is_archived,status,enrolled_at,credential_revoked_at,live_status')
        .order('name'),
      supabase
        .from('audit_trail')
        .select('entity_id,recorded_at,changed_by')
        .eq('action', 'CREDENTIAL_ISSUED')
        .eq('entity_type', 'gateways')
        .order('recorded_at', { ascending: false })
    ]);

    if (gatewaysRes.error) throw new Error(gatewaysRes.error.message || 'Could not read gateways');

    // AN AUDIT READ THAT FAILS IS NOT FATAL. `audit_trail:read` is a separate permission, and a
    // caller without it should still see the gateway inventory -- with every host-run gateway
    // reading `No platform record`, which is exactly what that state means from where they stand.
    const issuedBy = new Map();
    if (!issuedRes.error) {
      for (const row of issuedRes.data || []) {
        if (!issuedBy.has(row.entity_id)) issuedBy.set(row.entity_id, row.recorded_at);
      }
    }

    return (gatewaysRes.data || []).map(g => ({ ...g, issued_at: issuedBy.get(g.id) || null }));
  },

  /**
   * What the broker holds, read live: every account with its roles and whether it is disabled,
   * and every role with its rules. Administrator only, through broker-inventory. A refusal or an
   * unreachable broker throws, so the page says the column was not read rather than drawing it
   * empty.
   */
  listBrokerInventory: async () => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/broker-inventory`, {
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
      },
    });

    let body = null;
    try { body = await res.json(); } catch { /* non-JSON body */ }

    if (!res.ok) {
      throw await functionFailure(new Error(withReference(body?.details || body?.error || `Could not read the broker (${res.status})`, body)), res.status, body);
    }

    return body;
  },

  /**
   * Create a read-only broker account, holding the `subscriber` role alone, and get its password
   * back once. Administrator only, through broker-subscriber; the username is generated there, and
   * `name` and `description` are what the account is for. Nothing keeps the password.
   *
   * @returns {{ mqtt_username: string, password: string, name: string, description: string,
   *             role: 'subscriber', audit_recorded: boolean }}
   */
  createBrokerSubscriber: async ({ name, description }) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/broker-subscriber`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action: 'create', name, description })
    });

    let body = null;
    try { body = await res.json(); } catch { /* non-JSON body */ }

    if (!res.ok) {
      throw await functionFailure(new Error(withReference(body?.details || body?.error || `Could not create the account (${res.status})`, body)), res.status, body);
    }

    return body;
  },

  /**
   * Delete a read-only broker account, which drops its live sessions. Administrator only, through
   * broker-subscriber, which refuses any username outside the subscriber scheme.
   *
   * @returns {{ mqtt_username: string, deleted: true, audit_recorded: boolean }}
   */
  deleteBrokerSubscriber: async (username) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/broker-subscriber`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action: 'delete', username })
    });

    let body = null;
    try { body = await res.json(); } catch { /* non-JSON body */ }

    if (!res.ok) {
      throw await functionFailure(new Error(withReference(body?.details || body?.error || `Could not delete the account (${res.status})`, body)), res.status, body);
    }

    return body;
  },

  /**
   * A service's newest log lines, newest first, for System › Logs: `{ service, level, filter,
   * range, from, to, limit }`, each optional. Without `service` the answer is the list of services
   * alone: those that wrote between `from` and `to`, or in the last 7 days for a `range`.
   * Administrator only, through service-logs, which builds the query from these and records each
   * read whose parameters differ from the caller's last in the Audit Trail.
   *
   * @returns {{ observability: boolean, services: string[], lines: object[], more?: boolean,
   *             clamped?: object[], audit?: 'recorded'|'unchanged', details?: string }}
   */
  readServiceLogs: async (params = {}, { signal } = {}) => {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])
    ).toString();
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/service-logs${query ? `?${query}` : ''}`, {
      signal,
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
      },
    });

    let body = null;
    try { body = await res.json(); } catch { /* non-JSON body */ }

    if (!res.ok) {
      throw await functionFailure(new Error(withReference(body?.details || body?.error || `Could not read the logs (${res.status})`, body)), res.status, body);
    }

    return body;
  },

  /**
   * Mint a Host or Third-party gateway's broker credential and get it back once.
   *
   * A raw fetch so both gateway-credential paths read the same way. The password is returned once
   * and is not recoverable: mosquitto_passwd stores a hash, and minting again replaces the account.
   */
  /**
   * The kept copy of a Host, Simulated or Third-party gateway's broker credential (0164).
   * Administrator only, and every call is a CREDENTIAL_SHOWN row in the Audit Trail. The error carries
   * the RPC's own sentence ("no copy ... is kept; issue a new one ..."), which is the one an
   * operator can act on.
   */
  showGatewayCredential: async (gatewayId) => {
    const { data, error } = await supabase.rpc('show_gateway_credential', { p_gateway_id: gatewayId });
    if (error) throw new Error(error.message || 'Could not show the credential');
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.password) throw new Error('No copy of this credential is kept; issue a new one.');
    return row;
  },

  mintGatewayCredential: async (gatewayId) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/gateway-credential`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        // The CALLER's token. authorize_host_gateway_credential() is SECURITY DEFINER and
        // checks has_role() itself, and the audit row is attributed to auth.uid() -- so the anon
        // key alone would be refused, and would have nobody to attribute the mint to if it were not.
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ gateway_id: gatewayId })
    });

    let body = null;
    try { body = await res.json(); } catch { /* non-JSON body */ }

    if (!res.ok) {
      // `details` carries the RPC's own message -- "gateway X is a Remote gateway; use an
      // enrolment bundle", "gateway X is archived" -- which is the sentence an operator can act on.
      // `error` alone would flatten all of them to "Cannot mint a credential".
      throw await functionFailure(new Error(withReference(body?.details || body?.error || `Could not mint a credential (${res.status})`, body)), res.status, body);
    }

    return body;
  },

  /**
   * Sign a long-lived token for a service principal and get it back once.
   *
   * Same shape as mintGatewayCredential: a raw fetch, the caller's token, and `details` preferred
   * over `error` because the database's own sentence is the one an operator can act on. Nothing
   * stores the token. Unlike a broker credential, minting again does not replace the previous one.
   *
   * @param {string} principalId the service principal to sign for
   * @param {number} [days] TTL, bounded by service_token_max_days() at both tiers
   */
  mintServiceToken: async (principalId, days) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/functions/v1/mint-service-token`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_GATEWAY_KEY,
        // The CALLER's token, and here it is load-bearing twice over: the function resolves the
        // caller's role from it, and record_service_token_issued() re-checks that same id before
        // it will write an attributed row. The anon key would fail both.
        Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(days ? { principal_id: principalId, days } : { principal_id: principalId })
    });

    let body = null;
    try { body = await res.json(); } catch { /* non-JSON body */ }

    if (!res.ok) {
      throw await functionFailure(new Error(withReference(body?.details || body?.error || `Could not mint a token (${res.status})`, body)), res.status, body);
    }

    return body;
  },

  /**
   * Withdraw a minted token, so PostgREST refuses it from the next request onward.
   *
   * PostgREST's refusal reaches i3X, aas-api and the Factory+ Directory, which check each caller
   * through it. Storage and realtime verify the signature themselves and consult no denylist, so a
   * withdrawn token satisfies those until it expires (`utils/revocationScope.js`).
   */
  revokeServiceToken: async (jti) => {
    const { data, error } = await supabase.rpc('revoke_service_token', { p_jti: jti });
    if (error) throw new Error(error.message);
    return data;
  },

  // -------------------------------------------------------------------------------------------
  // Acknowledging a firing alert (0231), from the alert counter. Each writes one Audit Trail row.
  // The database's refusals are sentences, shown as they come: who acknowledged it first, or that
  // it has resolved.
  // -------------------------------------------------------------------------------------------

  /** Acknowledge an occurrence with a reason and an optional note. Returns the row. */
  acknowledgeAlert: async (alertId, reason, note) => {
    const { data, error } = await supabase.rpc('acknowledge_alert', {
      p_alert_id: alertId, p_reason: reason, p_note: note || null,
    });
    if (error) throw new Error(error.message || 'Could not acknowledge the alert');
    return data;
  },

  /** Withdraw an occurrence's acknowledgement. Returns the row. */
  withdrawAlertAcknowledgement: async (alertId) => {
    const { data, error } = await supabase.rpc('withdraw_alert_acknowledgement', { p_alert_id: alertId });
    if (error) throw new Error(error.message || 'Could not withdraw the acknowledgement');
    return data;
  },

  /**
   * History's alerts (0243): the occurrences that overlap [from, to), newest first, as the caller
   * may read them. `sparkplugIds` keeps those devices and gateways; null keeps every one. Each row
   * is `{ occurrence, ended_at, replaced }`: the whole platform_alerts row, then when it ended
   * (null while firing), and whether a later occurrence replaced it. Asks for one more than
   * ALERT_HISTORY_LIMIT, so the page can say when there are more.
   */
  readAlertOccurrences: async ({ from, to, sparkplugIds = null }, { signal } = {}) => {
    let call = supabase.rpc('alert_occurrences', {
      p_from: from,
      p_to: to,
      p_sparkplug_ids: sparkplugIds,
      p_limit: ALERT_HISTORY_LIMIT + 1,
    });
    if (signal) call = call.abortSignal(signal);
    const { data, error } = await call;
    if (error) throw new Error(error.message || 'Could not read the alerts');
    return data || [];
  },

  /**
   * A device or gateway alert's subject for its desktop notification: `{ name, place }`, the place
   * "Area › Cell", or the area alone for an area-wide asset, else null. Null for any other alert.
   * A failed read leaves its part out; nothing here throws. A device's place is device_locations'.
   */
  readAlertSubject: async (alert) => {
    const kind = alert?.entity_type || 'device';
    if ((kind !== 'device' && kind !== 'gateway') || !isUuid(alert?.entity_id)) return null;
    try {
      let name = null;
      let cellId = null;
      let areaId = null;
      if (kind === 'device') {
        const [device, location] = await Promise.all([
          supabase.from('devices').select('name').eq('id', alert.entity_id).maybeSingle(),
          supabase.from('device_locations').select('effective_cell_id, effective_area_id').eq('device_id', alert.entity_id).maybeSingle()
        ]);
        name = device.data?.name ?? null;
        cellId = location.data?.effective_cell_id ?? null;
        areaId = location.data?.effective_area_id ?? null;
      } else {
        const { data } = await supabase.from('gateways').select('name, cell_id, area_id, location_scope').eq('id', alert.entity_id).maybeSingle();
        const scope = normaliseScope(data?.location_scope);
        name = data?.name ?? null;
        cellId = scope === SCOPE_CELL ? data?.cell_id ?? null : null;
        areaId = scope === SCOPE_AREA_WIDE ? data?.area_id ?? null : null;
      }
      let place = null;
      if (cellId) {
        const { data } = await supabase.from('cells').select('name, areas(name)').eq('id', cellId).maybeSingle();
        place = [data?.areas?.name, data?.name].filter(Boolean).join(' › ') || null;
      } else if (areaId) {
        const { data } = await supabase.from('areas').select('name').eq('id', areaId).maybeSingle();
        place = data?.name ?? null;
      }
      return { name, place };
    } catch {
      return null;
    }
  },

  // -------------------------------------------------------------------------------------------
  // Suppression windows (0240), from the drawer of the device, gateway or cell a window covers.
  // Each write is one Audit Trail row in that subject's lane. The database's refusals are
  // sentences, shown as they come.
  // -------------------------------------------------------------------------------------------

  /**
   * The windows on a subject that have not ended, soonest first. For a device, `cellId` adds the
   * windows on the cell it is in now, which cover it too.
   */
  listSuppressionWindows: async (kind, id, { cellId = null } = {}) => {
    if (!isUuid(id) || (cellId && !isUuid(cellId))) return [];
    const column = kind === 'gateway' ? 'gateway_id' : kind === 'cell' ? 'cell_id' : 'device_id';
    let query = supabase
      .from('alert_suppression_windows')
      .select('id, device_id, gateway_id, cell_id, starts_at, ends_at, reason, created_by, created_by_email, created_at')
      .gt('ends_at', new Date().toISOString())
      .order('starts_at', { ascending: true });
    query = kind === 'device' && cellId
      ? query.or(`device_id.eq.${id},cell_id.eq.${cellId}`)
      : query.eq(column, id);
    const { data, error } = await query;
    if (error) throw new Error(error.message || 'Could not read the suppression windows');
    return data ?? [];
  },

  /** Schedule a window on a device, a gateway or a cell. A start of null is now. Returns the window. */
  scheduleSuppressionWindow: async (kind, id, { startsAt = null, endsAt, reason }) => {
    const { data, error } = await supabase.rpc('schedule_alert_suppression_window', {
      p_subject_kind: kind, p_subject_id: id, p_starts_at: startsAt, p_ends_at: endsAt, p_reason: reason,
    });
    if (error) throw new Error(error.message || 'Could not schedule the window');
    return data;
  },

  /** Change a window's start, end or reason; null keeps what it has. Returns the window. */
  changeSuppressionWindow: async (windowId, { startsAt = null, endsAt = null, reason = null }) => {
    const { data, error } = await supabase.rpc('change_alert_suppression_window', {
      p_window_id: windowId, p_starts_at: startsAt, p_ends_at: endsAt, p_reason: reason,
    });
    if (error) throw new Error(error.message || 'Could not change the window');
    return data;
  },

  /** End a window now, or cancel one that has not started. Returns the window as it ended. */
  endSuppressionWindow: async (windowId) => {
    const { data, error } = await supabase.rpc('end_alert_suppression_window', { p_window_id: windowId });
    if (error) throw new Error(error.message || 'Could not end the window');
    return data;
  },

  // -------------------------------------------------------------------------------------------
  // Automations (0255-0257): rules kept as rows, written as YAML on the Automations page. The page
  // renders the YAML from automations_document() and parses it back into one apply_automations()
  // call. The database's refusals are sentences, shown as they come. Each write is one Audit Trail
  // row per automation.
  // -------------------------------------------------------------------------------------------

  /**
   * The alerts automations raised: `active` (firing now, from platform_alerts_active) and `history`
   * (the newest AUTOMATION_ALERT_LIMIT occurrences, newest first, from platform_alerts), each row one
   * whose fingerprint starts `condition:`. The alerts firing now are read apart, so a long-lived one
   * is never lost to the limit. A failed read gives its rows empty: the page lists without them.
   */
  readAutomationAlerts: async ({ signal } = {}) => {
    const call = (query) => (signal ? query.abortSignal(signal) : query);
    const [active, history] = await Promise.all([
      call(supabase.from('platform_alerts_active')
        .select('id, fingerprint, entity_id, sparkplug_id, alert_name, severity, summary, starts_at, labels')
        .like('fingerprint', 'condition:%')),
      call(supabase.from('platform_alerts')
        .select('*')
        .like('fingerprint', 'condition:%')
        .order('starts_at', { ascending: false })
        .limit(AUTOMATION_ALERT_LIMIT)),
    ]);
    return { active: active.error ? [] : active.data ?? [], history: history.error ? [] : history.data ?? [] };
  },

  /**
   * The alerts firing now that a rule raised, which the Built-in tab counts by `rule_uid`: every row of
   * platform_alerts_active that has one, an acknowledged or suppressed alert included, as it still
   * fires. An automation's alert has none. Throws when the read fails, so the tab says it does not
   * know which are firing rather than calling every rule quiet.
   */
  readBuiltInAlerts: async ({ signal } = {}) => {
    const query = supabase.from('platform_alerts_active')
      .select('id, fingerprint, entity_type, sparkplug_id, alert_name, severity, summary, starts_at, rule_uid, labels')
      .not('rule_uid', 'is', null);
    const { data, error } = await (signal ? query.abortSignal(signal) : query);
    if (error) throw new Error(error.message || 'Could not read the alerts that are firing');
    return data ?? [];
  },

  /**
   * The newest occurrences of one rule's alert, newest first: BUILT_IN_OCCURRENCE_LIMIT rows of
   * platform_alerts with its `rule_uid`, those that could not be evaluated included.
   */
  readBuiltInOccurrences: async (uid, { signal } = {}) => {
    const query = supabase.from('platform_alerts')
      .select('id, fingerprint, entity_type, sparkplug_id, alert_name, severity, status, starts_at, ends_at, rule_uid, labels')
      .eq('rule_uid', uid)
      .order('starts_at', { ascending: false })
      .limit(BUILT_IN_OCCURRENCE_LIMIT);
    const { data, error } = await (signal ? query.abortSignal(signal) : query);
    if (error) throw new Error(error.message || 'Could not read this rule\'s alerts');
    return data ?? [];
  },

  /**
   * What the Automations page lists, in one read: `automations` and `devices` from
   * automations_document() (each automation in the document's shape, and the name and place of each
   * device they name), `rows` (each automation's uuid, its trigger ids, for the alerts' fingerprints, and
   * the blueprint it is made from), and the alerts (readAutomationAlerts()). An automation made from a blueprint keeps
   * its `use_blueprint` and has its triggers, conditions and actions beside it, from `expanded`, so
   * the list says what it watches as it does for any other (0376).
   */
  readAutomations: async ({ signal } = {}) => {
    const call = (query) => (signal ? query.abortSignal(signal) : query);
    const [document, rows, alerts] = await Promise.all([
      call(supabase.rpc('automations_document', { p_keys: null })),
      call(supabase.from('automations').select('id, key, created_at, updated_at, automation_triggers(id, is_archived), automation_blueprints(key, name)')),
      api.readAutomationAlerts({ signal }),
    ]);
    if (document.error) throw new Error(document.error.message || 'Could not read the automations');
    if (rows.error) throw new Error(rows.error.message || 'Could not read the automations');
    const expanded = document.data?.expanded ?? {};
    return {
      automations: (document.data?.automations ?? []).map(a => (a.use_blueprint ? { ...a, ...expanded[a.id] } : a)),
      devices: document.data?.devices ?? {},
      rows: rows.data ?? [],
      ...alerts,
    };
  },

  /**
   * The automations rendered as a document, all of them or the keys asked for: `{ automations,
   * devices }`, which renderAutomationsYaml() writes as YAML. What an export and Edit YAML share: one
   * made from a blueprint is its `use_blueprint`, which is what applies back.
   */
  automationsDocument: async (keys = null) => {
    const { data, error } = await supabase.rpc('automations_document', { p_keys: keys });
    if (error) throw new Error(error.message || 'Could not read the automations');
    return { automations: data?.automations ?? [], devices: data?.devices ?? {} };
  },

  /**
   * The automation that owns a trigger, by the trigger's id (an alert's fingerprint names it), as
   * `{ key, alias }`; null when the automation has gone.
   */
  automationOfTrigger: async (triggerId) => {
    if (!isUuid(triggerId)) return null;
    const { data, error } = await supabase
      .from('automation_triggers')
      .select('automations(key, alias)')
      .eq('id', triggerId)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read the automation');
    return data?.automations ? { key: data.automations.key, alias: data.automations.alias } : null;
  },

  /**
   * The devices an automation's triggers name with a measured metric they have not reported, by the
   * automation's uuid: `[{ device_id, metric_name }]`, one for each. Read as its drawer opens.
   */
  automationDevicesNotReporting: async (automationId) => {
    if (!isUuid(automationId)) return [];
    const { data, error } = await supabase.rpc('automation_devices_not_reporting', { p_automation_id: automationId });
    if (error) throw new Error(error.message || 'Could not read which devices report');
    return data ?? [];
  },

  /**
   * Check a parsed document, or apply it (`dryRun` false): one result per automation, `{ index, key,
   * status, id, changes, reasons, warnings }`, status new, changed, unchanged or refused, each reason
   * `{ path, message }`. A warning has the same shape and refuses nothing: a device that has not
   * reported the metric a trigger names. All or nothing: with a refusal, or a dry run, nothing is
   * written. Never deletes.
   */
  applyAutomations: async (document, dryRun) => {
    const { data, error } = await supabase.rpc('apply_automations', { p_doc: document, p_dry_run: dryRun });
    if (error) throw new Error(error.message || 'Could not apply the automations');
    return data ?? [];
  },

  /**
   * A parsed document with each automation made from a blueprint expanded into the blueprint's triggers,
   * conditions and actions, as apply_automations() expands it before it checks them, writing nothing:
   * `{ document, uses }`, each use `{ index, blueprint, input, reasons, paths }`. A use with reasons is
   * one the database would refuse as it is; `paths` says where each input was put, so a refusal of the
   * expanded document is placed back on it (placeBlueprintReasons()). Try Against History asks it first.
   */
  expandAutomationBlueprints: async (document) => {
    const { data, error } = await supabase.rpc('expand_automation_blueprints', { p_doc: document });
    if (error) throw new Error(error.message || 'Could not read the blueprint');
    return { document: data?.document ?? document, uses: data?.uses ?? [] };
  },

  /**
   * Try a parsed document of one automation against the minutes from `from` to `to` (ISO), writing
   * nothing: `{ status: 'tried', count, occurrences, near_misses, devices, ... }`, or `{ status:
   * 'refused', reasons }` with each reason `{ path, message }`, as apply_automations() gives them.
   */
  backtestAutomation: async (document, from, to) => {
    const { data, error } = await supabase.rpc('backtest_automation', { p_doc: document, p_from: from, p_to: to });
    if (error) throw new Error(error.message || 'Could not try the automation against history');
    return data;
  },

  /**
   * Check a parsed document of device schemas, or apply it (`dryRun` false): one result per schema,
   * `{ index, name, status, id, version, schema_name, changes, metrics, reasons }`, status new, changed
   * (a new draft version), unchanged or refused, each reason `{ path, message }`. All or nothing: with a
   * refusal, or a dry run, nothing is written. Never deletes, and never edits a published version.
   */
  applyDeviceSchemas: async (document, dryRun) => {
    const { data, error } = await supabase.rpc('apply_device_schemas', { p_doc: document, p_dry_run: dryRun });
    if (error) throw new Error(error.message || 'Could not apply the schemas');
    return data ?? [];
  },

  /**
   * The schemas in force as a document, all of them or those of the lineages the schema ids belong to:
   * a list that renderDeviceSchemasYaml() writes as YAML. A draft is not in it.
   */
  deviceSchemasDocument: async (ids = null) => {
    const { data, error } = await supabase.rpc('device_schemas_document', { p_ids: ids });
    if (error) throw new Error(error.message || 'Could not read the schemas');
    return data ?? [];
  },

  /**
   * Check a parsed document of derived metrics, or apply it (`dryRun` false): one result per metric,
   * `{ index, name, status, id, units, derivation, changes, before, after, reasons }`, status new,
   * changed, unchanged or refused, each reason `{ path, message }`. A changed metric has the same
   * definition and another description: `changes` is `['description']`, `before` and `after` hold
   * the two. All or nothing: with a refusal, or a dry run, nothing is written. It never deletes, and a
   * name that exists with another definition is refused.
   */
  applyDerivedMetrics: async (document, dryRun) => {
    const { data, error } = await supabase.rpc('apply_derived_metrics', { p_doc: document, p_dry_run: dryRun });
    if (error) throw new Error(error.message || 'Could not apply the derived metrics');
    return data ?? [];
  },

  /**
   * The derived metrics as a document, all of them or those of the metric ids: a list that
   * renderDerivedMetricsYaml() writes as YAML. A deprecated one is not in it.
   */
  derivedMetricsDocument: async (ids = null) => {
    const { data, error } = await supabase.rpc('derived_metrics_document', { p_ids: ids });
    if (error) throw new Error(error.message || 'Could not read the derived metrics');
    return data ?? [];
  },

  /**
   * Which vocabulary already defines each of the semantic ids (`site_vocabulary_holders()`, 0306): a
   * seeded standard by its name, or an imported file by its name. An id nothing holds has no entry.
   * The Import dialog's preview and `import_site_vocabulary()` ask the same question. Returns a Map.
   */
  siteVocabularyHolders: async (ids) => {
    const unique = [...new Set((ids || []).filter(Boolean))];
    if (unique.length === 0) return new Map();
    const { data, error } = await supabase.rpc('site_vocabulary_holders', { p_ids: unique });
    if (error) throw new Error(error.message || 'Could not check which ids are already defined');
    return new Map((data || []).map(r => [r.semantic_id, r.held_by]));
  },

  /**
   * Import a vocabulary read from an AAS file (`import_site_vocabulary()`, 0306). `file` describes it
   * (name, source_format, kind, the standard's name, edition and publisher when published, sha256,
   * version, licence_note) and `concepts` lists the rows the reader took. The database checks every row
   * again and refuses in a sentence, shown as it came: one row it would not store, a file already
   * imported (named), a caller who is not an Administrator behind the second factor. Returns
   * `{ id, concepts, skipped: [{ semantic_id, reason, held_by }] }`, reason `already_defined` or
   * `repeated_in_file`.
   */
  importSiteVocabulary: async (file, concepts) => {
    const { data, error } = await supabase.rpc('import_site_vocabulary', { p_file: file, p_concepts: concepts });
    if (error) throw new Error(error.message || 'Could not import the vocabulary');
    return data;
  },

  /**
   * Remove an imported vocabulary and its concepts (`remove_site_vocabulary()`). A metric started from it
   * keeps its id and loses the link. Returns `{ id, name, concepts, metrics_linked }`.
   */
  removeSiteVocabulary: async (id) => {
    const { data, error } = await supabase.rpc('remove_site_vocabulary', { p_id: id });
    if (error) throw new Error(error.message || 'Could not remove the vocabulary');
    return data;
  },

  /**
   * The Administrator's confirmation that the licence lets an imported vocabulary's definitions be
   * shared, or its withdrawal (`set_site_vocabulary_sharing()`). Returns `{ id, name, definitions_shareable }`.
   */
  setSiteVocabularySharing: async (id, shareable) => {
    const { data, error } = await supabase.rpc('set_site_vocabulary_sharing', { p_id: id, p_shareable: shareable });
    if (error) throw new Error(error.message || 'Could not change whether the definitions are shared');
    return data;
  },

  /**
   * Add a submodel template read from an AAS file (`add_site_template()`, 0353). `template` describes it
   * (template_id, name, number, version, source_format, sha256) and `elements` are its rows, as
   * utils/submodelTemplate.js reads them. The database checks every element again and refuses in a
   * sentence, shown as it came: an element it would not store, an id Aber seeds or the site holds, a
   * caller who is not an Administrator behind the second factor. Returns `{ id, template_id, elements }`.
   */
  addSiteTemplate: async (template, elements) => {
    const { data, error } = await supabase.rpc('add_site_template', { p_template: template, p_elements: elements });
    if (error) throw new Error(error.message || 'Could not add the template');
    return data;
  },

  /**
   * Remove a template the site added, and its elements (`remove_site_template()`, 0353). One a schema
   * version is built from is refused, naming the versions. Returns `{ id, name, version, elements }`.
   */
  removeSiteTemplate: async (id) => {
    const { data, error } = await supabase.rpc('remove_site_template', { p_id: id });
    if (error) throw new Error(error.message || 'Could not remove the template');
    return data;
  },

  /** Enable or disable the automation with this key. Returns its row. */
  setAutomationEnabled: async (key, enabled) => {
    const { data, error } = await supabase.rpc('set_automation_enabled', { p_key: key, p_enabled: enabled });
    if (error) throw new Error(error.message || 'Could not change the automation');
    return data;
  },

  /** Delete the automation with this key, with its triggers and actions. */
  deleteAutomation: async (key) => {
    const { error } = await supabase.rpc('delete_automation', { p_key: key });
    if (error) throw new Error(error.message || 'Could not delete the automation');
  },

  /**
   * Detach the automation with this key from its blueprint: it keeps its triggers, conditions and
   * actions as they are, and is then edited as any other. A change of the blueprint no longer reaches it.
   */
  detachAutomationBlueprint: async (key) => {
    const { error } = await supabase.rpc('detach_automation_blueprint', { p_key: key });
    if (error) throw new Error(error.message || 'Could not detach the automation');
  },

  /**
   * The blueprints (0376), every one, each with the automations made from it as `automations`, `{ key,
   * alias }` each: `{ id, key, name, description, inputs, triggers, conditions, actions, created_at,
   * updated_at, automations }`. `inputs` is each declaration, `{ input, name?, description?, default?,
   * selector }`, and an input in the rows is `{"!input": name}`. Every role reads them.
   */
  readAutomationBlueprints: async ({ signal } = {}) => {
    const query = supabase.from('automation_blueprints')
      .select('id, key, name, description, inputs, triggers, conditions, actions, created_at, updated_at, automations(key, alias)')
      .order('name');
    const { data, error } = await (signal ? query.abortSignal(signal) : query);
    if (error) throw new Error(error.message || 'Could not read the blueprints');
    return data ?? [];
  },

  /** One blueprint by its id, as readAutomationBlueprints() gives each, or null when none has it. */
  readAutomationBlueprint: async (key) => {
    const { data, error } = await supabase.from('automation_blueprints')
      .select('id, key, name, description, inputs, triggers, conditions, actions, created_at, updated_at, automations(key, alias)')
      .eq('key', key)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read the blueprint');
    return data ?? null;
  },

  /**
   * Check a parsed file of one blueprint, or save it (`dryRun` false): one result, `{ index, key,
   * status, id, changes, reasons, uses }`, as applyAutomations() gives each, with `uses` each automation
   * made from it, `{ key, alias, status, changes, reasons }`, as the change would leave it. A change is
   * saved with every automation made from it expanded again, all of them or none.
   */
  applyAutomationBlueprint: async (document, dryRun) => {
    const { data, error } = await supabase.rpc('apply_automation_blueprint', { p_doc: document, p_dry_run: dryRun });
    if (error) throw new Error(error.message || 'Could not save the blueprint');
    return data ?? [];
  },

  /** Delete the blueprint with this id. Refused while an automation is made from it, naming them. */
  deleteAutomationBlueprint: async (key) => {
    const { error } = await supabase.rpc('delete_automation_blueprint', { p_key: key });
    if (error) throw new Error(error.message || 'Could not delete the blueprint');
  },

  /**
   * The automations that apply to a device and why, one row per reason: `{ automation_id, key, alias,
   * enabled, reason }`, reason `named` or `site-wide` (automations_for_entity(), 0256).
   */
  automationsForEntity: async (entityId) => {
    if (!isUuid(entityId)) return [];
    const { data, error } = await supabase.rpc('automations_for_entity', { p_entity_id: entityId });
    if (error) throw new Error(error.message || 'Could not read the automations');
    return data ?? [];
  },

  /**
   * The ids of the devices bound to one schema version, each once, from the `device_schemas` view the
   * device list reads. Archived devices and replay lanes are among them: the caller decides which count.
   */
  deviceIdsOnSchema: async (schemaId) => {
    if (!isUuid(schemaId)) return [];
    const { data, error } = await supabase.from('device_schemas').select('device_id').eq('schema_id', schemaId);
    if (error) throw new Error(error.message || 'Could not read the devices on the schema');
    return [...new Set((data || []).map(row => row.device_id))];
  },

  // -------------------------------------------------------------------------------------------
  // Apps that sign people in with Aber, and who has allowed each (0217). An app is one of the
  // sign-in service's OAuth clients; an approval is a person's consent to one.
  // -------------------------------------------------------------------------------------------

  /**
   * Every app not removed, Aber's own first: `{ id, client_name, registration_type,
   * part_of_stack, client_type, redirect_uris, client_uri, created_at, people_allowing }` from
   * `list_apps()`, and `people_shown`, the first APP_PEOPLE_SHOWN people who allow it, `{ user_id,
   * email, display_name }` from `list_app_people()` (0366), newest approval first, read in the same
   * go. `people_shown` is undefined when they could not be read, so the count stands alone.
   * `grant` is what an outside app may read as the person, permission names in the menu's order
   * from `list_app_grants()` (0381): empty for an app with none, undefined when it could not be read.
   * Administrator only.
   */
  listApps: async () => {
    const [apps, people, grants] = await Promise.all([
      supabase.rpc('list_apps'),
      supabase.rpc('list_app_people', { p_most: APP_PEOPLE_SHOWN }),
      supabase.rpc('list_app_grants'),
    ]);
    if (apps.error) throw new Error(apps.error.message || 'Could not list the apps');
    const shown = new Map();
    for (const p of (people.error ? [] : people.data || [])) {
      if (!shown.has(p.client_id)) shown.set(p.client_id, []);
      shown.get(p.client_id).push({ user_id: p.user_id, email: p.email, display_name: p.display_name });
    }
    const granted = new Map((grants.error ? [] : grants.data || []).map(g => [g.client_id, g.permissions || []]));
    return (apps.data || []).map(a => ({
      ...a,
      people_shown: people.error ? undefined : shown.get(a.id) || [],
      grant: grants.error ? undefined : granted.get(a.id) || [],
    }));
  },

  /**
   * Replace what an outside app may read as the person who signed in (`set_app_grant()`, 0381):
   * permission names from APP_READS, none for sign-in only. Resolves to the grant now, in the
   * menu's order. Administrator only, with a second factor while Settings requires one.
   */
  setAppGrant: async (clientId, permissions) => {
    const { data, error } = await supabase.rpc('set_app_grant', { p_client_id: clientId, p_permissions: permissions });
    if (error) throw new Error(error.message || 'Could not change what the app may read');
    return data || [];
  },

  /**
   * What an app's grant lets it read, for the consent page, in the signed-in person's own session:
   * `{ permission, held }` from `app_reads_for_consent()` (0381), `held` saying whether their own
   * role reads it too. Empty for an app with no grant or one of Aber's own.
   */
  appReadsForConsent: async (clientId) => {
    const { data, error } = await supabase.rpc('app_reads_for_consent', { p_client_id: clientId });
    if (error) throw new Error(error.message || 'Could not read what the app may read');
    return data || [];
  },

  /**
   * Who allows one app now: `{ user_id, email, display_name, scopes, granted_at }` from
   * `app_approvals()`, newest first. Administrator only; a removed app is not found.
   */
  appApprovals: async (clientId) => {
    const { data, error } = await supabase.rpc('app_approvals', { p_client_id: clientId });
    if (error) throw new Error(error.message || 'Could not list who allows the app');
    return data || [];
  },

  /**
   * The signed-in person's own approvals: `{ client_id, client_name, client_uri, part_of_stack,
   * scopes, granted_at }` from `list_my_app_approvals()`, newest first.
   */
  listMyAppApprovals: async () => {
    const { data, error } = await supabase.rpc('list_my_app_approvals');
    if (error) throw new Error(error.message || 'Could not list the apps you have allowed');
    return data || [];
  },

  /**
   * Take back your own approval of an app, through the sign-in service's own endpoint (DELETE
   * /user/oauth/grants): it revokes the approval and ends that app's sessions for you.
   */
  revokeMyAppApproval: async (clientId) => {
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId });
    if (error) throw new Error(error.message || 'Could not revoke the app');
  },

  /**
   * Take back another person's approval of an app (`revoke_app_approval()`), as the person's own
   * Revoke does. Resolves to how many of the app's sessions for them ended. Administrator only.
   */
  revokeAppApproval: async (userId, clientId) => {
    const { data, error } = await supabase.rpc('revoke_app_approval', { p_user_id: userId, p_client_id: clientId });
    if (error) throw new Error(error.message || 'Could not revoke the approval');
    return typeof data === 'number' ? data : 0;
  },

  /**
   * Register an app that signs people in (`register_app()`). `clientType` is `public` or
   * `confidential`. Resolves to `{ id, name, client_type, redirect_uris, client_secret }`: the
   * secret is null for a public app, and for a confidential one it is in this answer alone.
   * Administrator only, with a second factor while Settings requires one.
   */
  registerApp: async (name, redirectUris, clientType) => {
    const { data, error } = await supabase.rpc('register_app', {
      p_name: name, p_redirect_uris: redirectUris, p_client_type: clientType,
    });
    if (error) throw new Error(error.message || 'Could not register the app');
    return data;
  },

  /**
   * Remove an app (`remove_app()`): every approval of it and every session it holds end with it.
   * Resolves to `{ name, approvals_ended, sessions_ended }`. Aber's own apps are refused.
   */
  removeApp: async (clientId) => {
    const { data, error } = await supabase.rpc('remove_app', { p_client_id: clientId });
    if (error) throw new Error(error.message || 'Could not remove the app');
    return data || { approvals_ended: 0, sessions_ended: 0 };
  },

  // -------------------------------------------------------------------------------------------
  // Backups (0101). Administrator only on both tables and every RPC; the bytes never come here.
  // -------------------------------------------------------------------------------------------

  /**
   * The first `limit` finished backup runs (`backup_run_list`, 0347), newest first, or in the order
   * `sort` names ({ column, descending }, a BACKUP_RUN_SORT key). Each carries the backup it
   * produced as `backup`, null for a failed or cancelled run and for one the retention window has
   * pruned. `total` is every run matching `statuses`, not only the page returned. `id` asks for that
   * one run alone (backupRun).
   */
  listBackupRuns: async ({ statuses = ['COMPLETED', 'FAILED', 'CANCELLED'], limit = 30, id = null, sort = null } = {}) => {
    let query = supabase
      .from('backup_run_list')
      .select('*', { count: 'exact' })
      .in('status', statuses);
    if (id) query = query.eq('id', id);
    const { data, error, count } = await pagedOrder(query, BACKUP_RUN_SORT, sort, 'finished_at').limit(limit);
    if (error) throw new Error(error.message || 'Could not list backup runs');
    const rows = (data || []).map(run => ({ ...run, backup: run.backup || null }));
    return { runs: rows, total: count ?? rows.length };
  },

  /**
   * One finished run by its id, as listBackupRuns gives it, or null when no finished run has it. A
   * link can name a run older than every page the list has loaded, or one its filter leaves out.
   */
  backupRun: async (id) => {
    if (!isUuid(id)) return null;
    const { runs } = await api.listBackupRuns({ id, limit: 1 });
    return runs[0] || null;
  },

  /**
   * What the Backups page's Backup runs and Storage cards need, whatever the list's filter and
   * page, in one call (`backup_summary()`, 0179): the first job ever recorded, the latest completed
   * one and the latest that completed or failed; successes out of the runs that ended in the last 30
   * days; the median duration of the last 14 completed runs; the backups held, their bytes, the
   * oldest and the newest one's size; the newest copy off site; and the backup service's report of
   * its volume and schedule, null until it has made one.
   */
  backupRunSummary: async () => {
    const { data, error } = await supabase.rpc('backup_summary');
    if (error) throw new Error(error.message || 'Could not read the backup summary');
    const s = data || {};
    const service = s.service || null;
    return {
      firstRecordedAt: s.first_recorded_at || null,
      lastSuccess: s.last_success || null,
      latestOutcome: s.latest_outcome || null,
      runs30d: s.runs_30d ?? 0,
      succeeded30d: s.succeeded_30d ?? 0,
      medianDurationSeconds: s.median_duration_seconds ?? null,
      medianRuns: s.median_runs ?? 0,
      backupsHeld: s.backups_held ?? 0,
      bytesHeld: s.bytes_held ?? 0,
      oldestTakenAt: s.oldest_taken_at || null,
      newestSizeBytes: s.newest_size_bytes ?? null,
      offsiteDestinationSet: s.offsite_destination_set === true,
      newestOffsite: s.newest_offsite || null,
      service: service && {
        reportedAt: service.reported_at || null,
        volumeFreeBytes: service.volume_free_bytes ?? null,
        volumeTotalBytes: service.volume_total_bytes ?? null,
        schedule: service.schedule ?? ''
      }
    };
  },

  /** The ids of the newest `count` backups, in backup_prunable()'s order: the retention floor. */
  newestBackupIds: async (count) => {
    const { data, error } = await supabase
      .from('backups')
      .select('id')
      .order('taken_at', { ascending: false })
      .order('stamp', { ascending: false })
      .limit(count);
    if (error) throw new Error(error.message || 'Could not read backups');
    return (data || []).map(b => b.id);
  },

  /**
   * The off-site destination as the settings hold it, and whether the secret key is in the vault.
   * The rows are Administrator-only (`sensitive`), so anybody else reads an empty destination.
   */
  backupOffsiteDestination: async () => {
    const [rows, credential] = await Promise.all([
      supabase.from('system_settings').select('key,value').in('key', BACKUP_OFFSITE_SETTING_KEYS),
      supabase.rpc('backup_offsite_credential_is_set')
    ]);
    const error = rows.error || credential.error;
    if (error) throw new Error(error.message || 'Could not read the off-site destination');
    const byKey = Object.fromEntries((rows.data || []).map(r => [r.key.replace('backup_offsite.', ''), r.value]));
    return {
      endpoint: byKey.endpoint || '',
      region: byKey.region || '',
      bucket: byKey.bucket || '',
      prefix: byKey.prefix || '',
      access_key_id: byKey.access_key_id || '',
      recipient: byKey.recipient || '',
      path_style: byKey.path_style === true,
      credentialSet: credential.data === true
    };
  },

  /** Every destination field in one call; a refused field saves none of them. Administrator only. */
  setBackupOffsiteDestination: async (d) => {
    const { error } = await supabase.rpc('set_backup_offsite_destination', {
      p_endpoint: d.endpoint, p_region: d.region, p_bucket: d.bucket, p_prefix: d.prefix,
      p_access_key_id: d.access_key_id, p_recipient: d.recipient, p_path_style: !!d.path_style
    });
    if (error) {
      throw new Error(error.code === '42501'
        ? 'Only an Administrator can set the off-site destination'
        : (error.message || 'Could not save the off-site destination'));
    }
    return true;
  },

  /** The secret key, into the vault. Write-only: nothing reads it back. A refusal carries `status: 403`. */
  setBackupOffsiteCredential: async (secret) => {
    const { error } = await supabase.rpc('set_backup_offsite_credential', { p_secret: secret });
    if (error) {
      throw Object.assign(new Error(error.code === '42501'
        ? 'Only an Administrator can set the off-site credential'
        : (error.message || 'Could not save the off-site credential')), error.code === '42501' ? { status: 403 } : {});
    }
    return true;
  },

  /** Stop copying: every field emptied and the secret deleted. Copies already made stay. */
  clearBackupOffsiteDestination: async () => {
    const { error } = await supabase.rpc('clear_backup_offsite_destination');
    if (error) throw new Error(error.message || 'Could not remove the off-site destination');
    return true;
  },

  /**
   * The webhook as an Administrator sees it: whether its address is set, when its signing key was
   * issued, and its allowed hosts. Anybody else is told `visible: false` and nothing more, as the
   * status function and the Administrator-only hosts row answer them.
   */
  notificationWebhook: async () => {
    const [status, hosts] = await Promise.all([
      supabase.rpc('notification_webhook_status'),
      supabase.from('system_settings').select('value').eq('key', ALLOWED_HOSTS_KEY).maybeSingle()
    ]);
    const error = status.error || hosts.error;
    if (error) throw new Error(error.message || 'Could not read the webhook');
    const s = status.data || {};
    return {
      visible: s.visible === true,
      urlSet: s.url_set === true,
      signingKeyIssuedAt: s.signing_key_issued_at || null,
      allowedHosts: Array.isArray(hosts.data?.value) ? hosts.data.value : []
    };
  },

  /** The webhook's address, into the vault. Write-only: nothing reads it back. A refusal carries `status: 403`. */
  setNotificationWebhookUrl: async (url) => {
    const { error } = await supabase.rpc('set_notification_webhook_url', { p_url: url });
    if (error) {
      throw Object.assign(new Error(error.code === '42501'
        ? 'Only an Administrator can set the webhook’s address'
        : (error.message || 'Could not save the webhook’s address')), error.code === '42501' ? { status: 403 } : {});
    }
    return true;
  },

  /** Stop the webhook: its address deleted, and what was waiting for it dropped. Returns how many. */
  clearNotificationWebhookUrl: async () => {
    const { data, error } = await supabase.rpc('clear_notification_webhook_url');
    if (error) throw new Error(error.message || 'Could not remove the webhook');
    return data ?? 0;
  },

  /** A new signing key, returned this once. Issuing again rotates it. */
  issueNotificationSigningKey: async () => {
    const { data, error } = await supabase.rpc('issue_notification_signing_key');
    if (error) {
      throw new Error(error.code === '42501'
        ? 'Only an Administrator can issue the signing key'
        : (error.message || 'Could not issue the signing key'));
    }
    return data;
  },

  /** Queue an aber.test message, and return its delivery log row's id. */
  sendTestNotification: async () => {
    const { data, error } = await supabase.rpc('queue_test_notification');
    if (error) throw new Error(error.message || 'Could not send a test');
    return data;
  },

  /**
   * Email as every role may read it: the roles told and the lowest severity (settings rows), and
   * whether this site has a relay and a sender at all, which only the functions' environment knows.
   * `relay` is `{ available, reason }`, or null when the dispatcher could not be asked, in which
   * case the page says nothing of it rather than guess.
   */
  notificationEmail: async () => {
    const { data: session } = await supabase.auth.getSession();
    const [rows, relay] = await Promise.all([
      supabase.from('system_settings').select('key,value').in('key', [EMAIL_ROLES_KEY, EMAIL_MIN_SEVERITY_KEY]),
      fetch(`${SUPABASE_URL}/functions/v1/notification-dispatch`, {
        headers: {
          apikey: SUPABASE_GATEWAY_KEY,
          Authorization: `Bearer ${session?.session?.access_token || SUPABASE_GATEWAY_KEY}`,
        },
      }).then(async (res) => {
        const body = res.ok ? await res.json().catch(() => null) : null;
        const email = body?.email;
        return email && typeof email.available === 'boolean' ? { available: email.available, reason: email.reason || null } : null;
      }).catch(() => null)
    ]);
    if (rows.error) throw new Error(rows.error.message || 'Could not read the email settings');
    const value = (key) => (rows.data || []).find(r => r.key === key)?.value;
    return {
      roles: Array.isArray(value(EMAIL_ROLES_KEY)) ? value(EMAIL_ROLES_KEY) : [],
      minSeverity: typeof value(EMAIL_MIN_SEVERITY_KEY) === 'string' ? value(EMAIL_MIN_SEVERITY_KEY) : 'warning',
      relay
    };
  },

  /** Queue a test email to the signed-in Administrator's own address, and return its delivery log row's id. */
  sendTestEmailNotification: async () => {
    const { data, error } = await supabase.rpc('queue_test_email_notification');
    if (error) throw new Error(error.message || 'Could not send a test email');
    return data;
  },

  /**
   * The subscriptions, by name, for every role: which of the platform's events go to which receiver.
   * The address is a vault secret, so nothing here reads it.
   */
  eventSubscriptions: async () => {
    const { data, error } = await supabase
      .from('event_subscriptions')
      .select('id,name,event_types,created_at,updated_at')
      .order('name');
    if (error) throw new Error(error.message || 'Could not read the subscriptions');
    return data || [];
  },

  /**
   * Add a subscription (`id` null, `url` required) or change one: `url` null keeps the stored
   * address. Returns its id. The database's sentence says what it refused; a refusal for the role
   * carries `status: 403`.
   */
  saveEventSubscription: async ({ id = null, name, eventTypes, url = null }) => {
    const { data, error } = await supabase.rpc('save_event_subscription', {
      p_id: id, p_name: name, p_event_types: eventTypes, p_url: url
    });
    if (error) {
      throw Object.assign(new Error(error.code === '42501'
        ? 'Only an Administrator can change a subscription'
        : (error.message || 'Could not save the subscription')), error.code === '42501' ? { status: 403 } : {});
    }
    return data;
  },

  /** Remove a subscription and its address; what was waiting for it is dropped. Returns how many. */
  removeEventSubscription: async (id) => {
    const { data, error } = await supabase.rpc('remove_event_subscription', { p_id: id });
    if (error) {
      throw new Error(error.code === '42501'
        ? 'Only an Administrator can remove a subscription'
        : (error.message || 'Could not remove the subscription'));
    }
    return data ?? 0;
  },

  /**
   * The delivery log, newest first, each with the alert it is about, or for one of the platform's
   * events the event and its subscription. The alert and the event are read through their own
   * policies, so a row about one the reader may not see is not returned at all.
   */
  notificationDeliveries: async ({ limit = DELIVERY_LOG_LIMIT, id = null } = {}) => {
    let query = supabase
      .from('notification_deliveries')
      .select('id,event,channel,state,attempts,next_attempt_at,last_attempt_at,finished_at,response_status,'
        + 'last_error,recipients,refused,created_at,platform_alerts(alert_name,severity,entity_type,sparkplug_id),'
        + 'event_outbox(type,entity_type,entity_id,subject_name),event_subscriptions(name)')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit);
    if (id) query = query.eq('id', id);
    const { data, error } = await query;
    if (error) throw new Error(error.message || 'Could not read the delivery log');
    return data || [];
  },

  /** The backup that is queued or running, or null. At most one, by a partial unique index. */
  activeBackupJob: async () => {
    const { data, error } = await supabase
      .from('backup_jobs')
      .select('*')
      .in('status', ['PENDING', 'RUNNING'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read backup jobs');
    return data || null;
  },

  /**
   * Queue a backup. Returns the job id. The gate refuses while one is queued or running and
   * names it, so the message is surfaced verbatim.
   */
  requestBackup: async (note) => {
    const { data, error } = await supabase.rpc('request_backup', { p_note: note || null });
    if (error) {
      if (/insufficient_privilege|only an Administrator/i.test(error.message || '')) {
        throw new Error('Taking a backup requires Administrator.');
      }
      throw new Error(error.message || 'Could not queue the backup');
    }
    return data;
  },

  /** Withdraw a queued backup. False when the service had already claimed it. */
  cancelBackupJob: async (jobId) => {
    const { data, error } = await supabase.rpc('cancel_backup_job', { p_job_id: jobId });
    if (error) throw new Error(error.message || 'Could not cancel the backup');
    return data === true;
  },

  /** Let the retention window apply to a requested backup. False when it was not pinned. */
  releaseBackup: async (backupId) => {
    const { data, error } = await supabase.rpc('release_backup', { p_backup_id: backupId });
    if (error) throw new Error(error.message || 'Could not release the backup');
    return data === true;
  },

  /**
   * The historian's physical backup (0157), read over the FDW: its schedule, last success,
   * repository size, a failure newer than the last success, and the latest request. Null when the
   * historian cannot be read, which the page reports as unreachable rather than as nothing to say.
   */
  historianBackupState: async () => {
    const { data, error } = await supabase.rpc('historian_backup_state');
    if (error) throw new Error(error.message || 'Could not read the historian\'s backup');
    return (Array.isArray(data) ? data[0] : data) || null;
  },

  /**
   * The platform database's own physical backup (0173), read locally: the columns
   * historianBackupState() returns, without the request. Null when it cannot be read.
   */
  platformBackupState: async () => {
    const { data, error } = await supabase.rpc('platform_backup_state');
    if (error) throw new Error(error.message || 'Could not read the platform database\'s backup');
    return (Array.isArray(data) ? data[0] : data) || null;
  },

  /**
   * Every stored capture, with the subject it was recorded from.
   *
   * Read from the table, not from storage: the row carries the note, the message count and the
   * manifest, including `birth_captured`. `canManage` comes from the session's role, not from the
   * list's length, since storage-api returns an empty array to an unauthorised caller.
   */
  listCaptures: async () => {
    const { data, error } = await supabase
      .from('captures')
      .select('*, gateways(name, sparkplug_id, is_simulated), devices(name, sparkplug_id)')
      .order('recorded_at', { ascending: false });
    if (error) throw new Error(error.message || 'Could not list captures');
    return data || [];
  },

  /**
   * The capture that is queued or running, or null. At most one exists, enforced by a partial
   * unique index. `maybeSingle()` makes "none" an ordinary answer.
   */
  activeCaptureJob: async () => {
    const { data, error } = await supabase
      .from('capture_jobs')
      .select('*, gateways(name, sparkplug_id), devices(name, sparkplug_id)')
      .in('status', ['PENDING', 'RECORDING'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read capture jobs');
    return data || null;
  },

  /** The last few finished jobs, so a failure is visible after its card has gone. */
  recentCaptureJobs: async (limit = 5) => {
    const { data, error } = await supabase
      .from('capture_jobs')
      .select('*, gateways(name, sparkplug_id), devices(name, sparkplug_id)')
      .in('status', ['COMPLETED', 'FAILED', 'CANCELLED'])
      .order('finished_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message || 'Could not read capture jobs');
    return data || [];
  },

  /**
   * Queue a recording. Returns the job id.
   *
   * `replace` is the confirmation dialog as an argument: the gate refuses when a capture of the
   * subject exists unless it is true, and names the capture it is protecting, so the message is
   * surfaced verbatim.
   */
  startCapture: async ({ subjectKind, subjectId, note, seconds, replace = false }) => {
    const { data, error } = await supabase.rpc('start_capture_job', {
      p_subject_kind: subjectKind,
      p_subject_id: subjectId,
      p_note: note || null,
      p_max_seconds: seconds,
      p_replace: replace
    });
    if (error) {
      if (/insufficient_privilege|only .* may/i.test(error.message || '')) {
        throw new Error('Recording the broker requires Administrator or Shopfloor Manager.');
      }
      throw new Error(error.message || 'Could not start the capture');
    }
    return data;
  },

  /**
   * Ask a running capture to finish now. A column on the other side: the daemon reads
   * `stop_requested` on its next one-second progress tick, and a recording it has not reported on
   * for two minutes is ended at once, with nothing stored. Returns false when the job had already
   * finished, which is not an error.
   */
  stopCapture: async (jobId) => {
    const { data, error } = await supabase.rpc('request_capture_stop', { p_job_id: jobId });
    if (error) throw new Error(error.message || 'Could not stop the capture');
    return data === true;
  },

  /**
   * Upload a capture recorded elsewhere, as the subject's capture.
   *
   * Validated before anything is sent (`captureFileProblem`). Then three steps, and a failure at
   * any of them leaves the stored capture whole: `begin_capture_upload()` decides on the server
   * whether this may replace the stored capture and issues a path of the upload's own; the file
   * goes to that path; `register_uploaded_capture()` repoints the row. Only then is the replaced
   * file deleted. `expectedCaptureId` is the capture the page showed the operator, so a capture
   * stored since is not replaced unseen. A file left by a refused register is deleted here, and
   * the ingestion daemon's sweep deletes any this misses.
   */
  uploadCapture: async ({ subjectKind, subjectId, file, note, replace = false, expectedCaptureId = null }) => {
    const text = await file.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`"${file.name}" is not valid JSON. Record one with: python ingestion/capture.py record --out <file>`);
    }
    const problem = captureFileProblem(parsed);
    if (problem) throw new Error(problem);

    const { data: issued, error: beginError } = await supabase.rpc('begin_capture_upload', {
      p_subject_kind: subjectKind,
      p_subject_id: subjectId,
      p_replace: replace,
      p_expected_capture_id: expectedCaptureId
    });
    if (beginError) {
      if (/insufficient_privilege|requires Administrator/i.test(beginError.message || '')) {
        throw new Error('Uploading a capture requires Administrator or Shopfloor Manager.');
      }
      throw new Error(beginError.message || 'Could not begin the upload');
    }
    const path = issued.storage_path;

    const { error } = await supabase.storage
      .from(CAPTURE_BUCKET)
      .upload(path, file, { upsert: false, contentType: 'application/json' });
    if (error) {
      if (/row-level security|Unauthorized/i.test(error.message || '')) {
        throw new Error('You do not have permission to upload a capture for this subject.');
      }
      if (/exceeded the maximum allowed size|Payload too large/i.test(error.message || '')) {
        throw new Error('That capture is over the bucket limit. Record a shorter window.');
      }
      throw new Error(error.message || 'Upload failed');
    }

    const manifest = captureManifest(parsed);
    const { data: captureId, error: rpcError } = await supabase.rpc('register_uploaded_capture', {
      p_subject_kind: subjectKind,
      p_subject_id: subjectId,
      p_storage_path: path,
      // Not used: the database records the object's own size.
      p_size_bytes: file.size,
      p_message_count: parsed.messages.length,
      p_manifest: manifest,
      p_note: note || null,
      p_replace: replace
    });
    if (rpcError) {
      // Nothing names the file now. A failure here is the sweep's to finish.
      await supabase.storage.from(CAPTURE_BUCKET).remove([path]).catch(() => {});
      throw new Error(rpcError.message || 'The file uploaded but could not be recorded');
    }
    if (issued.replaces_storage_path && issued.replaces_storage_path !== path) {
      await supabase.storage.from(CAPTURE_BUCKET).remove([issued.replaces_storage_path]).catch(() => {});
    }

    // The manifest comes back, so a caller that goes straight on to publish this capture has the
    // device ids it needs to build a mapping.
    return { id: captureId, path, messages: parsed.messages.length, manifest };
  },

  /**
   * Ask an edge node to republish its birth certificate.
   *
   * A browser cannot publish MQTT, so this writes a row that the ingestion daemon picks up; the
   * answer arrives as an NBIRTH on the wire. This is the only command this stack sends: NCMD can
   * also write metric values, and that is not reachable from the dashboard.
   */
  requestRebirth: async (gatewayId) => {
    const { data, error } = await supabase.rpc('request_gateway_rebirth', {
      p_gateway_id: gatewayId
    });
    if (error) {
      if (/insufficient_privilege|requires Administrator/i.test(error.message || '')) {
        throw new Error('Requesting a rebirth requires Administrator or Shopfloor Manager.');
      }
      throw new Error(error.message || 'Could not request a rebirth');
    }
    return data;
  },

  /**
   * Gateways a capture may be published onto, with their devices and their credential state.
   *
   * The Playback gateway only (`is_shadow`; the filter below says why). The database refuses any
   * other: `start_playback_job()` a gateway that is not simulated, and the `playback_jobs` trigger
   * one that is not `is_shadow`.
   * `gateway_has_broker_credential` is a computed field: PostgREST exposes a function taking the
   * row type as a selectable column, so the gate's own predicate is what the dialog displays.
   */
  playbackTargets: async () => {
    const { data, error } = await supabase
      .from('gateways')
      // `status` and `last_heartbeat` are read to warn about a target something ELSE is already
      // publishing as -- see StartPlaybackModal. Not to refuse one: a playback target is
      // legitimately OFFLINE, because nothing publishes as it until a playback runs.
      .select('id, name, sparkplug_id, sparkplug_group, is_archived, status, last_heartbeat, gateway_has_broker_credential, devices(id, name, sparkplug_id, is_archived, shadow_of)')
      // `is_shadow`, not `is_simulated`: a simulator holds a credential and Node-RED is publishing as
      // it at the same time, so two publishers would share one `seq` counter. The database refuses it.
      .eq('is_shadow', true)
      .eq('is_archived', false)
      .order('name');
    if (error) throw new Error(error.message || 'Could not list playback targets');
    return (data || []).map(g => ({
      ...g,
      devices: (g.devices || []).filter(d => !d.is_archived)
    }));
  },

  /**
   * Whether this gateway holds a broker credential, as gateway_has_broker_credential() decides it:
   * the question a type change asks about the stored row before it revokes (0252). Read for one
   * gateway, when its Edit dialog opens, because a Host gateway's answer reads the Audit Trail.
   */
  gatewayHoldsBrokerCredential: async (gatewayId) => {
    const { data, error } = await supabase
      .from('gateways')
      .select('gateway_has_broker_credential')
      .eq('id', gatewayId)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read whether the gateway holds a credential');
    return data?.gateway_has_broker_credential === true;
  },

  /**
   * The two times that say whether a Remote gateway's enrolment stands, as they are now: what the setup
   * dialog reads as its question opens. Null when the gateway is gone.
   */
  gatewayEnrolment: async (gatewayId) => {
    const { data, error } = await supabase
      .from('gateways')
      .select('enrolled_at,credential_revoked_at')
      .eq('id', gatewayId)
      .maybeSingle();
    if (error) throw new Error(error.message || "Could not read the gateway's enrolment");
    return data;
  },

  /**
   * Find or create one replay lane per device in a capture, and return the map to publish under.
   *
   * A write, hung off an explicit click rather than off opening a dialog. Idempotent: a lane is
   * keyed on (playback gateway, original device) and reused.
   */
  ensureShadowLanes: async (captureId) => {
    const { data, error } = await supabase.rpc('ensure_shadow_devices', { p_capture_id: captureId });
    if (error) throw new Error(error.message || 'Could not prepare replay lanes');
    return data || {};
  },

  /**
   * What the playback worker can actually publish as, which password source it uses for each
   * gateway, and when it last said so. Only the worker knows whether a delivery reached it. Null
   * when nothing has ever reported, treated as stale.
   */
  playbackWorkerStatus: async () => {
    const { data, error } = await supabase
      .from('playback_worker_status')
      .select('held_edge_nodes, reported_at, credential_sources')
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read the playback worker status');
    return data || null;
  },

  /**
   * The gateways the worker holds a credential for that has since been RE-ISSUED (#217, `0129`).
   * Held and current are different facts: the broker keeps one password per gateway, so every mint
   * after the first replaces one, and the reported id set does not change when it does.
   *
   * Server-side, because the comparison is against `audit_trail`, which the dialog has no
   * business reading.
   */
  playbackStaleCredentials: async () => {
    const { data, error } = await supabase.rpc('playback_stale_credentials');
    if (error) throw new Error(error.message || 'Could not read which playback credentials are stale');
    return data || [];
  },

  activePlaybackJob: async () => {
    const { data, error } = await supabase
      .from('playback_jobs')
      .select('*, gateways(name, sparkplug_id), captures(note, subject_sparkplug_id)')
      .in('status', ['PENDING', 'RUNNING'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message || 'Could not read playback jobs');
    return data || null;
  },

  recentPlaybackJobs: async (limit = 4) => {
    const { data, error } = await supabase
      .from('playback_jobs')
      .select('*, gateways(name, sparkplug_id)')
      .in('status', ['COMPLETED', 'FAILED', 'CANCELLED'])
      .order('finished_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message || 'Could not read playback jobs');
    return data || [];
  },

  /**
   * The first `limit` finished capture or playback jobs (`kind` 'capture' or 'playback'), for the
   * Capture page's History: `capture_job_list` or `playback_job_list` (0347), newest first, or in
   * the order `sort` names ({ column, descending }, a JOB_HISTORY_SORT key). Each job carries
   * `gateways` and `devices`, or `gateways` and `captures`, as an embed would. Show more asks again
   * from the top for more, so any order pages without a cursor. Resolves to `{ rows, total, more }`:
   * `total` counts every finished job, and `more` says a row follows the last one. `job` reads that
   * one job alone, by its id: a finished job, or no row (an id that is no job's, or a job still in
   * progress). Read under the tables' own SELECT policies.
   */
  jobHistory: async (kind, { limit = 20, job = null, sort = null } = {}) => {
    const playback = kind === 'playback';
    if (job !== null && !JOB_HISTORY_ID.test(job)) return { rows: [], total: 0, more: false };
    let query = supabase
      .from(playback ? 'playback_job_list' : 'capture_job_list')
      .select('*', { count: 'exact' })
      .in('status', ['COMPLETED', 'FAILED', 'CANCELLED']);
    if (job !== null) query = query.eq('id', job);
    const { data, error, count } = await pagedOrder(query, JOB_HISTORY_SORT, sort, 'created_at').limit(limit + 1);
    if (error) throw new Error(error.message || `Could not read the ${playback ? 'playback' : 'capture'} history`);
    const rows = data || [];
    return { rows: rows.slice(0, limit), total: count ?? rows.length, more: rows.length > limit };
  },

  /**
   * Queue a playback. Returns the job id. Every refusal comes back verbatim: the gate names what
   * it objected to, and each is a different thing for the operator to do next.
   */
  startPlayback: async ({ captureId, targetGatewayId, deviceMap, speed }) => {
    const { data, error } = await supabase.rpc('start_playback_job', {
      p_capture_id: captureId,
      p_target_gateway_id: targetGatewayId,
      p_device_map: deviceMap || {},
      p_speed: speed
    });
    if (error) {
      if (/insufficient_privilege|requires Administrator/i.test(error.message || '')) {
        throw new Error('Publishing a capture requires Administrator or Shopfloor Manager.');
      }
      throw new Error(error.message || 'Could not start the playback');
    }
    return data;
  },

  stopPlayback: async (jobId) => {
    const { data, error } = await supabase.rpc('request_playback_stop', { p_job_id: jobId });
    if (error) throw new Error(error.message || 'Could not stop the playback');
    return data === true;
  },

  /**
   * A short-lived signed URL; the bucket is private. `download` names the saved file and forces
   * an attachment, so a 50 MiB JSON recording is saved rather than rendered in the tab.
   *
   * `issue_capture_download()` comes first: it records the download in the Audit Trail and answers
   * the path, and only the path it answered is signed. A refusal there signs nothing.
   */
  captureUrl: async (requestedPath) => {
    const { data: path, error: issueError } = await supabase.rpc('issue_capture_download', {
      p_storage_path: requestedPath
    });
    if (issueError || !path) {
      if (/insufficient_privilege|requires Administrator/i.test(issueError?.message || '')) {
        throw new Error('Downloading a capture requires Administrator, Shopfloor Manager or Auditor.');
      }
      throw new Error(issueError?.message || 'Could not create a download link');
    }
    const filename = `${(path.split('/')[0] || 'capture')}.capture.json`;
    const { data, error } = await supabase.storage
      .from(CAPTURE_BUCKET).createSignedUrl(path, 60, { download: filename });
    if (error) throw new Error(error.message || 'Could not create a download link');
    return withApiKey(data.signedUrl);
  },

  /**
   * A stored asset bundle, as a download. The object sits in the cold tier's bucket, whose read
   * policy admits the same three roles the exports table does, so a row the reader can see is an
   * object they can fetch. Sixty seconds, one object, the same shape as a capture download.
   */
  assetExportDownloadUrl: async (row) => {
    const filename = row.object_key.split('/').pop();
    const { data, error } = await supabase.storage
      .from(row.object_bucket).createSignedUrl(row.object_key, 60, { download: filename });
    if (error) throw new Error(error.message || 'Could not create a download link');
    return withApiKey(data.signedUrl);
  },

  /**
   * Remove a capture: the row and the object. The row goes first: the bucket lets nobody delete a
   * file a row still names, and a failed object delete leaves a file the ingestion daemon's sweep
   * deletes. A trigger on the row writes the Audit Trail's CAPTURE_DELETED.
   */
  deleteCapture: async (capture) => {
    const { error } = await supabase.from('captures').delete().eq('id', capture.id);
    if (error) {
      if (/row-level security|Unauthorized|denied/i.test(error.message || '')) {
        throw new Error('You do not have permission to delete captures.');
      }
      throw new Error(error.message || 'Delete failed');
    }
    const { error: objectError } = await supabase.storage
      .from(CAPTURE_BUCKET).remove([capture.storage_path]);
    if (objectError) {
      throw new Error(
        `The capture was removed from the list, but its file could not be deleted: ` +
        `${objectError.message}. The ingestion daemon deletes it within the hour.`
      );
    }
  },

  get: async (path, _options = {}) => {
    /**
     * The tombstones: rows that were archived and then deleted, one per entity, written by the
     * database on the DELETE and readable by whoever may read the page or the trail's asset
     * lane. Each carries the exports taken of it while it was alive, so the page can offer the
     * download after the row is gone.
     */
    if (path.startsWith('/api/v1/archives/retired')) {
      const { data, error } = await supabase
        .from('retired_entities')
        .select('*')
        .order('retired_at', { ascending: false });
      if (error) throw error;
      const rows = data || [];
      // Tolerated: the exports table is readable by the three bucket roles, and a reader admitted
      // to the tombstones by `audit_trail:read` alone sees them without their downloads.
      const { data: exportRows } = await supabase
        .from('asset_exports')
        .select('*')
        .in('entity_id', rows.map(r => r.entity_id))
        .order('taken_at', { ascending: false });
      const exportsByEntity = new Map();
      for (const x of exportRows || []) {
        if (!exportsByEntity.has(x.entity_id)) exportsByEntity.set(x.entity_id, []);
        exportsByEntity.get(x.entity_id).push(x);
      }
      return rows.map(r => ({
        ...r,
        // The singular the page's other rows use, so one row shape serves both cards.
        entity_type: r.entity_type.replace(/s$/, ''),
        exports: exportsByEntity.get(r.entity_id) || []
      }));
    }

    /** The bundles taken of live devices, newest first, keyed by device for the archived card. */
    if (path.startsWith('/api/v1/archives/exports')) {
      const { data, error } = await supabase
        .from('asset_exports')
        .select('*')
        .order('taken_at', { ascending: false });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/archives')) {
      const [areasRes, cellsRes, gatewaysRes, devicesRes, directoryRes] = await Promise.all([
        supabase.from('areas').select('*').eq('is_archived', true),
        supabase.from('cells').select('*').eq('is_archived', true),
        supabase.from('gateways').select('*').eq('is_archived', true),
        supabase.from('devices').select('*').eq('is_archived', true),
        // Each one's description, further ids and place, as the Active rows have them. Tolerated: without
        // it a drawer has the row's own name and id.
        supabase.from('entity_directory').select('*').eq('state', 'archived')
      ]);
      const directory = new Map((directoryRes.data || []).map(row => [`${row.kind}:${row.id}`, row]));

      if (areasRes.error) throw areasRes.error;
      if (cellsRes.error) throw cellsRes.error;
      if (gatewaysRes.error) throw gatewaysRes.error;
      if (devicesRes.error) throw devicesRes.error;

      // The nightly purge skips a gateway a playback names, whose record is kept for good (0193).
      // Tolerated: without it the row shows its date, as before.
      const gatewayIds = (gatewaysRes.data || []).map(g => g.id);
      const { data: playbackRows } = gatewayIds.length
        ? await supabase.from('playback_jobs').select('target_gateway_id').in('target_gateway_id', gatewayIds)
        : { data: [] };
      const playbacksOf = new Map();
      for (const p of playbackRows || []) {
        playbacksOf.set(p.target_gateway_id, (playbacksOf.get(p.target_gateway_id) || 0) + 1);
      }

      const areas = (areasRes.data || []).map(a => ({
        entity_id: a.id,
        name: a.name,
        entity_type: 'area',
        archived_at: a.archived_at,
        auto_delete_at: a.auto_delete_at,
        // The purge dialog says the plan goes with the row, when there is one.
        plan_path: a.plan_path
      }));

      const cells = (cellsRes.data || []).map(c => ({
        entity_id: c.id,
        name: c.name,
        entity_type: 'cell',
        archived_at: c.archived_at,
        auto_delete_at: c.auto_delete_at
      }));

      const gateways = (gatewaysRes.data || []).map(g => ({
        entity_id: g.id,
        name: g.name,
        entity_type: 'gateway',
        archived_at: g.archived_at,
        auto_delete_at: g.auto_delete_at,
        // What archiving took, so the restore dialog can say it as a fact: archiving rotates the
        // gateway's broker credential, and restoring flips `is_archived` back and nothing else.
        credential_revoked_at: g.credential_revoked_at,
        // The forge's half of the same sentence (0114). Set means the sweep has archived the
        // repository, so restoring has something to reverse — and the deploy key it removed on
        // the way in is not something restoring can give back.
        forge_archived_at: g.forge_archived_at,
        // Whether an appliance of its own had enrolled (hadEnrolled()): the restore dialog says the
        // same machine's old enrolment is cleared before it is set up again.
        deployment: g.deployment,
        enrolled_at: g.enrolled_at,
        // How many playbacks name it: the purge never deletes it while any do.
        playbacks: playbacksOf.get(g.id) || 0
      }));

      const devices = (devicesRes.data || []).map(d => ({
        entity_id: d.id,
        name: d.name,
        entity_type: 'device',
        archived_at: d.archived_at,
        auto_delete_at: d.auto_delete_at
      }));

      // A schema version a newer one replaced is archived in the directory alone (0356): the publish
      // archived it, so it has no archived_at, no timer and none of the lifecycle's acts. It goes with
      // the directory's read, so without that read it is not listed.
      const versions = (directoryRes.data || []).filter(row => row.kind === 'schemas').map(row => ({
        entity_id: row.id,
        name: row.name,
        entity_type: 'schema',
        archived_at: null,
        auto_delete_at: null
      }));

      const combined = [...areas, ...cells, ...gateways, ...devices, ...versions]
        .map(row => ({ ...row, directory: directory.get(`${row.entity_type}s:${row.entity_id}`) || null }));
      combined.sort((a, b) => new Date(b.archived_at || 0) - new Date(a.archived_at || 0));
      return combined;
    }

    /**
     * What is in service: entity_directory's active rows (0321), the ones this reader's own policies
     * admit. People are not in it: `listPeople()` and `listUserAccounts()` are the reads of them.
     */
    if (path.startsWith('/api/v1/entities')) {
      const { data, error } = await supabase
        .from('entity_directory')
        .select('*')
        .eq('state', 'active');
      if (error) throw error;
      return withHeldAgain(data);
    }

    if (path.startsWith('/api/v1/areas')) {
      // Cells embedded so the Areas page has membership in one round trip. Devices are not: a
      // device's area is its resolved cell's, which is device_locations' answer, except an
      // Area-Wide device, which carries its own `area_id`.
      const { data, error } = await supabase
        .from('areas')
        .select('*, cells(id, name, plan_x, plan_y, icon, is_archived)')
        .order('name', { ascending: true });
      if (error) throw error;
      return (data || []).map(a => ({
        ...a,
        area_id: a.id,
        area_name: a.name,
        cells: (a.cells || []).map(c => ({ ...c, cell_id: c.id, cell_name: c.name }))
      }));
    }

    if (path.startsWith('/api/v1/cells')) {
      // Nested embed so each cell arrives with its gateways in one round trip. Devices are not
      // returned: membership is the resolved effective cell, which no embed can express, and every
      // caller already holds the device list (groupDevicesByCell() in utils/cellResolution.js).
      // `devices`/`device_count` are omitted rather than empty, so a consumer expecting them fails
      // visibly.
      const { data, error } = await supabase
        .from('cells')
        .select(`*, gateways(${GATEWAY_EMBED})`)
        .order('created_at', { ascending: false });
      if (error) throw error;

      return (data || []).map(c => {
        // No locations map: every embedded device carries its own cell_id and location_scope,
        // and its gateway is the row it is embedded under, so local resolution is exact here.
        const gateways = (c.gateways || []).map(g => mapGatewayRow(g));
        return {
          ...c,
          cell_id: c.id,
          cell_name: c.name,
          gateways
        };
      });
    }

    if (path.startsWith('/api/v1/gateways')) {
      const [{ data, error }, locations] = await Promise.all([
        supabase.from('gateways').select(`*, devices(${DEVICE_EMBED})`).order('created_at', { ascending: false }),
        loadDeviceLocations()
      ]);
      if (error) throw error;
      // A gateway lists the devices it SERVES -- the data path -- which is the embed and is
      // unaffected by location overrides. The locations only decorate each device with where it
      // resolved to, so the page can show that a device it serves sits in another cell.
      return (data || []).map(g => mapGatewayRow(g, locations));
    }

    // Each device's Sparkplug B topic (0346): its DDATA topic under the group its gateway publishes
    // under, and the parts. The view runs as the reader, so it lists the devices they may read.
    if (path.startsWith('/api/v1/sparkplug-topics')) {
      const { data, error } = await supabase
        .from('device_sparkplug_topics')
        .select('device_id, group_id, edge_node_id, topic_device_id, ddata_topic');
      if (error) throw error;
      return data || [];
    }

    // Each device's place in the Unified Namespace (0214): its path below the root, or why it has
    // none. The view runs as the reader, so it lists the devices they may read.
    if (path.startsWith('/api/v1/uns-paths')) {
      const { data, error } = await supabase
        .from('device_uns_paths')
        .select('device_id, area_id, cell_id, enterprise, uns_path, skip_reason');
      if (error) throw error;
      return data || [];
    }

    /**
     * Everything the nameplate editor needs: the template's element list, what the template asks for,
     * the stored row, and what the device publishes for itself. Five reads go at once, then up to two
     * more, one after the other, where the device declares a metric that answers a field. The AAS
     * exporter prefers a device-published value over a stored one, so the form shows which fields the
     * device already answers. The join is on `semantic_id`, as the exporter does it, among the metrics
     * the device's last DBIRTH declared: one carrying the concept as its own id before one with an own
     * id carrying it as a further one (`metric_semantic_id_crosswalk` answers across both), each the
     * first by name in code-unit order.
     */
    if (path.match(/\/api\/v1\/devices\/(.+)\/nameplate/)) {
      const deviceId = path.match(/\/api\/v1\/devices\/(.+)\/nameplate/)[1];
      const [{ data: stored, error: storedError }, { data: template, error: templateError },
        { data: elements, error: elementsError }, { data: catalog }, { data: deviceRows }] =
        await Promise.all([
          supabase.from('device_nameplate').select('*').eq('device_id', deviceId),
          supabase.from('idta_submodel_templates')
            .select('id_short, semantic_id, semantic_id_type, description, is_mandatory, ordinal')
            .eq('template_id', NAMEPLATE_TEMPLATE_ID)
            .order('ordinal', { ascending: true }),
          supabase.from('idta_template_elements')
            .select('template_id, path, parent_path, ordinal, id_short, semantic_id, semantic_id_type, cardinality, template_name, template_number')
            .in('template_id', [NAMEPLATE_TEMPLATE_ID, CONTACT_INFORMATION_TEMPLATE_ID]),
          supabase.from('metric_semantic_id_crosswalk')
            .select('metric_name, semantic_id, held_as')
            .in('semantic_id', [...NAMEPLATE_PUBLISHED_BY.values()]),
          supabase.from('devices').select('last_birth_metrics').eq('id', deviceId)
        ]);
      if (storedError) throw storedError;
      if (templateError) throw templateError;
      if (elementsError) throw elementsError;

      const declared = new Set(deviceRows?.[0]?.last_birth_metrics || []);
      const carriers = (catalog || []).filter(row => declared.has(row.metric_name));
      const ownCarriers = carriers.filter(row => row.held_as === 'primary');
      // A further id answers only where no declared metric carries the concept as its own, and only
      // for a metric with an id of its own, as the exporter reads it.
      const furtherCarriers = carriers.filter(row => row.held_as !== 'primary'
        && !ownCarriers.some(o => o.semantic_id === row.semantic_id));
      const ownIdUnseen = [...new Set(furtherCarriers.map(row => row.metric_name))]
        .filter(name => !ownCarriers.some(o => o.metric_name === name));
      const { data: ownIds } = ownIdUnseen.length > 0
        ? await supabase.from('metric_catalog').select('name, semantic_id').in('name', ownIdUnseen)
        : { data: [] };
      const withOwnId = new Set([...ownCarriers.map(row => row.metric_name),
        ...(ownIds || []).filter(row => row.semantic_id).map(row => row.name)]);
      const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
      const byName = rows => [...rows].sort((a, b) => byCodeUnit(String(a.metric_name), String(b.metric_name)));
      const bySemanticId = new Map();
      for (const metric of [...byName(ownCarriers),
        ...byName(furtherCarriers.filter(row => withOwnId.has(row.metric_name)))]) {
        if (!bySemanticId.has(metric.semantic_id)) bySemanticId.set(metric.semantic_id, metric.metric_name);
      }
      const wanted = [...NAMEPLATE_PUBLISHED_BY.values()]
        .map(id => bySemanticId.get(id)).filter(Boolean);

      let published = {};
      if (wanted.length > 0) {
        const { data: config } = await supabase
          .from('asset_config')
          .select('metric_name, val_string, val_double, val_bool')
          .eq('asset_id', toTelemetryKey(deviceId))
          .in('metric_name', wanted);
        const valueOf = row =>
          row.val_string ?? (row.val_double ?? (row.val_bool === null ? null : String(row.val_bool)));
        const byMetricName = new Map((config || []).map(row => [row.metric_name, valueOf(row)]));
        published = Object.fromEntries(
          [...NAMEPLATE_PUBLISHED_BY.entries()]
            .map(([field, semanticId]) => [field, byMetricName.get(bySemanticId.get(semanticId))])
            .filter(([, value]) => hasNameplateValue(value))
        );
      }

      return {
        stored: stored?.[0] || null,
        template: template || [],
        // What the template asks for, in the template's own words (paths and cardinalities).
        mandatory: mandatoryNameplatePaths(elements, NAMEPLATE_TEMPLATE_ID),
        // The address elements, by idShort: Contact Information defines them, and gives them their ids.
        address: (elements || []).filter(e => e.template_id === CONTACT_INFORMATION_TEMPLATE_ID
          && e.parent_path === 'ContactInformation'),
        published
      };
    }

    if (path.match(/\/api\/v1\/devices\/(.+)\/config/)) {
      const match = path.match(/\/api\/v1\/devices\/(.+)\/config/);
      // asset_config is keyed by the device's sparkplug_id, written by the ingestion daemon
      // on DBIRTH; the UI passes a device UUID.
      const { data, error } = await supabase
        .from('asset_config')
        .select('*')
        .eq('asset_id', toTelemetryKey(match[1]))
        .order('metric_name', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/devices')) {
      // Embed the serving gateway so each device carries its resolved gateway name, and read
      // device_locations for the effective cell. The gateway's own cell is what the local fallback
      // resolves from.
      const [{ data, error }, locations] = await Promise.all([
        supabase
          .from('devices')
          // `is_simulated` and `is_shadow` are selected for the fallback path: when the device_locations
          // read fails, resolveDeviceLocation() re-derives locally and needs them.
          .select('*, gateways(id, name, cell_id, area_id, location_scope, is_simulated, is_shadow, status, is_archived)')
          .order('created_at', { ascending: false }),
        loadDeviceLocations()
      ]);
      if (error) throw error;

      // The schemas attached to each device, read from the `device_schemas` view: one row per
      // device_submodels row. Non-fatal: a device whose links did not load shows no schema.
      const { data: links } = await supabase.from('device_schemas').select('device_id, schema_id');
      const schemasByDevice = new Map();
      for (const link of links || []) {
        if (!schemasByDevice.has(link.device_id)) schemasByDevice.set(link.device_id, []);
        schemasByDevice.get(link.device_id).push(link.schema_id);
      }

      // No `cell_id:` override here: `cell_id` is the device's own cell (null when it follows its
      // gateway), and the resolved value is `effective_cell_id`.
      return (data || []).map(d => ({
        ...mapDeviceRow(d, d.gateways, locations?.get(d.id)),
        submodel_schema_ids: schemasByDevice.get(d.id) || [],
        // Whose derived metrics it has: a replay lane has its original's.
        derived_schema_ids: derivedSchemaIds(d, schemasByDevice)
      }));
    }

    if (path.includes('/audit-trail')) {
      const url = new URL(path, window.location.origin);
      // Each filter is a comma-separated list, matched as any of its values; absent or empty is no
      // constraint. One value is the one-element list.
      const listParam = (key) => (url.searchParams.get(key) || '')
        .split(',').map(v => v.trim()).filter(Boolean);
      const entityTypes = listParam('entity_type');
      // Pushed down as a SQL predicate, matching the entity id and the audit-snapshot fields the
      // timeline labels a lane from, so a deleted entity is still searchable by name.
      const search = (url.searchParams.get('search') || '').trim();
      const entityIds = url.searchParams.has('entity_ids')
        ? url.searchParams.get('entity_ids').split(',').filter(Boolean)
        : undefined;
      // INSERT / UPDATE / DELETE. Filtered in SQL rather than client-side because the row limit
      // is applied by the database: filtering after the fact would page through 200 mixed rows
      // and then show whatever fraction of them happened to be deletions.
      const actions = listParam('action').map(a => a.toUpperCase());
      const limit = Number.parseInt(url.searchParams.get('limit') || '', 10);
      // The timeline's range control is pushed down as a SQL predicate: `limit` applies to rows
      // ordered newest first, so a client-side window would spend the budget on rows it then discards.
      const since = (url.searchParams.get('since') || '').trim();
      const until = (url.searchParams.get('until') || '').trim();
      // Whose changes: `changed_by` ids, people's or machine identities' (0222).
      const changedBy = listParam('changed_by');
      // The classes audit_event_class() sorts events into (0228), lower-case words.
      const classes = listParam('class').map(c => c.toLowerCase());
      // Each class's, kind's and action's events, under every filter but its own. Asked for with
      // the first page; a later page leaves them out, as they cannot have changed.
      const withCounts = url.searchParams.get('counts') === 'true';

      // `order=oldest` reads the oldest events first (0348), as the List view sorted by Time asks;
      // anything else is newest first.
      const oldestFirst = url.searchParams.get('order') === 'oldest';
      // The keyset cursor: both halves or neither, `before_` newest first and `after_` oldest first.
      // `recorded_at` is not unique (one transaction's rows share one `now()`), so the id is what
      // makes the position exact. The RPC ignores a half-cursor.
      const side = oldestFirst ? 'after' : 'before';
      const cursorAt = (url.searchParams.get(`${side}_recorded_at`) || '').trim();
      const cursorId = (url.searchParams.get(`${side}_id`) || '').trim();
      const hasCursor = cursorAt !== '' && cursorId !== '';

      // An EMPTY list must return nothing rather than everything -- "these ids, of which there are
      // none" is not "no filter". The Audit Trail page searches by name (`search` above); this
      // stays as the primitive for "this entity's history", which `p_search` cannot express.
      if (entityIds && entityIds.length === 0) return [];

      // The deleted-asset filter is a predicate, not a post-filter, which is why this is an RPC:
      // "still exists" is an anti-join against five tables, and a filter applied after the limit
      // pages through mixed rows and shows whichever fraction survived. `audit_trail_page()` also
      // returns the purged count, which drives the control that reveals them.
      const includePurged = url.searchParams.get('include_purged') === 'true';

      if (actions.some(a => !Object.prototype.hasOwnProperty.call(AUDIT_TRAIL_ACTIONS, a))
        || classes.some(c => !AUDIT_TRAIL_CLASSES.includes(c))) {
        // An action or class the client does not know about. Refusing beats widening: returning
        // every row for an unrecognised filter is how a caller ends up believing it has seen a
        // filtered set.
        return [];
      }

      const args = {
        p_limit: Number.isFinite(limit) && limit > 0 ? limit : 200,
        p_include_purged: includePurged,
        // Arrays, each matched as any of its values, and null for no constraint (0227). Kinds are
        // normalised to the stored form: the trigger writes TG_TABLE_NAME ('cells' / 'gateways' /
        // 'devices') and the UI offers 'CELL' / 'GATEWAY' / 'DEVICE'. Read from `constants.js`, shared
        // with the filter that offers them, so a kind cannot be offered without being resolvable. An
        // unrecognised kind is passed through rather than dropped, and matches nothing.
        p_entity_type: entityTypes.length
          ? entityTypes.map(k => ENTITY_TABLE_BY_KIND[k.toUpperCase()] || k)
          : null,
        p_action: actions.length ? actions : null,
        p_entity_ids: entityIds && entityIds.length ? entityIds : null,
        p_search: search || null,
        p_since: since || null,
        p_until: until || null,
        p_changed_by: changedBy.length ? changedBy : null,
        p_class: classes.length ? classes : null,
        p_counts: withCounts,
      };
      // Newest first through audit_trail_page(), as every release has it; oldest first through
      // audit_trail_page_ordered(), its form that takes the order (0348). Both answer the same
      // figures. The cursor is sent only when there is one, both halves or neither.
      const { data, error } = oldestFirst
        ? await supabase.rpc('audit_trail_page_ordered', {
          ...args,
          ...(hasCursor ? { p_cursor_recorded_at: cursorAt, p_cursor_id: Number(cursorId) } : {}),
          p_oldest_first: true,
        })
        : await supabase.rpc('audit_trail_page', {
          ...args,
          ...(hasCursor ? { p_before_recorded_at: cursorAt, p_before_id: Number(cursorId) } : {}),
        });
      if (error) throw error;

      const payload = data || {};
      // Nothing is filtered after this point: a filter applied after the page would make
      // `rows.length` say nothing about whether the database had more, which is why `next_cursor`
      // is the only end-of-data signal.
      const rows = (payload.events || []).map(mapAuditTrailRow);

      // The array is still the return value, with the page-level facts attached to it, so
      // `.length`, `.map`, destructuring and bare-array mocks keep working.
      rows.purgedAssets = Number(payload.purged_assets || 0);
      rows.truncated = Boolean(payload.truncated);
      // How many rows the filters select in total. NULL rather than 0 when the payload carries none,
      // so "no total" is not read as "no events"; 0 is a real answer an empty filter result gives.
      rows.totalMatching = typeof payload.total_matching === 'number'
        ? payload.total_matching
        : null;
      // How many entities those rows are about, each once (0339). NULL when the payload carries none.
      rows.matchingEntities = typeof payload.matching_entities === 'number'
        ? payload.matching_entities
        : null;
      // NULL IS THE ONLY END-OF-DATA SIGNAL, and it comes from the server. A full page that happens
      // to be the last one is ordinary, so "fewer rows than I asked for" is not a reliable test and
      // callers must not invent one.
      rows.nextCursor = payload.next_cursor || null;
      // Null when not asked for: `{ class, entity_type, action }`, each a map of value to events,
      // holding only the values that occur. Kinds are the stored table names.
      rows.counts = payload.counts && typeof payload.counts === 'object' ? payload.counts : null;
      return rows;
    }

    if (path.startsWith('/api/v1/quarantine')) {
      // The gateway's cell and scope are selected, not just its name: mapDeviceRow resolves the
      // device's location from them, which the approval modal shows.
      const { data, error } = await supabase
        .from('devices')
        .select('*, gateways(id, name, cell_id, location_scope, is_simulated, is_shadow)')
        .eq('is_quarantined', true);
      if (error) throw error;
      // An archived device is not in the queue: its births are dropped, not held, and Entities lists it.
      const held = (data || []).filter(d => !d.is_archived);

      // asset_config is keyed by sparkplug_id, which is derivable from the UUID we already have.
      const keys = held.map(d => d.sparkplug_id || deviceSparkplugId(d.id)).filter(Boolean);
      let metricsByKey = new Map();
      if (keys.length > 0) {
        const { data: configRows, error: configError } = await supabase
          .from('asset_config')
          .select('asset_id, metric_name')
          .in('asset_id', keys);
        if (configError) throw configError;
        metricsByKey = (configRows || []).reduce((map, row) => {
          const list = map.get(row.asset_id) || [];
          list.push(row.metric_name);
          map.set(row.asset_id, list);
          return map;
        }, new Map());
      }

      return held.map(d => {
        const sparkplugId = d.sparkplug_id || deviceSparkplugId(d.id);
        const reportedMetrics = metricsByKey.get(sparkplugId) || [];
        return {
          ...mapDeviceRow(d, d.gateways),
          quarantine_id: d.id,
          discovered_at: d.created_at,
          gateway_id: d.gateway_id || null,
          gateway_name: d.gateways?.name || null,
          // The id this device actually published under -- the only way a *malformed* one is
          // visible, since sparkplug_id is derived from the row's own UUID and so never equals
          // what a misconfigured gateway sent.
          reported_identity: d.reported_identity || null,
          quarantine_reason: d.quarantine_reason || null,
          // When a registered device was last held again, or null for one nobody has registered.
          requarantined_at: d.requarantined_at || null,
          reported_metrics: reportedMetrics,
          birth_payload: JSON.stringify(reportedMetrics)
        };
      });
    }

    if (path.startsWith('/api/v1/links')) {
      const url = new URL(path, window.location.origin);
      const entityType = url.searchParams.get('entity_type');
      const entityId = url.searchParams.get('entity_id');
      let query = supabase.from('links').select('*');
      if (entityType) query = query.eq('entity_type', entityType);
      if (entityId) query = query.eq('entity_id', entityId);
      const { data, error } = await query.order('created_at', { ascending: false });
      if (error) throw error;
      return (data || []).map(d => ({ ...d, id: d.id }));
    }

    if (path.startsWith('/api/v1/mtconnect-vocabulary')) {
      // Reference data (generated; seeded by 0002_seed_data.sql), read-only to the app. Returned
      // flat and bucketed by the caller -- it is ~600 short rows, read once per visit to the Metrics
      // or Vocabulary page.
      const { data, error } = await supabase
        .from('mtconnect_vocabulary')
        .select('*')
        .order('name', { ascending: true });
      if (error) throw error;
      // semantic_id is the concept-level local IRI added by archived migration
      // 20260101000032_effectiveness_and_mtconnect_semantics.sql -- distinct from the observation-level
      // id a catalog metric carries, which is built from the whole metric name.
      return (data || []).map(v => ({
        kind: v.kind, name: v.name, category: v.category, semantic_id: v.semantic_id ?? null,
        // The text MTConnect publishes for a data item type (0301); null for every other kind.
        description: v.description ?? null
      }));
    }

    if (path.startsWith('/api/v1/iso22400-vocabulary')) {
      // Reference data (seeded by 0002_seed_data.sql), read-only to the app -- there is no write
      // policy on the table, so a POST here would fail at the database regardless.
      const { data, error } = await supabase
        .from('iso22400_vocabulary')
        .select('*')
        .order('name', { ascending: true });
      if (error) throw error;
      return (data || []).map(k => ({
        name: k.name,
        kpi_id: k.kpi_id,
        description: k.description,
        category: k.category,
        unit: k.unit,
        formula: k.formula,
        semantic_id: k.semantic_id,
        // Where the definition was read from (0305); null for a KPI no free source publishes.
        source: k.source ?? null,
        // Why the KPI is deprecated (0305); null for a live one.
        deprecated_reason: k.deprecated_reason ?? null
      }));
    }

    if (path.startsWith('/api/v1/ashrae223-vocabulary')) {
      // Reference data (archived migration 0013_ashrae223_vocabulary.sql), generated from the open223 ontology. Ordered by the
      // hierarchy the panel sections on, then by label -- the panel re-sorts, but arriving grouped
      // keeps a 640-row payload cheap to render on first paint.
      const { data, error } = await supabase
        .from('ashrae223_vocabulary')
        .select('*')
        .order('subclass_of', { ascending: true, nullsFirst: true })
        .order('label', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/qudt-quantity-kinds')) {
      // Reference data (migration 0304), generated from QUDT 3.5.2's quantity-kind vocabulary (CC BY 4.0) and
      // read-only to the app. Keyed by QUDT's own IRI, which two kinds never share; their labels can. Read
      // in pages of 1000, the most a server may be set to return, since there are more kinds than that.
      const rows = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from('qudt_quantity_kinds')
          .select('semantic_id, name, description')
          .order('semantic_id', { ascending: true })
          .range(from, from + 999);
        if (error) throw error;
        rows.push(...(data || []));
        if ((data || []).length < 1000) return rows;
      }
    }

    if (path.startsWith('/api/v1/vda5050-vocabulary')) {
      // Reference data (migration 0302), generated from the VDA's state schema at tag 3.0.0 and
      // read-only to the app. Keyed by the field's path, so that is the order.
      const { data, error } = await supabase
        .from('vda5050_vocabulary')
        .select('*')
        .order('name', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/opcua-vocabulary')) {
      // Reference data (seeded by 0002_seed_data.sql). Ordered by spec then name so the panel's
      // sections arrive already grouped. `node_id` and `semantic_id` are the same ExpandedNodeId.
      const { data, error } = await supabase
        .from('opcua_vocabulary')
        .select('*')
        .order('companion_spec', { ascending: true })
        .order('name', { ascending: true });
      if (error) throw error;
      return (data || []).map(p => ({
        name: p.name,
        companion_spec: p.companion_spec,
        node_id: p.node_id,
        description: p.description,
        datatype: p.datatype,
        unit: p.unit,
        semantic_id: p.semantic_id
      }));
    }

    if (path.startsWith('/api/v1/site-vocabularies')) {
      // The files a site imported (0306), newest first, with how many concepts each holds. Every
      // signed-in role reads them; only the three functions write them.
      const { data, error } = await supabase
        .from('site_vocabularies')
        .select('*, site_vocabulary_concepts(count)')
        .order('imported_at', { ascending: false });
      if (error) throw error;
      return (data || []).map(({ site_vocabulary_concepts: counted, ...file }) => ({
        ...file,
        concept_count: counted?.[0]?.count ?? 0
      }));
    }

    if (path.startsWith('/api/v1/site-vocabulary-concepts')) {
      // The concepts of every imported file (0306), in id order. PostgREST answers 1,000 rows at most
      // (`max_rows`), and a file may hold ten thousand, so the read pages until a page is short.
      const PAGE = 1000;
      const rows = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
          .from('site_vocabulary_concepts')
          .select('*')
          .order('semantic_id', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < PAGE) break;
      }
      return rows;
    }

    if (path.startsWith('/api/v1/idta-submodel-templates')) {
      // Reference data (seeded by 0002_seed_data.sql), read-only to the app: each IDTA template
      // element with the id and reference type the template issues for it, for the semantic id picker.
      const { data, error } = await supabase
        .from('idta_submodel_templates')
        .select('template_id, template_name, template_version, id_short, semantic_id, semantic_id_type, description')
        .order('template_id', { ascending: true })
        .order('ordinal', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/site-templates')) {
      // The templates a site added (0353), newest first. Every signed-in role reads them; only the two
      // functions write them. Their elements arrive with every template's, from /api/v1/idta-template-elements.
      const { data, error } = await supabase
        .from('site_templates')
        .select('*')
        .order('added_at', { ascending: false });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/site-template-releases')) {
      // The earlier releases of the site's templates (0371), each with its elements as the template held them:
      // what a schema version built from one reads its checks from. Every signed-in role reads them.
      const { data, error } = await supabase
        .from('site_template_releases')
        .select('*')
        .order('added_at', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/idta-template-elements')) {
      // Every element of every template Aber holds (template_elements, 0353): the ones generated from IDTA's
      // submodel templates (0320, CC BY 4.0), then the ones the site added, each with `site_template_id`.
      // Read-only to the app. Read in pages of 1000, the most a server may be set to return.
      const rows = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from('template_elements')
          .select('*')
          .order('template_id', { ascending: true })
          .order('ordinal', { ascending: true })
          .range(from, from + 999);
        if (error) throw error;
        rows.push(...(data || []));
        if ((data || []).length < 1000) return rows;
      }
    }

    // Checked before /metric-catalog: startsWith on the shorter path would otherwise not match,
    // but keeping the more specific route first makes the ordering intent explicit.
    if (path.startsWith('/api/v1/metric-groups')) {
      const { data, error } = await supabase.from('metric_groups').select('*').order('name', { ascending: true });
      if (error) throw error;
      return (data || []).map(g => ({
        group_uuid: g.id,
        name: g.name,
        description: g.description,
        // 'MTConnect' / 'ISO 22400' / null for a local group. Drives the picker's grouping, so
        // 126 component types don't arrive as one undifferentiated list.
        standard: g.standard ?? null,
        created_at: g.created_at
      }));
    }

    if (path.startsWith('/api/v1/metric-catalog')) {
      // The further semantic ids (0299) arrive beside the rows. Tolerated: a refused read, or a
      // database without the table, leaves every metric with none rather than the page with nothing.
      const [{ data, error }, furtherRows] = await Promise.all([
        supabase.from('metric_catalog').select('*').order('name', { ascending: true }),
        supabase.from('metric_semantic_ids')
          .select('metric_id, semantic_id, semantic_id_type, source')
          .order('semantic_id', { ascending: true })
          .then(result => (result.error ? [] : result.data || []), () => [])
      ]);
      if (error) throw error;
      const furtherByMetric = new Map();
      for (const row of furtherRows) {
        furtherByMetric.set(row.metric_id, [
          ...(furtherByMetric.get(row.metric_id) || []),
          { semantic_id: row.semantic_id, semantic_id_type: row.semantic_id_type, source: row.source ?? null }
        ]);
      }
      return (data || []).map(m => ({
        metric_uuid: m.id,
        name: m.name,
        // Generated column: the name's first `/`-separated segment, NULL when there isn't one.
        // See utils/metricGroup.js, which mirrors the derivation.
        metric_group: m.metric_group ?? null,
        datatype: m.datatype,
        // MTConnect facets. `standard` is provenance: 'MTConnect' for a standard data item type,
        // null for a local extension, which the standard itself permits.
        category: m.category ?? null,
        units: m.units ?? null,
        sub_type: m.sub_type ?? null,
        standard: m.standard ?? null,
        // AAS (IEC 63278) semanticId -- see 0001_baseline_schema.sql. NULL means unmapped, which is a
        // legitimate state for a local extension: no vocabulary names it.
        semantic_id: m.semantic_id ?? null,
        semantic_id_type: m.semantic_id_type ?? null,
        // The other published ids of the same concept, by id: `{ semantic_id, semantic_id_type,
        // source }`. The AAS export carries them as the Property's supplementalSemanticIds.
        further_semantic_ids: furtherByMetric.get(m.id) || [],
        // The imported vocabulary the metric was started from (0306), or null: the Metrics page
        // labels it from that file's row, and the AAS export files it by that file's standard.
        site_vocabulary_id: m.site_vocabulary_id ?? null,
        // The values a discrete metric may report, as text; NULL is no closed set. The schema
        // builders copy them into `enum`, and the Devices page's Out of vocabulary tag reads them.
        permitted_values: m.permitted_values ?? null,
        // NULL for a measured metric; a derived one's definition (0267), fixed once saved.
        derivation: m.derivation ?? null,
        description: m.description,
        deprecated: m.deprecated,
        superseded_by: m.superseded_by,
        created_at: m.created_at
      }));
    }

    if (path.startsWith('/api/v1/uncatalogued-metrics')) {
      // The names devices declare that no catalog row has (0189), computed by the view under the
      // caller's RLS. `devices` is [{ id, name, quarantined }], by name; `datatypes` the Sparkplug
      // codes their births carried, [] when none did.
      const { data, error } = await supabase
        .from('uncatalogued_metrics')
        .select('metric_name, device_count, devices, last_declared_at, datatypes')
        .order('metric_name', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/schemas')) {
      const { data, error } = await supabase.from('schemas').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      return (data || []).map(s => ({
        schema_uuid: s.id,
        schema_name: s.schema_name,
        // The first version's name, which every version of the lineage carries (0298): the Submodel
        // id and every label that names a schema by its lineage read it.
        lineage_name: s.lineage_name ?? s.schema_name,
        lineage_root_id: s.lineage_root_id ?? s.id,
        description: s.description,
        schema_definition: s.schema_definition,
        // The derived metrics its devices get (0336).
        derived_metrics: s.derived_metrics ?? [],
        // The submodel template it is built from, and the element each metric fills (0342), or null.
        template_id: s.template_id ?? null,
        template_elements: s.template_elements ?? null,
        // The release of a site's template it is built from (0371), or null.
        template_version: s.template_version ?? null,
        semantic_id: s.semantic_id ?? null,
        semantic_id_type: s.semantic_id_type ?? null,
        // Defaulted here as well as in the column, so a client against a database that has not
        // replayed the versioning migration renders v1/Active and `isSchemaEditable()` fails closed.
        version: s.version ?? 1,
        status: s.status ?? 'active',
        parent_schema_id: s.parent_schema_id ?? null,
        change_description: s.change_description ?? null,
        created_at: s.created_at
      }));
    }

    /*
     * The runtime configuration plane. Ordered by category then label, so the settings page groups
     * without sorting client-side.
     */
    if (path.startsWith('/api/v1/settings')) {
      const { data, error } = await supabase
        .from('system_settings')
        .select('id,key,value,value_type,category,label,description,fallback_source,min_value,max_value,whole_number,read_only,updated_at,updated_by')
        .order('category', { ascending: true })
        .order('label', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    if (path.startsWith('/api/v1/directory')) {
      const { data, error } = await supabase.from('directory_services').select('*').order('service_name', { ascending: true });
      if (error) throw error;
      return (data || []).map(s => ({
        service_uuid: s.id,
        service_name: s.service_name,
        service_type: s.service_type,
        endpoint_url: s.endpoint_url,
        // Where the service can be reached FROM (0084). Passed through rather than defaulted here:
        // a row that predates the column reads UNKNOWN, and the System page says so in words
        // instead of guessing on its behalf.
        exposure: s.exposure,
        // The image the release deploys for the service (0140); null when nothing recorded one.
        image: s.image ?? null,
        // The release's scan of that exact image (0180); all null when it did not scan it.
        image_fixable_critical: s.image_fixable_critical ?? null,
        image_fixable_high: s.image_fixable_high ?? null,
        image_scanned_at: s.image_scanned_at ?? null,
        image_vulnerability_db_at: s.image_vulnerability_db_at ?? null,
        upstream_version: s.upstream_version ?? null,
        status: s.status,
        last_heartbeat: s.last_heartbeat
      }));
    }

    // The last daily release check (0181), or null where it has never run, as with the check off.
    if (path.startsWith('/api/v1/release-check')) {
      const { data, error } = await supabase
        .from('release_check')
        .select('checked_at,running_version,latest_version,latest_url,newer,error')
        .maybeSingle();
      if (error) throw error;
      return data ?? null;
    }

    // How far back each resolution reaches. Four rows, evaluated on the TimescaleDB side (archived
    // migration 0111_how_far_back_each_telemetry_resolution_reaches.sql) -- the retention SETTINGS
    // cannot answer this, because a young stack holds less than its policy allows and a widened
    // policy does not restore dropped chunks.
    if (path.startsWith('/api/v1/telemetry/horizons')) {
      return queryTelemetryHorizons();
    }

    // Latest value per (device, metric) inside a bounded recent window, for the Devices page, which
    // needs current state rather than a page of history.
    if (path.startsWith('/api/v1/telemetry/latest')) {
      const url = new URL(path, window.location.origin);
      const minutes = Number.parseInt(url.searchParams.get('minutes') || '60', 10);
      return queryLatestTelemetry({ minutes });
    }

    if (path.startsWith('/api/v1/telemetry')) {
      const url = new URL(path, window.location.origin);
      return queryTelemetry({
        assetId: url.searchParams.get('asset_id'),
        metricName: url.searchParams.get('metric_name'),
        minutes: Number.parseInt(url.searchParams.get('minutes') || '', 10),
        // Absolute bounds. Null when absent, so the relative `minutes` form applies.
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        limit: Number.parseInt(url.searchParams.get('limit') || '', 10),
        offset: Number.parseInt(url.searchParams.get('offset') || '', 10),
        // `?resolution=1m|5m|1h` reads a rollup instead of raw. ABSENT MEANS RAW, and that is the
        // export's default rather than its only option: past the raw retention window a rollup is
        // the only thing that still answers. See TELEMETRY_RESOLUTIONS.
        resolution: url.searchParams.get('resolution') || undefined
      });
    }

    /**
     * The approvals queue, with each proposal's target resolved beside it.
     *
     * The whole queue in one call: `proposals.max_open_per_person` and a partial unique index per
     * asset bound it to tens of rows. RLS decides what comes back, not a parameter. The targets are
     * fetched separately because `entity_id` addresses a table that varies per row.
     */
    if (path === '/api/v1/proposals') {
      const { data, error } = await supabase
        .from('change_proposals')
        .select('*')
        .order('proposed_at', { ascending: false });
      if (error) throw error;

      const rows = data || [];
      if (rows.length === 0) return [];

      const idsOf = (...types) => [...new Set(rows
        .filter(r => types.includes(r.entity_type))
        .map(r => r.entity_id))];

      // One read per subject table, for this page's ids only. A read that fails resolves to null:
      // its rows keep their uuid and no diff, and are not marked missing, because a failed read is
      // not evidence the subject is gone.
      const readByIds = async (table, columns, key, ids) => {
        if (ids.length === 0) return new Map();
        try {
          const { data, error } = await supabase.from(table).select(columns).in(key, ids);
          if (error) return null;
          return new Map((data || []).map(row => [row[key], row]));
        } catch {
          return null;
        }
      };

      // Each read names every column `proposable_columns()` lets its lane patch, or the drawer's Now
      // column reads blank for that field. apiProposals.test.js checks this against the migrations.
      const deviceIds = idsOf('devices', 'device_nameplate');
      const [devices, nameplates, schemas, areas, cells, gateways, proposersRes] = await Promise.all([
        readByIds('devices',
          'id,name,description,cell_id,area_id,location_scope,model_3d_path,is_archived',
          'id', deviceIds),
        readByIds('device_nameplate', '*', 'device_id', deviceIds),
        readByIds('schemas', 'id,schema_name,lineage_name,version,status,parent_schema_id', 'id', idsOf('schemas')),
        readByIds('areas', 'id,name,description,icon', 'id', idsOf('areas')),
        readByIds('cells', 'id,name,icon,area_id,plan_x,plan_y,description', 'id',
          idsOf('cells')),
        readByIds('gateways', 'id,name,sparkplug_id,description,cell_id,area_id,location_scope,access_url',
          'id', idsOf('gateways')),
        // The machines behind the proposals this caller may decide (0154); empty for anyone else.
        // An error leaves the proposer as its uuid rather than failing the queue.
        Promise.resolve(supabase.rpc('list_proposer_names')).catch(() => ({ data: [] }))
      ]);

      const machineNames = new Map((proposersRes?.data || []).map(m => [m.principal_id, m.name]));

      // Per lane: the read that holds the subject and how to name it. A nameplate's subject is its
      // device and its `current` is the nameplate row, `{}` until the first approval creates it.
      const subjects = {
        devices:          { found: devices,  label: d => d.name },
        device_nameplate: { found: devices,  label: d => d.name,
                            current: id => (nameplates ? nameplates.get(id) || {} : null) },
        schemas:          { found: schemas,  label: lineageVersionLabel },
        areas:            { found: areas,    label: a => a.name },
        cells:            { found: cells,    label: c => c.name },
        gateways:         { found: gateways, label: g => g.name || g.sparkplug_id }
      };

      return rows.map(r => {
        const lane = subjects[r.entity_type];
        const subject = lane?.found?.get(r.entity_id) || null;
        return {
          ...r,
          target_label: (subject && lane.label(subject)) || r.entity_id,
          target_missing: Boolean(lane?.found) && !subject,
          // What the patch would change FROM, so the drawer shows a diff and not only the ask.
          current: lane?.current ? lane.current(r.entity_id) : subject,
          proposed_by_machine_name: machineNames.get(r.proposed_by) || null
        };
      });
    }

    throw new Error('Unhandled API path: ' + path);
  },

  post: async (path, body, _options = {}) => {
    /**
     * File a proposal. A plain INSERT: `Operator` holds an INSERT policy on this one table, and
     * routing it through an RPC would put the grant somewhere the RLS policy is not. The errors are
     * not flattened: a unique violation is the per-asset cap and a check violation the per-person
     * one, and they need different repairs.
     */
    if (path === '/api/v1/proposals') {
      const { data, error } = await supabase
        .from('change_proposals')
        .insert({
          entity_type: body.entity_type,
          entity_id: body.entity_id,
          patch: body.patch,
          rationale: emptyToNull(body.rationale)
        })
        .select()
        .single();
      if (error) throw error;
      return data;
    }

    if (/^\/api\/v1\/proposals\/[^/]+\/(approve|reject|withdraw)$/.test(path)) {
      const parts = path.split('/');
      const proposalId = parts[4];
      const action = parts[5];

      // THREE RPCs, NOT ONE WITH A MODE. Each re-checks authority server-side for itself and they
      // do not admit the same people: rejecting is gated exactly as approving is, and withdrawing
      // is the proposer's own act and nobody else's.
      const rpc = { approve: 'approve_proposal', reject: 'reject_proposal', withdraw: 'withdraw_proposal' }[action];
      const args = action === 'reject'
        ? { p_proposal_id: proposalId, p_reason: body?.reason }
        : { p_proposal_id: proposalId };

      const { data, error } = await supabase.rpc(rpc, args);
      if (error) throw error;
      return data;
    }

    // A metric's lifecycle (#468). Matched before the generic `/restore` below, which would write
    // `is_archived` to a table named after the path. Restore clears `superseded_by` with the flag.
    // No row back means RLS refused the UPDATE (Administrator only), so it is not a success.
    const metricLifecycle = path.match(/^\/api\/v1\/metric-catalog\/([^/]+)\/(deprecate|restore)$/);
    if (metricLifecycle) {
      const [, id, action] = metricLifecycle;
      const change = action === 'deprecate'
        ? { deprecated: true, superseded_by: emptyToNull(body?.superseded_by) }
        : { deprecated: false, superseded_by: null };
      const { data, error } = await supabase.from('metric_catalog').update(change).eq('id', id).select();
      if (error) throw error;
      if (!data?.length) {
        throw new Error(
          `Metric not ${action === 'deprecate' ? 'deprecated' : 'restored'} — it may no longer exist, ` +
          'or you may not have permission to change the catalog.'
        );
      }
      return data[0];
    }

    if (path.includes('/archive')) {
      const parts = path.split('/');
      const entityType = parts[3];
      const id = parts[4];
      const now = new Date().toISOString();
      const days = body?.auto_delete_days;
      const auto_delete_at = days ? new Date(Date.now() + days * 86400000).toISOString() : null;

      let query = supabase
        .from(entityType)
        .update({ is_archived: true, archived_at: now, auto_delete_at });
      query = query.eq('id', id);

      const { data, error } = await query.select();
      if (error) throw error;
      return data[0] || {};
    }

    if (path.includes('/restore')) {
      const parts = path.split('/');
      const entityType = parts[3];
      const id = parts[4];

      let query = supabase
        .from(entityType)
        .update({ is_archived: false, archived_at: null, auto_delete_at: null });
      query = query.eq('id', id);

      const { data, error } = await query.select();
      if (error) throw error;
      return data[0] || {};
    }

    if (path.includes('/quarantine/') && path.endsWith('/reject')) {
      const parts = path.split('/');
      const id = parts[4];
      let query = supabase.from('devices').delete();
      query = query.eq('id', id);

      const { data, error } = await query.select();
      if (error) throw error;
      return data[0] || {};
    }

    if (path === '/api/v1/areas') {
      const { data, error } = await supabase.from('areas').insert({
        name: body.area_name,
        description: emptyToNull(body.description),
        // Omitted when the caller sends nothing, so the column's own default is the one place
        // that value lives (the cells insert below says why).
        ...(body.icon ? { icon: body.icon } : {})
      }).select();
      if (error) throw error;
      return data?.[0] || {};
    }

    if (path === '/api/v1/cells') {
      const { data, error } = await supabase.from('cells').insert({
        name: body.cell_name,
        description: emptyToNull(body.description),
        area_id: emptyToNull(body.area_id),
        plan_x: planCoordFrom(body.plan_x),
        plan_y: planCoordFrom(body.plan_y),
        // Omitted rather than defaulted here when the caller sends nothing: the column's own
        // NOT NULL DEFAULT 'Factory' is the single place that value lives, and repeating it in
        // the client is how the two eventually disagree.
        ...(body.icon ? { icon: body.icon } : {})
      }).select();
      if (error) throw error;
      return data?.[0] || {};
    }

    if (path === '/api/v1/gateways') {
      const { data, error } = await supabase.from('gateways').insert({
        name: body.gateway_name,
        description: emptyToNull(body.description),
        access_url: body.access_url,
        // 'remote' when the caller says nothing, matching the create form's own default: the
        // case that needs an appliance is the one an operator must opt OUT of, or a gateway can be
        // created that quietly never gets hardware.
        deployment: deploymentFrom(body.deployment),
        // Defaulted rather than omitted so a simulated gateway is created flagged in one step. The
        // column is NOT NULL DEFAULT false (0052), so `false` here and an absent key reach the same
        // row -- being explicit is for the reader, not the database. `is_shadow` is never sent: the
        // API refuses it (0187), and only the seeded Playback gateway has it.
        is_simulated: !!body.is_simulated,
        status: body.status || 'OFFLINE',
        ...locationFieldsFrom(body)
      }).select();
      if (error) throw nameRefusal(error, 'gateway');
      return data?.[0] || {};
    }

    if (path === '/api/v1/devices') {
      const { data, error } = await supabase.from('devices').insert({
        name: body.asset_name,
        description: emptyToNull(body.description),
        gateway_id: gatewayIdFrom(body),
        // NO `schema_id`: schemas are attached afterwards through PUT .../schemas.
        // NO `status`. It is observed, never asserted: ingestion writes ONLINE on a DBIRTH, and the
        // column defaults to OFFLINE for a device that has not connected. Sending one here claims a
        // machine is running before the platform has heard from it, which
        // devices_online_implies_born now refuses.
        // Omitted entirely when the caller sends nothing: the column defaults to following the
        // gateway, with no cell and no area.
        ...locationFieldsFrom(body)
      }).select();
      if (error) throw nameRefusal(error, 'device');
      return data?.[0] || {};
    }

    if (path === '/api/v1/links') {
      const { data, error } = await supabase.from('links').insert({
        entity_type: body.entity_type,
        entity_id: body.entity_id,
        display_name: body.display_name,
        url: body.url,
        link_tag: body.link_tag || 'other'
      }).select();
      if (error) throw error;
      return data?.[0] || {};
    }

    if (path === '/api/v1/metric-groups') {
      // `standard` records which vocabulary a group came from; the picker filters by it. Empty string
      // is the Custom standard, stored as NULL (STANDARDS.CUSTOM in utils/standards.js).
      const { data, error } = await supabase.from('metric_groups').insert({
        name: body.name,
        description: emptyToNull(body.description),
        standard: emptyToNull(body.standard)
      }).select().single();
      if (error) throw error;
      return {
        group_uuid: data.id,
        name: data.name,
        description: data.description,
        standard: data.standard ?? null
      };
    }

    if (path === '/api/v1/metric-catalog') {
      // The last check before something permanent: `metric_catalog.name` is immutable. The form
      // already refuses a bad name and the database constraint refuses it too; this gives any other
      // caller a sentence naming the offending character instead of a raw 400 quoting a regex.
      // The same mirrored expression as utils/metricGroup.js, not a second one.
      const nameError = metricNameError(body.name)
      if (nameError) throw new Error(nameError)

      const { data, error } = await supabase.from('metric_catalog').insert({
        name: (body.name || '').trim(),
        datatype: body.datatype,
        category: emptyToNull(body.category),
        units: emptyToNull(body.units),
        sub_type: emptyToNull(body.sub_type),
        standard: emptyToNull(body.standard),
        ...semanticIdPair(body),
        // Only a metric started from an imported vocabulary sends one; the database refuses it beside a standard.
        ...(body.site_vocabulary_id && { site_vocabulary_id: body.site_vocabulary_id }),
        permitted_values: permittedValuesColumn(body.permitted_values),
        // Only a derived metric sends one; the database sets its unit from the inputs.
        ...(body.derivation && { derivation: body.derivation }),
        description: body.description || null
      }).select();
      if (error) throw error;
      const item = data?.[0] || {};
      return { metric_uuid: item.id || '', ...item };
    }

    // Ingestion's rules for one DDATA payload against this one version: { findings, notChecked,
    // absent } or { error }. A metric the payload leaves out is never a finding (report by exception).
    if (path === '/api/v1/schemas/validate') {
      const { schema_uuid, payload } = body;
      const { data, error } = await supabase.from('schemas').select('schema_definition').eq('id', schema_uuid);
      if (error || !data || data.length === 0) {
        return { error: 'Target schema definition not found' };
      }
      // A reading under a derived metric's name is dropped whatever the schema says, so the names
      // are read too; judging without them would pass a payload ingestion refuses.
      const derived = await supabase.from('metric_catalog').select('name').not('derivation', 'is', null);
      if (derived.error) {
        return { error: 'The metric catalog could not be read, so a derived metric\'s name cannot be checked.' };
      }
      return judgePayload(data[0].schema_definition, payload, (derived.data || []).map((row) => row.name));
    }

    // Both are RPCs rather than table writes: `version` is computed from the parent and `publish`
    // repoints every device and archives the predecessor in one transaction. The database refuses
    // the direct forms (`enforce_schema_version_provenance()`, `prevent_active_schema_mutation()`).
    if (/^\/api\/v1\/schemas\/[^/]+\/versions$/.test(path)) {
      const parentId = path.split('/')[4];
      const { data, error } = await supabase.rpc('fork_schema', {
        parent_schema_id: parentId,
        // Optional by design. Sent as null rather than '' so the column records "not given"
        // instead of an empty string that reads as a description nobody wrote.
        change_description: emptyToNull(body?.change_description)
      });
      if (error) throw error;
      return { schema_uuid: data?.id || '', ...(data || {}) };
    }

    /**
     * Discard a draft, returning the lineage to the state before the fork.
     *
     * Through the RPC, not a DELETE: `device_submodels.schema_id` is ON DELETE CASCADE, so
     * deleting an active schema silently detaches every device bound to it. The function refuses
     * anything that is not a draft.
     */
    if (/^\/api\/v1\/schemas\/[^/]+\/discard$/.test(path)) {
      const draftId = path.split('/')[4];
      const { data, error } = await supabase.rpc('discard_schema_draft', {
        p_schema_id: draftId
      });
      if (error) throw error;
      return {
        discarded_schema_name: data?.discarded_schema_name || '',
        version: data?.version ?? null,
        parent_schema_id: data?.parent_schema_id ?? null,
        // Counted before the delete, because the CASCADE reports nothing -- and a draft attached
        // to a machine to try it out is a real state, so this is not always zero.
        devices_detached: data?.devices_detached ?? 0
      };
    }

    if (/^\/api\/v1\/schemas\/[^/]+\/publish$/.test(path)) {
      const draftId = path.split('/')[4];
      const { data, error } = await supabase.rpc('publish_schema_version', {
        draft_schema_id: draftId
      });
      if (error) throw error;
      // The counts ride back beside the row: publishing rebinds devices, and an operator who is
      // not told how many has no way to know whether it did what they expected.
      return {
        schema_uuid: data?.schema?.id || '',
        ...(data?.schema || {}),
        archived_schema_id: data?.archived_schema_id ?? null,
        archived_schema_name: data?.archived_schema_name ?? null,
        devices_rebound: data?.devices_rebound ?? 0
      };
    }

    if (path === '/api/v1/schemas') {
      const { data, error } = await supabase.from('schemas').insert({
        schema_name: body.schema_name,
        description: body.description,
        schema_definition: body.schema_definition,
        ...('derived_metrics' in body && { derived_metrics: body.derived_metrics }),
        ...semanticIdPair(body),
        // The template it is built from: the database works out which element each metric fills.
        ...(body.template_id && { template_id: body.template_id }),
        // A newly built schema is v1 and in force immediately; `version` and `status` are left to their
        // column defaults because sending them is what the provenance trigger refuses.
        change_description: emptyToNull(body.change_description) || 'Initial release'
      }).select();
      if (error) throw error;
      const item = data?.[0] || {};
      return { schema_uuid: item.id || '', ...item };
    }

    /**
     * The per-asset bundle: the AASX with the device's trail, its live telemetry and a manifest
     * naming the cold objects, stored beside the cold tier and recorded in `asset_exports` by the
     * function. Fetched directly for the reason the AASX path is: the body is a ZIP. The counts,
     * and whether the copy was stored, ride in the same header.
     */
    if (path.startsWith('/api/v1/devices/asset-export')) {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${SUPABASE_URL}/functions/v1/aas-export?format=bundle`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_GATEWAY_KEY,
          Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ device_id: body.device_id })
      });

      if (!res.ok) {
        const failed = await res.json().catch(() => null);
        throw await functionFailure(new Error(withReference(failed?.error || `Export failed (${res.status})`, failed)), res.status, failed);
      }

      let stats = {};
      try { stats = JSON.parse(res.headers.get('X-AAS-Stats') || '{}'); } catch { /* absent */ }
      const disposition = res.headers.get('Content-Disposition') || '';
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || null;
      return { blob: await res.blob(), stats, filename, format: 'bundle' };
    }

    if (path.startsWith('/api/v1/devices/aas-export')) {
      // The whole document is composed server-side: the shell needs the service role to read
      // asset_config and the full metric_catalog.
      // AASX is fetched directly rather than through functions.invoke(): supabase-js decodes any
      // response that is not JSON or octet-stream as text, which corrupts a ZIP.
      if (body?.format === 'aasx') {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(`${SUPABASE_URL}/functions/v1/aas-export?format=aasx`, {
          method: 'POST',
          headers: {
            apikey: SUPABASE_GATEWAY_KEY,
            Authorization: `Bearer ${session?.access_token || SUPABASE_GATEWAY_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ device_id: body.device_id })
        });

        if (!res.ok) {
          // The function reports failures as JSON even on the AASX path, so the real message is
          // recoverable rather than being swallowed as an opaque status.
          const failed = await res.json().catch(() => null);
          throw await functionFailure(new Error(withReference(failed?.error || `AAS export failed (${res.status})`, failed)), res.status, failed);
        }

        // Counts ride in a header because a binary body has nowhere to carry them.
        let stats = {};
        try { stats = JSON.parse(res.headers.get('X-AAS-Stats') || '{}'); } catch { /* absent */ }
        return { blob: await res.blob(), stats, format: 'aasx' };
      }

      const { data, error } = await supabase.functions.invoke('aas-export', { body });
      if (error) {
        throw await functionFailure(
          new Error(await edgeFunctionErrorMessage(error, 'AAS export failed')),
          error.context?.status,
          await invokeFailureBody(error)
        );
      }
      return data;
    }

    throw new Error('Unhandled API path: ' + path);
  },

  put: async (path, body, _options = {}) => {
    /**
     * Edit an open proposal: the patch and the rationale, the only two columns the transition
     * guard lets a proposer move. This is what makes the per-asset cap livable: told there is
     * already an open proposal on this device, a person can open that one and add to it.
     */
    if (/^\/api\/v1\/proposals\/[^/]+$/.test(path)) {
      const proposalId = path.split('/')[4];
      const { data, error } = await supabase
        .from('change_proposals')
        .update({ patch: body.patch, rationale: emptyToNull(body.rationale) })
        .eq('id', proposalId)
        .select()
        .single();
      if (error) throw error;
      return data;
    }

    if (path.startsWith('/api/v1/links/')) {
      const id = path.split('/')[4];
      const { data, error } = await supabase.from('links').update({
        display_name: body.display_name,
        url: body.url,
        link_tag: body.link_tag || 'other',
        updated_at: new Date().toISOString()
      }).eq('id', id).select();
      if (error) throw error;
      return data[0];
    }

    const parts = path.split('/');
    const id = parts[parts.length - 1];

    /**
     * Correct a catalog metric's semantic id pair, its permitted values, its further semantic ids
     * (`{ remove: [id], add: [{ semantic_id, semantic_id_type, source }] }`), or any of them: each
     * only when the body names it, so an edit of one never blanks the others. `name` and `datatype`
     * are never sent: devices publish them, and enforce_metric_catalog_immutability() refuses both
     * regardless. No row back means RLS refused the write (Administrator only), so it is not a success.
     *
     * The writes go in the order the database's rules ask for: further ids removed, then the row
     * changed, then further ids added. An id that takes over as the metric's own is no longer one of
     * its further ids when the row changes, and an added id meets the metric's new own id. There is no
     * transaction across them, so a refusal after the first says what was already saved.
     */
    if (/^\/api\/v1\/metric-catalog\/[^/]+$/.test(path)) {
      const change = {
        ...(Object.hasOwn(body || {}, 'semantic_id') && semanticIdPair(body)),
        ...(Object.hasOwn(body || {}, 'permitted_values') && {
          permitted_values: permittedValuesColumn(body.permitted_values)
        })
      };
      const removed = body?.further_semantic_ids?.remove || [];
      const added = body?.further_semantic_ids?.add || [];
      const notChanged = () => new Error(
        'Metric not changed — it may no longer exist, or you may not have permission to change ' +
        'the catalog.'
      );
      const saved = [];
      try {
        if (removed.length > 0) {
          const { data: gone, error } = await supabase
            .from('metric_semantic_ids').delete().eq('metric_id', id).in('semantic_id', removed).select();
          if (error) throw error;
          if ((gone?.length || 0) < removed.length) throw notChanged();
          saved.push('the further ids you removed were removed');
        }
        let row = { id };
        if (Object.keys(change).length > 0) {
          const { data, error } = await supabase
            .from('metric_catalog').update(change).eq('id', id).select();
          if (error) throw error;
          if (!data?.length) throw notChanged();
          row = data[0];
          saved.push('the metric’s own change was saved');
        }
        if (added.length > 0) {
          const { data: made, error } = await supabase.from('metric_semantic_ids').insert(
            added.map(a => ({
              metric_id: id,
              semantic_id: String(a.semantic_id ?? '').trim(),
              semantic_id_type: a.semantic_id_type,
              source: emptyToNull(String(a.source ?? '').trim())
            }))
          ).select();
          if (error) throw error;
          if (!made?.length) throw notChanged();
        }
        return row;
      } catch (err) {
        if (saved.length === 0) throw err;
        throw new Error(
          `${err.message} Part of the save was made: ${saved.join(', and ')}. ` +
          'Close this and open Edit again to see the metric as it is.'
        );
      }
    }

    // Editing a draft version: its metric set, description, semantic id and template. No status guard here
    // beyond sending only the editable keys: `prevent_active_schema_mutation()` refuses this write
    // against an active or archived row.
    if (path.startsWith('/api/v1/schemas/')) {
      const patch = {};
      if ('schema_definition' in body) patch.schema_definition = body.schema_definition;
      if ('derived_metrics' in body) patch.derived_metrics = body.derived_metrics;
      if ('description' in body) patch.description = body.description;
      if ('change_description' in body) patch.change_description = emptyToNull(body.change_description);
      // The pair travels together, so clearing the id clears the type with it.
      if ('semantic_id' in body) Object.assign(patch, semanticIdPair(body));
      // A draft moved to another template, or to none: trg_schemas_template (0342) works out the element
      // each metric fills again, or clears them.
      if ('template_id' in body) patch.template_id = body.template_id || null;
      // A draft moved to the release its template is at: any other release than its own is replaced by that
      // one, and the elements worked out again (0371).
      if ('template_version' in body) patch.template_version = body.template_version;

      const { data, error } = await supabase.from('schemas').update(patch).eq('id', id).select();
      if (error) throw error;
      // RLS filters a forbidden update to zero rows instead of erroring, so an empty result is a
      // permission failure rather than a success with nothing to report. Saying so beats returning
      // `undefined` and letting the caller render a blank success toast.
      if (!data?.length) {
        throw new Error('Schema not updated — it may have been published, or you may not have permission to edit it.');
      }
      return data[0];
    }

    if (path.startsWith('/api/v1/areas/')) {
      const { data, error } = await supabase.from('areas').update({
        name: body.area_name,
        description: emptyToNull(body.description),
        ...(body.icon ? { icon: body.icon } : {})
      }).eq('id', id).select();
      if (error) throw error;
      return data[0];
    }

    if (path.startsWith('/api/v1/cells/')) {
      const { data, error } = await supabase.from('cells').update({
        name: body.cell_name,
        ...(body.icon ? { icon: body.icon } : {}),
        // Only when sent: the Areas page files a cell with a body naming nothing else.
        ...('area_id' in body ? { area_id: emptyToNull(body.area_id) } : {}),
        ...('plan_x' in body ? { plan_x: planCoordFrom(body.plan_x) } : {}),
        ...('plan_y' in body ? { plan_y: planCoordFrom(body.plan_y) } : {}),
        ...('description' in body ? { description: emptyToNull(body.description) } : {})
      }).eq('id', id).select();
      if (error) throw error;
      return data[0];
    }

    if (path.startsWith('/api/v1/gateways/')) {
      // Only the keys the caller actually sent are written, so a partial update cannot
      // blank out a field it never mentioned.
      const patch = {
        name: body.gateway_name,
        access_url: body.access_url
      };
      if ('deployment' in body) patch.deployment = deploymentFrom(body.deployment);
      // Sent separately from deployment, but not independent of it: the table holds a simulated
      // gateway to 'host' (gateways_simulated_is_host), so pairing it with 'remote' is refused.
      if ('is_simulated' in body) patch.is_simulated = !!body.is_simulated;
      // See the devices patch: emptyToNull so clearing the field stores NULL, not ''.
      if ('description' in body) patch.description = emptyToNull(body.description);
      // The dashboard sends none. A gateway keeps the site's group: the database refuses any other in
      // its own words, and admits the site's. As typed: gateways_sparkplug_group_format refuses ''.
      if ('sparkplug_group' in body) patch.sparkplug_group = body.sparkplug_group ?? '';
      // Same pairing rule as devices: marking a gateway Site-Wide clears its cell. `deployment` says
      // where the connector runs; site-wide is an assertion about where the assets are.
      Object.assign(patch, locationFieldsFrom(body));

      const { data, error } = await supabase.from('gateways').update(patch).eq('id', id).select();
      if (error) {
        // The constraint's name says nothing to the person who typed the value; the rule does.
        if (error.code === '23514' && /gateways_sparkplug_group_format/.test(error.message || '')) {
          throw new Error(sparkplugGroupProblem(patch.sparkplug_group) || 'That Sparkplug group was refused.');
        }
        throw nameRefusal(error, 'gateway');
      }
      return data[0];
    }

    /**
     * Make a device's schemas exactly `body.schema_ids`, through set_device_schemas(): one
     * transaction that writes `device_submodels`.
     */
    if (/^\/api\/v1\/devices\/[^/]+\/schemas$/.test(path)) {
      const deviceId = path.split('/')[4];
      const { data, error } = await supabase.rpc('set_device_schemas', {
        p_device_id: deviceId,
        p_schema_ids: body.schema_ids || []
      });
      if (error) throw error;
      return data;
    }

    /**
     * Upsert a device's nameplate. An empty field clears the column rather than being skipped, so
     * a wrong serial number can be blanked. The row is deleted when every field is empty: "no
     * nameplate data" is modelled as no row, and the exporter leaves an empty nameplate out. Who saved it
     * and when are not sent: the database stamps both (device_nameplate_stamp).
     */
    if (path.match(/\/api\/v1\/devices\/(.+)\/nameplate/)) {
      const deviceId = path.match(/\/api\/v1\/devices\/(.+)\/nameplate/)[1];
      const fields = [
        'manufacturer_name', 'manufacturer_product_designation', 'manufacturer_product_type',
        'serial_number', 'year_of_construction', 'date_of_manufacture', 'hardware_version',
        'firmware_version', 'software_version', 'country_of_origin', 'uri_of_the_product',
        'order_code_of_manufacturer', 'address_street', 'address_zipcode', 'address_city_town',
        'address_state_county', 'address_national_code'
      ];
      const patch = Object.fromEntries(fields.map(f => [f, emptyToNull(body[f])]));

      if (fields.every(f => patch[f] === null)) {
        const { error } = await supabase.from('device_nameplate').delete().eq('device_id', deviceId);
        if (error) throw error;
        return null;
      }

      const { data, error } = await supabase
        .from('device_nameplate')
        .upsert({ device_id: deviceId, ...patch }, { onConflict: 'device_id' })
        .select();
      if (error) throw error;
      return data?.[0] || null;
    }

    if (path.startsWith('/api/v1/devices/')) {
      // Renaming is safe: `name` is a display label; telemetry, birth parameters and the MQTT topic
      // are keyed by sparkplug_id. gateway_id is written from whichever key the caller supplied (the
      // UI models it as `active_gateway_id`).
      const patch = {
        name: body.asset_name
      };
      // emptyToNull, so clearing the field in the form stores NULL rather than ''. Absent and empty
      // are the same thing to every reader of a description, and two representations of one state is
      // how a `WHERE description IS NULL` starts missing rows.
      if ('description' in body) patch.description = emptyToNull(body.description);
      // Not emptyToNull: the column is NOT NULL with a default of 'audit', so an absent key is how the
      // caller says "leave it alone", and the CHECK constraint refuses anything outside the two values.
      if ('conformance_policy' in body) patch.conformance_policy = body.conformance_policy;
      if ('active_gateway_id' in body || 'gateway_id' in body) {
        patch.gateway_id = gatewayIdFrom(body);
      }
      // Reassigning a gateway deliberately does NOT touch cell_id. An explicit location is the
      // operator's answer about where the machine is; moving which connector reaches it is a
      // data-path change and must not silently relocate the asset.
      Object.assign(patch, locationFieldsFrom(body));
      const { data, error } = await supabase.from('devices').update(patch).eq('id', id).select();
      if (error) throw nameRefusal(error, 'device');
      return data[0];
    }

    throw new Error('Unhandled API path: ' + path);
  },

  /**
   * Attach a plan to an area. The file is read first so an SVG with no stated size is
   * refused before anything is uploaded; the object goes up, then the row records its path and
   * aspect; a failed row write removes the object, and a successful one removes the plan it
   * replaced. Each upload takes a new path, so a cached blob URL never shows a stale drawing.
   */
  uploadAreaPlan: async (area, file) => {
    if (!isSvgFile(file)) throw new Error('An area plan is an SVG file.');
    if (file.size > AREA_PLAN_MAX_BYTES) {
      throw new Error(`"${file.name}" is larger than the ${Math.round(AREA_PLAN_MAX_BYTES / 1048576)} MiB limit for an area plan.`);
    }
    const { aspect, problem } = readSvgPlan(decodeSvgBytes(await file.arrayBuffer()));
    if (problem) throw new Error(problem);

    const areaId = area.area_id ?? area.id;
    const path = areaPlanPath({ area_id: areaId });
    const { error: uploadError } = await supabase.storage
      .from(AREA_PLAN_BUCKET)
      .upload(path, file, { upsert: false, contentType: 'image/svg+xml' });
    if (uploadError) {
      if (/row-level security|Unauthorized/i.test(uploadError.message || '')) {
        throw new Error('You do not have permission to upload an area plan.');
      }
      throw new Error(uploadError.message || 'Upload failed');
    }

    const { data, error } = await supabase
      .from('areas')
      .update({ plan_path: path, plan_aspect: aspect })
      .eq('id', areaId)
      .select();
    if (error || !data?.length) {
      await supabase.storage.from(AREA_PLAN_BUCKET).remove([path]);
      throw new Error(error?.message || 'Could not attach the plan to the area');
    }

    const previous = area.plan_path;
    if (previous && previous !== path) {
      await supabase.storage.from(AREA_PLAN_BUCKET).remove([previous]).catch(() => {});
    }
    return { ...data[0], area_id: data[0].id };
  },

  /**
   * An area's plan as a download: `?download=` makes storage send it as an attachment, as a 3D
   * model's URL does, named after the area. The bucket is private, so the URL is signed, for one
   * object and sixty seconds. Every signed-in role may read the bucket, as the Site Map does.
   */
  areaPlanDownloadUrl: async (area) => {
    const { data, error } = await supabase.storage
      .from(AREA_PLAN_BUCKET).createSignedUrl(area.plan_path, 60, { download: areaPlanFileName(area) });
    if (error) throw new Error(error.message || 'Could not create a download link');
    return withApiKey(data.signedUrl);
  },

  /**
   * Detach an area's plan. The row is cleared before the object is deleted: the worst case is a
   * stranded object, never an area pointing at a drawing that is gone. Cell places in the area are
   * kept, since the default outline shares the plan's coordinate space. The turn goes back to 0 in
   * the same write: the database refuses a turn on an area with no plan.
   */
  removeAreaPlan: async (area) => {
    const areaId = area.area_id ?? area.id;
    const { data, error } = await supabase
      .from('areas')
      .update({ plan_path: null, plan_aspect: null, plan_rotation: 0 })
      .eq('id', areaId)
      .select();
    if (error) throw new Error(error.message || 'Could not detach the plan');
    if (!data?.length) throw new Error('You do not have permission to change this area.');
    if (area.plan_path) {
      await supabase.storage.from(AREA_PLAN_BUCKET).remove([area.plan_path]).catch(() => {});
    }
    return { ...data[0], area_id: data[0].id };
  },

  /**
   * Save an area's plan at `rotation`, degrees clockwise, one of PLAN_ROTATIONS: the turn the panel
   * drafted. One write of `plan_rotation`, so one audit row: the file and every cell's place stay as
   * they are, since a place is a fraction of the drawing as uploaded. RLS refuses with zero rows,
   * not an error, so `.select()` is what tells a refused turn from a done one.
   */
  setAreaPlanRotation: async (area, rotation) => {
    // Refused here, so the only CHECK a write can break is the one that needs a plan.
    if (!PLAN_ROTATIONS.includes(rotation)) throw new Error('A plan turns in quarter turns.');
    const areaId = area.area_id ?? area.id;
    const { data, error } = await supabase
      .from('areas')
      .update({ plan_rotation: rotation })
      .eq('id', areaId)
      .select();
    if (error) {
      // areas_plan_rotation_needs_a_plan: the plan was removed since the page read it.
      if (error.code === '23514') throw new Error('The area has no plan to turn.');
      throw new Error(error.message || 'Could not turn the plan');
    }
    if (!data?.length) throw new Error('You do not have permission to change this area.');
    return { ...data[0], area_id: data[0].id };
  },

  /**
   * Change one setting's value.
   *
   * PATCH semantics through `.update()`, not PUT: `value` is the only column `authenticated`
   * holds a grant on. `.select()` is not optional: RLS makes a non-Administrator's update affect
   * zero rows without erroring, and returning the row lets the page tell "saved" from "silently
   * not saved".
   */
  patchSetting: async (key, value) => {
    const { data, error } = await supabase
      .from('system_settings')
      .update({ value })
      .eq('key', key)
      .select('key,value,updated_at,updated_by');
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error(
        'That setting was not updated. Changing settings requires the Administrator role.'
      );
    }
    return data[0];
  },

  /**
   * The entities one text names, whatever their state: a whole id of any kind, the start of one, or any
   * part of a name (find_entities(), 0321). At most `limit` rows, a whole id first; with `perKind`, at
   * most that many of each kind, its best, so one kind cannot fill the answer.
   */
  findEntities: async (text, { limit = ENTITY_FIND_LIMIT, perKind = null } = {}) => {
    if (!String(text || '').trim()) return [];
    const { data, error } = await supabase.rpc('find_entities', {
      p_query: text, p_limit: limit, ...(perKind && { p_per_kind: perKind }),
    });
    if (error) throw new Error(error.message || 'Could not search the entities');
    return withHeldAgain(data);
  },

  /**
   * The entity_directory rows (0321) the Audit Trail opens a record by, in one read: the kinds whose page
   * finds them by another id (a capture's subject, a backup's run, an automation's key), the machine
   * identities, and the retired, which only the Entities page lists. As its reader, so the policies of
   * the tables beneath decide the rows.
   */
  trailDirectory: async () => {
    const { data, error } = await supabase
      .from('entity_directory')
      .select('kind,id,state,variant,page_id')
      .or('kind.in.(captures,backups,automations,service_principals),state.eq.retired');
    if (error) throw error;
    return data || [];
  },

  delete: async (path, _options = {}) => {
    if (path.startsWith('/api/v1/links/')) {
      const id = path.split('/')[4];
      const { error } = await supabase.from('links').delete().eq('id', id);
      if (error) throw error;
      return true;
    }

    const parts = path.split('/');
    const id = parts[parts.length - 1];

    if (path.startsWith('/api/v1/areas/')) {
      // Refused by the database while an area-wide asset names it; its cells are un-filed. The
      // plan object is removed afterwards: the delete cannot reach storage, and a stranded object
      // is the tolerable failure.
      const { data: rows } = await supabase.from('areas').select('plan_path').eq('id', id);
      const { error } = await supabase.from('areas').delete().eq('id', id);
      if (error) throw error;
      const planPath = rows?.[0]?.plan_path;
      if (planPath) await supabase.storage.from(AREA_PLAN_BUCKET).remove([planPath]).catch(() => {});
      return true;
    }

    if (path.startsWith('/api/v1/cells/')) {
      const { error } = await supabase.from('cells').delete().eq('id', id);
      if (error) throw error;
      return true;
    }

    if (path.startsWith('/api/v1/gateways/')) {
      const { error } = await supabase.from('gateways').delete().eq('id', id);
      if (error) throw error;
      return true;
    }

    if (path.startsWith('/api/v1/devices/')) {
      const { error } = await supabase.from('devices').delete().eq('id', id);
      if (error) throw error;
      return true;
    }

    throw new Error('Unhandled API path: ' + path);
  }
};

export const api = withActivityTracking(apiMethods);
