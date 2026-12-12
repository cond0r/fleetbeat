import { afterAll, beforeAll, test } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const url = process.env.TEST_DATABASE_URL;
if (process.env.CI && !url) throw new Error("TEST_DATABASE_URL must be set in CI");
const it = test.skipIf(!url);

const ADMIN = "a".repeat(32);
const MB10 = 10 * 1024 * 1024;
let child: ChildProcess;
let base = "";

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

beforeAll(async () => {
  if (!url) return;
  const web = mkdtempSync(join(tmpdir(), "central-bun-web-"));
  writeFileSync(join(web, "index.html"), "<!DOCTYPE html>");
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn("bun", [new URL("../src/server.ts", import.meta.url).pathname], {
    env: {
      ...process.env,
      DATABASE_URL: url,
      ADMIN_TOKEN: ADMIN,
      PORT: String(port),
      WEB_ROOT: web,
      METRICS_TOKEN: "",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${base}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("bun central did not start");
}, 20_000);

afterAll(() => {
  if (child?.exitCode === null) child.kill("SIGKILL");
});

const json = { "content-type": "application/json" };
const signIn = (extra: Record<string, string> = {}, token = ADMIN) => ({
  method: "POST",
  headers: { ...json, ...extra },
  body: JSON.stringify({ token, actor: "ana" }),
});
const admin = { ...json, authorization: `Bearer ${ADMIN}`, "x-actor": "test" };
const site = { method: "POST", headers: { "x-site": "nope", authorization: "Bearer tok" }, body: "x" };

const cases: [string, string, RequestInit, number][] = [
  ["the dashboard", "/", {}, 200],
  ["health", "/healthz", {}, 200],
  ["metrics without a token", "/metrics", {}, 401],
  ["a tRPC body over 10 MB", "/trpc/request", { method: "POST", headers: admin, body: "x".repeat(MB10 + 1) }, 413],
  ["a tRPC body of exactly 10 MB", "/trpc/request", { method: "POST", headers: admin, body: "x".repeat(MB10) }, 400],
  [
    "a raw admin cookie",
    `/trpc/commands?input=${encodeURIComponent(JSON.stringify({ site: "a" }))}`,
    { headers: { cookie: `fb-admin=${ADMIN}`, "x-actor": "ana" } },
    401,
  ],
  ["sign-in with a wrong token", "/api/session", signIn({}, "b".repeat(32)), 401],
  ["sign-in as text/plain", "/api/session", { ...signIn(), headers: { "content-type": "text/plain" } }, 415],
  ["sign-out", "/api/session", { method: "DELETE" }, 204],
  ["OTLP from an unknown site", "/otlp/v1/traces", site, 401],
  ["OTLP off its paths", "/otlp/v1/traces?x=1", site, 404],
  ["OTLP by GET", "/otlp/v1/traces", {}, 404],
];

it.each(cases)("under Bun, %s answers like under Node, with the security headers", async (_, path, init, status) => {
  const res = await fetch(`${base}${path}`, init);
  await res.arrayBuffer();
  assert.equal(res.status, status);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
});

it("under Bun, the session cookie is Secure only when the request came over https", async () => {
  const plain = await fetch(`${base}/api/session`, signIn());
  const proxied = await fetch(`${base}/api/session`, signIn({ "x-forwarded-proto": "https" }));
  assert.deepEqual(
    [plain.status, /; Secure/.test(plain.headers.get("set-cookie") ?? ""), proxied.status],
    [200, false, 200],
  );
  assert.match(proxied.headers.get("set-cookie") ?? "", /; Secure/);
});

it("under Bun, SIGTERM stops central within 5 s", async () => {
  const started = Date.now();
  const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  child.kill("SIGTERM");
  assert.equal(await exited, 0);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
}, 10_000);
