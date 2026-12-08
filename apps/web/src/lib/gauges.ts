import type { HostField } from "../atoms/sites.ts";

export type Level = "ok" | "warning" | "critical";

const LIMITS: Record<HostField, [warning: number, critical: number]> = {
  diskPct: [80, 90],
  memPct: [85, 95],
  load1: [1, 2],
};

export function levelOf(field: HostField, value: number, cpus: number | null): Level | null {
  if (field === "load1" && !cpus) return null;
  const reading = field === "load1" && cpus ? value / cpus : value;
  const [warning, critical] = LIMITS[field];
  return reading >= critical ? "critical" : reading >= warning ? "warning" : "ok";
}
