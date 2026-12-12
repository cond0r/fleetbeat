import { z } from "zod";
import { sql } from "../db.ts";
import { viewerProcedure } from "../trpc.ts";
import { ttlCache, VISITOR_TTL_MS } from "../cache.ts";

export const HEARTBEAT_S = 15;

export const historyTz = (tz: string) => {
  const format = new Intl.DateTimeFormat("en", { timeZone: tz, timeZoneName: "longOffset" });
  const offsets = [0, 6].map(
    (month) =>
      format
        .formatToParts(new Date(Date.UTC(new Date().getUTCFullYear(), month, 15)))
        .find((p) => p.type === "timeZoneName")?.value ?? "",
  );
  if (!offsets.every((o) => /^GMT([+-]\d\d:00)?$/.test(o))) {
    throw new Error(`HISTORY_TZ must have a whole-hour UTC offset, got "${tz}"`);
  }
  return tz;
};

const TZ = historyTz(process.env.HISTORY_TZ ?? "Europe/Berlin");
const pct = (n: number) => Math.round(n * 10_000) / 100;

type Spread = [number, number, number] | null;
type Window = "24h" | "7d" | "30d";
type DayRow = {
  day: string;
  beats: number;
  ok: number;
  degraded: number;
  down: number;
  expected: number;
  device: Spread;
  delay: Spread;
  load: number | null;
  mem: number | null;
  disk: number | null;
};
type WindowRow = { name: Window; ok: number; expected: number | null; device: Spread; delay: Spread };
type Point = {
  at: Date;
  beats: number;
  ok: number;
  load: number | null;
  mem: number | null;
  disk: number | null;
  device: number | null;
  delay: number | null;
};
type HeartbeatRow = {
  id: string;
  at: Date;
  status: string;
  device: number | null;
  delay: number;
  load: number | null;
  mem: number | null;
  disk: number | null;
};

const dayRows = (site: string, days: number) => sql<DayRow[]>`
  WITH first AS (SELECT min(first_at) AS at FROM site_heartbeat_hours WHERE site_id = ${site}),
  d AS (
    SELECT (hour AT TIME ZONE ${TZ})::date AS day, beats, ok, degraded, down, load_sum, load_n, mem_max, disk_max,
      device_hist, delay_hist
    FROM site_heartbeat_hours
    WHERE site_id = ${site} AND hour >= date_bin('1 hour', now() - make_interval(days => ${days}), 'epoch')
  )
  SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(beats)::int AS beats, sum(ok)::int AS ok,
    sum(degraded)::int AS degraded, sum(down)::int AS down,
    greatest(1, extract(epoch FROM least(((day + 1)::timestamp AT TIME ZONE ${TZ}), now())
      - greatest(day::timestamp AT TIME ZONE ${TZ}, (SELECT at FROM first))) / ${HEARTBEAT_S})::float8 AS expected,
    hist_pct(hist_sum(device_hist), ARRAY[0.5, 0.95, 0.99])::float8[] AS device,
    hist_pct(hist_sum(delay_hist), ARRAY[0.5, 0.95, 0.99])::float8[] AS delay,
    (sum(load_sum) / nullif(sum(load_n), 0))::float8 AS load, max(mem_max)::float8 AS mem, max(disk_max)::float8 AS disk
  FROM d GROUP BY day ORDER BY day`;

const windowRows = (site: string) => sql<WindowRow[]>`
  WITH first AS (SELECT min(first_at) AS at FROM site_heartbeat_hours WHERE site_id = ${site}),
  w AS (
    SELECT name, days, date_bin('1 hour', now() - make_interval(days => days), 'epoch') AS since
    FROM (VALUES ('24h', 1), ('7d', 7), ('30d', 30)) AS v(name, days)
  )
  SELECT w.name, coalesce(sum(h.ok), 0)::int AS ok,
    extract(epoch FROM now() - greatest(w.since, (SELECT at FROM first)))::float8 / ${HEARTBEAT_S} AS expected,
    hist_pct(hist_sum(h.device_hist), ARRAY[0.5, 0.95, 0.99])::float8[] AS device,
    hist_pct(hist_sum(h.delay_hist), ARRAY[0.5, 0.95, 0.99])::float8[] AS delay
  FROM w LEFT JOIN site_heartbeat_hours h ON h.site_id = ${site} AND h.hour >= w.since
  GROUP BY w.name, w.days, w.since ORDER BY w.days`;

const dayView = (d: DayRow) => ({
  day: d.day,
  beats: d.beats,
  uptimePct: pct(Math.min(1, d.ok / d.expected)),
  degradedPct: pct(d.degraded / d.expected),
  downPct: pct(d.down / d.expected),
  silentPct: pct(Math.max(0, d.expected - d.beats) / d.expected),
  device: d.device,
  delay: d.delay,
  load: d.load,
  mem: d.mem,
  disk: d.disk,
});

const windowView = (w: WindowRow) => ({
  uptimePct: w.expected ? pct(Math.min(1, w.ok / w.expected)) : null,
  device: w.device,
  delay: w.delay,
});

const siteHistory = viewerProcedure
  .input(z.object({ site: z.string(), days: z.number().int().min(1).max(90).default(90) }))
  .query(async ({ input }) => {
    const days = await dayRows(input.site, input.days);
    const windows = await windowRows(input.site);
    return {
      days: days.map(dayView),
      windows: Object.fromEntries(windows.map((w) => [w.name, windowView(w)])) as Record<
        Window,
        ReturnType<typeof windowView>
      >,
    };
  });

const recentPoints = (site: string, bucketS: number) => sql<Point[]>`
  SELECT date_bin(make_interval(secs => ${bucketS}), at, 'epoch'::timestamptz) AS at, count(*)::int AS beats,
    count(*) FILTER (WHERE status = 'ok')::int AS ok,
    avg((host->>'load1')::float8) AS load, max((host->>'memPct')::float8) AS mem,
    max((host->>'diskPct')::float8) AS disk,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY (health->'checks'->'device'->>'latencyMs')::float8) AS device,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM received_at - at)::float8) AS delay
  FROM site_heartbeats WHERE site_id = ${site} AND at >= now() - interval '24 hours'
  GROUP BY 1 ORDER BY 1`;

const hourlyPoints = (site: string) => sql<Point[]>`
  SELECT hour AS at, beats, ok, (load_sum / nullif(load_n, 0))::float8 AS load, mem_max::float8 AS mem,
    disk_max::float8 AS disk, (hist_pct(device_hist, ARRAY[0.95]))[1]::float8 AS device,
    (hist_pct(delay_hist, ARRAY[0.95]))[1]::float8 AS delay
  FROM site_heartbeat_hours WHERE site_id = ${site} AND hour >= date_bin('1 hour', now() - interval '7 days', 'epoch')
  ORDER BY hour`;

const pointView = (r: Point) => ({
  at: r.at.toISOString(),
  beats: r.beats,
  okPct: r.beats > 0 ? pct(r.ok / r.beats) : 0,
  load: r.load,
  mem: r.mem,
  disk: r.disk,
  deviceP95: r.device,
  delayP95: r.delay,
});

const siteSeries = viewerProcedure
  .input(z.object({ site: z.string(), range: z.enum(["24h", "7d"]) }))
  .query(async ({ input }) => {
    const bucketS = input.range === "24h" ? 300 : 3600;
    const rows = input.range === "24h" ? await recentPoints(input.site, bucketS) : await hourlyPoints(input.site);
    return { bucketS, points: rows.map(pointView) };
  });

const heartbeatsInput = z.object({
  site: z.string(),
  after: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(2000).default(500),
});

const heartbeats = viewerProcedure.input(heartbeatsInput).query(async ({ input }) => {
  const rows = await sql<HeartbeatRow[]>`
    SELECT id, at, status, (health->'checks'->'device'->>'latencyMs')::float8 AS device,
      extract(epoch FROM received_at - at)::float8 AS delay,
      (host->>'load1')::float8 AS load, (host->>'memPct')::float8 AS mem, (host->>'diskPct')::float8 AS disk
    FROM site_heartbeats
    WHERE site_id = ${input.site} AND id > ${input.after} AND (${input.after} > 0 OR at > now() - interval '1 hour')
    ORDER BY id LIMIT ${input.limit}`;
  return rows.map((r) => ({
    id: Number(r.id),
    at: r.at.toISOString(),
    status: r.status,
    deviceMs: r.device,
    delayS: r.delay,
    load1: r.load,
    memPct: r.mem,
    diskPct: r.disk,
  }));
});

type StripRow = { site: string; at: Date; status: string; delay: number };
async function loadFleetBeats() {
  const rows = await sql<StripRow[]>`
    SELECT s.id AS site, h.at, h.status, extract(epoch FROM h.received_at - h.at)::float8 AS delay
    FROM sites s, LATERAL (SELECT at, received_at, status FROM site_heartbeats
      WHERE site_id = s.id AND at > now() - interval '12 minutes') h
    ORDER BY h.at`;
  const sites: Record<string, { at: string; status: string; delayS: number }[]> = {};
  for (const r of rows) (sites[r.site] ??= []).push({ at: r.at.toISOString(), status: r.status, delayS: r.delay });
  return { now: new Date().toISOString(), sites };
}
const visitorFleetBeats = ttlCache(loadFleetBeats);
const fleetBeats = viewerProcedure.query(({ ctx }) =>
  ctx.admin ? loadFleetBeats() : visitorFleetBeats("", VISITOR_TTL_MS),
);

export const historyRoutes = { siteHistory, siteSeries, heartbeats, fleetBeats };
