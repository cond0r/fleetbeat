import type { Spread } from "./history.ts";

export const fmtSpread = (s: Spread, unit: string, digits = 0) =>
  s ? s.map((v) => v.toFixed(digits)).join(" / ") + ` ${unit}` : "–";
export const fmtPct = (n: number | null | undefined) =>
  n === null || n === undefined ? "–" : `${n.toFixed(n === 100 ? 0 : 2)} %`;
export const fmtTime = (iso: string, long: boolean) =>
  new Date(iso).toLocaleString(
    undefined,
    long ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" },
  );

export const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

export const fmtUptime = (s: number) =>
  s < 3600 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`;
