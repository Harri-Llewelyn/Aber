import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * The Digital Nameplate reader answers a field from the metrics the device's last DBIRTH declared, as
 * the AAS exporter and i3X do: one carrying the Machinery concept as its own id before one with an own
 * id carrying it as a further one, each the first by name in code-unit order. A metric of the catalog
 * the device did not declare answers nothing.
 */

const state = { calls: [], responses: {} };

function makeBuilder(table) {
  const record = { table, filters: [] };
  state.calls.push(record);
  const builder = {
    select: () => builder,
    eq: (col, val) => { record.filters.push(['eq', col, val]); return builder; },
    in: (col, vals) => { record.filters.push(['in', col, vals]); return builder; },
    order: () => builder,
    then: (onFulfilled, onRejected) =>
      Promise.resolve(state.responses[table] ?? { data: [], error: null }).then(onFulfilled, onRejected)
  };
  return builder;
}

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn((table) => makeBuilder(table)),
    rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
    functions: { invoke: vi.fn().mockResolvedValue({ data: {}, error: null }) }
  }
}));

const { api } = await import('../api');

const SERIAL = 'nsu=http://opcfoundation.org/UA/Machinery/;i=6003';
const VENDOR = 'https://example.org/concepts/serial';

const callsOn = (table) => state.calls.filter(c => c.table === table);
const metricsAskedFor = () => callsOn('asset_config')[0]?.filters.find(f => f[0] === 'in')[2];

/** The reader for one device that declared `declared`, with these crosswalk rows and birth values. */
function nameplate({ declared, crosswalk, catalog = [], config = [] }) {
  state.responses.devices = { data: [{ last_birth_metrics: declared }], error: null };
  state.responses.metric_semantic_id_crosswalk = { data: crosswalk, error: null };
  state.responses.metric_catalog = { data: catalog, error: null };
  state.responses.asset_config = { data: config, error: null };
  return api.get('/api/v1/devices/dev-1/nameplate');
}

const own = (metric_name) => ({ metric_name, semantic_id: SERIAL, held_as: 'primary' });
const further = (metric_name) => ({ metric_name, semantic_id: SERIAL, held_as: 'supplemental' });
const birth = (metric_name, val_string) => ({ metric_name, val_string, val_double: null, val_bool: null });

beforeEach(() => {
  state.calls = [];
  state.responses = {};
});

describe('the Digital Nameplate reader joins the device\'s own metrics', () => {
  it('reads the device\'s declared metrics beside the crosswalk', async () => {
    await nameplate({ declared: [], crosswalk: [] });
    expect(callsOn('devices')[0].filters).toEqual([['eq', 'id', 'dev-1']]);
  });

  it('answers from the metric the device declares, on a site with two kinds of machine', async () => {
    const { published } = await nameplate({
      declared: ['Identification/SerialNumber'],
      crosswalk: [own('DeviceIdentification/SerialNumber'), own('Identification/SerialNumber')],
      config: [birth('Identification/SerialNumber', 'SN-SECOND-KIND')]
    });
    expect(metricsAskedFor()).toEqual(['Identification/SerialNumber']);
    expect(published).toEqual({ serial_number: 'SN-SECOND-KIND' });
  });

  it('answers by a further id where the device declares no metric carrying the concept as its own', async () => {
    const { published } = await nameplate({
      declared: ['Machine/Serial'],
      crosswalk: [own('Machine/Idle'), further('Machine/Serial')],
      catalog: [{ name: 'Machine/Serial', semantic_id: VENDOR }],
      config: [birth('Machine/Serial', 'SN-FURTHER')]
    });
    expect(published).toEqual({ serial_number: 'SN-FURTHER' });
  });

  it('never lets a further id displace an own id the device declares, though the own one has no value', async () => {
    const { published } = await nameplate({
      declared: ['Machine/Serial', 'Plc/SerialNumber'],
      crosswalk: [further('Machine/Serial'), own('Plc/SerialNumber')],
      config: [birth('Machine/Serial', 'SN-FURTHER')]
    });
    expect(metricsAskedFor()).toEqual(['Plc/SerialNumber']);
    expect(published).toEqual({});
    // Every carrier has an own id in view, so the catalog is not read.
    expect(callsOn('metric_catalog')).toHaveLength(0);
  });

  it('gives a further id nothing on a metric with no id of its own', async () => {
    const { published } = await nameplate({
      declared: ['Machine/NoOwnId'],
      crosswalk: [further('Machine/NoOwnId')],
      catalog: [{ name: 'Machine/NoOwnId', semantic_id: null }],
      config: [birth('Machine/NoOwnId', 'SN-FURTHER')]
    });
    expect(callsOn('metric_catalog')[0].filters).toEqual([['in', 'name', ['Machine/NoOwnId']]]);
    expect(published).toEqual({});
    expect(callsOn('asset_config')).toHaveLength(0);
  });

  it('breaks a tie in code-unit order, so a capital comes before a small letter', async () => {
    await nameplate({
      declared: ['axis/Serial', 'Spindle/Serial'],
      crosswalk: [own('axis/Serial'), own('Spindle/Serial')]
    });
    expect(metricsAskedFor()).toEqual(['Spindle/Serial']);
  });

  it('reads no birth values for a device that declared nothing', async () => {
    state.responses.devices = { data: [], error: null };
    state.responses.metric_semantic_id_crosswalk = { data: [own('Identification/SerialNumber')], error: null };
    const { published } = await api.get('/api/v1/devices/dev-1/nameplate');
    expect(published).toEqual({});
    expect(callsOn('asset_config')).toHaveLength(0);
  });
});
