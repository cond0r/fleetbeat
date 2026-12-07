import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { createHTTPHandler } from "@trpc/server/adapters/standalone";
import { z } from "zod";
import {
  ensureTraceparent,
  errorFields,
  scrub,
  shutdown,
  startTracing,
  traceIdFrom,
  withContext,
} from "@fleetbeat/telemetry";
import { migrate, prune, seedSites, sameHash, sql, verifySite } from "./db.ts";
import { adminOf, adminSession } from "./admin-session.ts";
import { hashToken } from "./token.ts";
import { errors, siteErrors, log, registry, reportTrpcError } from "./observe.ts";
import { appRouter } from "./router.ts";
import { interruptRuns, stopScenarios } from "./scenario.ts";

startTracing({ service: "central", release: process.env.RELEASE ?? "dev" });
const adminToken = process.env.ADMIN_TOKEN ?? "";
if (adminToken.length < 32) throw new Error("ADMIN_TOKEN must be at least 32 characters");
const adminHash = hashToken(adminToken);
const isAdmin = (token: string) => sameHash(hashToken(token), adminHash);
const webRoot = resolve(process.env.WEB_ROOT ?? new URL("../../web/dist", import.meta.url).pathname);
const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};
const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
const securityHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": CSP,
};

const MAX_BODY = 10 * 1024 * 1024;
const OTLP_PATH = /^\/otlp\/v1\/(traces|logs|metrics)$/;
const ingestUrl = process.env.OTLP_INGEST_URL?.replace(/\/$/, "");
const relayToken = process.env.INGEST_RELAY_TOKEN;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const bearerOf = (req: IncomingMessage) => first(req.headers.authorization)?.replace(/^Bearer /, "") ?? "";
const MAX_SITE_EXCEPTIONS = 50;
const inflate = promisify(gunzip);

const Attributes = z
  .array(z.object({ key: z.string(), value: z.object({ stringValue: z.string().optional() }).optional() }))
  .optional();
type Attributes = z.infer<typeof Attributes>;
const SpanEvent = z.object({ name: z.string().optional(), attributes: Attributes });
const Span = z.object({ traceId: z.string().optional(), events: z.array(SpanEvent).optional() });
const ResourceSpans = z.object({
  resource: z.object({ attributes: Attributes }).optional(),
  scopeSpans: z.array(z.object({ spans: z.array(Span).optional() })).optional(),
});
const TraceBody = z.object({ resourceSpans: z.array(ResourceSpans).optional() });
const attr = (list: Attributes, key: string) => list?.find((a) => a.key === key)?.value?.stringValue;

await migrate();
await seedSites(process.env.SITES);
await interruptRuns();

function contextOf(req: IncomingMessage) {
  const header = (name: string) => first(req.headers[name]);
  const site = header("x-site");
  const bearer = bearerOf(req);
  return {
    site,
    siteToken: site ? bearer : undefined,
    ...(site ? { admin: false } : adminOf(req, isAdmin, adminToken, bearer, header("x-actor")?.slice(0, 40))),
    traceId: traceIdFrom(header("traceparent"))!,
    log,
  };
}

const trpc = createHTTPHandler({
  router: appRouter,
  maxBodySize: MAX_BODY,
  createContext: ({ req }) => contextOf(req),
  onError: reportTrpcError(errors),
});
const metricsAuth = process.env.METRICS_TOKEN ? hashToken(process.env.METRICS_TOKEN) : null;

export const server = createServer((req, res) => {
  for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value);
  const traceparent = ensureTraceparent(first(req.headers.traceparent));
  req.headers.traceparent = traceparent;
  void withContext({ traceId: traceIdFrom(traceparent), traceparent }, () => handle(req, res)).catch((err) => {
    errors.report(err, { procedure: "http" });
    if (!res.headersSent) res.writeHead(500).end("internal error");
    else res.end();
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const started = performance.now();
  if (req.url?.startsWith("/trpc/")) {
    req.url = req.url.slice(5);
    return trpc(req, res);
  }
  if (req.url?.startsWith("/otlp/")) return otlp(req, res, req.url);
  if (req.url === "/api/session") return adminSession(req, res, isAdmin, adminToken);
  if (req.url === "/healthz") {
    res.writeHead(200).end("ok");
    return;
  }
  if (req.url === "/metrics") return metrics(req, res);
  res.on("finish", () => {
    log.info("http", { status: res.statusCode, durationMs: Math.round(performance.now() - started) });
  });
  return serveStatic(req.url ?? "/", res);
}

async function metrics(req: IncomingMessage, res: ServerResponse) {
  if (!metricsAuth || !sameHash(hashToken(bearerOf(req)), metricsAuth)) {
    res.writeHead(401).end();
    return;
  }
  res.writeHead(200, { "content-type": "text/plain; version=0.0.4" }).end(await registry.render());
}

async function serveStatic(url: string, res: ServerResponse) {
  const pathname = url.split("?")[0];
  const rel = pathname === "/" || !extname(pathname) ? "index.html" : pathname.replace(/^\/+/, "");
  const file = resolve(webRoot, rel);
  if (file !== webRoot && !file.startsWith(webRoot + sep)) {
    res.writeHead(400).end();
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}

async function otlp(req: IncomingMessage, res: ServerResponse, url: string) {
  const signal = req.method === "POST" ? OTLP_PATH.exec(url)?.[1] : undefined;
  if (!signal) {
    res.writeHead(404).end();
    return;
  }
  return relay(req, res, signal).catch((err) => {
    log.warn("otlp.relay_failed", errorFields(err));
    if (!res.headersSent) res.writeHead(503).end();
  });
}

function readBody(req: IncomingMessage): Promise<Buffer<ArrayBuffer> | null> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        done = true;
        req.pause();
        resolveBody(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) {
        done = true;
        resolveBody(Buffer.concat(chunks));
      }
    });
    req.on("error", (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

function relayHeaders(req: IncomingMessage, site: string, token: string) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, "x-site-id": site };
  for (const name of ["content-type", "content-encoding"]) {
    const value = first(req.headers[name]);
    if (value) headers[name] = value;
  }
  return headers;
}

async function relay(req: IncomingMessage, res: ServerResponse, signal: string) {
  const site = first(req.headers["x-site"]);
  if (!site || !(await verifySite(site, bearerOf(req)))) {
    res.writeHead(401).end();
    return;
  }
  const body = await readBody(req);
  if (!body) {
    res.writeHead(413).end();
    return;
  }
  if (!ingestUrl || !relayToken) {
    res.writeHead(503).end();
    return;
  }
  const upstream = await fetch(`${ingestUrl}/v1/${signal}`, {
    method: "POST",
    headers: relayHeaders(req, site, relayToken),
    body,
    signal: AbortSignal.timeout(10_000),
  });
  await upstream.body?.cancel();
  if ([401, 403, 404].includes(upstream.status)) {
    log.warn("otlp.relay_refused", { status: upstream.status });
    res.writeHead(503).end();
    return;
  }
  if (signal === "traces" && upstream.ok) {
    await reportSiteExceptions(req, body, site).catch((err) => log.warn("otlp.exceptions_unread", errorFields(err)));
  }
  res.writeHead(upstream.status).end();
}

async function readTraces(req: IncomingMessage, body: Buffer) {
  const encoding = first(req.headers["content-encoding"]);
  const json = first(req.headers["content-type"])?.split(";")[0].trim() === "application/json";
  if (!json || (encoding && encoding !== "gzip")) return null;
  const text = (encoding ? await inflate(body, { maxOutputLength: MAX_BODY }) : body).toString("utf8");
  return TraceBody.parse(JSON.parse(text));
}

type SiteException = { service?: string; traceId?: string; attributes: Attributes };

function exceptionsIn(traces: z.infer<typeof TraceBody>): SiteException[] {
  const found: SiteException[] = [];
  for (const { resource, scopeSpans = [] } of traces.resourceSpans ?? []) {
    const service = attr(resource?.attributes, "service.name");
    for (const { spans = [] } of scopeSpans) {
      for (const { traceId, events = [] } of spans) {
        for (const e of events) if (e.name === "exception") found.push({ service, traceId, attributes: e.attributes });
      }
    }
  }
  return found;
}

function errorOf(attributes: Attributes): Error {
  const err = new Error(scrub(attr(attributes, "exception.message") ?? ""));
  err.name = scrub(attr(attributes, "exception.type") ?? "Error");
  err.stack = scrub(attr(attributes, "exception.stacktrace") ?? "");
  return err;
}

async function reportSiteExceptions(req: IncomingMessage, body: Buffer, site: string) {
  const traces = await readTraces(req, body);
  if (!traces) return;
  const found = exceptionsIn(traces);
  for (const { service, traceId, attributes } of found.slice(0, MAX_SITE_EXCEPTIONS)) {
    siteErrors.report(errorOf(attributes), { site, service, traceId });
  }
  if (found.length > MAX_SITE_EXCEPTIONS)
    log.warn("otlp.exceptions_capped", { site, count: found.length - MAX_SITE_EXCEPTIONS });
}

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

const port = Number(process.env.PORT ?? 8700);
server.listen(port, () => log.info("listening", { port }));

function stop(signal: NodeJS.Signals) {
  log.info("stopping", { code: signal });
  stopScenarios();
  const closed = new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  void Promise.race([closed, new Promise<void>((r) => setTimeout(r, 5000))])
    .then(() => shutdown())
    .then(() => sql.end({ timeout: 5 }))
    .finally(() => process.exit(0));
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => stop(signal));
