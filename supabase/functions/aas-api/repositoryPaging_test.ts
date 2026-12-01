import { ClientMistake, pageAfter, refuseUnknownModifiers } from "./http.ts";
import { buildShells, submodelCursor, submodelPage } from "./shells.ts";
import { elementValueOnly } from "./valueOnly.ts";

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

/** Devices 1 and 3 have a nameplate and a schema, so more submodels than the others; 4 is archived. */
function site(): Record<string, Row[]> {
  return {
    devices: [device(1), device(2), device(3), device(4, { is_archived: true }), device(6)],
    device_nameplate: [1, 3].map((n) => ({ device_id: uuid(n), serial_number: `SN-${n}`, manufacturer_name: "Aber Presses" })),
    device_schemas: [1, 3, 4].map((n) => ({ device_id: uuid(n), schema_id: "s1", submodel_key: null })),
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
    let order: string | null = null;
    let limit: number | null = null;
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
      gt: (column: string, value: unknown) => {
        rows = rows.filter((r) => String(r[column]) > String(value));
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        rows = rows.filter((r) => values.includes(r[column]));
        return builder;
      },
      order: (column: string) => {
        order = column;
        return builder;
      },
      limit: (n: number) => {
        limit = n;
        return builder;
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        let out = order ? [...rows].sort((a, b) => String(a[order!]).localeCompare(String(b[order!]))) : rows;
        if (limit !== null) out = out.slice(0, limit);
        return Promise.resolve({ data: out, error: null }).then(resolve, reject);
      },
    };
    return builder;
  };
  return { from };
}

/** Every submodel ID /submodels serves, in its order: each published device's, in device order. */
async function everySubmodel(tables: Record<string, Row[]>): Promise<string[]> {
  const ids = (tables.devices as Row[]).filter((d) => !d.is_archived).map((d) => String(d.id)).sort();
  return (await buildShells(client(tables), ids)).flatMap((built) => built!.submodels.map((s) => String(s.id)));
}

/** Walk /submodels a page at a time, as a client follows the cursor. */
async function walk(tables: Record<string, Row[]>, limit: number) {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const answer: Anything = await submodelPage(client(tables), limit, cursor);
    pages.push(answer.page.map((s: Row) => String(s.id)));
    cursor = answer.nextCursor;
  } while (cursor && pages.length < 50);
  return pages;
}

// ---- /submodels ---------------------------------------------------------------------------------

Deno.test("a page of submodels holds limit of them, and the cursor walks every one once, in order", async () => {
  const every = await everySubmodel(site());
  assert.ok(every.length >= 8, `the fixture serves ${every.length} submodels, too few to page through`);
  for (const limit of [1, 2, 3, 5, every.length, every.length + 1]) {
    const pages = await walk(site(), limit);
    assert.equal(pages.flat(), every, `limit ${limit}`);
    pages.slice(0, -1).forEach((page, at) => assert.equal(page.length, limit, `limit ${limit}, page ${at}`));
    assert.ok(pages[pages.length - 1].length > 0, `limit ${limit}: the last page is empty`);
  }
});

Deno.test("the cursor names the next submodel by its device and its place in that device's", async () => {
  const { nextCursor } = await submodelPage(client(site()), 1, null);
  assert.equal(nextCursor, `${uuid(1)}:1`);
  assert.equal(submodelCursor(`${uuid(1).toUpperCase()}:12`), { device: uuid(1), at: 12 });
});

Deno.test("a page that starts in a device archived since goes on with the next device", async () => {
  const tables = site();
  const { nextCursor } = await submodelPage(client(tables), 1, null);
  (tables.devices as Row[])[0].is_archived = true;
  const { page } = await submodelPage(client(tables), 1, nextCursor);
  assert.ok(String(page[0].id).includes(wire(2)), `expected device 2's first submodel, got ${page[0].id}`);
});

Deno.test("a submodel cursor no page returned is the client's mistake", async () => {
  for (const cursor of ["not-a-cursor", uuid(1), `${uuid(1)}:`, `${uuid(1)}:-1`, `${uuid(1)}:x`, "dev:1"]) {
    let thrown: unknown = null;
    try {
      await submodelPage(client(site()), 1, cursor);
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ClientMistake, `${cursor}: expected a ClientMistake, got ${thrown}`);
  }
});

// ---- A list one shell or submodel holds ---------------------------------------------------------

Deno.test("a list one shell or submodel holds pages by its keys, the cursor being the page's last", () => {
  const items = ["A", "B", "C"].map((idShort) => ({ idShort }));
  const key = (item: { idShort: string }) => item.idShort;
  const first = pageAfter(items, 2, null, key);
  assert.equal(first?.page, [{ idShort: "A" }, { idShort: "B" }]);
  const second = pageAfter(items, 2, first!.nextCursor, key);
  assert.equal(second, { page: [{ idShort: "C" }], nextCursor: null });
  assert.equal(pageAfter(items, 5, null, key)?.nextCursor, null);
  assert.equal(pageAfter(items, 1, "bm90LWFuLWlkU2hvcnQ", key), null);
});

// ---- level and extent ---------------------------------------------------------------------------

Deno.test("a level or extent outside the specification's values is refused, and theirs are read", () => {
  for (const query of ["level=deep", "level=core", "extent=withBlobValue", "extent=withoutBlobValue", "level=core&extent=withBlobValue", ""]) {
    refuseUnknownModifiers(new URL(`http://aas-api.test/submodels?${query}`));
  }
  for (const query of ["level=%23%23%23%23%23", "extent=%23%23%23%23", "level=Deep", "level=", "extent=blob"]) {
    let thrown: unknown = null;
    try {
      refuseUnknownModifiers(new URL(`http://aas-api.test/submodels?${query}`));
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ClientMistake, `${query}: expected a ClientMistake, got ${thrown}`);
    assert.equal((thrown as ClientMistake).answer.status, 400, query);
  }
});

// ---- One element's ValueOnly form ---------------------------------------------------------------

Deno.test("one element's ValueOnly form is an object under its idShort, and a list's item its form alone", () => {
  const speed = { modelType: "Property", idShort: "Speed", valueType: "xs:double", value: "1.5" };
  assert.equal(elementValueOnly(speed), { Speed: 1.5 });
  assert.equal(
    elementValueOnly({ modelType: "SubmodelElementCollection", idShort: "Axes", value: [speed] }),
    { Axes: { Speed: 1.5 } },
  );
  assert.equal(elementValueOnly({ modelType: "Property", valueType: "xs:string", value: "item" }), "item");
});
