import { afterAll, beforeAll, beforeEach, test } from "vite-plus/test";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@fleetbeat/telemetry";
import postgres from "postgres";

const url = process.env.TEST_DATABASE_URL;
if (process.env.CI && !url) {
  throw new Error("TEST_DATABASE_URL must be set in CI so Postgres router tests cannot be silently skipped");
}
export const it = test.skipIf(!url);
export const traceId = "0af7651916cd43dd8448eb211c80319c";
export const lines: Record<string, unknown>[] = [];
export const log = createLogger(
  { service: "test" },
  { destination: { write: (s: string) => lines.push(JSON.parse(s)) }, level: "debug" },
);

export let r: typeof import("../src/router.ts");
export let db: typeof import("../src/db.ts");
export let o: typeof import("../src/observe.ts");
export let sc: typeof import("../src/scenario.ts");

export function useDb(name: string) {
  beforeAll(async () => {
    if (!url) return;
    const server = postgres(url, { max: 1, onnotice: () => {} });
    await server`DROP DATABASE IF EXISTS ${server(name)} WITH (FORCE)`;
    await server`CREATE DATABASE ${server(name)}`;
    await server.end();
    const own = new URL(url);
    own.pathname = `/${name}`;
    process.env.DATABASE_URL = own.toString();
    process.env.HISTORY_TZ = "UTC";
    db = await import("../src/db.ts");
    r = await import("../src/router.ts");
    o = await import("../src/observe.ts");
    sc = await import("../src/scenario.ts");
    await db.migrate();
  });

  beforeEach(async () => {
    if (!url) return;
    await db.sql`TRUNCATE scenario_runs, site_heartbeats, site_heartbeat_hours, audit, commands, sites, central_errors`;
    await db.seedSites("a:Site A:tok-a,b:Site B:tok-b");
    lines.length = 0;
    delete process.env.SIMULATE;
  });

  afterAll(async () => {
    if (url && db) await db.sql.end({ timeout: 2 });
  });
}

export const site = (id: string, token?: string) =>
  r.appRouter.createCaller({ site: id, siteToken: token, admin: false, traceId, log });
export const admin = (actor = "dr-test") => r.appRouter.createCaller({ admin: true, actor, traceId, log });
export const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e as TRPCError).code;
  }
};
export const metric = async (pattern: RegExp) => Number(pattern.exec(await o.registry.render())?.[1] ?? 0);
export const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
export const hb = (status: "ok" | "degraded" | "down", cpus?: number, latencyMs?: number, load1 = 0.4) =>
  JSON.stringify({
    release: "1.4.2",
    health: { status, checks: latencyMs === undefined ? {} : { device: { ok: true, latencyMs } } },
    host: { load1, memPct: 40, diskPct: 61, uptimeS: 9000, cpus },
  });
export const advertise = (id: string, simulate: unknown) =>
  site(id, `tok-${id}`).agent.heartbeat({ ...JSON.parse(hb("ok")), host: { ...JSON.parse(hb("ok")).host, simulate } });
