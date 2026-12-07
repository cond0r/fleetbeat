import { ttlCache } from "./cache.ts";

type AttrValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean };
type OtlpAttr = { key: string; value?: AttrValue };
type OtlpEvent = { name?: string; attributes?: OtlpAttr[] };
type OtlpSpan = {
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  attributes?: OtlpAttr[];
  events?: OtlpEvent[];
  status?: { code?: string | number; message?: string };
};
type OtlpBatch = { resource?: { attributes?: OtlpAttr[] }; scopeSpans?: { spans?: OtlpSpan[] }[] };
type TempoTraceBody = { batches?: OtlpBatch[] };
type TempoSearchItem = {
  traceID?: string;
  rootServiceName?: string;
  rootTraceName?: string;
  startTimeUnixNano?: string;
  durationMs?: number;
  serviceStats?: Record<string, { spanCount?: number }>;
};
type TempoSearchBody = { traces?: TempoSearchItem[] };
type Options = { url: string; limit?: number; fetchFn?: typeof fetch };

type TraceSummary = {
  traceId: string;
  service: string;
  name: string;
  at: string;
  durationMs: number;
  spans: number;
};

type TraceSpan = {
  id: string;
  parentId: string | null;
  service: string;
  name: string;
  startMs: number;
  durationMs: number;
  error: boolean;
  errorMessage: string | null;
};

const SITE_ID = /^[a-z0-9-]+$/;
const TRACE_ID = /^[0-9a-f]{16,32}$/i;

const attrVal = (v: AttrValue | undefined): string => {
  if (!v) return "";
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) return String(v.intValue);
  if (v.doubleValue !== undefined) return String(v.doubleValue);
  if (v.boolValue !== undefined) return String(v.boolValue);
  return "";
};

const findAttr = (attrs: OtlpAttr[] | undefined, key: string) => attrVal(attrs?.find((a) => a.key === key)?.value);

const round1 = (n: number) => Math.round(n * 10) / 10;

export async function readErrorTraces(site: string, { url, limit = 10, fetchFn = fetch }: Options) {
  if (!url) return { configured: false as const };
  if (!SITE_ID.test(site)) return { configured: true as const, traces: [] as TraceSummary[] };
  try {
    const end = Math.floor(Date.now() / 1000);
    const start = end - 86_400;
    const qs = new URLSearchParams({
      q: `{resource.site="${site}" && status=error}`,
      limit: String(limit),
      start: String(start),
      end: String(end),
    });
    const res = await fetchFn(`${url.replace(/\/$/, "")}/api/search?${qs}`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as TempoSearchBody;
    const traces: TraceSummary[] = (body.traces ?? [])
      .filter((t): t is TempoSearchItem & { traceID: string } => typeof t.traceID === "string" && t.traceID.length > 0)
      .map((t) => {
        const ms = t.startTimeUnixNano ? Number(BigInt(t.startTimeUnixNano) / 1_000_000n) : Date.now();
        const spans = Object.values(t.serviceStats ?? {}).reduce((n, s) => n + (s.spanCount ?? 0), 0);
        const svc =
          t.rootServiceName && !t.rootServiceName.startsWith("<")
            ? t.rootServiceName
            : (Object.keys(t.serviceStats ?? {})[0] ?? "site");
        return {
          traceId: t.traceID,
          service: svc,
          name: t.rootTraceName || "(error trace)",
          at: new Date(ms).toISOString(),
          durationMs: Math.round(t.durationMs ?? 0),
          spans,
        };
      });
    return { configured: true as const, traces };
  } catch (err) {
    return { configured: true as const, error: err instanceof Error ? err.message : "unreachable" };
  }
}

export async function readTrace(traceId: string, { url, fetchFn = fetch }: Options) {
  if (!url) return { configured: false as const };
  if (!TRACE_ID.test(traceId)) return { configured: true as const, traceId, durationMs: 0, spans: [] as TraceSpan[] };
  try {
    const res = await fetchFn(`${url.replace(/\/$/, "")}/api/traces/${traceId}`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 404) return { configured: true as const, traceId, durationMs: 0, spans: [] as TraceSpan[] };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as TempoTraceBody;
    const raw: {
      id: string;
      parentId: string | null;
      service: string;
      name: string;
      startNs: bigint;
      endNs: bigint;
      error: boolean;
      errorMessage: string | null;
    }[] = [];
    for (const batch of body.batches ?? []) {
      const service = findAttr(batch.resource?.attributes, "service.name") || "unknown";
      for (const scope of batch.scopeSpans ?? []) {
        for (const s of scope.spans ?? []) {
          const startNs = BigInt(s.startTimeUnixNano || "0");
          const endNs = BigInt(s.endTimeUnixNano || s.startTimeUnixNano || "0");
          const error = s.status?.code === "STATUS_CODE_ERROR" || s.status?.code === 2;
          const exc = s.events?.find((e) => e.name === "exception");
          const excType = findAttr(exc?.attributes, "exception.type");
          const excMsg = findAttr(exc?.attributes, "exception.message");
          const errorMessage =
            [excType, excMsg].filter(Boolean).join(": ") ||
            s.status?.message ||
            findAttr(s.attributes, "error") ||
            null;
          raw.push({
            id: s.spanId || "",
            parentId: s.parentSpanId || null,
            service,
            name: s.name || "(span)",
            startNs,
            endNs: endNs >= startNs ? endNs : startNs,
            error,
            errorMessage: errorMessage || null,
          });
        }
      }
    }
    if (!raw.length) return { configured: true as const, traceId, durationMs: 0, spans: [] as TraceSpan[] };
    const minNs = raw.reduce((m, s) => (s.startNs < m ? s.startNs : m), raw[0].startNs);
    const maxNs = raw.reduce((m, s) => (s.endNs > m ? s.endNs : m), raw[0].endNs);
    const durationMs = round1(Number(maxNs - minNs) / 1_000_000);
    const spans: TraceSpan[] = raw
      .sort((a, b) => (a.startNs < b.startNs ? -1 : a.startNs > b.startNs ? 1 : 0))
      .map((s) => ({
        id: s.id,
        parentId: s.parentId,
        service: s.service,
        name: s.name,
        startMs: round1(Number(s.startNs - minNs) / 1_000_000),
        durationMs: round1(Number(s.endNs - s.startNs) / 1_000_000),
        error: s.error,
        errorMessage: s.errorMessage,
      }));
    return { configured: true as const, traceId, durationMs, spans };
  } catch (err) {
    return { configured: true as const, error: err instanceof Error ? err.message : "unreachable" };
  }
}

const fromEnv = (): Options => ({ url: process.env.TEMPO_URL ?? "" });

const cachedErrors = ttlCache(
  (site) => readErrorTraces(site, fromEnv()),
  (v) => "error" in v,
);
export function siteErrorTraces(site: string, maxAgeMs = 30_000) {
  return cachedErrors(site, maxAgeMs);
}

export function getTrace(traceId: string) {
  return readTrace(traceId, fromEnv());
}
