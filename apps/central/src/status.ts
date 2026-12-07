export type Status = "green" | "yellow" | "red";

export const STALE_AFTER_S = 20;
const DOWN_AFTER_S = 90;
export const BACKFILL_AFTER_S = 45;

export function siteStatus(lastSeen: Date | null, healthStatus: string | undefined, now: Date): Status {
  if (!lastSeen) return "red";
  const age = (now.getTime() - lastSeen.getTime()) / 1000;
  if (age > DOWN_AFTER_S) return "red";
  if (healthStatus === "down") return "red";
  if (age > STALE_AFTER_S || healthStatus !== "ok") return "yellow";
  return "green";
}
