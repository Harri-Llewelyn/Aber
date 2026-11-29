import {
  buildInterfacesDescription,
  INTERFACES_TEMPLATE_ID,
  type LiveInterfaces,
  loadLiveInterfaces,
  sparkplugBrokerOf,
  type TemplateElement,
} from "./shell.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
};

// deno-lint-ignore no-explicit-any
type Anything = any;

const COLUMNS = [
  "path", "parent_path", "ordinal", "id_short", "model_type", "value_type", "semantic_id", "semantic_id_type",
  "supplemental_semantic_ids", "cardinality", "definition", "example_value",
] as const;

/** The Asset Interfaces Description's rows, read from the block 0320 seeds them with, as interfaces_description_test.ts reads them. */
function seededRows(): TemplateElement[] {
  const sql = Deno.readTextFileSync(new URL(
    "../../../migrations/0320_an_idta_template_is_seeded_with_its_nested_elements.sql",
    import.meta.url,
  ));
  const block = sql.slice(sql.indexOf(`SELECT '${INTERFACES_TEMPLATE_ID}'`));
  const token = /ARRAY\[([^\]]*)\]::text\[\]|'((?:[^']|'')*)'|NULL|\d+/g;
  const text = (value: string) => value.replaceAll("''", "'");
  return block.slice(0, block.indexOf("\n  ) AS e (")).split("\n").filter((line) => line.startsWith("('"))
    .map((line) => {
      const values = [...line.matchAll(token)].map((m) =>
        m[1] !== undefined
          ? [...m[1].matchAll(/'((?:[^']|'')*)'/g)].map((s) => text(s[1]))
          : m[2] !== undefined
          ? text(m[2])
          : m[0] === "NULL"
          ? null
          : Number(m[0])
      );
      const row = Object.fromEntries(COLUMNS.map((column, i) => [column, values[i]]));
      return { ...row, template_id: INTERFACES_TEMPLATE_ID } as unknown as TemplateElement;
    });
}

const ROWS = seededRows();
const BROKER = "mqtts://mqtt.plant.example:8883";
const TOPIC = "spBv1.0/Acme Works/DDATA/gwy0123456789abcdef01234/Vendor Mill 07";
const DEVICE = { id: "d1", sparkplug_id: "dev0123456789abcdef01234", name: "Press 1" };
const METRICS = [
  { name: "Controller/EXECUTION", datatype: 12 },
  { name: "PART_COUNT", datatype: 4 },
  { name: "Spindle+Speed", datatype: 10 },
  { name: "Recipe#", datatype: 99 },
];
const ID = "https://aber.local/ids/asset/dev0123456789abcdef01234/submodel/AssetInterfacesDescription";

const sparkplugOnly = (extra: Partial<LiveInterfaces> = {}): LiveInterfaces => ({
  elements: ROWS,
  sparkplug: { broker: BROKER, topic: TOPIC },
  ...extra,
});

/** The element at a dotted idShort path. */
function at(node: Anything, path: string): Anything {
  let found: Anything = node;
  for (const idShort of path.split(".")) {
    found = (found.submodelElements ?? found.value ?? []).find((e: Anything) => e.idShort === idShort);
    if (!found) throw new Error(`no element at ${path} (stopped at ${idShort})`);
  }
  return found;
}

const valueAt = (node: Anything, path: string) => at(node, path).value;

Deno.test("Sparkplug B is an MQTT interface: the broker an appliance dials, protobuf, and a username and password", () => {
  const aid = buildInterfacesDescription(ID, DEVICE, METRICS, sparkplugOnly())!;
  assert.equal(aid.submodelElements, [at(aid, "SparkplugB")]);
  const sparkplug = at(aid, "SparkplugB");
  assert.equal(
    sparkplug.supplementalSemanticIds.map((r: Anything) => r.keys[0].value),
    ["http://www.w3.org/2011/mqtt", "https://www.w3.org/2019/wot/td"],
  );
  assert.equal(valueAt(sparkplug, "title"), "Sparkplug B");
  assert.equal(valueAt(sparkplug, "EndpointMetadata.base"), BROKER);
  assert.equal(valueAt(sparkplug, "EndpointMetadata.contentType"), "application/x-protobuf");
  assert.equal(at(sparkplug, "EndpointMetadata.securityDefinitions.basic_sc").value.map((p: Anything) => [p.idShort, p.value]), [
    ["scheme", "basic"],
  ]);
  assert.equal(
    at(sparkplug, "EndpointMetadata.security").value.map((r: Anything) => r.value.keys.map((k: Anything) => k.value)),
    [[ID, "SparkplugB", "EndpointMetadata", "securityDefinitions", "basic_sc"]],
  );
});

Deno.test("its description says, in one sentence, what a consumer cannot do from the description alone", () => {
  const sparkplug = at(buildInterfacesDescription(ID, DEVICE, METRICS, sparkplugOnly())!, "SparkplugB");
  assert.equal(sparkplug.description.length, 1);
  const [{ language, text }] = sparkplug.description;
  assert.equal(language, "en");
  for (const word of ["Sparkplug B protobuf", "DBIRTH", "name its metrics"]) {
    assert.equal(text.includes(word), true, word);
  }
  assert.equal(text.split(". ").length, 1, "one sentence");
  assert.equal(text.length <= 1023, true, "the schema's limit on one text");
  // The other interfaces carry no description.
  const both = buildInterfacesDescription(ID, DEVICE, METRICS, sparkplugOnly({ uns: { broker: BROKER, topic: "uns/Press 1" } }))!;
  assert.equal(at(both, "UnifiedNamespace").description, undefined);
});

Deno.test("each modelled metric is a property whose form is the device's one DDATA topic, + and # names included", () => {
  const sparkplug = at(buildInterfacesDescription(ID, DEVICE, METRICS, sparkplugOnly())!, "SparkplugB");
  const properties = at(sparkplug, "InteractionMetadata.properties").value;
  const href = "/spBv1.0/Acme%20Works/DDATA/gwy0123456789abcdef01234/Vendor%20Mill%2007";
  assert.equal(
    properties.map((p: Anything) => [
      p.idShort,
      valueAt(p, "key"),
      p.value.find((e: Anything) => e.idShort === "type")?.value,
      valueAt(p, "forms.href"),
    ]),
    [
      ["Controller_EXECUTION", "Controller/EXECUTION", "string", href],
      ["PART_COUNT", "PART_COUNT", "integer", href],
      ["Spindle_Speed", "Spindle+Speed", "number", href],
      ["Recipe", "Recipe#", undefined, href],
    ],
  );
  for (const p of properties) {
    assert.equal(valueAt(p, "observable"), "true", p.idShort);
    assert.equal(valueAt(p, "forms.contentType"), "application/x-protobuf", p.idShort);
    // A consumer subscribes; the device publishes DDATA at QoS 0 and not retained.
    assert.equal(
      ["mqv_controlPacket", "mqv_retain", "mqv_qos"].map((name) => valueAt(p, `forms.${name}`)),
      ["subscribe", "false", "0"],
      p.idShort,
    );
    assert.equal(
      at(p, "forms.security").value.map((r: Anything) => r.value.keys.at(-1).value),
      ["basic_sc"],
      p.idShort,
    );
  }
});

Deno.test("it stands beside the i3X and UNS interfaces, last, and the others keep their JSON", () => {
  const aid: Anything = buildInterfacesDescription(ID, DEVICE, METRICS, sparkplugOnly({
    i3x: { origin: "https://i3x.plant.example" },
    uns: { broker: BROKER, topic: "uns/Press 1" },
  }));
  assert.equal(aid.submodelElements.map((e: Anything) => e.idShort), ["I3X", "UnifiedNamespace", "SparkplugB"]);
  for (const idShort of ["I3X", "UnifiedNamespace"]) {
    assert.equal(valueAt(aid, `${idShort}.EndpointMetadata.contentType`), "application/json", idShort);
  }
});

Deno.test("it is left out with no topic or no modelled metric", () => {
  assert.equal(buildInterfacesDescription(ID, DEVICE, METRICS, sparkplugOnly({ sparkplug: undefined })), undefined);
  assert.equal(buildInterfacesDescription(ID, DEVICE, [], sparkplugOnly()), undefined);
  assert.equal(buildInterfacesDescription(ID, DEVICE, METRICS, sparkplugOnly({ elements: [] })), undefined);
});

Deno.test("its base is the host and TLS port enrolment gives an appliance, and none where enrolment refuses the host", () => {
  assert.equal(sparkplugBrokerOf("mqtt.plant.example", "8883"), "mqtts://mqtt.plant.example:8883");
  assert.equal(sparkplugBrokerOf(" 10.0.0.5 ", "18883"), "mqtts://10.0.0.5:18883");
  assert.equal(sparkplugBrokerOf("fd00::5", "8883"), "mqtts://[fd00::5]:8883");
  for (const host of ["", "  ", "mosquitto", "localhost", "127.0.0.1"]) {
    assert.equal(sparkplugBrokerOf(host, "8883"), "", host);
  }
  for (const port of ["", "none", "0"]) {
    assert.equal(sparkplugBrokerOf("mqtt.plant.example", port), "", port);
  }
});

/** A client over one table each, filtered as PostgREST filters, that records which tables were read. */
function client(tables: Record<string, Record<string, unknown>[]>, read: string[] = []) {
  return {
    from(table: string) {
      read.push(table);
      const filters: [string, unknown][] = [];
      const rows = () => (tables[table] ?? []).filter((row) => filters.every(([column, value]) => row[column] === value));
      const builder = Object.assign(Promise.resolve().then(() => ({ data: rows(), error: null })), {
        select: () => builder,
        eq: (column: string, value: unknown) => (filters.push([column, value]), builder),
        // deno-lint-ignore no-explicit-any
      }) as any;
      return builder;
    },
  };
}

const TABLES = {
  idta_template_elements: ROWS as unknown as Record<string, unknown>[],
  device_sparkplug_topics: [
    { device_id: "d1", ddata_topic: TOPIC },
    { device_id: "d2", ddata_topic: null },
  ],
};
const ENDPOINTS = { unsBroker: "", unsTopicRoot: "uns", i3x: "", sparkplugBroker: BROKER };

Deno.test("the loader names the device's topic from device_sparkplug_topics, and none for a device with no gateway", async () => {
  const loaded = await loadLiveInterfaces(client(TABLES), DEVICE, ENDPOINTS);
  assert.equal([loaded!.elements.length, loaded!.sparkplug, loaded!.uns, loaded!.i3x], [
    360,
    { broker: BROKER, topic: TOPIC },
    undefined,
    undefined,
  ]);
  const loose = await loadLiveInterfaces(client(TABLES), { id: "d2" }, ENDPOINTS);
  assert.equal(loose!.sparkplug, undefined);
});

Deno.test("with no broker to name, the view is not read", async () => {
  const read: string[] = [];
  assert.equal(await loadLiveInterfaces(client(TABLES, read), DEVICE, { ...ENDPOINTS, sparkplugBroker: "" }), undefined);
  assert.equal(read, []);
  await loadLiveInterfaces(client(TABLES, read), DEVICE, { ...ENDPOINTS, sparkplugBroker: "", i3x: "https://i3x.plant.example" });
  assert.equal(read, ["idta_template_elements"]);
  await loadLiveInterfaces(client(TABLES, read), DEVICE, ENDPOINTS);
  assert.equal(read.slice(1).sort(), ["device_sparkplug_topics", "idta_template_elements"]);
});
