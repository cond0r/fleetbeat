import { ttlCache } from "./cache.ts";
type PromSample = { metric: Record<string, string>; value?: [number, string] };
type PromBody = { status?: string; data?: { result?: PromSample[] } };
type Options = { url: string; fetchFn?: typeof fetch };

export type ProcedureStat = {
  procedure: string;
  calls: number;
  failures: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
};
export type OperationStat = {
  service: string;
  name: string;
  calls: number;
  failures: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
};

const WINDOW = "1h";
const WINDOW_S = 3600;
const SITE_ID = /^[a-z0-9-]+$/;

const num = (raw: string | undefined) => {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
};

async function promQuery(url: string, query: string, fetchFn: typeof fetch): Promise<PromSample[]> {
  const qs = new URLSearchParams({ query });
  const res = await fetchFn(`${url.replace(/\/$/, "")}/api/v1/query?${qs}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as PromBody;
  if (body.status !== "success" || !Array.isArray(body.data?.result)) throw new Error("unexpected response");
  return body.data.result;
}

export async function readCentralProcedures({ url, fetchFn = fetch }: Options) {
  if (!url) return null;
  try {
    const [calls, failures, p50, p95, p99] = await Promise.all([
      promQuery(url, `sum by (procedure) (increase(fb_procedure_duration_seconds_count[${WINDOW}]))`, fetchFn),
      promQuery(
        url,
        `sum by (procedure) (increase(fb_procedure_duration_seconds_count{ok="false"}[${WINDOW}]))`,
        fetchFn,
      ),
      promQuery(
        url,
        `histogram_quantile(0.5, sum by (procedure, le) (rate(fb_procedure_duration_seconds_bucket[${WINDOW}]))) * 1000`,
        fetchFn,
      ),
      promQuery(
        url,
        `histogram_quantile(0.95, sum by (procedure, le) (rate(fb_procedure_duration_seconds_bucket[${WINDOW}]))) * 1000`,
        fetchFn,
      ),
      promQuery(
        url,
        `histogram_quantile(0.99, sum by (procedure, le) (rate(fb_procedure_duration_seconds_bucket[${WINDOW}]))) * 1000`,
        fetchFn,
      ),
    ]);
    const map = new Map<string, ProcedureStat>();
    const row = (procedure: string) => {
      let r = map.get(procedure);
      if (!r) {
        r = { procedure, calls: 0, failures: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
        map.set(procedure, r);
      }
      return r;
    };
    for (const s of calls) if (s.metric.procedure) row(s.metric.procedure).calls = Math.round(num(s.value?.[1]));
    for (const s of failures) if (s.metric.procedure) row(s.metric.procedure).failures = Math.round(num(s.value?.[1]));
    for (const s of p50) if (s.metric.procedure) row(s.metric.procedure).p50Ms = Math.round(num(s.value?.[1]));
    for (const s of p95) if (s.metric.procedure) row(s.metric.procedure).p95Ms = Math.round(num(s.value?.[1]));
    for (const s of p99) if (s.metric.procedure) row(s.metric.procedure).p99Ms = Math.round(num(s.value?.[1]));
    const procedures = [...map.values()].filter((r) => r.calls > 0 || r.failures > 0).sort((a, b) => b.calls - a.calls);
    return { windowS: WINDOW_S, procedures };
  } catch {
    return null;
  }
}

export async function readSiteProcedures(site: string, { url, fetchFn = fetch }: Options) {
  if (!url) return { configured: false as const };
  if (!SITE_ID.test(site)) return { configured: true as const, windowS: WINDOW_S, operations: [] as OperationStat[] };
  try {
    const [calls, failures, p50, p95, p99] = await Promise.all([
      promQuery(
        url,
        `sum by (service_name, span_name) (increase(traces_span_metrics_calls_total{site="${site}"}[${WINDOW}]))`,
        fetchFn,
      ),
      promQuery(
        url,
        `sum by (service_name, span_name) (increase(traces_span_metrics_calls_total{site="${site}",status_code="STATUS_CODE_ERROR"}[${WINDOW}]))`,
        fetchFn,
      ),
      promQuery(
        url,
        `histogram_quantile(0.5, sum by (service_name, span_name, le) (rate(traces_span_metrics_duration_milliseconds_bucket{site="${site}"}[${WINDOW}])))`,
        fetchFn,
      ),
      promQuery(
        url,
        `histogram_quantile(0.95, sum by (service_name, span_name, le) (rate(traces_span_metrics_duration_milliseconds_bucket{site="${site}"}[${WINDOW}])))`,
        fetchFn,
      ),
      promQuery(
        url,
        `histogram_quantile(0.99, sum by (service_name, span_name, le) (rate(traces_span_metrics_duration_milliseconds_bucket{site="${site}"}[${WINDOW}])))`,
        fetchFn,
      ),
    ]);
    const map = new Map<string, OperationStat>();
    const row = (service: string, name: string) => {
      const k = `${service}\n${name}`;
      let r = map.get(k);
      if (!r) {
        r = { service, name, calls: 0, failures: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
        map.set(k, r);
      }
      return r;
    };
    for (const s of calls) {
      if (s.metric.service_name && s.metric.span_name)
        row(s.metric.service_name, s.metric.span_name).calls = Math.round(num(s.value?.[1]));
    }
    for (const s of failures) {
      if (s.metric.service_name && s.metric.span_name)
        row(s.metric.service_name, s.metric.span_name).failures = Math.round(num(s.value?.[1]));
    }
    for (const s of p50) {
      if (s.metric.service_name && s.metric.span_name)
        row(s.metric.service_name, s.metric.span_name).p50Ms = Math.round(num(s.value?.[1]));
    }
    for (const s of p95) {
      if (s.metric.service_name && s.metric.span_name)
        row(s.metric.service_name, s.metric.span_name).p95Ms = Math.round(num(s.value?.[1]));
    }
    for (const s of p99) {
      if (s.metric.service_name && s.metric.span_name)
        row(s.metric.service_name, s.metric.span_name).p99Ms = Math.round(num(s.value?.[1]));
    }
    const operations = [...map.values()].filter((r) => r.calls > 0 || r.failures > 0).sort((a, b) => b.calls - a.calls);
    return { configured: true as const, windowS: WINDOW_S, operations };
  } catch (err) {
    return { configured: true as const, error: err instanceof Error ? err.message : "unreachable" };
  }
}

const fromEnv = (): Options => ({ url: process.env.PROMETHEUS_URL ?? "" });

const cachedCentral = ttlCache(
  () => readCentralProcedures(fromEnv()),
  (v) => v === null,
);
export function centralProcedures(maxAgeMs = 15_000) {
  return cachedCentral("central", maxAgeMs);
}

const cachedSite = ttlCache(
  (site) => readSiteProcedures(site, fromEnv()),
  (v) => "error" in v,
);
export function siteProcedures(site: string, maxAgeMs = 30_000) {
  return cachedSite(site, maxAgeMs);
}
