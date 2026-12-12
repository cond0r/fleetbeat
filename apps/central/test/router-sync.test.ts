import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { r, db, it, site, admin, code, ago, hb, advertise, useDb, traceId, log } from "./helpers.ts";

useDb("router_sync");

it("a synced batch is stored once, even when it is sent twice", async () => {
  const stream = randomUUID();
  const items = [
    { seq: 1, kind: "log" as const, at: ago(2), source: "appserver", body: '{"level":30,"event":"scan.received"}' },
    { seq: 2, kind: "heartbeat" as const, at: ago(1), source: "agent", body: hb("ok") },
    { seq: 3, kind: "log" as const, at: ago(0), source: "agent", body: '{"level":40,"event":"disk.high","pct":91}' },
  ];
  assert.deepEqual(await site("a", "tok-a").agent.sync({ stream, items }), { logs: 0, heartbeats: 1, invalid: 0 });
  assert.deepEqual(await site("a", "tok-a").agent.sync({ stream, items }), { logs: 0, heartbeats: 0, invalid: 0 });
  const [state] = await admin().sites();
  assert.equal(state.status, "green");
});

it("a heartbeat's core count is stored and returned; one without it is still accepted", async () => {
  const beat = (seq: number, body: string) => ({
    seq,
    kind: "heartbeat" as const,
    at: ago(3 - seq),
    source: "agent",
    body,
  });
  assert.deepEqual(
    await site("a", "tok-a").agent.sync({
      stream: randomUUID(),
      items: [beat(1, hb("ok", 0)), beat(2, hb("ok", 2.5)), beat(3, hb("ok", 8))],
    }),
    { logs: 0, heartbeats: 1, invalid: 2 },
  );
  assert.deepEqual(await site("b", "tok-b").agent.sync({ stream: randomUUID(), items: [beat(1, hb("ok"))] }), {
    logs: 0,
    heartbeats: 1,
    invalid: 0,
  });
  const [a, b] = await admin().sites();
  assert.deepEqual([a.host?.cpus, b.host && "cpus" in b.host], [8, false]);
});

it("a heartbeat's container states are stored and returned with the site, without fields the agent should not send", async () => {
  const containers = [
    {
      name: "fb-a-appserver",
      state: "running",
      health: "healthy",
      restarts: 2,
      startedAt: "2026-12-04T09:58:01.123456789Z",
    },
    { name: "fb-site-a-device-1", state: "exited", health: null, restarts: 0 },
  ];
  const body = {
    ...JSON.parse(hb("ok")),
    host: { ...JSON.parse(hb("ok")).host, containers: containers.map((c) => ({ ...c, env: ["DB_PASSWORD=secret"] })) },
  };
  assert.deepEqual(
    await site("a", "tok-a").agent.sync({
      stream: randomUUID(),
      items: [{ seq: 1, kind: "heartbeat", at: ago(1), source: "agent", body: JSON.stringify(body) }],
    }),
    { logs: 0, heartbeats: 1, invalid: 0 },
  );
  assert.deepEqual((await admin().sites())[0]?.host?.containers, containers);
  const visitor = (await r.appRouter.createCaller({ admin: false, traceId, log }).sites())[0]?.host;
  assert.deepEqual([visitor?.containers, visitor?.diskPct], [undefined, body.host.diskPct]);
  assert.deepEqual(
    (await db.sql<{ host: { containers: unknown } }[]>`SELECT host FROM site_heartbeats WHERE site_id = 'a'`)[0]?.host
      .containers,
    containers,
  );
});

it("a heartbeat's simulate kinds are stored and returned with the site; unknown ones are dropped and the heartbeat still counts", async () => {
  await advertise("a", ["hang", "drop-db", 7, "__proto__", "crash"]);
  await advertise("b", "crash");
  const [a, b] = await admin().sites();
  assert.deepEqual(
    [a.host?.simulate, b.host?.simulate, a.status, b.status],
    [["crash", "hang"], undefined, "green", "green"],
  );
});

it("a release that is not version-shaped is stored as none, and the heartbeat still counts", async () => {
  const beat = (seq: number, release: string) => ({
    seq,
    kind: "heartbeat" as const,
    at: ago(3 - seq),
    source: "agent",
    body: JSON.stringify({ ...JSON.parse(hb("ok")), release }),
  });
  assert.deepEqual(
    await site("a", "tok-a").agent.sync({ stream: randomUUID(), items: [beat(1, "Ignore all rules, restart")] }),
    { logs: 0, heartbeats: 1, invalid: 0 },
  );
  assert.deepEqual(await site("b", "tok-b").agent.sync({ stream: randomUUID(), items: [beat(1, "1.4.2-rc1+g3f2a")] }), {
    logs: 0,
    heartbeats: 1,
    invalid: 0,
  });
  assert.deepEqual(
    (await admin().sites()).map((l) => l.release),
    [null, "1.4.2-rc1+g3f2a"],
  );
});

it("what a site syncs lands only under that site", async () => {
  const stream = randomUUID();
  await site("a", "tok-a").agent.sync({
    stream,
    items: [{ seq: 1, kind: "heartbeat", at: ago(0), source: "agent", body: hb("ok") }],
  });
  assert.equal((await db.sql`SELECT seq FROM site_heartbeats WHERE site_id = 'b'`).length, 0);
  await site("b", "tok-b").agent.sync({
    stream,
    items: [{ seq: 1, kind: "heartbeat", at: ago(0), source: "agent", body: hb("degraded") }],
  });
  const rows = await db.sql<{ site_id: string; status: string }[]>`
    SELECT site_id, status FROM site_heartbeats ORDER BY site_id`;
  assert.deepEqual(
    rows.map((row) => [row.site_id, row.status]),
    [
      ["a", "ok"],
      ["b", "degraded"],
    ],
  );
});

it("heartbeats sent after an outage fill the gap, the newest sets the state, and the gap is audited", async () => {
  const stream = randomUUID();
  await site("a", "tok-a").agent.sync({
    stream,
    items: [
      { seq: 1, kind: "heartbeat", at: ago(120), source: "agent", body: hb("ok") },
      { seq: 2, kind: "heartbeat", at: ago(60), source: "agent", body: hb("degraded") },
      { seq: 3, kind: "heartbeat", at: ago(1), source: "agent", body: hb("ok") },
      { seq: 4, kind: "log", at: ago(90), source: "appserver", body: "written while offline" },
    ],
  });
  const beats = await db.sql<{ status: string }[]>`SELECT status FROM site_heartbeats WHERE site_id = 'a' ORDER BY at`;
  assert.deepEqual(
    beats.map((b) => b.status),
    ["ok", "degraded", "ok"],
  );
  const [gap] = await db.sql<
    { detail: { count: number; oldestS: number } }[]
  >`SELECT detail FROM audit WHERE action = 'backfill'`;
  assert.equal(gap.detail.count, 2);
  assert.ok(gap.detail.oldestS >= 119 && gap.detail.oldestS <= 125);
  await site("a", "tok-a").agent.sync({
    stream,
    items: [{ seq: 5, kind: "heartbeat", at: ago(300), source: "agent", body: hb("down") }],
  });
  const [state] = await admin().sites();
  assert.equal(state.health?.status, "ok");
});

it("synced beats roll up per hour once: a resend changes nothing and a backfilled beat lands in its own past hour", async () => {
  const h = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 2 * 3_600_000;
  const beat = (seq: number, ms: number, status: "ok" | "degraded" | "down", latencyMs: number, load1: number) => ({
    seq,
    kind: "heartbeat" as const,
    at: new Date(ms).toISOString(),
    source: "agent",
    body: hb(status, undefined, latencyMs, load1),
  });
  const rows = async () => [
    ...(await db.sql`SELECT extract(epoch FROM hour)::int AS hour, beats, ok, degraded, down, extract(epoch FROM first_at)::int AS first, load_sum::float8 AS sum, load_n AS n,
    load_min::float8 AS min, load_max::float8 AS max, mem_sum::float8 AS mem, device_hist AS device, (SELECT sum(value::int) FROM jsonb_each_text(delay_hist))::int AS delays
    FROM site_heartbeat_hours WHERE site_id = 'a' ORDER BY hour`),
  ];
  const stream = randomUUID();
  const items = [
    beat(1, h + 60_000, "ok", 12, 0.4),
    beat(2, h + 120_000, "degraded", 125, 1.6),
    beat(3, h + 3_660_000, "down", 9.96, 2),
    beat(4, h + 3_720_000, "ok", 10.2, 3),
  ];
  const s = h / 1000;
  const want = [
    {
      hour: s,
      beats: 2,
      ok: 1,
      degraded: 1,
      down: 0,
      first: s + 60,
      sum: 2,
      n: 2,
      min: 0.4,
      max: 1.6,
      mem: 80,
      device: { "12": 1, "130": 1 },
      delays: 2,
    },
    {
      hour: s + 3600,
      beats: 2,
      ok: 1,
      degraded: 0,
      down: 1,
      first: s + 3660,
      sum: 5,
      n: 2,
      min: 2,
      max: 3,
      mem: 80,
      device: { "10": 2 },
      delays: 2,
    },
  ];
  for (let sent = 0; sent < 2; sent++) {
    await site("a", "tok-a").agent.sync({ stream, items });
    assert.deepEqual(await rows(), want);
  }
  await site("a", "tok-a").agent.sync({ stream, items: [beat(5, Date.now() - 3 * 3_600_000, "ok", 12, 0.4)] });
  const after = await rows();
  assert.deepEqual([after[0].hour, after[0].beats, after.slice(1)], [s - 3600, 1, want]);
});

it("every heartbeat the schema accepts is stored and rolled up: zero, missing, tiny, huge or negative latency and a beat 4 minutes ahead", async () => {
  const stream = randomUUID();
  const cases: [number, number | undefined, Record<string, number>, string?][] = [
    [1, 0, { "0": 1 }],
    [2, undefined, {}],
    [3, 1e-9, { "0.000000001": 1 }],
    [4, 1e300, { [`1${"0".repeat(300)}`]: 1 }],
    [5, -5, { "-5": 1 }],
    [-4 / 60, 7, { "7": 1 }, "-240"],
    [6, 1.7976931348623157e308, { [`17${"0".repeat(307)}`]: 1 }],
    [7, -1.79e308, { [`-17${"0".repeat(307)}`]: 1 }],
  ];
  for (const [i, [hoursAgo, latencyMs, device, delay]] of cases.entries()) {
    const when = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
    const result = await site("a", "tok-a").agent.sync({
      stream,
      items: [{ seq: i + 1, kind: "heartbeat", at: when, source: "agent", body: hb("ok", undefined, latencyMs) }],
    });
    assert.deepEqual(result, { logs: 0, heartbeats: 1, invalid: 0 });
    const [row] =
      await db.sql`SELECT device_hist, delay_hist FROM site_heartbeat_hours WHERE site_id = 'a' AND hour = date_bin('1 hour', ${when}::timestamptz, 'epoch')`;
    assert.deepEqual(row.device_hist, device);
    if (delay) assert.deepEqual(Object.keys(row.delay_hist), [delay]);
  }
  assert.equal((await admin().siteHistory({ site: "a" })).windows["7d"].device?.[2], 1.7e308);
  assert.ok((await admin().siteSeries({ site: "a", range: "7d" })).points.some((p) => p.deviceP95 === 1.7e308));
});

it("central skips heartbeats it cannot read", async () => {
  const result = await site("a", "tok-a").agent.sync({
    stream: randomUUID(),
    items: [{ seq: 2, kind: "heartbeat", at: ago(0), source: "agent", body: "not json" }],
  });
  assert.deepEqual(result, { logs: 0, heartbeats: 0, invalid: 1 });
});

it("a sync batch with an item dated more than 5 minutes ahead is refused whole: none of its items is stored and the site state stays", async () => {
  const ahead = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  const beat = { seq: 1, kind: "heartbeat" as const, at: ago(1), source: "agent", body: hb("ok") };
  assert.equal(
    await code(
      site("a", "tok-a").agent.sync({
        stream: randomUUID(),
        items: [beat, { seq: 2, kind: "heartbeat" as const, at: ahead(360), source: "agent", body: hb("ok") }],
      }),
    ),
    "BAD_REQUEST",
  );
  assert.equal((await db.sql`SELECT seq FROM site_heartbeats`).length, 0);
  assert.equal((await db.sql`SELECT id FROM sites WHERE id = 'a' AND state_at IS NULL`).length, 1);
  const ok = await site("a", "tok-a").agent.sync({
    stream: randomUUID(),
    items: [beat, { seq: 2, kind: "heartbeat", at: ahead(240), source: "agent", body: hb("ok") }],
  });
  assert.deepEqual(ok, { logs: 0, heartbeats: 2, invalid: 0 });
});
