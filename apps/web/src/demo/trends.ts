import { demoState } from "./model.ts";
import { demoStep } from "./step.ts";

const noise = (k: number) => {
  const x = Math.sin(k * 12.9898) * 43_758.5453;
  return x - Math.floor(x);
};
const seedOf = (site: string) => Array.from(site, (c) => c.charCodeAt(0)).reduce((n, c) => n * 31 + c, 7) % 997;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function demoSeries(site: string, range: "24h" | "7d") {
  const bucketS = range === "24h" ? 300 : 3600;
  const n = range === "24h" ? 288 : 168;
  const s = seedOf(site);
  const end = Math.floor(Date.now() / (bucketS * 1000)) * bucketS * 1000;
  const points = Array.from({ length: n }, (_, i) => {
    const r = noise(s + i);
    const spike = r > 0.97;
    return {
      at: new Date(end - (n - 1 - i) * bucketS * 1000).toISOString(),
      beats: bucketS / 15,
      okPct: spike ? round(80 + r * 10) : 100,
      load: round(0.4 + (s % 5) / 10 + 0.15 * Math.sin((i + s) / 18) + r * 0.15 + (spike ? 0.8 : 0)),
      mem: round(38 + (s % 20) + 3 * Math.sin((i + s) / 30) + r * 2, 1),
      disk: round(60 + (s % 25) + (i / n) * 6, 1),
      deviceP95: round(2 + 0.6 * Math.sin((i + s) / 14) + r * 0.6 + (spike ? 3 : 0), 1),
      delayP95: round(0.04 + 0.01 * Math.sin((i + s) / 22) + r * 0.006, 3),
    };
  });
  return { bucketS, points };
}

export function demoHistory(site: string) {
  const s = seedOf(site);
  const day = 86_400_000;
  const today = Math.floor(Date.now() / day) * day;
  const days = Array.from({ length: 90 }, (_, i) => {
    const r = noise(s * 3 + i);
    const down = r > 0.985 ? round(r * 2) : 0;
    const degraded = r > 0.93 && !down ? round(r * 1.5) : 0;
    return {
      day: new Date(today - (89 - i) * day).toISOString().slice(0, 10),
      beats: 5760,
      uptimePct: round(100 - down - degraded),
      degradedPct: degraded,
      downPct: down,
      silentPct: 0,
      device: [1, round(2 + r * 2, 1), round(4 + r * 3, 1)] as [number, number, number],
      delay: [0.02, round(0.04 + r * 0.03, 3), round(0.08 + r * 0.05, 3)] as [number, number, number],
      load: round(0.4 + r * 0.5),
      mem: round(40 + r * 15, 1),
      disk: round(60 + (s % 25) + (i / 90) * 6, 1),
    };
  });
  const win = (u: number) => ({
    uptimePct: u,
    device: [1, 3, 6] as [number, number, number],
    delay: [0.02, 0.05, 0.1] as [number, number, number],
  });
  return { days, windows: { "24h": win(99.6), "7d": win(99.8), "30d": win(99.7) } };
}

export function demoHeartbeats(site: string, after = 0) {
  const s = seedOf(site);
  const sim = demoState(demoStep()).beats.sites[site] ?? [];
  const first = sim[0] ? Date.parse(sim[0].at) : Date.now();
  const leadN = Math.max(0, Math.ceil((first - Date.now() + 3_600_000) / 15_000) + 1);
  const lead = Array.from({ length: leadN }, (_, i) => ({
    at: new Date(first - (leadN - i) * 15_000).toISOString(),
    status: "ok" as const,
    delayS: round(0.2 + noise(s + i) * 0.3),
  }));
  return [...lead, ...sim]
    .map((b, i) => ({
      id: i + 1,
      at: b.at,
      status: b.status,
      deviceMs: round(2 + noise(s + i) * 1.5, 1),
      delayS: b.delayS,
      load1: round(0.4 + noise(s + i) * 0.2),
      memPct: round(40 + noise(s + i) * 3, 1),
      diskPct: round(60 + (s % 25), 1),
    }))
    .filter((h) => h.id > after);
}
