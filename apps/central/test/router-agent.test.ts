import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { r, db, it, traceId, lines, log, site, admin, code, metric, hb, useDb } from "./helpers.ts";

useDb("router_agent");

it("an agent with a wrong, missing or unknown token is refused", async () => {
  assert.equal(await code(site("a", "tok-b").agent.poll()), "UNAUTHORIZED");
  assert.equal(await code(site("a").agent.poll()), "UNAUTHORIZED");
  assert.equal(await code(site("nope", "tok-a").agent.poll()), "UNAUTHORIZED");
  assert.equal(await code(site("a", "tok-a").agent.poll()), "ok");
});

it("admin routes need the admin token and a named person", async () => {
  assert.equal(
    await code(r.appRouter.createCaller({ admin: false, actor: "x", traceId, log }).commands({ site: "a" })),
    "UNAUTHORIZED",
  );
  assert.equal(
    await code(r.appRouter.createCaller({ admin: true, traceId, log }).commands({ site: "a" })),
    "UNAUTHORIZED",
  );
  assert.equal(await code(site("a", "tok-a").sites()), "UNAUTHORIZED");
  assert.equal(await code(site("a", "tok-a").siteHistory({ site: "a" })), "UNAUTHORIZED");
  assert.equal(await code(site("a", "tok-a").heartbeats({ site: "a" })), "UNAUTHORIZED");
});

type Call = [string, (c: ReturnType<typeof admin>) => Promise<unknown>];
const viewerCalls: Call[] = [
  ["sites", (c) => c.sites()],
  ["siteHistory", (c) => c.siteHistory({ site: "a" })],
  ["siteMetrics", (c) => c.siteMetrics({ site: "a" })],
  ["siteSeries", (c) => c.siteSeries({ site: "a", range: "24h" })],
  ["centralStatus", (c) => c.centralStatus()],
  ["heartbeats", (c) => c.heartbeats({ site: "a" })],
  ["fleetBeats", (c) => c.fleetBeats()],
  ["scenarioRuns", (c) => c.scenarioRuns()],
  ["audit", (c) => c.audit()],
];
const adminCalls: Call[] = [
  ["commands", (c) => c.commands({ site: "a" })],
  ["siteLogs", (c) => c.siteLogs({ site: "a" })],
  ["problems", (c) => c.problems({})],
  ["siteIssues", (c) => c.siteIssues({ site: "a" })],
  ["siteErrorTraces", (c) => c.siteErrorTraces({ site: "a" })],
  ["trace", (c) => c.trace({ traceId: "a".repeat(32) })],
  ["clientError", (c) => c.clientError({ name: "E", message: "m", kind: "error" })],
  ["request", (c) => c.request({ site: "a", kind: "restart", target: "appserver" })],
  ["simulate", (c) => c.simulate({ sites: ["a"], kind: "crash" })],
  ["scenarioStart", (c) => c.scenarioStart({ site: "a", scenario: "recovery" })],
  ["scenarioCancel", (c) => c.scenarioCancel({ id: 1 })],
];
const agentCalls: Call[] = [
  ["agent.heartbeat", (c) => c.agent.heartbeat(JSON.parse(hb("ok")))],
  ["agent.sync", (c) => c.agent.sync({ stream: randomUUID(), items: [] })],
  ["agent.poll", (c) => c.agent.poll()],
  ["agent.result", (c) => c.agent.result({ id: 1, ok: true, output: "" })],
];

it("every admin procedure refuses a site token and no token; read procedures serve no token but refuse a site token; agent procedures refuse the admin token", async () => {
  assert.deepEqual(
    [...viewerCalls, ...adminCalls, ...agentCalls].map(([path]) => path).sort(),
    Object.keys(r.appRouter._def.procedures).sort(),
  );
  const none = r.appRouter.createCaller({ admin: false, traceId, log });
  for (const [path, call] of adminCalls)
    for (const caller of [site("a", "tok-a"), none]) assert.equal(await code(call(caller)), "UNAUTHORIZED", path);
  for (const [path, call] of viewerCalls) {
    assert.equal(await code(call(site("a", "tok-a"))), "UNAUTHORIZED", path);
    assert.equal(await code(call(none)), "ok", path);
  }
  for (const [path, call] of agentCalls) assert.equal(await code(call(admin())), "UNAUTHORIZED", path);
  assert.equal((await db.sql`SELECT id FROM commands`).length + (await db.sql`SELECT id FROM audit`).length, 0);
});

it("a site never sees or finishes another site's command", async () => {
  const { id } = await admin().request({ site: "b", kind: "restart", target: "appserver" });
  assert.deepEqual(await site("a", "tok-a").agent.poll(), []);
  await site("b", "tok-b").agent.poll();
  assert.equal(await code(site("a", "tok-a").agent.result({ id, ok: true, output: "fake" })), "NOT_FOUND");
  const [row] = await db.sql<{ status: string }[]>`SELECT status FROM commands WHERE id = ${id}`;
  assert.equal(row.status, "running");
});

it("a picked command whose result never arrives expires, and a late result is refused", async () => {
  const { id } = await admin().request({ site: "a", kind: "restart", target: "appserver" });
  await site("a", "tok-a").agent.poll();
  await db.sql`UPDATE commands SET picked_at = now() - interval '11 minutes' WHERE id = ${id}`;
  await site("a", "tok-a").agent.poll();
  const [row] = await db.sql<{ status: string }[]>`SELECT status FROM commands WHERE id = ${id}`;
  assert.equal(row.status, "expired");
  assert.equal(await code(site("a", "tok-a").agent.result({ id, ok: true, output: "late" })), "NOT_FOUND");
});

it("a result with another trace does not finish the command, and one without a trace finishes only an untraced command", async () => {
  const { id } = await admin().request({ site: "a", kind: "restart", target: "appserver" });
  await site("a", "tok-a").agent.poll();
  for (const other of ["1".repeat(32), null, undefined])
    assert.equal(
      await code(site("a", "tok-a").agent.result({ id, ok: true, output: "stale", traceId: other })),
      "NOT_FOUND",
    );
  await db.sql`UPDATE commands SET trace_id = NULL WHERE id = ${id}`;
  await site("a", "tok-a").agent.result({ id, ok: true, output: "from an older agent" });
  const [row] = await db.sql<
    { status: string; output: string }[]
  >`SELECT status, output FROM commands WHERE id = ${id}`;
  assert.deepEqual([row.status, row.output], ["done", "from an older agent"]);
});

it("command output with a NUL character or an email is stored scrubbed and the command still ends done", async () => {
  const { id } = await admin().request({ site: "a", kind: "restart", target: "appserver" });
  await site("a", "tok-a").agent.poll();
  await site("a", "tok-a").agent.result({ id, ok: true, output: "disk\u0000 ok, owner max@example.com", traceId });
  const [row] = await db.sql<
    { status: string; output: string }[]
  >`SELECT status, output FROM commands WHERE id = ${id}`;
  assert.deepEqual([row.status, row.output], ["done", "disk ok, owner [email]"]);
});

it("every procedure writes one log line and one histogram entry, agent chatter at debug", async () => {
  const count = /fb_procedure_duration_seconds_count\{procedure="sites",type="query",ok="true"\} (\d+)/;
  const before = await metric(count);
  await admin().sites();
  await site("a", "tok-a").agent.poll();
  await code(site("a", "tok-b").agent.poll());
  const trpc = lines.filter((l) => l.event === "trpc").map((l) => [l.procedure, l.level, l.ok]);
  assert.deepEqual(trpc, [
    ["sites", 30, true],
    ["agent.poll", 20, true],
    ["agent.poll", 40, false],
  ]);
  assert.equal(await metric(count), before + 1);
});
