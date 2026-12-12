import type { inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "../atoms/client.ts";

type Site = inferOutput<typeof trpc.sites>[number];
type Audit = inferOutput<typeof trpc.audit>[number];
type Beats = inferOutput<typeof trpc.fleetBeats>;

export const SEED = 42;
export const STEPS: [string, string, string][] = [
  ["Seeded", "porto-3 joins", "Seed 42 starts three sites. porto-3 joins the fleet and sends its first heartbeat."],
  ["Crash", "lisbon-2 app crashes", "The app process dies and Docker restarts it: one red heartbeat, then green."],
  ["Hang", "berlin-1 app hangs", "The health check fails twice, then autoheal restarts the container."],
  [
    "Link cut",
    "porto-3 loses its link",
    "Yellow after 20 s, red after 90 s. The agent keeps heartbeats in its outbox.",
  ],
  ["Reconnect", "porto-3 is back", "The outbox drains in order. Heartbeats arrive late with their original times."],
  ["Disk", "lisbon-2 disk at 91%", "The health check turns yellow above 90%. Nothing restarts; a person decides."],
];
const NOW_TICK = [12, 26, 34, 38, 44, 48];
const TICK_MS = 15_000;
const SITES = [
  { id: "berlin-1", name: "Berlin", load: 0.42, mem: 38, joined: -48 },
  { id: "lisbon-2", name: "Lisbon (on-prem)", load: 0.73, mem: 47, joined: -48 },
  { id: "porto-3", name: "Porto (on-prem)", load: 0.18, mem: 22, joined: 6 },
];
const CUT = [31, 40],
  BACK = 42;

const rand = (n: number) => {
  let t = (n + SEED * 0x9e3779b9) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const iso = (ms: number) => new Date(ms).toISOString();

function beatStatus(id: string, i: number) {
  if (id === "lisbon-2" && i === 24) return "down";
  if ((id === "lisbon-2" && i >= 46) || (id === "berlin-1" && (i === 30 || i === 31))) return "degraded";
  return "ok";
}

function delivered(id: string, i: number, now: number, k: number) {
  const cut = id === "porto-3" && i >= CUT[0]! && i <= CUT[1]!;
  if (cut && now <= BACK) return null;
  return cut ? (BACK - i) * 15 + rand(k * 1000 + i) : 0.2 + rand(k * 1000 + i);
}

function status(lastSeen: number | null, health: string, now: number): Site["status"] {
  const age = lastSeen === null ? Infinity : (now - lastSeen) / 1000;
  if (age > 90 || health === "down") return "red";
  return age > 20 || health !== "ok" ? "yellow" : "green";
}

const AUDIT: [number, string, string, Record<string, unknown>][] = [
  [6, "porto-3", "health.changed", { from: null, to: "ok" }],
  [24, "lisbon-2", "health.changed", { from: "ok", to: "down" }],
  [25, "lisbon-2", "health.changed", { from: "down", to: "ok" }],
  [30, "berlin-1", "health.changed", { from: "ok", to: "degraded" }],
  [32, "berlin-1", "health.changed", { from: "degraded", to: "ok" }],
  [BACK, "porto-3", "backfill", { count: CUT[1]! - CUT[0]! + 1, oldestS: (BACK - CUT[0]!) * 15 }],
  [46, "lisbon-2", "health.changed", { from: "ok", to: "degraded" }],
];

export function demoState(step: number) {
  const nowTick = NOW_TICK[step]!;
  const base = Math.floor(Date.now() / 60_000) * 60_000 - nowTick * TICK_MS;
  const tickAt = (i: number) => base + i * TICK_MS;
  const now = tickAt(nowTick) + 5_000;
  const beats: Beats = { now: iso(now), sites: {} };
  const sites = SITES.map((s, k): Site => {
    const rows: Beats["sites"][string] = [];
    let last: { seen: number; status: string } | null = null;
    for (let i = Math.max(s.joined, nowTick - 48); i < nowTick; i++) {
      const delayS = delivered(s.id, i, nowTick, k);
      if (delayS === null) continue;
      const st = beatStatus(s.id, i);
      rows.push({ at: iso(tickAt(i)), status: st, delayS });
      if (!last || tickAt(i) + delayS * 1000 >= last.seen) last = { seen: tickAt(i) + delayS * 1000, status: st };
    }
    beats.sites[s.id] = rows;
    const disk = s.id === "lisbon-2" ? (nowTick > 46 ? 91 : 84) : s.id === "porto-3" ? 41 : 69;
    const health = last?.status ?? "ok";
    return {
      id: s.id,
      name: s.name,
      lastSeen: last ? iso(last.seen) : null,
      release: "1.4.2",
      health: {
        status: health,
        checks: { db: { ok: true }, app: { ok: health !== "down" }, disk: { ok: disk < 90, pct: disk } },
      },
      host: { load1: s.load, memPct: s.mem, diskPct: disk, uptimeS: 86_400, cpus: 4 },
      status: status(last?.seen ?? null, health, now),
    };
  });
  const audit = AUDIT.filter(([i]) => i < nowTick)
    .map(([i, site, action, detail], n): Audit => ({
      id: n + 1,
      at: iso(tickAt(i)),
      actor: "agent",
      site_id: site,
      action,
      detail,
      trace_id: null,
    }))
    .reverse();
  return { now, nowTick, sites, beats, audit };
}
