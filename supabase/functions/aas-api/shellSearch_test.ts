import { toIdShort } from "../_shared/aas/shell.ts";
import { b64urlEncode, ClientMistake } from "./http.ts";
import { namesGiving, shellPage } from "./shellSearch.ts";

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

const device = (n: number, name: string, extra: Row = {}) => ({
  id: uuid(n),
  name,
  sparkplug_id: wire(n),
  gateway_id: null,
  is_archived: false,
  shadow_of: null,
  ...extra,
});

/**
 * Three devices whose names give the idShort `Press_1`, one that does not, an archived one that would,
 * and a replay lane of the first. Device 1 has a serial number, which its lane does not list.
 */
function site(): Record<string, Row[]> {
  return {
    devices: [
      device(1, "Press 1"),
      device(2, "Press-1"),
      device(3, "Press 10"),
      device(4, "Press_1", { is_archived: true }),
      device(5, "Press 1", { shadow_of: uuid(1) }),
      device(6, "(Press 1)"),
      device(7, "5"),
    ],
    device_nameplate: [{ device_id: uuid(1), serial_number: "SN-1" }],
    asset_config: [{ asset_id: wire(5), metric_name: "SERIAL_NUMBER", val_string: "SN-1" }],
  };
}

/** The patterns the listings below ask for, each compiled by code point, as Postgres's `~` reads it. */
const COMPILED = new Map<string, RegExp>();
for (const idShort of ["Press_1", "Press_10", "Id_5"]) {
  const pattern = namesGiving(idShort)!;
  COMPILED.set(pattern, new RegExp(pattern, "u"));
}

/** A client over fixed tables that filters as PostgREST would. */
function client(tables: Record<string, Row[]>, reads: string[] = []) {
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
      filter: (column: string, operator: string, value: string) => {
        if (operator !== "match") throw new Error(`the fake does not read ${operator}`);
        reads.push(value);
        const compiled = COMPILED.get(value);
        if (!compiled) throw new Error(`the fake compiles no pattern ${value}`);
        rows = rows.filter((r) => compiled.test(String(r[column])));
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

const assetIds = (name: string, value: string) => `assetIds=${b64urlEncode(JSON.stringify({ name, value }))}`;

async function listed(query: string, { tables = site(), limit = 20, cursor = null as string | null } = {}) {
  const { shells, nextCursor } = await shellPage(client(tables), new URL(`http://aas-api.test/shells?${query}`), limit, cursor);
  return { ids: shells.map((built) => String(built.shell.id).replace(/^.*(dev\d+)\/shell$/, "$1")), nextCursor };
}

// ---- idShort ------------------------------------------------------------------------------------

/** Names that test each step of toIdShort(), and a character outside the Basic Multilingual Plane. */
const NAMES = [
  "Press 1", "Press-1", "Press_1", "Press__1", "Press  1", " Press 1 ", "(Press 1)", "Press 1!", "Press 10",
  "Pressé 1", "Press😀1", "Press😀😀1", "😀Press 1😀", "Press\t1", "Präss 1", "5", "5x", "Id 5", "Id_5",
  "Id-5x", "_5_", "a", "A", " a ", "a-", "ab", "!!!", "", "   ", "😀", "Device", " Device ", "Dévice",
  "Id_x", "Idx", "1", "12 Press", "Mill-03", "x😀", "😀x😀", "Pump/Line 4.2",
];

Deno.test("every name whose idShort is the one asked for is a candidate, by code point as Postgres reads it", () => {
  for (const wanted of new Set(NAMES.map((name) => toIdShort(name, "Device")))) {
    const pattern = namesGiving(wanted);
    assert.ok(pattern !== null, `${wanted}: no pattern for an idShort a name gives`);
    const matches = new RegExp(pattern!, "u");
    for (const name of NAMES) {
      if (toIdShort(name, "Device") === wanted) assert.ok(matches.test(name), `${wanted}: ${JSON.stringify(name)} is not a candidate`);
    }
  }
});

Deno.test("a candidate keeps every character the idShort keeps, so few names are read for nothing", () => {
  const matches = new RegExp(namesGiving("Press_1")!, "u");
  for (const name of ["Press 10", "Press 2", "Pressure 1", "XPress 1", "Press 1 A", "press 1", "Pres 1"]) {
    assert.ok(!matches.test(name), `${JSON.stringify(name)} is a candidate for Press_1`);
  }
});

Deno.test("an idShort no name gives has no candidate", () => {
  for (const idShort of ["does-not-exist", "1abc", "_ab", "ab_", "a", "Press 1", "", "Prés_1"]) {
    assert.equal(namesGiving(idShort), null, idShort);
  }
});

Deno.test("idShort lists the shells that have it exactly, a lane among them and an archived device not", async () => {
  assert.equal((await listed("idShort=Press_1")).ids, [wire(1), wire(2), wire(5), wire(6)]);
  assert.equal((await listed("idShort=Id_5")).ids, [wire(7)]);
  assert.equal((await listed("idShort=does-not-exist")).ids, []);
});

Deno.test("an idShort no name could give reads no device", async () => {
  const reads: string[] = [];
  const { shells } = await shellPage(client(site(), reads), new URL("http://aas-api.test/shells?idShort=no-such"), 20, null);
  assert.equal([shells.length, reads.length], [0, 0]);
});

Deno.test("a filtered listing pages by device, a cursor naming the page's last", async () => {
  const first = await listed("idShort=Press_1", { limit: 2 });
  assert.equal(first, { ids: [wire(1), wire(2)], nextCursor: uuid(2) });
  const second = await listed("idShort=Press_1", { limit: 2, cursor: first.nextCursor });
  assert.equal(second, { ids: [wire(5), wire(6)], nextCursor: null });
});

// ---- assetIds -----------------------------------------------------------------------------------

Deno.test("assetIds finds a shell by its serial number, and not the lane that lists none", async () => {
  assert.equal((await listed(assetIds("partInstanceId", "SN-1"))).ids, [wire(1)]);
});

Deno.test("assetIds finds a lane by its own globalAssetId, as /shells lists it", async () => {
  const lane = `https://aber.local/ids/asset/${wire(5)}`;
  assert.equal((await listed(assetIds("globalAssetId", lane))).ids, [wire(5)]);
});

Deno.test("assetIds and idShort together keep the shells both name", async () => {
  assert.equal((await listed(`${assetIds("partInstanceId", "SN-1")}&idShort=Press_1`)).ids, [wire(1)]);
  assert.equal((await listed(`${assetIds("partInstanceId", "SN-1")}&idShort=Press_10`)).ids, []);
});

Deno.test("an assetIds that is not base64url, and a cursor that is not a device's, are the client's mistake", async () => {
  for (const [query, cursor] of [["assetIds=invalid-base64url=====", null], ["idShort=Press_1", "not-a-device"]]) {
    let thrown: unknown = null;
    try {
      await listed(query!, { cursor });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof ClientMistake, `${query}: expected a ClientMistake, got ${thrown}`);
  }
});

// ---- No filter -----------------------------------------------------------------------------------

Deno.test("with no filter every published shell is listed, a page of devices at a time", async () => {
  assert.equal((await listed("")).ids, [1, 2, 3, 5, 6, 7].map(wire));
  const first = await listed("", { limit: 4 });
  assert.equal(first.ids, [1, 2, 3, 5].map(wire));
  assert.equal((await listed("", { limit: 4, cursor: first.nextCursor })).ids, [6, 7].map(wire));
});
