import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { r, db, it, site, admin, code, ago, hb, useDb } from "./helpers.ts";

useDb("router_history");

const utcDay = (n: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - n));
};
const at = (n: number, hour: number) => new Date(utcDay(n).getTime() + hour * 3_600_000).toISOString();
const beats = (from: string, to: string, status: string, vary = false) => db.sql`
  INSERT INTO site_heartbeats (site_id, stream, seq, at, received_at, status, health, host)
  SELECT 'a', 'gen', (extract(epoch FROM t) / 15)::bigint, t, t + interval '1 second', ${status},
    jsonb_build_object('status', ${status}::text, 'checks', jsonb_build_object('device', jsonb_build_object('ok', true, 'latencyMs',
      CASE WHEN ${vary} THEN ((extract(epoch FROM t) / 15)::bigint % 100)::int ELSE 20 END))),
    '{"load1":0.5,"memPct":40,"diskPct":60,"uptimeS":1}'::jsonb
  FROM generate_series(${from}::timestamptz, ${to}::timestamptz - interval '15 seconds', interval '15 seconds') t`;

it("a day's uptime is ok heartbeats against the heartbeats expected; degraded and silence are not uptime", async () => {
  await beats(at(2, 0), at(1, 0), "ok", true);
  await beats(at(1, 0), at(1, 6), "degraded");
  await beats(at(1, 6), at(1, 18), "ok");
  const { days } = await admin().siteHistory({ site: "a", days: 7 });
  const [two, one] = [
    days.find((d) => d.day === at(2, 0).slice(0, 10))!,
    days.find((d) => d.day === at(1, 0).slice(0, 10))!,
  ];
  assert.deepEqual([one.beats, one.uptimePct, one.degradedPct, one.silentPct], [4320, 50, 25, 25]);
  assert.deepEqual([two.beats, two.uptimePct, two.silentPct], [5760, 100, 0]);
  assert.ok(two.device![1] > 93 && two.device![1] < 96, `p95 ${two.device![1]}`);
  assert.deepEqual(two.delay, [1, 1, 1]);
  assert.deepEqual([one.load, one.mem, one.disk], [0.5, 40, 60]);
  assert.equal(
    days.some((d) => d.day < at(2, 0).slice(0, 10)),
    false,
  );
});

it("uptime over 24 h, 7 and 30 days counts from the first heartbeat, with silence as downtime", async () => {
  await beats(at(2, 0), at(1, 0), "ok");
  const { windows } = await admin().siteHistory({ site: "a" });
  const expected = (Date.now() - utcDay(2).getTime()) / 15_000;
  assert.ok(Math.abs(windows["7d"].uptimePct! - (5760 / expected) * 100) < 0.5, `7d ${windows["7d"].uptimePct}`);
  assert.equal(windows["30d"].uptimePct, windows["7d"].uptimePct);
  assert.equal(windows["24h"].uptimePct, 0);
  assert.deepEqual(windows["7d"].device, [20, 20, 20]);
});

it("history and the 7 day series read the hourly rollups, unchanged once raw beats older than an hour are gone", async () => {
  await beats(at(3, 0), at(1, 6), "ok", true);
  await beats(at(1, 6), at(1, 12), "degraded");
  await beats(ago(1800), ago(0), "down");
  const read = async () => ({
    history: await admin().siteHistory({ site: "a" }),
    series: await admin().siteSeries({ site: "a", range: "7d" }),
  });
  const before = await read();
  await db.sql`DELETE FROM site_heartbeats WHERE at < now() - interval '1 hour'`;
  const after = await read();
  const pcts = (h: typeof before.history) => [
    ...h.days.flatMap((d) => [d.uptimePct, d.degradedPct, d.downPct, d.silentPct]),
    ...Object.values(h.windows).map((w) => w.uptimePct!),
  ];
  const rest = (v: typeof before) => JSON.stringify(v, (k, x) => (k.endsWith("Pct") && k !== "okPct" ? undefined : x));
  assert.equal(rest(after), rest(before));
  pcts(after.history).forEach((p, i) => assert.ok(Math.abs(p - pcts(before.history)[i]) < 0.01, `pct ${i} ${p}`));
  const hour = after.series.points.find((p) => p.at === at(1, 7))!;
  assert.deepEqual(
    [hour.beats, hour.okPct, hour.load, hour.mem, hour.disk, hour.deviceP95, hour.delayP95],
    [240, 0, 0.5, 40, 60, 20, 1],
  );
});

it("window uptime counts whole hours from the same boundary as the heartbeats it expects", async () => {
  const since = Math.floor((Date.now() - 86_400_000) / 3_600_000) * 3_600_000;
  await beats(new Date(since - 3_600_000).toISOString(), new Date(since + 7_200_000).toISOString(), "ok");
  const { windows } = await admin().siteHistory({ site: "a" });
  const expected = (480 * 15_000) / (Date.now() - since);
  assert.ok(
    Math.abs(windows["24h"].uptimePct! - expected * 100) < 0.01,
    `24h ${windows["24h"].uptimePct} vs ${expected * 100}`,
  );
});

it("a history time zone whose UTC offset is not whole hours is refused", () => {
  for (const tz of ["UTC", "Europe/Berlin"]) assert.equal(r.historyTz(tz), tz);
  assert.throws(() => r.historyTz("Asia/Kolkata"), /HISTORY_TZ must have a whole-hour UTC offset/);
});

it("percentiles over merged hours equal percentile_disc over the raw values rounded to 2 significant digits", async () => {
  const n = Array.from({ length: 700 }, (_, k) => k);
  const p = [0.5, 0.95, 0.99];
  const cases: [string, (number | null)[], number[]][] = [
    ["uniform 0-99", n.map((k) => (k * 7.37) % 100), n.map(() => 1)],
    ["constant", n.map(() => 20), n.map(() => 1)],
    ["empty", n.map(() => null), n.map(() => 1)],
    ["negative delay", n.map((k) => k % 100), n.map((k) => -((k * 3.1) % 240))],
  ];
  for (const [name, latency, delay] of cases) {
    await db.sql`TRUNCATE site_heartbeats, site_heartbeat_hours`;
    await db.sql`INSERT INTO site_heartbeats (site_id, stream, seq, at, received_at, status, health, host)
      SELECT 'a', 'pct', k, t, t + make_interval(secs => d), 'ok', jsonb_build_object('status', 'ok', 'checks', jsonb_strip_nulls(jsonb_build_object('device', jsonb_build_object('ok', true, 'latencyMs', l)))), '{}'
      FROM unnest(${latency}::float8[], ${delay}::float8[]) WITH ORDINALITY AS u(l, d, k), LATERAL (SELECT now() - interval '4 hours' + k * interval '15 seconds' AS t) x`;
    const [hours, raw] = await db.sql`
      SELECT hist_pct(hist_sum(device_hist), ${p}::float8[]) AS device, hist_pct(hist_sum(delay_hist), ${p}::float8[]) AS delay FROM site_heartbeat_hours
      UNION ALL SELECT percentile_disc(${p}::float8[]) WITHIN GROUP (ORDER BY hist_key((health->'checks'->'device'->>'latencyMs')::numeric)::numeric),
        percentile_disc(${p}::float8[]) WITHIN GROUP (ORDER BY hist_key(extract(epoch FROM received_at - at))::numeric) FROM site_heartbeats`;
    assert.deepEqual(hours, raw, name);
  }
});

it("migrate builds hours from raw beats once and, after older raw is gone, keeps the older hours and rebuilds the ones raw still covers", async () => {
  await beats(at(2, 0), at(1, 6.5), "ok", true);
  await beats(at(1, 6.5), at(1, 8), "degraded");
  const hours = async () => [...(await db.sql`SELECT * FROM site_heartbeat_hours ORDER BY site_id, hour`)];
  const drop = () => db.sql`DROP TRIGGER site_heartbeat_hours_add ON site_heartbeats`;
  const live = await hours();
  assert.deepEqual([live.length, live.reduce((sum, h) => sum + h.beats, 0)], [32, 5760 + 1920]);
  await drop();
  await db.sql`TRUNCATE site_heartbeat_hours`;
  for (let run = 0; run < 2; run++) {
    await db.migrate();
    assert.deepEqual(await hours(), live);
  }
  await drop();
  await db.sql`DELETE FROM site_heartbeats WHERE at < ${at(1, 3.125)}`;
  await db.sql`UPDATE site_heartbeat_hours SET beats = 0 WHERE hour = ${at(1, 5)}`;
  await beats(at(1, 8), at(1, 9), "down");
  await db.migrate();
  const after = await hours();
  assert.deepEqual([after.slice(0, -1), after.at(-1)?.down], [live, 240]);
});

it("the heartbeat feed returns only rows after the cursor, backfilled ones included", async () => {
  const stream = randomUUID();
  await site("a", "tok-a").agent.sync({
    stream,
    items: [
      { seq: 1, kind: "heartbeat", at: ago(30), source: "agent", body: hb("ok") },
      { seq: 2, kind: "heartbeat", at: ago(15), source: "agent", body: hb("degraded") },
    ],
  });
  const first = await admin().heartbeats({ site: "a" });
  assert.deepEqual(
    first.map((h) => h.status),
    ["ok", "degraded"],
  );
  await site("a", "tok-a").agent.sync({
    stream,
    items: [{ seq: 3, kind: "heartbeat", at: ago(600), source: "agent", body: hb("ok") }],
  });
  const next = await admin().heartbeats({ site: "a", after: first.at(-1)!.id });
  assert.equal(next.length, 1);
  assert.ok(next[0].delayS >= 599);
  assert.deepEqual(await admin().heartbeats({ site: "a", after: next[0].id }), []);
  assert.deepEqual(await admin().heartbeats({ site: "b" }), []);
});

it("site series bucket the stored heartbeats: average load, highest memory and disk, p95 device and delay, ok share", async () => {
  const start = new Date(Math.floor(Date.now() / 300_000) * 300_000 - 600_000).toISOString();
  const mid = new Date(Date.parse(start) + 300_000).toISOString();
  await beats(start, mid, "ok");
  await beats(mid, new Date(Date.parse(mid) + 150_000).toISOString(), "degraded");
  const series = await admin().siteSeries({ site: "a", range: "24h" });
  assert.equal(series.bucketS, 300);
  const [first, second] = series.points.filter((p) => p.at >= start);
  assert.deepEqual(
    [first.at, first.beats, first.okPct, first.load, first.mem, first.disk],
    [start, 20, 100, 0.5, 40, 60],
  );
  assert.equal(first.deviceP95, 20);
  assert.deepEqual([second.at, second.beats, second.okPct, second.deviceP95, second.delayP95], [mid, 10, 0, 20, 1]);
  assert.equal((await admin().siteSeries({ site: "a", range: "7d" })).bucketS, 3600);
  assert.equal(await code(site("a", "tok-a").siteSeries({ site: "a", range: "24h" })), "UNAUTHORIZED");
});

it("the fleet strip returns every site's heartbeats of the last 12 minutes with their delay", async () => {
  const now = Date.now();
  await beats(new Date(now - 20 * 60_000).toISOString(), new Date(now).toISOString(), "ok");
  const { now: at, sites } = await admin().fleetBeats();
  const a = sites.a!;
  assert.ok(Math.abs(Date.parse(at) - now) < 5000);
  assert.ok(Math.abs(a.length - 48) <= 1, `${a.length} beats`);
  assert.ok(a.every((b) => Date.parse(b.at) > now - 12 * 60_000 - 1000));
  assert.deepEqual([a[0]!.status, a[0]!.delayS], ["ok", 1]);
});
