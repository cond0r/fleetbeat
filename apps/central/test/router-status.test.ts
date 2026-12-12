import assert from "node:assert/strict";
import { r, db, o, it, traceId, log, site, admin, code, useDb } from "./helpers.ts";

useDb("router_status");

it("central slow-db sleeps the asked seconds, one at a time, and shows in simulate's p95", async () => {
  process.env.SIMULATE = "slow-db";
  const started = Date.now();
  const first = admin().simulate({ central: true, kind: "slow-db", seconds: 2 });
  for (let i = 0; i < 40 && !(await db.sql`SELECT id FROM audit`).length; i++)
    await new Promise((ok) => setTimeout(ok, 25));
  assert.equal(await code(admin().simulate({ central: true, kind: "slow-db", seconds: 1 })), "CONFLICT");
  await first;
  assert.ok(Date.now() - started >= 2000);
  const p95 = (await admin().centralStatus()).procedures.find((p) => p.procedure === "simulate")?.p95Ms ?? 0;
  assert.ok(p95 >= 2000, `p95 ${p95}`);
});

it("central error is a server error stored under simulate with its ref, only when central's SIMULATE lists it", async () => {
  const { centralKinds } = await import("../src/simulate.ts");
  const caller = r.appRouter.createCaller(
    { admin: true, actor: "dr-test", traceId, log },
    { onError: o.reportTrpcError(o.errors) },
  );
  process.env.SIMULATE = "slow-db";
  assert.equal(await code(caller.simulate({ central: true, kind: "error" })), "PRECONDITION_FAILED");
  assert.deepEqual((await caller.centralStatus()).simulate, ["slow-db"]);
  process.env.SIMULATE = "error";
  assert.equal(await code(caller.simulate({ central: true, kind: "error" })), "INTERNAL_SERVER_ERROR");
  const trail = await db.sql<
    { id: string; actor: string; trace_id: string }[]
  >`SELECT id, actor, trace_id FROM audit WHERE action = 'simulate.requested' AND site_id IS NULL`;
  assert.deepEqual(
    trail.map((a) => [a.actor, a.trace_id]),
    [["dr-test", traceId]],
  );
  let stored = await db.sql`SELECT procedure, message FROM central_errors`;
  for (let i = 0; i < 20 && !stored.length; i++) {
    await new Promise((ok) => setTimeout(ok, 50));
    stored = await db.sql`SELECT procedure, message FROM central_errors`;
  }
  assert.deepEqual([...stored], [{ procedure: "simulate", message: `simulated error ref=${trail[0].id}` }]);
  assert.throws(() => centralKinds("error,drop-db"), /drop-db/);
});

it("central reports its own calls per procedure: count, failures and p95, from a rolling window", async () => {
  const { recordCall } = await import("../src/observe.ts");
  for (let i = 1; i <= 20; i++) recordCall("sites", i / 1000, true);
  recordCall("sites", 0.5, false);
  const s = await admin().centralStatus();
  const sites = s.procedures.find((p) => p.procedure === "sites")!;
  assert.ok(sites.calls >= 21);
  assert.ok(sites.failures >= 1);
  assert.ok(sites.p95Ms >= 20, `p95 ${sites.p95Ms}`);
  assert.equal(s.windowS, 600);
  assert.ok(s.uptimeS >= 0);
  assert.equal(s.outside.configured, false);
  assert.equal(s.loki, false);
  assert.deepEqual(s.links, []);
  assert.equal(await code(site("a", "tok-a").centralStatus()), "UNAUTHORIZED");
});

it("a visitor reads central's status without the tool links or the simulate kinds", async () => {
  Object.assign(process.env, { LINK_GRAFANA: "https://grafana.example" });
  const visitor = await r.appRouter.createCaller({ admin: false, traceId, log }).centralStatus();
  const signedIn = await admin().centralStatus();
  assert.deepEqual([visitor.links, visitor.simulate], [[], []]);
  assert.ok(signedIn.links.length > 0);
});
