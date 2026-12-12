import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { TRPCError } from "@trpc/server";
import { createErrorReporter, createLogger } from "@fleetbeat/telemetry";
import { r, it, site, admin, code, useDb } from "./helpers.ts";

useDb("router_problems");

it("problems list central's own server errors and require admin auth", async () => {
  const { errors } = await import("../src/observe.ts");
  errors.report(new Error("db timeout"), { procedure: "sites" });
  errors.report(new Error("db timeout"), { procedure: "sites" });
  errors.report(new Error("bad input"), { procedure: "sites", status: 400 });
  let p = await admin().problems({ site: "a", hours: 24 });
  for (let i = 0; i < 100 && p.central.reduce((n, g) => n + g.count, 0) < 2; i++) {
    await new Promise((r) => setTimeout(r, 20));
    p = await admin().problems({ site: "a", hours: 24 });
  }
  assert.deepEqual(p.site, []);
  assert.deepEqual(
    p.central.map((g) => [g.procedure, g.message, g.count]),
    [["sites", "db timeout", 2]],
  );
  assert.equal(await code(site("a", "tok-a").problems({ site: "a", hours: 24 })), "UNAUTHORIZED");
});

test("only server errors reach the error reporter", async () => {
  const { reportTrpcError } = await import("../src/observe.ts");
  const out: Record<string, unknown>[] = [];
  const sent: string[] = [];
  const reporter = createErrorReporter({
    log: createLogger({ service: "test" }, { destination: { write: (s: string) => out.push(JSON.parse(s)) } }),
    service: "central",
    release: "test",
    dsn: "https://k@errors.example/1",
    send: async (_u, init) => {
      sent.push(init.body);
    },
  });
  reportTrpcError(reporter)({ error: new TRPCError({ code: "BAD_REQUEST" }), path: "request" });
  reportTrpcError(reporter)({ error: new TRPCError({ code: "UNAUTHORIZED" }), path: "sites" });
  reportTrpcError(reporter)({
    error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: new Error("db gone") }),
    path: "sites",
  });
  assert.equal(out.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).tags.procedure, "sites");
});

it("the dashboard reads a site's GlitchTip issues: admin only, site ids only, not configured without GlitchTip", async () => {
  assert.deepEqual(await admin().siteIssues({ site: "berlin-1" }), { configured: false });
  assert.equal(await code(admin().siteIssues({ site: "berlin-1 site:lisbon-2" })), "BAD_REQUEST");
  assert.equal(await code(site("a", "tok-a").siteIssues({ site: "a" })), "UNAUTHORIZED");
});

it("a browser error from the dashboard is stored as a central error under web, scrubbed, capped per minute, admin only", async () => {
  const sent = {
    name: "TypeError",
    message: "x is undefined for max@example.com",
    stack: "TypeError: x\n    at f (https://watch.example/assets/index.js:1:200)",
    kind: "error" as const,
  };
  assert.deepEqual(await admin().clientError(sent), { stored: true });
  let groups = (await admin().problems({ hours: 1 })).central;
  for (let i = 0; i < 20 && !groups.some((g) => g.procedure === "web"); i++) {
    await new Promise((ok) => setTimeout(ok, 50));
    groups = (await admin().problems({ hours: 1 })).central;
  }
  assert.ok(
    groups.some((g) => g.procedure === "web" && g.message === "x is undefined for [email]"),
    JSON.stringify(groups),
  );
  assert.equal(await code(site("a", "tok-a").clientError(sent)), "UNAUTHORIZED");
  const results = await Promise.all(Array.from({ length: 30 }, () => admin().clientError(sent)));
  assert.ok(results.some((x) => !x.stored));
  assert.ok(results.filter((x) => x.stored).length <= r.CLIENT_ERRORS_PER_MIN);
});
