const HEARTBEAT_S = 15;
export const HOUR_MS = 3_600_000;

export type Beat = {
  id: number;
  at: string;
  status: string;
  deviceMs: number | null;
  delayS: number;
  load1: number | null;
  memPct: number | null;
  diskPct: number | null;
};
export type Spread = [number, number, number] | null;
export type Tone = "green" | "yellow" | "red" | "none";

const percentile = (sorted: number[], p: number) => {
  const pos = p * (sorted.length - 1),
    lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (pos - lo);
};
const round = (n: number) => Math.round(n * 100) / 100;

export function spread(values: number[]): Spread {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return [round(percentile(sorted, 0.5)), round(percentile(sorted, 0.95)), round(percentile(sorted, 0.99))];
}

export const dayTone = (uptimePct: number | undefined): Tone =>
  uptimePct === undefined ? "none" : uptimePct >= 99.5 ? "green" : uptimePct >= 95 ? "yellow" : "red";

export function lastHour(beats: Beat[], now = Date.now()) {
  const recent = beats.filter((b) => now - Date.parse(b.at) <= HOUR_MS);
  const first = Math.min(...recent.map((b) => Date.parse(b.at)));
  const expected = recent.length ? Math.floor((now - first) / 1000 / HEARTBEAT_S) + 1 : 0;
  const byStatus: Record<string, number> = {};
  for (const b of recent) byStatus[b.status] = (byStatus[b.status] ?? 0) + 1;
  const ok = byStatus.ok ?? 0;
  return {
    expected,
    ok,
    byStatus,
    count: recent.length,
    uptimePct: expected ? round(Math.min(100, (ok / expected) * 100)) : null,
    device: spread(recent.flatMap((b) => (b.deviceMs === null ? [] : [b.deviceMs]))),
    delay: spread(recent.map((b) => b.delayS)),
  };
}

export type SeriesPoint = {
  at: string;
  beats: number;
  okPct: number;
  load: number | null;
  mem: number | null;
  disk: number | null;
  deviceP95: number | null;
  delayP95: number | null;
};
export type Slot = { at: string; point: SeriesPoint | null };

export function fillSeries(points: SeriesPoint[], bucketS: number, hours: number, now = Date.now()): Slot[] {
  const step = bucketS * 1000,
    n = (hours * 3600) / bucketS;
  const last = Math.floor(now / step) * step;
  const byAt = new Map(points.map((p) => [Date.parse(p.at), p]));
  return Array.from({ length: n }, (_, i) => {
    const t = last - (n - 1 - i) * step;
    return { at: new Date(t).toISOString(), point: byAt.get(t) ?? null };
  });
}

export function niceMax(values: number[]) {
  const max = Math.max(0, ...values);
  if (max <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((s) => s * mag).find((s) => s >= max) ?? 10 * mag;
}

export function linePath(values: (number | null)[], max: number, width: number, height: number) {
  const dx = values.length > 1 ? width / (values.length - 1) : 0;
  let d = "",
    open = false;
  values.forEach((v, i) => {
    if (v === null) {
      open = false;
      return;
    }
    d += `${open ? "L" : "M"}${Math.round(i * dx * 10) / 10},${Math.round((height - (v / max) * height) * 10) / 10}`;
    open = true;
  });
  return d;
}
