export type Tick = "ok" | "late" | "warn" | "down" | "gap" | "none";
export type StripBeat = { at: string; status: string; delayS: number };

const SLOTS = 48;
const STEP_MS = 15_000,
  LATE_S = 30,
  DUE_MS = 20_000,
  FUTURE_MS = 60_000;
const RANK: Record<Tick, number> = { none: 0, gap: 0, ok: 1, late: 2, warn: 3, down: 4 };

const kindOf = (b: StripBeat): Tick =>
  b.status === "down" ? "down" : b.status === "degraded" ? "warn" : b.delayS > LATE_S ? "late" : "ok";

export function strip(beats: StripBeat[], now: number): Tick[] {
  const start = now - SLOTS * STEP_MS;
  const slots: Tick[][] = Array.from({ length: SLOTS }, () => []);
  for (const b of beats) {
    const at = Date.parse(b.at);
    const i = at >= now && at < now + FUTURE_MS ? SLOTS - 1 : Math.floor((at - start) / STEP_MS);
    if (i >= 0 && i < SLOTS) slots[i]!.push(kindOf(b));
  }
  slots.forEach((kinds, i) => {
    if (kinds.length) return;
    const from = [slots[i - 1], slots[i + 1]].find((n) => n && n.length > 1);
    if (from) kinds.push(from.sort((a, b) => RANK[a] - RANK[b]).shift()!);
  });
  return slots.map((kinds, i) =>
    kinds.length
      ? kinds.reduce((w, k) => (RANK[k] > RANK[w] ? k : w))
      : start + i * STEP_MS > now - DUE_MS
        ? "none"
        : "gap",
  );
}

export function stripNote(ticks: Tick[]): string {
  let quiet = 0;
  while (quiet < ticks.length && RANK[ticks[ticks.length - 1 - quiet]!] === 0) quiet++;
  if (quiet >= 2 && ticks.slice(-quiet).includes("gap")) {
    const s = quiet * 15;
    return `No contact for ${s >= 60 ? `${Math.floor(s / 60)} min` : `${s} s`}`;
  }
  const n = (k: Tick) => ticks.filter((t) => t === k).length;
  const parts = [
    [n("down"), "down"],
    [n("warn"), "degraded"],
    [n("late"), "late"],
  ].filter(([c]) => c);
  return parts.length ? parts.map(([c, l]) => `${c} ${l}`).join(" · ") : "All on time";
}
