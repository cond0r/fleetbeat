import type { Server } from "node:http";
import { resolve } from "node:path";
import { shutdown, startTracing } from "@fleetbeat/telemetry";
import { migrate, prune, seedSites, sql } from "./db.ts";
import { errors, log } from "./observe.ts";
import { interruptRuns, stopScenarios } from "./scenario.ts";
import { createApp } from "./http/app.ts";

startTracing({ service: "central", release: process.env.RELEASE ?? "dev" });
const adminToken = process.env.ADMIN_TOKEN ?? "";
if (adminToken.length < 32) throw new Error("ADMIN_TOKEN must be at least 32 characters");

await migrate();
await seedSites(process.env.SITES);
await interruptRuns();

const app = createApp({
  adminToken,
  webRoot: resolve(process.env.WEB_ROOT ?? new URL("../../web/dist", import.meta.url).pathname),
  metricsToken: process.env.METRICS_TOKEN,
});

const retentionDays = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

async function retention() {
  try {
    const removed = await prune(retentionDays("HEARTBEAT_RETENTION_DAYS", 90));
    if (removed.heartbeats) log.info("retention", { count: removed.heartbeats });
  } catch (err) {
    errors.report(err, { procedure: "retention" });
  }
}
void retention();
setInterval(retention, 3_600_000).unref();

type BunServer = { port: number; stop(closeActive?: boolean): Promise<void> };
type BunRuntime = {
  serve(options: { port: number; idleTimeout: number; fetch: typeof app.fetch }): BunServer;
};
const bun = (globalThis as { Bun?: BunRuntime }).Bun;
const port = Number(process.env.PORT ?? 8700);

// @hono/node-server swaps the global Response on import, which Bun.serve rejects
export const server = (
  bun ? null : (await import("@hono/node-server")).createAdaptorServer({ fetch: app.fetch })
) as Server;
const close: () => Promise<void> = bun ? serveBun(bun) : serveNode();

function serveBun(runtime: BunRuntime) {
  const served = runtime.serve({ port, idleTimeout: 30, fetch: app.fetch });
  log.info("listening", { port: served.port });
  return () => served.stop();
}

function serveNode() {
  server.listen(port, () => log.info("listening", { port }));
  return () => new Promise<void>((done) => server.close(() => done()));
}

function stop(signal: NodeJS.Signals) {
  log.info("stopping", { code: signal });
  stopScenarios();
  void Promise.race([close(), new Promise<void>((r) => setTimeout(r, 5000))])
    .then(() => shutdown())
    .then(() => sql.end({ timeout: 5 }))
    .finally(() => process.exit(0));
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => stop(signal));
