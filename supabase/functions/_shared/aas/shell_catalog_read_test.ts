/**
 * loadDeviceRecord() reads only the catalog rows a device's shell can use: the rows its own rows name
 * (catalogNamesFor()), their further ids, and every row that carries an id the shell can reference.
 * The shell it builds is the one the whole catalog builds, and a ConceptDescription still reads every
 * row that carries its id, whichever device models it.
 */
import {
  buildEnvironment,
  catalogNamesFor,
  chunks,
  conceptIdsFor,
  type DeviceRecord,
  loadDeviceRecord,
  OPC_MACHINERY,
  VALUES_PER_READ,
} from "./shell.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
};

type Row = Record<string, unknown>;

const TEMPERATURE = "https://example.test/concept/Temperature";
const PRESSURE = "https://example.test/concept/Pressure";
const PRESSURE_FURTHER = "0173-1#02-AAB713#005";
const OEE = "https://example.test/concept/OEE";
const LINE = "https://example.test/schema/PressLine";

const metric = (id: string, name: string, semanticId: string | null, extra: Row = {}): Row => ({
  id,
  name,
  semantic_id: semanticId,
  datatype: 10,
  units: "CELSIUS",
  description: `The ${name} reading.`,
  standard: null,
  deprecated: false,
  site_vocabulary_id: null,
  ...extra,
});

/** Rows no shell of d1 can use: a large catalog's, with ids of their own. */
const unrelated = Array.from({ length: 250 }, (_, at) => metric(`u${at}`, `Other/METRIC_${at}`, `https://example.test/other/${at}`));

/**
 * d1 models two metrics and a KPI, names a derived metric, and declared a serial number and a mode at
 * its birth that no schema models. d2's metric carries d1's temperature id with another unit and description.
 */
function site(): Record<string, Row[]> {
  return {
    devices: [
      {
        id: "d1",
        name: "Press 1",
        sparkplug_id: "dev1",
        gateway_id: null,
        shadow_of: null,
        last_birth_metrics: ["Press/TEMPERATURE", "Press/PRESSURE", "Press/MODE", "Machine/SerialNumber", "Node Control/Rebirth"],
      },
    ],
    asset_config: [
      { asset_id: "dev1", metric_name: "Press/TEMPERATURE", val_double: 21.5 },
      { asset_id: "dev1", metric_name: "Machine/SerialNumber", val_string: "SN-0001" },
      { asset_id: "dev1", metric_name: "Press/RAW_COUNT", val_double: 7 },
    ],
    device_schemas: [{ device_id: "d1", schema_id: "s1", submodel_key: null }],
    schemas: [{
      id: "s1",
      schema_name: "PressLine",
      semantic_id: LINE,
      description: "The press line.",
      status: "active",
      version: 1,
      derived_metrics: ["Press/PARTS_PER_HOUR"],
      schema_definition: {
        type: "object",
        properties: { "Press/TEMPERATURE": {}, "Press/PRESSURE": {}, "Line/OEE": {} },
      },
    }],
    metric_catalog: [
      metric("m1", "Press/TEMPERATURE", TEMPERATURE),
      metric("m2", "Press/PRESSURE", PRESSURE, { units: "PASCAL" }),
      metric("m3", "Line/OEE", OEE, { units: "PERCENT", site_vocabulary_id: "v-iso" }),
      metric("m4", "Machine/SerialNumber", OPC_MACHINERY.SerialNumber, { datatype: 12, units: null }),
      metric("m5", "Press/PARTS_PER_HOUR", null, { derivation: { kind: "counter_rate", input: "Press/RAW_COUNT" } }),
      metric("m6", "Press/RAW_COUNT", null),
      metric("m8", "Press/MODE", null, { datatype: 12, units: null }),
      metric("m7", "Other/TEMPERATURE", TEMPERATURE, { units: "FAHRENHEIT", description: "Another press's reading." }),
      ...unrelated,
    ],
    metric_semantic_ids: [
      { metric_id: "m2", semantic_id: PRESSURE_FURTHER, semantic_id_type: "IRDI" },
      { metric_id: "u0", semantic_id: "https://example.test/other/further", semantic_id_type: "IRI" },
    ],
    site_vocabularies: [
      { id: "v-iso", name: "ISO 22400-2", kind: "published_standard", standard_name: "ISO 22400-2", standard_edition: "2014" },
      { id: "v-other", name: "Other", kind: "site_own", standard_name: null, standard_edition: null },
    ],
  };
}

/**
 * A client over fixed tables that filters as PostgREST would and records each read. With `whole`,
 * a read of those tables ignores its filters, as the loader's one read of each once did.
 */
function client(tables: Record<string, Row[]>, whole: string[] = []) {
  const reads: { table: string; filters: [string, unknown][] }[] = [];
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    reads.push({ table, filters });
    const rows = () =>
      (tables[table] ?? []).filter((row) =>
        whole.includes(table) ||
        filters.every(([column, value]) => Array.isArray(value) ? value.includes(row[column]) : row[column] === value)
      );
    const builder = Object.assign(Promise.resolve().then(() => ({ data: rows(), error: null })), {
      select: () => builder,
      eq: (column: string, value: unknown) => (filters.push([column, value]), builder),
      in: (column: string, values: unknown[]) => (filters.push([column, values]), builder),
      // deno-lint-ignore no-explicit-any
    }) as any;
    return builder;
  };
  return { client: { from }, reads };
}

Deno.test("the names are the schemas' metrics, the birth's, asset_config's and the derived ones, each a name the catalog can hold", () => {
  const rows = site();
  assert.equal(catalogNamesFor(rows.devices[0], rows.asset_config, rows.schemas), [
    "Line/OEE",
    "Machine/SerialNumber",
    "Press/MODE",
    "Press/PARTS_PER_HOUR",
    "Press/PRESSURE",
    "Press/RAW_COUNT",
    "Press/TEMPERATURE",
  ]);
  const lane = { id: "lane", last_birth_metrics: ['Bad"Name', "a,b", "(x)"] };
  assert.equal(catalogNamesFor(lane, [], [], [{ id: "s0", derived_metrics: ["Press/SCRAP_PER_HOUR"] }]), [
    "Press/SCRAP_PER_HOUR",
  ]);
});

Deno.test("the catalog is read by those names and by the shell's ids, and never whole", async () => {
  const rows = site();
  const { client: fake, reads } = client(rows);
  const loaded = await loadDeviceRecord(fake, "d1");
  const catalogReads = reads.filter((r) => r.table === "metric_catalog").map((r) => r.filters);
  assert.equal(catalogReads, [
    [["name", catalogNamesFor(rows.devices[0], rows.asset_config, rows.schemas)]],
    [["semantic_id", conceptIdsFor(loaded!)]],
  ]);
  assert.equal(
    reads.filter((r) => r.table === "metric_semantic_ids").map((r) => r.filters),
    [[["metric_id", ["m1", "m2", "m3", "m4", "m5", "m6", "m8"]]]],
  );
  assert.equal(loaded!.catalog.map((m) => m.id), ["m1", "m2", "m3", "m4", "m5", "m6", "m8", "m7"]);
  assert.equal(loaded!.supplemental, [{ metric_id: "m2", semantic_id: PRESSURE_FURTHER, semantic_id_type: "IRDI" }]);
  assert.equal(loaded!.siteVocabularies?.map((v) => v.id), ["v-iso"]);
});

Deno.test("the shell is the one the whole catalog builds", async () => {
  const narrow = await loadDeviceRecord(client(site()).client, "d1");
  const whole = await loadDeviceRecord(
    client(site(), ["metric_catalog", "metric_semantic_ids", "site_vocabularies"]).client,
    "d1",
  );
  assert.equal((whole as DeviceRecord).catalog.length, 258);
  const built = buildEnvironment(narrow as DeviceRecord);
  assert.equal(built.environment, buildEnvironment(whole as DeviceRecord).environment);
  assert.equal(built.stats, buildEnvironment(whole as DeviceRecord).stats);
  // What each use found: the serial number by its OPC 40001 id, the KPI by its file, the derived metric.
  const text = JSON.stringify(built.environment);
  for (const expected of ['"value":"SN-0001"', '"idShort":"KeyPerformanceIndicators"', '"idShort":"DerivedMetrics"']) {
    assert.equal(text.includes(expected), true, expected);
  }
});

Deno.test("a ConceptDescription reads every catalog row that carries its id, not only the device's", async () => {
  const loaded = await loadDeviceRecord(client(site()).client, "d1");
  const concepts = buildEnvironment(loaded as DeviceRecord).environment.conceptDescriptions as Row[];
  const temperature = JSON.stringify(concepts.find((cd) => cd.id === TEMPERATURE));
  // d2's row disagrees on the unit and the description, so neither is said, as with the whole catalog.
  assert.equal(temperature.includes("CELSIUS"), false);
  assert.equal(temperature.includes("The Press/TEMPERATURE reading."), false);
  const pressure = JSON.stringify(concepts.find((cd) => cd.id === PRESSURE));
  assert.equal(pressure.includes("PASCAL"), true);
});

Deno.test("the names are asked for VALUES_PER_READ at a time, and a read that fails reads none", async () => {
  const rows = site();
  const many = Array.from({ length: 2 * VALUES_PER_READ + 1 }, (_, at) => `Press/M_${at}`);
  rows.devices[0].last_birth_metrics = many;
  rows.metric_catalog.push(...many.map((name, at) => metric(`b${at}`, name, null)));
  const { client: fake, reads } = client(rows);
  const loaded = await loadDeviceRecord(fake, "d1");
  const byName = reads.filter((r) => r.table === "metric_catalog" && r.filters[0][0] === "name");
  assert.equal(byName.map((r) => (r.filters[0][1] as string[]).length), chunks(
    catalogNamesFor(rows.devices[0], rows.asset_config, rows.schemas),
    VALUES_PER_READ,
  ).map((c) => c.length));
  assert.equal(byName.length, 3);
  assert.equal(loaded!.catalog.filter((m) => String(m.name).startsWith("Press/M_")).length, many.length);

  const failing = {
    from(table: string) {
      const builder = fake.from(table);
      if (table !== "metric_catalog") return builder;
      const read = builder.in;
      builder.in = (column: string, values: string[]) =>
        column === "name" && values.includes("Press/M_0")
          ? Object.assign(Promise.resolve({ data: null, error: { message: "permission denied" } }), builder)
          : read(column, values);
      return builder;
    },
  };
  const without = await loadDeviceRecord(failing, "d1");
  assert.equal(without!.catalog, []);
});
