import { randomBytes } from "node:crypto";
import { onShutdown, shutdown } from "./lifecycle.ts";
import type { Logger } from "./logger.ts";
import { allowlist, errorFields, scrub, type Fields } from "./scrub.ts";
import { recordException } from "./tracing.ts";

type Send = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<unknown>;

const framesOf = (stack: string) =>
  stack
    .split("\n")
    .flatMap((line) => {
      const at = line.trimStart();
      if (!at.startsWith("at ")) return [];
      const open = at.endsWith(")") ? at.indexOf(" (") : -1;
      const m = /^(.*):(\d+):(\d+)$/.exec(open < 0 ? at.slice(3) : at.slice(open + 2, -1));
      return m
        ? [
            {
              function: open < 0 ? undefined : at.slice(3, open),
              filename: m[1],
              lineno: Number(m[2]),
              colno: Number(m[3]),
            },
          ]
        : [];
    })
    .reverse();

function parseDsn(dsn: string) {
  const u = new URL(dsn);
  const project = u.pathname.replace(/^\/|\/$/g, "");
  return { url: `${u.protocol}//${u.host}/api/${project}/store/`, key: u.username };
}

export function createErrorReporter(options: {
  log: Logger;
  service: string;
  release: string;
  dsn?: string;
  send?: Send;
  relayed?: boolean;
}) {
  const {
    log,
    service,
    release,
    dsn = process.env.GLITCHTIP_DSN,
    send = ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(3000) })) as Send,
    relayed = false,
  } = options;
  const target = dsn ? parseDsn(dsn) : null;
  const pending = new Set<Promise<unknown>>();
  onShutdown(() => Promise.allSettled(pending));

  return {
    report(err: unknown, fields: Fields & { status?: number } = {}) {
      const { status = 500, service: source = service, ...rest } = fields;
      if (!relayed) log.error("error", { ...rest, status, ...errorFields(err) });
      if (status < 500) return;
      if (!relayed) recordException(err);
      if (!target) return;
      const tags = Object.fromEntries(
        Object.entries(allowlist({ ...rest, service: source, status }).kept).map(([k, v]) => [k, String(v)]),
      );
      const body = JSON.stringify({
        event_id: randomBytes(16).toString("hex"),
        timestamp: Date.now() / 1000,
        platform: "node",
        level: "error",
        release,
        tags,
        exception: {
          values: [
            err instanceof Error
              ? {
                  type: err.name,
                  value: scrub(err.message.slice(0, 200)),
                  stacktrace: { frames: framesOf(scrub(err.stack ?? "")) },
                }
              : { type: "Error", value: "non-error thrown" },
          ],
        },
      });
      const sent = send(target.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${target.key}, sentry_client=fleetbeat/1`,
        },
        body,
      }).catch(() => {});
      pending.add(sent);
      void sent.finally(() => pending.delete(sent));
    },
  };
}

export type ErrorReporter = ReturnType<typeof createErrorReporter>;

export function exitOnUncaught(reporter: ErrorReporter): void {
  let failing = false;
  const fail = (err: unknown) => {
    if (failing) return;
    failing = true;
    process.exitCode = 1;
    reporter.report(err, { kind: "uncaught" });
    void shutdown().finally(() => process.exit(1));
  };
  process.on("uncaughtException", fail).on("unhandledRejection", fail);
}
