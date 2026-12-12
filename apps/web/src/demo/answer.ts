import { demoState } from "./model.ts";
import { demoStep } from "./step.ts";
import { demoHeartbeats, demoHistory, demoSeries } from "./trends.ts";

const NONE = { configured: false };
const state = () => demoState(demoStep());
const LEVEL: Record<string, number> = { down: 50, degraded: 40 };
function demoLogs(site: string) {
  const { beats, audit } = state();
  const line = (o: Record<string, unknown>) => JSON.stringify(o);
  const fromBeats = (beats.sites[site] ?? []).map((b) => ({
    key: `b${b.at}`,
    at: b.at,
    source: "agent",
    line: line({ level: LEVEL[b.status] ?? 30, event: "heartbeat sent", status: b.status, delayS: b.delayS }),
    late: b.delayS > 30,
    traceId: null,
  }));
  const fromAudit = audit
    .filter((a) => a.site_id === site)
    .map((a) => ({
      key: `a${a.id}`,
      at: a.at,
      source: "agent",
      line: line({ level: 40, event: a.action, ...a.detail }),
      late: false,
      traceId: null,
    }));
  return [...fromBeats, ...fromAudit].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
}

const BAD: Record<string, "error" | "warn"> = { down: "error", degraded: "warn" };
function demoProblems(site: string) {
  const groups = new Map<
    string,
    {
      level: "error" | "warn";
      source: string;
      message: string;
      detail: null;
      traceId: null;
      count: number;
      first: string;
      last: string;
    }
  >();
  for (const b of state().beats.sites[site] ?? []) {
    const level = BAD[b.status];
    if (!level) continue;
    const message = b.status === "down" ? "app health check failing" : "app degraded";
    const g = groups.get(message);
    if (g) Object.assign(g, { count: g.count + 1, last: b.at });
    else
      groups.set(message, {
        level,
        source: "agent",
        message,
        detail: null,
        traceId: null,
        count: 1,
        first: b.at,
        last: b.at,
      });
  }
  return [...groups.values()];
}

const ANSWERS: Partial<
  Record<string, (input: { site?: string; after?: number; range?: "24h" | "7d" } | undefined) => unknown>
> = {
  sites: () => state().sites,
  fleetBeats: () => state().beats,
  audit: (input) => state().audit.filter((a) => !input?.site || a.site_id === input.site),
  heartbeats: (input) => demoHeartbeats(input?.site ?? "", input?.after),
  centralStatus: () => ({
    uptimeS: state().nowTick * 15,
    rssMb: 64,
    windowS: 3600,
    procedures: [],
    statsSource: "memory",
    outside: NONE,
    links: [],
    loki: true,
    simulate: [],
  }),
  problems: (input) => ({ site: demoProblems(input?.site ?? ""), central: [] }),
  commands: () => [],
  scenarioRuns: () => [],
  siteHistory: (input) => demoHistory(input?.site ?? ""),
  siteSeries: (input) => demoSeries(input?.site ?? "", input?.range ?? "24h"),
  siteIssues: () => NONE,
  siteErrorTraces: () => NONE,
  siteMetrics: () => NONE,
  trace: () => NONE,
  siteLogs: (input) => demoLogs(input?.site ?? ""),
  request: () => ({ id: 0 }),
  clientError: () => ({ stored: false }),
};

export function demoFetch(url: string | URL | Request): Promise<Response> {
  const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
  const path = new URL(href, "http://demo").pathname.replace(/^\/trpc\//, "");
  const answer = ANSWERS[path];
  const raw = new URL(href, "http://demo").searchParams.get("input");
  const input = raw ? (JSON.parse(raw) as { site?: string }) : undefined;
  const body = answer
    ? { result: { data: answer(input) } }
    : {
        error: { message: `Not part of the demo: ${path}`, code: -32004, data: { code: "NOT_FOUND", httpStatus: 404 } },
      };
  return Promise.resolve(Response.json(body, { status: answer ? 200 : 404 }));
}
