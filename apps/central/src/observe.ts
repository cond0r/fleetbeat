import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import type { TRPCError } from "@trpc/server";
import { createErrorReporter, createLogger, createRegistry, scrub, type ErrorReporter } from "@fleetbeat/telemetry";
import { sql } from "./db.ts";

const release = process.env.RELEASE ?? "dev";
export const log = createLogger({ service: "central", release });
const reporter = createErrorReporter({ log, service: "central", release });
export const errors: ErrorReporter = {
  ...reporter,
  report(err, fields = {}) {
    reporter.report(err, fields);
    if ((fields.status ?? 500) < 500) return;
    const message = err instanceof Error ? scrub(err.message.slice(0, 200)) : "non-error thrown";
    const procedure = typeof fields.procedure === "string" ? fields.procedure : null;
    void sql`INSERT INTO central_errors (procedure, status, message) VALUES (${procedure}, ${fields.status ?? 500}, ${message})`.catch(
      () => {},
    );
  },
};
export const siteErrors = createErrorReporter({ log, service: "site", release, relayed: true });
export const registry = createRegistry();

export const procedureDuration = registry.histogram(
  "fb_procedure_duration_seconds",
  "tRPC procedure duration",
  [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
);
export const commandsFinished = registry.counter(
  "fb_commands_finished_total",
  "Commands reported by agents, by kind and result",
);

registry.gauge("fb_site_heartbeat_age_seconds", "Seconds since each site's last heartbeat", async () => {
  const rows = await sql<
    { id: string; age: number | null }[]
  >`SELECT id, extract(epoch FROM now() - last_seen)::float8 AS age FROM sites`;
  return rows.filter((r) => r.age !== null).map((r) => [{ site: r.id }, Math.round(r.age!)]);
});

export const QUIET = new Set(["agent.heartbeat", "agent.poll", "agent.sync"]);

export const reportTrpcError =
  (reporter: ErrorReporter) =>
  ({ error, path }: { error: TRPCError; path?: string }) => {
    const status = getHTTPStatusCodeFromError(error);
    if (status >= 500) reporter.report(error.cause ?? error, { procedure: path, code: error.code, status });
  };

export const CALL_WINDOW_S = 600;
const calls: { at: number; procedure: string; ms: number; ok: boolean }[] = [];

export function recordCall(procedure: string, seconds: number, ok: boolean) {
  const now = Date.now();
  calls.push({ at: now, procedure, ms: seconds * 1000, ok });
  while (calls.length && (calls[0].at < now - CALL_WINDOW_S * 1000 || calls.length > 50_000)) calls.shift();
}

export function callStats() {
  const since = Date.now() - CALL_WINDOW_S * 1000;
  const by = new Map<string, { ms: number[]; failures: number }>();
  for (const c of calls) {
    if (c.at < since) continue;
    const g = by.get(c.procedure) ?? { ms: [], failures: 0 };
    g.ms.push(c.ms);
    if (!c.ok) g.failures++;
    by.set(c.procedure, g);
  }
  const pct = (sorted: number[], q: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)] * 10) / 10;
  return [...by]
    .map(([procedure, g]) => {
      const sorted = g.ms.sort((a, b) => a - b);
      return {
        procedure,
        calls: sorted.length,
        failures: g.failures,
        p50Ms: pct(sorted, 0.5),
        p95Ms: pct(sorted, 0.95),
        p99Ms: pct(sorted, 0.99),
      };
    })
    .sort((a, b) => b.calls - a.calls);
}
