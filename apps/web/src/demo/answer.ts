import { demoState } from "./model.ts";
import { demoStep } from "./step.ts";

const NONE = { configured: false };
const WINDOW = { uptimePct: null, device: null, delay: null };
const state = () => demoState(demoStep());
const ANSWERS: Partial<Record<string, (input: { site?: string } | undefined) => unknown>> = {
  sites: () => state().sites,
  fleetBeats: () => state().beats,
  audit: (input) => state().audit.filter((a) => !input?.site || a.site_id === input.site),
  heartbeats: () => [],
  centralStatus: () => ({
    uptimeS: state().nowTick * 15,
    rssMb: 64,
    windowS: 3600,
    procedures: [],
    statsSource: "memory",
    outside: NONE,
    links: [],
    loki: false,
    simulate: [],
  }),
  problems: () => ({ site: [], central: [] }),
  commands: () => [],
  scenarioRuns: () => [],
  siteHistory: () => ({ days: [], windows: { "24h": WINDOW, "7d": WINDOW, "30d": WINDOW } }),
  siteSeries: () => ({ bucketS: 300, points: [] }),
  siteIssues: () => NONE,
  siteErrorTraces: () => NONE,
  siteMetrics: () => NONE,
  trace: () => NONE,
  siteLogs: () => [],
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
