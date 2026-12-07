// Remove Picture through manage-people: the database decides, storage deletes, the database records.
import { handler } from "./people.ts";

// Local rather than an assertion library: a test import would enter deno.lock and the image's graph.
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${message ? `${message}: ` : ""}expected ${e}, got ${a}`);
  },
  ok(value: unknown, message = "") {
    if (!value) throw new Error(message || `expected a truthy value, got ${JSON.stringify(value)}`);
  },
};

const BASE = "http://gateway.test";
const SERVICE_KEY = "service-role-jwt";
const ADMIN_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const TARGET_ID = "bbbbbbbb-0000-4000-8000-000000000002";
const encode = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const CALLER_TOKEN = [encode({ alg: "ES256" }), encode({ sub: ADMIN_ID, aal: "aal2" }), "signature"].join(".");

type Reply = { status: number; body: unknown };
type Call = { method: string; path: string; body: Record<string, unknown> | null; auth: string | null };

/** The gateway, answered from `replies` keyed "METHOD /path", over defaults for an Administrator. */
function stack(replies: Record<string, Reply> = {}, role = "Administrator") {
  const calls: Call[] = [];
  const defaults: Record<string, Reply> = {
    "GET /auth/v1/user": { status: 200, body: { id: ADMIN_ID, aud: "authenticated", email: "admin@site.test" } },
    "GET /rest/v1/user_roles": { status: 200, body: [{ roles: { name: role } }] },
    "POST /rest/v1/rpc/remove_person_picture": { status: 204, body: null },
    "DELETE /storage/v1/object/avatars": { status: 200, body: [] },
  };
  const original = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const text = await req.text();
    calls.push({ method: req.method, path: url.pathname, body: text ? JSON.parse(text) : null, auth: req.headers.get("Authorization") });
    const key = `${req.method} ${url.pathname}`;
    const reply = replies[key] ?? defaults[key] ?? { status: 599, body: { message: `unexpected ${key}` } };
    return new Response(reply.body === null ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { calls, paths: () => calls.map((c) => `${c.method} ${c.path}`), restore: () => (globalThis.fetch = original) };
}

async function removePicture(s: ReturnType<typeof stack>, userId = TARGET_ID) {
  Deno.env.set("SUPABASE_URL", BASE);
  Deno.env.set("SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
  try {
    const response = await handler(new Request(`${BASE}/manage-people`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${CALLER_TOKEN}` },
      body: JSON.stringify({ action: "remove-picture", user_id: userId }),
    }));
    const text = await response.text();
    return { response, body: text ? JSON.parse(text) : null, logged };
  } finally {
    console.error = originalError;
    s.restore();
  }
}

Deno.test("Remove Picture asks the database, deletes the object as service_role, then records it", async () => {
  const s = stack();
  const { response, body } = await removePicture(s);
  assert.equal(response.status, 200);
  assert.equal(body, { user_id: TARGET_ID, picture: null });
  assert.equal(s.paths().slice(2), [
    "POST /rest/v1/rpc/remove_person_picture",
    "DELETE /storage/v1/object/avatars",
    "POST /rest/v1/rpc/remove_person_picture",
  ]);
  const [check, record] = s.calls.filter((c) => c.path === "/rest/v1/rpc/remove_person_picture");
  assert.equal(check.body, { p_user_id: TARGET_ID, p_check_only: true });
  assert.equal(record.body, { p_user_id: TARGET_ID, p_check_only: false });
  assert.equal(check.auth, `Bearer ${CALLER_TOKEN}`, "the database decides in the caller's session");
  assert.equal(record.auth, `Bearer ${CALLER_TOKEN}`, "the Audit Trail names the caller");
  const deleted = s.calls.find((c) => c.path === "/storage/v1/object/avatars")!;
  assert.equal(deleted.body, { prefixes: [`${TARGET_ID}/avatar`] });
  assert.equal(deleted.auth, `Bearer ${SERVICE_KEY}`);
  assert.equal(s.paths().some((p) => p.includes("/auth/v1/admin/")), false, "GoTrue is not asked");
});

Deno.test("a removal the database refuses deletes nothing", async () => {
  const s = stack({
    "POST /rest/v1/rpc/remove_person_picture": {
      status: 400,
      body: { code: "22023", message: "x is a machine identity, not a person.", details: null, hint: null },
    },
  });
  const { response, body } = await removePicture(s);
  assert.equal(response.status, 400);
  assert.equal(body.error, "The picture was not removed");
  assert.ok(String(body.details).includes("machine identity"), body.details);
  assert.equal(s.paths().includes("DELETE /storage/v1/object/avatars"), false);
});

Deno.test("nobody removes their own picture here, and nothing is called", async () => {
  const s = stack();
  const { response, body } = await removePicture(s, ADMIN_ID);
  assert.equal(response.status, 403);
  assert.ok(/Profile page's Account tab/.test(body.details), body.details);
  assert.equal(s.paths(), ["GET /auth/v1/user", "GET /rest/v1/user_roles"]);
});

Deno.test("a caller who is not an Administrator removes no picture", async () => {
  for (const role of ["Shopfloor_Manager", "Operator", "Auditor"]) {
    const s = stack({}, role);
    const { response } = await removePicture(s);
    assert.equal(response.status, 403, role);
    assert.equal(s.paths(), ["GET /auth/v1/user", "GET /rest/v1/user_roles"], role);
  }
});

Deno.test("an object storage did not delete is not recorded, and says to select Remove Picture again", async () => {
  const s = stack({ "DELETE /storage/v1/object/avatars": { status: 500, body: { statusCode: "500", error: "x", message: "disk at 10.0.0.9 gone" } } });
  const { response, body, logged } = await removePicture(s);
  assert.equal(response.status, 502);
  assert.ok(/Remove Picture again/.test(body.error), body.error);
  assert.ok(!JSON.stringify(body).includes("10.0.0.9"), "the answer carries storage's text");
  assert.ok(logged.some((l) => l.includes(body.request_id) && l.includes("10.0.0.9")), "the log lacks the cause");
  assert.equal(s.paths().filter((p) => p === "POST /rest/v1/rpc/remove_person_picture").length, 1);
});

Deno.test("a deleted picture the database did not record says to select Remove Picture again", async () => {
  let calls = 0;
  const s = stack();
  const stubbed = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/rest/v1/rpc/remove_person_picture" && ++calls === 2) {
      return Promise.resolve(new Response(JSON.stringify({ code: "XX000", message: "relation public.audit_trail is broken" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }));
    }
    return stubbed(input, init);
  };
  const { response, body } = await removePicture(s);
  assert.equal(response.status, 500);
  assert.ok(/deleted, but the Audit Trail did not record it/.test(body.error), body.error);
  assert.ok(!JSON.stringify(body).includes("relation public.audit_trail"), "the answer carries the database's text");
});
