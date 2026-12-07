type LokiStream = { stream: Record<string, string>; values: [string, string][] };
type LokiBody = { status?: string; data?: { result?: LokiStream[] } };
type Options = { url: string; limit?: number; hours?: number; fetchFn?: typeof fetch };

export type LokiLogLine = {
  key: string;
  at: string;
  source: string;
  line: string;
  late: boolean;
  traceId: string | null;
  loki: true;
};

const SITE_ID = /^[a-z0-9-]+$/;
const INTERNAL = new Set([
  "detected_level",
  "log_file_path",
  "log_iostream",
  "observed_timestamp",
  "redaction_redacted_count",
  "scope_name",
  "scope_version",
  "service_name",
  "time",
  "site",
  "release",
  "level",
  "event",
  "traceId",
]);

async function queryLoki(url: string, query: string, limit: number, hours: number, fetchFn: typeof fetch) {
  const endNs = BigInt(Date.now()) * 1_000_000n;
  const startNs = endNs - BigInt(hours) * 3_600_000_000_000n;
  const qs = new URLSearchParams({
    query,
    limit: String(limit),
    start: startNs.toString(),
    end: endNs.toString(),
    direction: "backward",
  });
  const res = await fetchFn(`${url.replace(/\/$/, "")}/loki/api/v1/query_range?${qs}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Loki HTTP ${res.status}`);
  const body = (await res.json()) as LokiBody;
  if (body.status !== "success" || !Array.isArray(body.data?.result)) throw new Error("Loki query failed");
  return body.data.result;
}

function buildLine(stream: Record<string, string>, body: string): string {
  const level = Number(stream.level ?? stream.detected_level ?? 30);
  const obj: Record<string, unknown> = {
    level: Number.isFinite(level) ? level : 30,
    event: stream.event || body,
  };
  for (const [k, v] of Object.entries(stream)) {
    if (!INTERNAL.has(k) && v !== "") obj[k] = v;
  }
  return JSON.stringify(obj);
}

export async function readLokiLogs(
  site: string,
  { url, limit = 200, hours = 24, fetchFn = fetch }: Options,
): Promise<LokiLogLine[] | null> {
  if (!url || !SITE_ID.test(site)) return null;
  const result = await queryLoki(url, `{service_name=~"agent|appserver"} | site="${site}"`, limit, hours, fetchFn);
  const out: LokiLogLine[] = [];
  let idx = 0;
  for (const entry of result) {
    const s = entry.stream ?? {};
    const source = s.service_name || "site";
    const traceId = s.traceId || null;
    for (const [tsNano, msg] of entry.values ?? []) {
      const ms = Number(BigInt(tsNano) / 1_000_000n);
      out.push({
        key: `loki:${tsNano}:${idx++}`,
        at: new Date(ms).toISOString(),
        source,
        line: buildLine(s, msg),
        late: false,
        traceId,
        loki: true,
      });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}

export type LokiProblemGroup = {
  level: "error" | "warn";
  source: string;
  message: string;
  detail: string | null;
  traceId: string | null;
  count: number;
  first: string;
  last: string;
};

export async function readLokiProblems(
  site: string,
  { url, hours = 24, fetchFn = fetch }: Options,
): Promise<LokiProblemGroup[] | null> {
  if (!url || !SITE_ID.test(site)) return null;
  const result = await queryLoki(
    url,
    `{service_name=~"agent|appserver"} | site="${site}" | level >= 40`,
    2000,
    hours,
    fetchFn,
  );
  type Acc = {
    level: number;
    source: string;
    message: string;
    detail: string | null;
    detailAt: number;
    traceId: string | null;
    traceAt: number;
    count: number;
    first: number;
    last: number;
  };
  const groups = new Map<string, Acc>();
  for (const entry of result) {
    const s = entry.stream ?? {};
    const source = s.service_name || "site";
    const lvl = Number(s.level ?? s.detected_level ?? 40);
    const level = Number.isFinite(lvl) ? lvl : 40;
    const errDetail = s.error || null;
    const tid = s.traceId || null;
    for (const [tsNano, msg] of entry.values ?? []) {
      const ms = Number(BigInt(tsNano) / 1_000_000n);
      const message = s.event || s.msg || msg;
      const k = `${source}\n${message}`;
      const g = groups.get(k);
      if (!g) {
        groups.set(k, {
          level,
          source,
          message,
          detail: errDetail,
          detailAt: errDetail ? ms : -1,
          traceId: tid,
          traceAt: tid ? ms : -1,
          count: 1,
          first: ms,
          last: ms,
        });
      } else {
        g.count++;
        if (level > g.level) g.level = level;
        if (ms < g.first) g.first = ms;
        if (ms > g.last) g.last = ms;
        if (errDetail && ms >= g.detailAt) {
          g.detail = errDetail;
          g.detailAt = ms;
        }
        if (tid && ms >= g.traceAt) {
          g.traceId = tid;
          g.traceAt = ms;
        }
      }
    }
  }
  return [...groups.values()]
    .sort((a, b) => b.last - a.last)
    .slice(0, 50)
    .map((g) => ({
      level: g.level >= 50 ? "error" : "warn",
      source: g.source,
      message: g.message,
      detail: g.detail,
      traceId: g.traceId,
      count: g.count,
      first: new Date(g.first).toISOString(),
      last: new Date(g.last).toISOString(),
    }));
}

export function lokiSiteLogs(site: string, limit: number) {
  return readLokiLogs(site, { url: process.env.LOKI_URL ?? "", limit });
}

export function lokiSiteProblems(site: string, hours: number) {
  return readLokiProblems(site, { url: process.env.LOKI_URL ?? "", hours });
}
