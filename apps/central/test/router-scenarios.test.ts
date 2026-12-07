import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parseIssues } from "../src/glitchtip.ts";
import { r, db, sc, it, traceId, log, site, admin, code, ago, hb, advertise, useDb } from "./helpers.ts";

useDb("router_scenarios");

it("simulate and scenarios need the admin token and a named person", async () => {
  const callers = [
    r.appRouter.createCaller({ admin: false, actor: "viewer", traceId, log }),
    r.appRouter.createCaller({ admin: false, traceId, log }),
    r.appRouter.createCaller({ admin: true, traceId, log }),
    site("a", "tok-a"),
  ];
  for (const caller of callers) {
    for (const call of [
      caller.simulate({ sites: ["a"], kind: "crash" }),
      caller.scenarioStart({ site: "a", scenario: "recovery" }),
      caller.scenarioCancel({ id: 1 }),
      caller.scenarioRuns(),
    ])
      assert.equal(await code(call), "UNAUTHORIZED");
  }
  assert.equal((await db.sql`SELECT id FROM scenario_runs`).length, 0);
});

const KINDS = ["crash", "hang", "stuck-queue", "error", "link-cut"];
async function fakeRun(
  name: "recovery" | "outage" | "errors",
  {
    deaf = false,
    slow = false,
    issues = async (): Promise<{ configured: false }> => ({ configured: false }),
    loki = true,
  }: { deaf?: boolean; slow?: boolean; issues?: Parameters<typeof sc.startScenario>[4]; loki?: boolean } = {},
) {
  const a = site("a", "tok-a");
  let t = Date.now();
  const st = {
    status: "ok" as "ok" | "degraded" | "down",
    checks: {} as Record<string, { ok: boolean }>,
    started: 1,
    cutUntil: 0,
  };
  let later: [number, () => unknown][] = [];
  const shipped: { line: string }[] = [];
  const sync = (items: { kind: "log" | "heartbeat"; at: string; body: string }[]) => {
    for (const i of items) if (i.kind === "log") shipped.push({ line: i.body });
    return a.agent.sync({ stream: randomUUID(), items: items.map((i, n) => ({ ...i, seq: n + 1, source: "agent" })) });
  };
  const effects: Record<string, (c: { id: number; minutes: number | null }) => void> = {
    crash: () => later.push([t + 3000, () => st.started++]),
    hang: () => {
      Object.assign(st, { status: "down", checks: { app: { ok: false } } });
      later.push([
        t + (slow ? 30_000 : 10_000),
        () => Object.assign(st, { status: "ok", checks: {}, started: st.started + 1 }),
      ]);
    },
    "stuck-queue": () => Object.assign(st, { status: "degraded", checks: { queue: { ok: false } } }),
    restart: () => Object.assign(st, { status: "ok", checks: {}, started: st.started + 1 }),
    "link-cut": (c) => {
      st.cutUntil = t + (c.minutes ?? 0) * 60_000;
      later.push([
        st.cutUntil,
        () =>
          sync([
            ...[100, 85, 70, 55].map((s) => ({ kind: "heartbeat" as const, at: ago(s), body: hb("ok") })),
            { kind: "log", at: ago(110), body: `simulated link-cut ref=${c.id}` },
          ]),
      ]);
    },
    error: (c) =>
      later.push([
        t + 2000,
        () =>
          sync([{ kind: "log", at: ago(0), body: JSON.stringify({ level: 50, msg: `simulated error ref=${c.id}` }) }]),
      ]),
  };
  let n = -1;
  const tick = async () => {
    n++;
    const due = later.filter(([at]) => at <= t);
    later = later.filter(([at]) => at > t);
    for (const [, fx] of due) await fx();
    if (t < st.cutUntil || (slow && n % 5)) return;
    const startedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, st.started)).toISOString();
    if (!slow || n % 15 === 0)
      await a.agent.heartbeat({
        release: "1.4.2",
        health: { status: st.status, checks: st.checks },
        host: {
          load1: 0,
          memPct: 1,
          diskPct: 1,
          uptimeS: 1,
          simulate: KINDS,
          containers: [{ name: "fb-a-appserver", state: "running", health: null, restarts: 0, startedAt }],
        },
      });
    if (deaf) {
      st.started++;
      return;
    }
    for (const c of await a.agent.poll()) {
      effects[c.kind === "simulate" ? (c.target ?? "") : c.kind](c);
      await a.agent.result({ id: c.id, ok: true, output: "", traceId: c.traceId });
    }
  };
  await tick();
  const { done } = await sc.startScenario(
    { actor: "dr-test", traceId, log },
    "a",
    name,
    {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        await tick();
      },
    },
    issues,
    async () => ({ configured: loki, lines: loki ? shipped : null }),
  );
  await done;
  return (await admin().scenarioRuns({ site: "a" }))[0];
}

it("each scenario runs against a fake site: every step stored with ok, seen and the command it issued, under the person and trace id", async () => {
  process.env.SIMULATE = "error";
  const issue = (title: string, lastSeen: string) => parseIssues([{ id: "1", title, firstSeen: lastSeen, lastSeen }]);
  const errorRef = async () =>
    Number((await db.sql<{ id: string }[]>`SELECT id FROM commands WHERE target = 'error'`)[0].id);
  const errors = (glitchTip: [boolean, string]) => [
    ["site error", true, "logged after 3.0 s"],
    ["GlitchTip issue", ...glitchTip],
    ["central error", true, "stored"],
  ];
  const rows: [string, Parameters<typeof fakeRun>, string, unknown[]][] = [
    [
      "recovery",
      ["recovery"],
      "passed",
      [
        ["crash", true, "restarted after 4.0 s, green after 4.0 s"],
        ["hang", true, "red after 2.0 s, restarted after 11.0 s, green after 11.0 s"],
        ["stuck queue", true, "degraded after 2.0 s, green after 1.0 s, audited"],
      ],
    ],
    [
      "recovery with a 5 s poll and 15 s heartbeats",
      ["recovery", { slow: true }],
      "passed",
      [
        ["crash", true, "restarted after 15.0 s, green after 15.0 s"],
        ["hang", true, "red after 15.0 s, restarted after 45.0 s, green after 45.0 s"],
        ["stuck queue", true, "degraded after 15.0 s, green after 10.0 s, audited"],
      ],
    ],
    [
      "outage",
      ["outage"],
      "passed",
      [["link cut", true, "silent after 21.0 s, green 1.0 s after reconnect, 4 heartbeats backfilled"]],
    ],
    ["errors without GlitchTip", ["errors"], "passed", errors([true, "skipped: GlitchTip not configured"])],
    [
      "errors without Loki",
      ["errors", { loki: false }],
      "passed",
      [
        ["site error", true, "skipped: Loki not configured"],
        ["GlitchTip issue", true, "skipped: GlitchTip not configured"],
        ["central error", true, "stored"],
      ],
    ],
    [
      "errors with the issue",
      [
        "errors",
        {
          issues: async () => ({
            configured: true,
            issues: issue(`Error: simulated error ref=${await errorRef()}`, new Date().toISOString()),
          }),
        },
      ],
      "passed",
      errors([true, "issue after 0.0 s"]),
    ],
    [
      "errors with only another ref or an old issue",
      [
        "errors",
        {
          issues: async () => ({
            configured: true,
            issues: [
              ...issue(`simulated error ref=${await errorRef()}0`, new Date().toISOString()),
              ...issue(`simulated error ref=${await errorRef()}`, ago(600)),
            ],
          }),
        },
      ],
      "failed",
      errors([false, "GlitchTip issue not seen within 60 s"]),
    ],
  ];
  for (const [label, args, status, steps] of rows) {
    await db.sql`TRUNCATE scenario_runs, audit, commands, site_heartbeats, central_errors`;
    const run = await fakeRun(...args);
    assert.deepEqual(
      [run.status, run.steps.map((s) => [s.step, s.ok, s.seen?.replace(/^stored after .*/, "stored")])],
      [status, steps],
      label,
    );
    const cmds = await db.sql<
      { id: string; kind: string; requested_by: string; trace_id: string; status: string }[]
    >`SELECT id, kind, requested_by, trace_id, status FROM commands ORDER BY id`;
    assert.deepEqual(
      run.steps.flatMap((s) => (s.commandId === null ? [] : [s.commandId])),
      cmds.filter((c) => c.kind === "simulate").map((c) => Number(c.id)),
      label,
    );
    assert.deepEqual(
      [...new Set(cmds.map((c) => `${c.requested_by} ${c.trace_id} ${c.status}`))],
      [`dr-test ${traceId} done`],
      label,
    );
  }
}, 30_000);

it("a heartbeat showing the effect before the step's command finished is not counted", async () => {
  const run = await fakeRun("recovery", { deaf: true });
  assert.deepEqual(
    [run.status, run.steps[0].ok, run.steps[0].seen],
    ["failed", false, "container restart not seen within 35 s"],
  );
}, 30_000);

it("a second scenario or a simulate on a site with a running scenario is refused; cancel stores cancelled and the runner sends reset", async () => {
  await site("a", "tok-a").agent.heartbeat({
    ...JSON.parse(hb("degraded")),
    host: { ...JSON.parse(hb("degraded")).host, simulate: KINDS },
  });
  await advertise("b", ["crash"]);
  const { id } = await admin().scenarioStart({ site: "a", scenario: "recovery" });
  const refused: [string, () => Promise<unknown>, string][] = [
    ["second start", () => admin().scenarioStart({ site: "a", scenario: "outage" }), "CONFLICT"],
    ["simulate on a and b", () => admin().simulate({ sites: ["b", "a"], kind: "crash" }), "CONFLICT"],
    ["quoted site id", () => admin().scenarioStart({ site: "a' OR '1'='1", scenario: "recovery" }), "BAD_REQUEST"],
  ];
  for (const [name, call, expected] of refused) assert.equal(await code(call()), expected, name);
  assert.deepEqual(await admin().scenarioCancel({ id }), { ok: true });
  assert.equal(await code(admin().scenarioCancel({ id })), "NOT_FOUND");
  let reset: { requested_by: string; trace_id: string }[] = [];
  for (let i = 0; i < 50 && !reset.length; i++) {
    await new Promise((ok) => setTimeout(ok, 100));
    reset = await db.sql`SELECT requested_by, trace_id FROM commands WHERE target = 'reset'`;
  }
  assert.deepEqual([...reset], [{ requested_by: "dr-test", trace_id: traceId }]);
  assert.deepEqual(
    (await admin().scenarioRuns()).map((x) => [x.id, x.status, x.steps.length]),
    [[id, "cancelled", 3]],
  );
  assert.equal((await db.sql`SELECT id FROM commands WHERE site_id = 'b'`).length, 0);
});

it("boot turns running scenario runs into interrupted", async () => {
  await db.sql`INSERT INTO scenario_runs (site_id, scenario, requested_by, status) VALUES ('a', 'recovery', 'x', 'running'), ('b', 'outage', 'x', 'passed')`;
  await sc.interruptRuns();
  assert.deepEqual(
    (await admin().scenarioRuns()).map((x) => [x.site, x.status, !!x.finishedAt]),
    [
      ["b", "passed", false],
      ["a", "interrupted", true],
    ],
  );
});

it("without Loki the site error step still waits for the site to run its command", async () => {
  process.env.SIMULATE = "error";
  await db.sql`TRUNCATE scenario_runs, audit, commands, site_heartbeats, central_errors`;
  let atNextStep: string | undefined;
  const run = await fakeRun("errors", {
    loki: false,
    issues: async () => {
      atNextStep ??= (await db.sql<{ status: string }[]>`SELECT status FROM commands WHERE target = 'error'`)[0]
        ?.status;
      return { configured: false };
    },
  });
  assert.equal(run.status, "passed");
  assert.equal(atNextStep, "done");
});
