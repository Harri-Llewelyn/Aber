import { buildEnvironment, type DeviceRecord, loadDeviceRecord } from "../_shared/aas/shell.ts";
import { b64urlEncode, ClientMistake } from "./http.ts";
import { serializationRoute } from "./serialization.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
  ok(value: unknown, message: string) {
    if (!value) throw new Error(message);
  },
};

// deno-lint-ignore no-explicit-any
type Anything = any;
type Row = Record<string, unknown>;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const wire = (n: number) => `dev${String(n).padStart(21, "0")}`;
const device = (n: number, extra: Row = {}) => ({
  id: uuid(n),
  name: `Press ${n}`,
  sparkplug_id: wire(n),
  gateway_id: null,
  is_archived: false,
  shadow_of: null,
  ...extra,
});

/** Two published devices with a schema whose metric has a semantic id, and an archived one. */
function site(): Record<string, Row[]> {
  return {
    devices: [device(1), device(2), device(3, { is_archived: true })],
    device_nameplate: [{ device_id: uuid(1), serial_number: "SN-1", manufacturer_name: "Aber Presses" }],
    device_schemas: [1, 2, 3].map((n) => ({ device_id: uuid(n), schema_id: "s1", submodel_key: null })),
    schemas: [{
      id: "s1",
      schema_name: "Press",
      semantic_id: "https://example.test/schema/PressLine",
      status: "active",
      version: 1,
      schema_definition: { type: "object", properties: { "Press/TEMPERATURE": {} } },
    }],
    metric_catalog: [{ id: "m1", name: "Press/TEMPERATURE", semantic_id: "https://example.test/T", datatype: 10 }],
  };
}

/** A client over fixed tables that filters as PostgREST would. */
function client(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const builder: Anything = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        rows = rows.filter((r) => r[column] === value);
        return builder;
      },
      is: (column: string, value: unknown) => {
        rows = rows.filter((r) => (r[column] ?? null) === value);
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        rows = rows.filter((r) => values.includes(r[column]));
        return builder;
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve, reject),
    };
    return builder;
  };
  return { from };
}

async function environmentOf(n: number) {
  return buildEnvironment((await loadDeviceRecord(client(site()), uuid(n))) as DeviceRecord);
}

const shellId = (n: number) => `https://aber.local/ids/asset/${wire(n)}/shell`;

async function serialize(query: string) {
  const answer = await serializationRoute(client(site()), "/serialization", new URL(`http://aas-api.test/serialization?${query}`));
  return answer && { status: answer.status, body: await answer.json() };
}

Deno.test("only /serialization is this module's to answer", async () => {
  assert.equal(await serializationRoute(client(site()), "/shells", new URL("http://aas-api.test/shells")), null);
});

Deno.test("a named shell comes with its Environment as aas-export builds it", async () => {
  const built = await environmentOf(1);
  const answer = await serialize(`aasIds=${b64urlEncode(shellId(1))}`);
  assert.equal(answer?.status, 200);
  assert.equal(answer?.body, built.environment);
});

Deno.test("a named submodel comes alone, with its shell's ConceptDescriptions unless they are left out", async () => {
  const built = await environmentOf(2);
  const telemetry: Anything = built.submodels.find((s: Anything) => String(s.id).endsWith("/OperationalTelemetry"));
  assert.ok(telemetry, "the fixture's shell has no OperationalTelemetry submodel");
  const answer = await serialize(`submodelIds=${b64urlEncode(telemetry.id)}`);
  assert.equal(Object.keys(answer?.body), ["submodels", "conceptDescriptions"]);
  assert.equal(answer?.body.submodels, [telemetry]);
  assert.equal(answer?.body.conceptDescriptions, (built.environment as Anything).conceptDescriptions);
  const without = await serialize(`submodelIds=${b64urlEncode(telemetry.id)}&includeConceptDescriptions=False`);
  assert.equal(Object.keys(without?.body), ["submodels"]);
});

Deno.test("shells and submodels named twice, or a submodel of a shell named, appear once", async () => {
  const built = await environmentOf(1);
  const id = b64urlEncode(shellId(1));
  const answer = await serialize(`aasIds=${id}&aasIds=${id}&submodelIds=${b64urlEncode(String(built.submodels[0].id))}`);
  assert.equal(answer?.body, built.environment);
});

Deno.test("nothing named is an empty Environment", async () => {
  assert.equal(await serialize(""), { status: 200, body: {} });
});

Deno.test("an id nobody publishes, an archived device's among them, is a 404 naming it", async () => {
  for (const query of [`aasIds=${b64urlEncode(shellId(3))}`, `submodelIds=${b64urlEncode("urn:nothing")}`]) {
    const answer = await serialize(query);
    assert.equal(answer?.status, 404, query);
  }
});

Deno.test("an id that is not base64url, a flag that is not a boolean and too many ids are the client's mistake", async () => {
  const many = Array.from({ length: 101 }, () => `aasIds=${b64urlEncode(shellId(1))}`).join("&");
  for (const query of ["aasIds=invalid-base64url=====", "submodelIds=invalid-base64url=====", "includeConceptDescriptions=invalid-bool", many]) {
    let thrown: unknown = null;
    try {
      await serialize(query);
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ClientMistake, `${query.slice(0, 40)}: expected a ClientMistake, got ${thrown}`);
  }
});
