import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, it, traceId, site, admin, code, metric, ago, advertise, useDb } from "./helpers.ts";

useDb("router_commands");

it("a command for an unknown site is refused and stores nothing", async () => {
  assert.equal(await code(admin().request({ site: "nope", kind: "restart", target: "appserver" })), "NOT_FOUND");
  assert.equal((await db.sql`SELECT id FROM commands`).length, 0);
});

it("a command runs from request to done, audited with the person and the trace id", async () => {
  const before = await metric(/fb_commands_finished_total\{kind="restart",result="done"\} (\d+)/);
  const { id } = await admin().request({ site: "a", kind: "restart", target: "appserver" });
  const [picked] = await site("a", "tok-a").agent.poll();
  assert.equal(picked.id, id);
  assert.equal(picked.traceId, traceId);
  await site("a", "tok-a").agent.result({ id, ok: true, output: "release 1.4.2", traceId: picked.traceId });
  const [row] = await db.sql<{ status: string }[]>`SELECT status FROM commands WHERE id = ${id}`;
  assert.equal(row.status, "done");
  const trail = await db.sql<
    { actor: string; action: string; trace_id: string }[]
  >`SELECT actor, action, trace_id FROM audit ORDER BY id`;
  assert.deepEqual(
    trail.map((a) => [a.actor, a.action, a.trace_id]),
    [
      ["dr-test", "command.requested", traceId],
      ["agent", "command.picked", traceId],
      ["agent", "command.done", traceId],
    ],
  );
  assert.equal(await metric(/fb_commands_finished_total\{kind="restart",result="done"\} (\d+)/), before + 1);
});

it("a simulate request stores one command per opted-in site, duplicates once, audited with the person and trace id; each site polls only its own", async () => {
  await advertise("a", ["crash", "link-cut"]);
  await advertise("b", ["link-cut"]);
  const sent = await admin().simulate({ sites: ["a", "b", "a"], kind: "link-cut", minutes: 3 });
  assert.ok("commands" in sent);
  const ids = Object.fromEntries(sent.commands.map((c) => [c.site, c.id]));
  assert.deepEqual(Object.keys(ids).sort(), ["a", "b"]);
  const trail = await db.sql<{ actor: string; site_id: string; detail: { commandId: number }; trace_id: string }[]>`
    SELECT actor, site_id, detail, trace_id FROM audit WHERE action = 'simulate.requested' ORDER BY site_id`;
  assert.deepEqual(
    trail.map((a) => [a.actor, a.site_id, a.detail.commandId, a.trace_id]),
    [
      ["dr-test", "a", ids.a, traceId],
      ["dr-test", "b", ids.b, traceId],
    ],
  );
  assert.deepEqual(await site("a", "tok-a").agent.poll(), [
    { id: ids.a, kind: "simulate", target: "link-cut", minutes: 3, traceId },
  ]);
  assert.deepEqual(
    (await site("b", "tok-b").agent.poll()).map((c) => c.id),
    [ids.b],
  );
});

it("a kind a site does not advertise, or an unknown site, is refused and stores nothing; reset needs any advertised kind", async () => {
  await advertise("a", ["crash", "hang"]);
  await advertise("b", []);
  const refused: [string, () => Promise<unknown>, string][] = [
    ["b does not list crash", () => admin().simulate({ sites: ["a", "b"], kind: "crash" }), "PRECONDITION_FAILED"],
    ["a does not list error", () => admin().simulate({ sites: ["a"], kind: "error" }), "PRECONDITION_FAILED"],
    ["reset on a site listing nothing", () => admin().simulate({ sites: ["b"], kind: "reset" }), "PRECONDITION_FAILED"],
    ["unknown site", () => admin().simulate({ sites: ["a", "nope"], kind: "crash" }), "NOT_FOUND"],
    ["quoted site id", () => admin().simulate({ sites: ["a", "a' OR '1'='1"], kind: "crash" }), "NOT_FOUND"],
    [
      "recovery on a site without stuck-queue",
      () => admin().scenarioStart({ site: "a", scenario: "recovery" }),
      "PRECONDITION_FAILED",
    ],
    [
      "outage on a site listing nothing",
      () => admin().scenarioStart({ site: "b", scenario: "outage" }),
      "PRECONDITION_FAILED",
    ],
  ];
  for (const [name, call, expected] of refused) assert.equal(await code(call()), expected, name);
  assert.equal(
    (await db.sql`SELECT id FROM commands`).length +
      (await db.sql`SELECT id FROM audit WHERE action LIKE '%.requested' OR action = 'scenario.started'`).length +
      (await db.sql`SELECT id FROM scenario_runs`).length,
    0,
  );
  assert.equal(await code(admin().simulate({ sites: ["a"], kind: "reset" })), "ok");
});

it("payloads outside the schema are refused with BAD_REQUEST and store nothing", async () => {
  const item = { seq: 1, kind: "log" as const, at: ago(0), source: "agent", body: "x" };
  const refused: [string, () => Promise<unknown>][] = [
    ["restart target 'x; id'", () => admin().request({ site: "a", kind: "restart", target: "x; id" })],
    ["kind '__proto__'", () => admin().request({ site: "a", kind: "__proto__" } as never)],
    ..."logs diagnostics"
      .split(" ")
      .map((kind): [string, () => Promise<unknown>] => [
        `kind '${kind}'`,
        () => admin().request({ site: "a", kind, target: "appserver", minutes: 15 } as never),
      ]),
    ...[
      { sites: ["a"], kind: "__proto__" },
      { sites: ["a"], kind: "link-cut" },
      { sites: ["a"], kind: "link-cut", minutes: 11 },
      { sites: ["a"], kind: "crash", minutes: 1 },
      { sites: [], kind: "crash" },
      { sites: Array.from({ length: 21 }, (_, i) => `l${i}`), kind: "crash" },
      { central: true, kind: "slow-db", seconds: 6 },
      { central: true, kind: "slow-db" },
      { central: true, kind: "error", seconds: 1 },
      { central: false, kind: "error" },
    ].map((input): [string, () => Promise<unknown>] => [
      `simulate ${JSON.stringify(input).slice(0, 80)}`,
      () => admin().simulate(input as never),
    ]),
    ...[
      { site: "a", scenario: "__proto__" },
      { site: "", scenario: "recovery" },
      { site: "x".repeat(41), scenario: "recovery" },
    ].map((input): [string, () => Promise<unknown>] => [
      `scenarioStart ${JSON.stringify(input)}`,
      () => admin().scenarioStart(input as never),
    ]),
    ["scenarioCancel id 0", () => admin().scenarioCancel({ id: 0 })],
    ["scenarioCancel id '1 OR 1=1'", () => admin().scenarioCancel({ id: "1 OR 1=1" } as never)],
    ["scenarioRuns site 5", () => admin().scenarioRuns({ site: 5 } as never)],
    ["non-uuid stream", () => site("a", "tok-a").agent.sync({ stream: "../a", items: [item] })],
    [
      "line body over 8000 chars",
      () => site("a", "tok-a").agent.sync({ stream: randomUUID(), items: [{ ...item, body: "x".repeat(8001) }] }),
    ],
    [
      "batch over 1000 items",
      () =>
        site("a", "tok-a").agent.sync({
          stream: randomUUID(),
          items: Array.from({ length: 1001 }, (_, i) => ({ ...item, seq: i + 1 })),
        }),
    ],
  ];
  for (const [name, call] of refused) assert.equal(await code(call()), "BAD_REQUEST", name);
  assert.equal((await db.sql`SELECT id FROM commands UNION ALL SELECT id FROM scenario_runs`).length, 0);
});

it("one site's audit is its own newest 50 rows, however busy the rest of the fleet is", async () => {
  await db.sql`INSERT INTO audit (actor, site_id, action) VALUES ('agent', 'a', 'health.changed')`;
  await db.sql`INSERT INTO audit (actor, site_id, action) SELECT 'agent', 'b', 'backfill' FROM generate_series(1, 60)`;
  assert.equal(
    (await admin().audit()).some((r) => r.site_id === "a"),
    false,
  );
  const own = await admin().audit({ site: "a" });
  assert.deepEqual(
    own.map((r) => [r.site_id, r.action]),
    [["a", "health.changed"]],
  );
  assert.equal((await admin().audit({ site: "b" })).length, 50);
});
