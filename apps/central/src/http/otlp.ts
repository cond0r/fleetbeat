import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { z } from "zod";
import { errorFields, scrub } from "@fleetbeat/telemetry";
import { verifySite } from "../db.ts";
import { log, siteErrors } from "../observe.ts";

export const MAX_BODY = 10 * 1024 * 1024;
const OTLP_PATH = /^\/otlp\/v1\/(traces|logs|metrics)$/;
const MAX_SITE_EXCEPTIONS = 50;
const inflate = promisify(gunzip);
const ingestUrl = process.env.OTLP_INGEST_URL?.replace(/\/$/, "");
const relayToken = process.env.INGEST_RELAY_TOKEN;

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

export const bearerOf = (req: Request) => req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
const status = (code: number) => new Response(null, { status: code });

export async function otlp(req: Request, path: string): Promise<Response> {
  const signal = req.method === "POST" ? OTLP_PATH.exec(path)?.[1] : undefined;
  if (!signal) return status(404);
  return relay(req, signal).catch((err: unknown) => {
    log.warn("otlp.relay_failed", errorFields(err));
    return status(503);
  });
}

async function readCapped(req: Request): Promise<Buffer<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function relayHeaders(req: Request, site: string, token: string) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, "x-site-id": site };
  for (const name of ["content-type", "content-encoding"]) {
    const value = req.headers.get(name);
    if (value) headers[name] = value;
  }
  return headers;
}

async function relay(req: Request, signal: string): Promise<Response> {
  const site = req.headers.get("x-site");
  if (!site || !(await verifySite(site, bearerOf(req)))) return status(401);
  const body = await readCapped(req);
  if (!body) return status(413);
  if (!ingestUrl || !relayToken) return status(503);
  const upstream = await fetch(`${ingestUrl}/v1/${signal}`, {
    method: "POST",
    headers: relayHeaders(req, site, relayToken),
    body,
    signal: AbortSignal.timeout(10_000),
  });
  await upstream.body?.cancel();
  if ([401, 403, 404].includes(upstream.status)) {
    log.warn("otlp.relay_refused", { status: upstream.status });
    return status(503);
  }
  if (signal === "traces" && upstream.ok) {
    await reportSiteExceptions(req, body, site).catch((err: unknown) =>
      log.warn("otlp.exceptions_unread", errorFields(err)),
    );
  }
  return status(upstream.status);
}

async function readTraces(req: Request, body: Buffer) {
  const encoding = req.headers.get("content-encoding");
  const json = req.headers.get("content-type")?.split(";")[0].trim() === "application/json";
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

async function reportSiteExceptions(req: Request, body: Buffer, site: string) {
  const traces = await readTraces(req, body);
  if (!traces) return;
  const found = exceptionsIn(traces);
  for (const { service, traceId, attributes } of found.slice(0, MAX_SITE_EXCEPTIONS)) {
    siteErrors.report(errorOf(attributes), { site, service, traceId });
  }
  if (found.length > MAX_SITE_EXCEPTIONS)
    log.warn("otlp.exceptions_capped", { site, count: found.length - MAX_SITE_EXCEPTIONS });
}
