import type { ContainerState } from "./docker.ts";

type Check = { ok: boolean; pct?: number; latencyMs?: number; oldestS?: number };
export type Health = { status: "ok" | "degraded" | "down"; checks: Record<string, Check> };
export type Seen = Record<string, number | { restarts: number; startedAt?: string }>;

const restarted = (c: ContainerState, seen: Seen[string] | undefined) => {
  const was = typeof seen === "number" ? { restarts: seen, startedAt: undefined } : seen;
  if (!was) return false;
  if (c.restarts > was.restarts) return true;
  return c.restarts === was.restarts && was.startedAt !== undefined && c.startedAt !== was.startedAt;
};

export function markRestarts(health: Health, containers: ContainerState[], before: Seen): Health {
  const seen = (c: ContainerState) => (Object.hasOwn(before, c.name) ? before[c.name] : undefined);
  if (!containers.some((c) => restarted(c, seen(c)))) return health;
  const status = health.status === "ok" ? "degraded" : health.status;
  return { status, checks: { ...health.checks, restarted: { ok: false } } };
}

export const seenOf = (containers: ContainerState[]): Seen =>
  Object.fromEntries(containers.map((c) => [c.name, { restarts: c.restarts, startedAt: c.startedAt }]));

export const heartbeatHost = <H extends object>(host: H, containers: ContainerState[] | null, simulate: string[]) => ({
  ...host,
  ...(containers && { containers }),
  ...(simulate.length ? { simulate } : {}),
});
