import { setTimeout as wait } from "node:timers/promises";
import { TRPCError } from "@trpc/server";
import { errorFields } from "@fleetbeat/telemetry";
import { audit, sql } from "./db.ts";
import { siteIssues } from "./glitchtip.ts";
import { lokiSiteLogs } from "./loki.ts";
import { errors, reportTrpcError } from "./observe.ts";
import { requestRestart, simulate, simulateSites, type Ctx, type SITE_KINDS } from "./simulate.ts";
import { BACKFILL_AFTER_S, siteStatus } from "./status.ts";
import {
  scenario,
  s,
  type Audit,
  type Clock,
  type Fault,
  type Site,
  type Observer,
  type Result,
  type Step,
} from "./scenario-steps.ts";

export { scenario, s, type Audit, type Fault, type Site, type Observer } from "./scenario-steps.ts";

export const SCENARIOS = ["recovery", "outage", "errors"] as const;
type ScenarioName = (typeof SCENARIOS)[number];
const NEEDS: Record<ScenarioName, (typeof SITE_KINDS)[number][]> = {
  recovery: ["crash", "hang", "stuck-queue"],
  outage: ["link-cut"],
  errors: ["error"],
};
export type StoredStep = {
  step: string;
  expect: string;
  ok: boolean | null;
  seen: string | null;
  commandId: number | null;
};
type Issues = (site: string) => ReturnType<typeof siteIssues>;
type SiteKind = (typeof SITE_KINDS)[number];
const KIND: Record<Exclude<Fault, "reconnect">, SiteKind> = {
  crash: "crash",
  hang: "hang",
  stuck: "stuck-queue",
  cut: "link-cut",
};
const LINK_CUT_MIN = 2;
// agent defaults: poll 5 s, then the next heartbeat (15 s) reaches central on the next sync (5 s)
const HEARTBEAT_LAG_S = 5 + 15 + 5;
const refPattern = (id: number) => `ref=${id}([^0-9]|$)`;

const stopping = new AbortController();
export const stopScenarios = () => stopping.abort();
const realClock: Clock = { now: Date.now, sleep: (ms) => wait(ms, undefined, { signal: stopping.signal }) };

export async function interruptRuns() {
  await sql`UPDATE scenario_runs SET status = 'interrupted', finished_at = now() WHERE status = 'running'`;
}

type Tracker = { run: Ctx & { run: number }; site: string; gate: number | null; issued: number | null };
type SiteState = {
  last_seen: Date | null;
  health: Site["health"];
  host: { containers?: { name: string; startedAt?: string }[] } | null;
  finished: boolean;
  fresh: boolean;
};

async function issue(t: Tracker, kind: SiteKind, minutes?: number) {
  const [{ id }] = (await simulateSites(t.run, { sites: [t.site], kind, minutes })).commands;
  t.issued ??= id;
  return (t.gate = id);
}

async function commandStatus(site: string, id: number) {
  const [row] = await sql<{ status: string }[]>`SELECT status FROM commands WHERE id = ${id} AND site_id = ${site}`;
  return row?.status;
}

async function siteState(t: Tracker) {
  const [row] = await sql<SiteState[]>`
    SELECT l.last_seen, l.health, l.host,
      c.id IS NULL OR c.finished_at IS NOT NULL AS finished,
      c.id IS NULL OR coalesce(l.state_at > c.finished_at, false) AS fresh
    FROM sites l LEFT JOIN commands c ON c.id = ${t.gate}::bigint WHERE l.id = ${t.site}`;
  return row;
}

type Logs = (site: string) => Promise<{ configured: boolean; lines: { line: string }[] | null }>;
async function hasLine(site: string, id: number, logs: Logs) {
  const { lines } = await logs(site);
  return lines ? lines.some((l) => new RegExp(refPattern(id)).test(l.line)) : false;
}

async function hasLateBeat(site: string) {
  const rows = await sql`SELECT FROM site_heartbeats WHERE site_id = ${site}
    AND received_at - at > make_interval(secs => ${BACKFILL_AFTER_S}) LIMIT 1`;
  return rows.length > 0;
}

function siteObserver(t: Tracker): Observer {
  const site = t.site;
  return {
    site: async () => {
      const r = await siteState(t);
      if (!r?.finished) return undefined;
      const status = siteStatus(r.last_seen, r.health?.status, new Date());
      return { id: site, status, lastSeen: r.last_seen?.toISOString() ?? null, health: r.health, fresh: r.fresh };
    },
    audit: async () => {
      const rows = await sql<(Omit<Audit, "id"> & { id: string })[]>`SELECT id, site_id, action, detail, trace_id
        FROM audit WHERE site_id = ${site} ORDER BY id DESC LIMIT 50`;
      return rows.map((a) => ({ ...a, id: Number(a.id) }));
    },
    startedAt: async () => {
      const r = await siteState(t);
      const at = r?.fresh ? r.host?.containers?.find((c) => c.name === `fb-${site}-appserver`)?.startedAt : undefined;
      if (!at) throw new Error(`no appserver start seen after command ${t.gate}`);
      return at;
    },
    inject: async (fault) => {
      if (fault !== "reconnect") await issue(t, KIND[fault], fault === "cut" ? LINK_CUT_MIN : undefined);
    },
    restart: async () => (t.gate = (await requestRestart(t.run, site, "appserver")).id),
    commandStatus: (id) => commandStatus(site, id),
    anyLate: async () => hasLateBeat(site),
  };
}

function untilCancelled(clock: Clock, t: Tracker): Clock {
  const running = async () =>
    (await sql`SELECT FROM scenario_runs WHERE id = ${t.run.run} AND status = 'running'`).length > 0;
  return {
    now: clock.now,
    sleep: async (ms) => {
      for (let left = ms; left > 0; left -= 1000) {
        await clock.sleep(Math.min(1000, left));
        if (!(await running())) throw new Error("the run ended");
      }
    },
  };
}

function errorSteps(t: Tracker, r: ReturnType<typeof scenario>, clock: Clock, issues: Issues, logs: Logs): Step[] {
  let errorAt = 0;
  let errorRef: number | null = null;
  const siteError: Step = {
    name: "site error",
    expect: "an error line with the command's ref reaches the site's logs, or skipped without Loki",
    fn: async () => {
      errorAt = clock.now();
      const id = (errorRef = await issue(t, "error"));
      if (!(await logs(t.site)).configured) {
        await r.until("command done", 60, async () => (await commandStatus(t.site, id)) === "done");
        return "skipped: Loki not configured";
      }
      return `logged after ${s(await r.until("error line", 60, () => hasLine(t.site, id, logs)))}`;
    },
  };
  const glitchtipIssue: Step = {
    name: "GlitchTip issue",
    expect: "an issue tagged with the site carries the error's ref, or skipped without GlitchTip",
    fn: async () => {
      const ref = errorRef;
      if (ref === null) throw new Error("no site error to look for");
      let skipped = false;
      const found = await r.until("GlitchTip issue", 60, async () => {
        const got = await issues(t.site);
        if (!got.configured) return (skipped = true);
        return !!got.issues?.some(
          (i) => new RegExp(refPattern(ref)).test(i.title) && Date.parse(i.lastSeen) >= errorAt,
        );
      });
      return skipped ? "skipped: GlitchTip not configured" : `issue after ${s(found)}`;
    },
  };
  const centralError: Step = {
    name: "central error",
    expect: "a simulated central error is stored in central errors with its ref",
    fn: async () => {
      const err = await simulate(t.run, { central: true, kind: "error" }).then(
        () => undefined,
        (e: unknown) => e,
      );
      if (!(err instanceof TRPCError) || err.code !== "INTERNAL_SERVER_ERROR") {
        throw err instanceof Error ? err : new Error("central error not raised");
      }
      reportTrpcError(errors)({ error: err, path: "simulate" });
      const stored = async () =>
        (await sql`SELECT FROM central_errors WHERE procedure = 'simulate' AND message = ${err.message} LIMIT 1`)
          .length > 0;
      return `stored after ${s(await r.until("central error row", 10, stored))}`;
    },
  };
  return [siteError, glitchtipIssue, centralError];
}

function plans(
  t: Tracker,
  r: ReturnType<typeof scenario>,
  clock: Clock,
  issues: Issues,
  logs: Logs,
): Record<ScenarioName, Step[]> {
  const redThenAutoheal: Step = {
    ...r.steps.hang,
    expect: "red, then autoheal restarts the hung app, green again",
    fn: () => r.restartedThenGreen("hang", "autoheal restart", 45, true),
  };
  return {
    recovery: [r.steps.crash, redThenAutoheal, r.steps.stuck],
    outage: [r.steps.linkCut],
    errors: errorSteps(t, r, clock, issues, logs),
  };
}

async function insertRun(ctx: Ctx, site: string, name: ScenarioName, steps: StoredStep[]) {
  const [row] = await sql<{ id: string }[]>`INSERT INTO scenario_runs (site_id, scenario, requested_by, trace_id, steps)
    SELECT id, ${name}, ${ctx.actor}, ${ctx.traceId}, ${sql.json(steps as never)} FROM sites
    WHERE id = ${site} AND host->'simulate' ?& ${sql.array(NEEDS[name])}
    ON CONFLICT DO NOTHING RETURNING id`;
  if (row) return Number(row.id);
  const [known] = await sql<
    { offers: boolean }[]
  >`SELECT coalesce(host->'simulate' ?& ${sql.array(NEEDS[name])}, false) AS offers
    FROM sites WHERE id = ${site}`;
  if (!known) throw new TRPCError({ code: "NOT_FOUND" });
  if (known.offers) throw new TRPCError({ code: "CONFLICT", message: `a scenario is running on ${site}` });
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${site} does not offer ${NEEDS[name].join(", ")}` });
}

export async function startScenario(
  ctx: Ctx,
  site: string,
  name: ScenarioName,
  clock: Clock = realClock,
  issues: Issues = (l) => siteIssues(l, 0),
  logs: Logs = async (l) => ({ configured: !!process.env.LOKI_URL, lines: await lokiSiteLogs(l, 200) }),
) {
  const t: Tracker = {
    run: { actor: ctx.actor, traceId: ctx.traceId, log: ctx.log, run: 0 },
    site,
    gate: null,
    issued: null,
  };
  let current = 0;
  const stored: StoredStep[] = [];
  const onEnd = (result: Result) => {
    stored[current] = { ...result, commandId: t.issued };
  };
  const r = scenario(siteObserver(t), untilCancelled(clock, t), { end: onEnd }, HEARTBEAT_LAG_S);
  const plan = plans(t, r, clock, issues, logs)[name];
  stored.push(...plan.map((p) => ({ step: p.name, expect: p.expect, ok: null, seen: null, commandId: null })));
  const runId = (t.run.run = await insertRun(ctx, site, name, stored));
  await audit(ctx.actor, site, "scenario.started", { runId, scenario: name }, ctx.traceId);
  ctx.log.info("scenario.started", { site, runId, scenario: name, actor: ctx.actor, traceId: ctx.traceId });

  const save = (status: "running" | "passed" | "failed") => sql`UPDATE scenario_runs
    SET steps = ${sql.json(stored as never)}, status = ${status},
      finished_at = CASE WHEN ${status} = 'running' THEN NULL ELSE now() END
    WHERE id = ${runId} AND status = 'running'`;
  const ended = async () => {
    const [end] = await sql<{ status: string }[]>`SELECT status FROM scenario_runs WHERE id = ${runId}`;
    ctx.log.info("scenario.ended", { site, runId, status: end?.status ?? "deleted" });
    if (end?.status !== "cancelled") return;
    await issue(t, "reset").catch((err) => ctx.log.warn("scenario.reset_failed", { site, runId, ...errorFields(err) }));
  };
  const drive = async () => {
    for (const [i, step] of plan.entries()) {
      current = i;
      t.issued = null;
      await r.step(step);
      if (stopping.signal.aborted) return;
      if (!(await save("running")).count) return ended();
    }
    const status = r.results.every((x) => x.ok) ? "passed" : "failed";
    if (!(await save(status)).count) return ended();
    ctx.log.info("scenario.ended", { site, runId, status });
  };
  return {
    id: runId,
    done: drive().catch(async (err) => {
      errors.report(err, { procedure: "scenario", site, runId });
      await sql`UPDATE scenario_runs SET status = 'failed', finished_at = now()
        WHERE id = ${runId} AND status = 'running'`.catch(() => {});
    }),
  };
}
