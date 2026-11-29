import { buildEnvironment, type DeviceRecord, OPC_MACHINERY } from "./shell.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
};

// deno-lint-ignore no-explicit-any
type Anything = any;

/** The rule i3x/address_space.py asserts too. */
const CONTRACT = JSON.parse(
  Deno.readTextFileSync(new URL("../../../../test-harness/fixtures/nameplate-fields.json", import.meta.url)),
);

/** The Digital Nameplate's fields with a value of their own, in the template's order. */
const FIELDS = [
  "URIOfTheProduct",
  "ManufacturerName",
  "ManufacturerProductDesignation",
  "ManufacturerProductType",
  "OrderCodeOfManufacturer",
  "SerialNumber",
  "YearOfConstruction",
  "DateOfManufacture",
  "HardwareVersion",
  "FirmwareVersion",
  "SoftwareVersion",
  "CountryOfOrigin",
];

/** An `asset_config` row for one published value, in the column ingestion writes it to. */
function birthRow(metric_name: string, value: unknown) {
  const row: Record<string, unknown> = { metric_name, val_double: null, val_bool: null, val_string: null };
  if (typeof value === "number") row.val_double = value;
  else if (typeof value === "boolean") row.val_bool = value;
  else if (typeof value === "string") row.val_string = value;
  return row;
}

/** One device's rows for a case: no template rows, so every element is an xs:string Property. */
function record(c: Anything): DeviceRecord {
  const catalog = c.catalog.map((m: Anything, at: number) => ({
    id: `m${at}`,
    name: m.name,
    semantic_id: m.semantic_id,
    datatype: 12,
    deprecated: false,
  }));
  return {
    device: {
      id: "d1",
      sparkplug_id: "dev0a1b2c3d4e5f60718293a",
      name: "Press 1",
      last_birth_metrics: Object.keys(c.published),
    },
    config: Object.entries(c.published).map(([name, value]) => birthRow(name, value)),
    links: [],
    catalog,
    gateway: null,
    nameplate: c.recorded,
    templates: [],
    schemas: [],
    supplemental: c.catalog.flatMap((m: Anything, at: number) =>
      m.further_ids.map((semantic_id: string) => ({ metric_id: `m${at}`, semantic_id }))
    ),
    definitions: [],
  };
}

/** The shell's DigitalNameplate submodel, or undefined where it holds nothing. */
const nameplateOf = (rows: DeviceRecord): Anything =>
  buildEnvironment(rows).submodels.find((s) => s.idShort === "DigitalNameplate");

/** Each field's value in the shell's nameplate, null where it has no element. */
function fieldsOf(rows: DeviceRecord): Record<string, string | null> {
  const elements: Anything[] = nameplateOf(rows)?.submodelElements ?? [];
  return Object.fromEntries(FIELDS.map((f) => [f, elements.find((e) => e.idShort === f)?.value ?? null]));
}

Deno.test("every case of the nameplate contract resolves each field as i3X's Nameplate does", () => {
  if (CONTRACT.cases.length < 10) throw new Error("the contract lost its cases");
  for (const c of CONTRACT.cases) {
    const expected = Object.fromEntries(FIELDS.map((f) => [f, c.expected[f] ?? null]));
    const unknown = Object.keys(c.expected).filter((f) => !FIELDS.includes(f));
    assert.equal(unknown, [], `${c.name}: fields the nameplate does not have`);
    assert.equal(fieldsOf(record(c)), expected, c.name);
  }
});

Deno.test("the contract names every Machinery id the shell joins on", () => {
  const named = new Set(
    CONTRACT.cases.flatMap((c: Anything) =>
      c.catalog.flatMap((m: Anything) => [m.semantic_id, ...m.further_ids])
    ),
  );
  assert.equal(Object.values(OPC_MACHINERY).filter((id) => !named.has(id)), []);
});

Deno.test("a field the metrics named SERIAL_NUMBER and Controller/FIRMWARE answer says it was published", () => {
  const c = CONTRACT.cases.find((x: Anything) => x.name.startsWith("a recorded value of spaces gives way"));
  const elements: Anything[] = nameplateOf(record(c)).submodelElements;
  for (const idShort of ["SerialNumber", "FirmwareVersion"]) {
    assert.equal(
      elements.find((e) => e.idShort === idShort).description[0].text,
      "Published by the device at DBIRTH.",
      idShort,
    );
  }
  const recorded = CONTRACT.cases.find((x: Anything) => x.name.startsWith("a recorded value answers before"));
  assert.equal(
    nameplateOf(record(recorded)).submodelElements.map((e: Anything) => e.description[0].text),
    ["Recorded against the asset by an operator.", "Recorded against the asset by an operator."],
  );
});

Deno.test("a device that answers no field has no nameplate", () => {
  const c = CONTRACT.cases.find((x: Anything) => x.name === "a metric with no id of its own answers by no further id");
  assert.equal(nameplateOf(record(c)), undefined);
});
