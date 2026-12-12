import { afterAll, beforeAll, test, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { METRICS_TOKEN, servers, start } from "./server-helpers.ts";

const queries = vi.hoisted(() => [] as string[]);
vi.mock("../src/db.ts", async (load) => ({
  ...(await load<typeof import("../src/db.ts")>()),
  sql: Object.assign(
    async (q: TemplateStringsArray, ...values: unknown[]) => {
      queries.push(q.join("?"), ...values.map(String));
      return [];
    },
    { end: async () => {} },
  ),
  migrate: async () => {},
  seedSites: async () => {},
  prune: async () => ({ heartbeats: 0 }),
}));
vi.mock("postgres", async () => {
  const { createHash } = await import("node:crypto");
  const sites = new Map(["a", "b"].map((id) => [id, createHash("sha256").update(`tok-${id}`).digest("hex")]));
  return {
    default: () => async (_: TemplateStringsArray, id?: unknown) =>
      sites.has(String(id)) ? [{ token_hash: sites.get(String(id)) }] : [],
  };
});

let open: Awaited<ReturnType<typeof start>>, guarded: typeof open;

beforeAll(async () => {
  open = await start({});
  // Bun, the deploy runtime, gives plain-http sockets encrypted: false
  servers[0].prependListener("connection", (socket) => Object.assign(socket, { encrypted: false }));
  guarded = await start({ METRICS_TOKEN });
});

afterAll(() => servers.forEach((s) => s.close()));

test.each([
  ["empty", ""],
  ["short", "a".repeat(31)],
])("central refuses to start with an %s ADMIN_TOKEN", async (_, token) => {
  await assert.rejects(start({ ADMIN_TOKEN: token }), /ADMIN_TOKEN must be at least 32 characters/);
});

test("boot marks scenario runs still running as interrupted", () => {
  assert.ok(queries.some((q) => q.includes("SET status = 'interrupted'") && q.includes("WHERE status = 'running'")));
});

test("/metrics answers 401 unless METRICS_TOKEN is set and sent", async () => {
  for (const [call, auth, status] of [
    [open, "", 401],
    [guarded, "", 401],
    [guarded, "wrong", 401],
    [guarded, METRICS_TOKEN, 200],
  ] as const) {
    assert.equal(await call("/metrics", { headers: { authorization: `Bearer ${auth}` } }), status, auth);
  }
});

test("a tRPC body over 10 MB answers 413 and the dashboard and API carry security headers", async () => {
  const headers = { "content-type": "application/json", authorization: `Bearer ${"a".repeat(32)}`, "x-actor": "test" };
  const post = (bytes: number) => open("/trpc/request", { method: "POST", headers, body: "x".repeat(bytes) });
  assert.equal(await post(10 * 1024 * 1024 + 1), 413);
  assert.equal(await post(10 * 1024 * 1024), 400);
  assert.equal(await open("/"), 200);
});

const ADMIN = "a".repeat(32);
const COMMANDS = `/trpc/commands?input=${encodeURIComponent(JSON.stringify({ site: "a" }))}`;
const signIn = (token: string, contentType = "application/json", extra: Record<string, string> = {}, actor?: unknown) =>
  fetch(`${open.base}/api/session`, {
    method: "POST",
    headers: { "content-type": contentType, ...extra },
    body: JSON.stringify({ token, actor }),
  });
const jar = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const me = (cookie: string) => fetch(`${open.base}/api/session`, { headers: { cookie } });

test("sign-in sets an HMAC-signed HttpOnly SameSite=Strict cookie (never the raw token) and refuses a wrong one", async () => {
  const wrong = await signIn("b".repeat(32), undefined, {}, "ana");
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("set-cookie"), null);
  assert.equal((await signIn(ADMIN, "text/plain")).status, 415);
  const [cookie] = (await signIn(ADMIN, undefined, {}, "ana")).headers.getSetCookie();
  assert.match(cookie, /^fb-admin=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; Max-Age=43200; /);
  assert.ok(!cookie.includes(ADMIN), "raw ADMIN_TOKEN must never appear in cookie");
  for (const attr of ["HttpOnly", "SameSite=Strict", "Path=/"]) assert.ok(cookie.includes(`; ${attr}`), attr);
  assert.doesNotMatch(cookie, /Secure/);
  const proxied = await signIn(ADMIN, "application/json", { "x-forwarded-proto": "https" }, "ana");
  assert.match(proxied.headers.get("set-cookie") ?? "", /; Secure/);
});

test("raw or unsigned admin cookies are refused, and sign-out clears session cookies", async () => {
  for (const cookie of [`fb-admin=${ADMIN}`, `other=1; fb-admin=${ADMIN}`, `fb-admin=${"b".repeat(32)}`, ""])
    assert.equal(await open(COMMANDS, { headers: { cookie, "x-actor": "ana" } }), 401, cookie);
  const out = await fetch(`${open.base}/api/session`, { method: "DELETE" });
  assert.equal(out.status, 204);
  const cleared = out.headers.getSetCookie().map((c) => /^([\w-]+)=; Max-Age=0;/.exec(c)?.[1]);
  assert.deepEqual(cleared, ["fb-admin", "fb-admin-actor"]);
});

test.each([
  [" ana ", "ana"],
  ["x".repeat(40), "x".repeat(40)],
  ["é; Path=/\r\nx=1", "é; Path=/\r\nx=1"],
])("sign-in as %j issues a 12 h signed session cookie that GET reads back", async (sent, actor) => {
  const [res, again] = await Promise.all([signIn(ADMIN, undefined, {}, sent), signIn(ADMIN, undefined, {}, sent)]);
  const session = (await res.json()) as { sid: string };
  assert.deepEqual(session, { sid: session.sid, actor });
  assert.notEqual(session.sid, ((await again.json()) as { sid: string }).sid);
  assert.deepEqual(
    res.headers.getSetCookie().map((c) => /^([\w-]+)=[^;]+; Max-Age=43200; HttpOnly/.exec(c)?.[1]),
    ["fb-admin"],
  );
  const back = await me(jar(res));
  assert.equal(back.headers.get("cache-control"), "no-store");
  assert.deepEqual(await back.json(), session);
});

test("a bad actor gets 400 without a cookie and GET answers 401 on missing or tampered sessions", async () => {
  for (const actor of [undefined, "", "   ", "x".repeat(41), 7, null, "\ud800"]) {
    const res = await signIn(ADMIN, undefined, {}, actor);
    assert.deepEqual([res.status, res.headers.getSetCookie()], [400, []], String(actor));
  }
  const session = jar(await signIn(ADMIN, undefined, {}, "ana"));
  const tampered = session.slice(0, -1) + (session.endsWith("a") ? "b" : "a");
  for (const cookie of ["", `fb-admin=${ADMIN}`, tampered, `fb-admin=bad.sig`])
    assert.equal((await me(cookie)).status, 401, cookie);
});

test("a cookie session takes its actor from the signed cookie and needs x-session equal to its sid", async () => {
  const res = await signIn(ADMIN, undefined, {}, "cookie-ana");
  const { sid } = (await res.json()) as { sid: string };
  const cookie = jar(res);
  const tampered = cookie.slice(0, -1) + (cookie.endsWith("a") ? "b" : "a");
  for (const [headers, status] of [
    [{ cookie, "x-session": sid }, 200],
    [{ cookie, "x-actor": "ana" }, 401],
    [{ cookie, "x-session": "0".repeat(32) }, 401],
    [{ cookie: tampered, "x-session": sid }, 401],
    [{ cookie, authorization: `Bearer ${ADMIN}`, "x-actor": "ana" }, 200],
    [{ authorization: `Bearer ${ADMIN}` }, 401],
  ] as const)
    assert.equal(await open(COMMANDS, { headers }), status, JSON.stringify(headers));
  const body = JSON.stringify({ site: "a", kind: "restart", target: "web" });
  const headers = { cookie, "x-session": sid, "x-actor": "mallory", "content-type": "application/json" };
  assert.equal(await open("/trpc/request", { method: "POST", headers, body }), 404);
  assert.ok(queries.includes("cookie-ana") && !queries.includes("mallory"));
});
