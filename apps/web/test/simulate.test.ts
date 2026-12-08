import { test, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { toast } from "@ui-sdk/react/toast";

const asked: { title: string; yes: boolean }[] = [];
let yes = false;
vi.mock("@ui-sdk/react/alert-dialog", () => ({
  confirm: async ({ title }: { title: string }) => (asked.push({ title, yes }), yes),
}));

const mem = new Map<string, string>();
Object.assign(globalThis, {
  sessionStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, v),
    removeItem: (k: string) => mem.delete(k),
  },
});
const s = {
  ...(await import("../src/atoms/client.ts")),
  ...(await import("../src/atoms/session.ts")),
  ...(await import("../src/atoms/simulate.ts")),
};
s.setSessionId("s1");
const { simulate } = await import("../src/actions.ts");
const { CENTRAL, kindsFor, pickTargets, simulateRequest, simulateTargets } =
  await import("../src/components/simulate/targets.ts");
const { cancelScenario, scenariosFor, startScenario } = await import("../src/components/simulate/scenarios.ts");
const { ScenarioRuns, ScenarioRunView, ScenarioSection } =
  await import("../src/components/simulate/ScenarioSection.tsx");
const { Provider } = await import("jotai");
const { renderToString } = await import("react-dom/server");
const { createElement } = await import("react");
const json = (data: unknown) =>
  new Response(JSON.stringify({ result: { data } }), { headers: { "content-type": "application/json" } });

const site = (id: string, simulate?: string[]) => ({
  id,
  name: `Site ${id}`,
  lastSeen: "2026-12-07T10:00:00.000Z",
  release: "1.4.2",
  health: { status: "ok", checks: {} },
  host: { load1: 1, memPct: 30, diskPct: 50, uptimeS: 1, simulate },
  status: "green",
});

test("only advertising sites and central are listed, and the kinds are those every picked target advertises", () => {
  const sites = [
    site("a", ["crash", "hang", "link-cut"]),
    site("b", []),
    site("c"),
    site("d", ["hang", "crash", "reset"]),
  ];
  const targets = simulateTargets(sites as never, ["error"]);
  assert.deepEqual(
    targets.map((t) => t.value),
    [CENTRAL, "a", "d"],
  );
  assert.deepEqual(
    simulateTargets(sites as never, []).map((t) => t.value),
    ["a", "d"],
  );
  const rows = [
    [["a"], ["crash", "hang", "link-cut", "reset"]],
    [["d"], ["hang", "crash", "reset"]],
    [
      ["a", "d"],
      ["crash", "hang", "reset"],
    ],
    [[CENTRAL], ["error"]],
    [[], []],
  ];
  for (const [picked, kinds] of rows) assert.deepEqual(kindsFor(targets, picked), kinds);
  assert.deepEqual(pickTargets(["a"], ["a", CENTRAL]), [CENTRAL]);
  assert.deepEqual(pickTargets([CENTRAL], [CENTRAL, "a"]), ["a"]);
});

test("minutes go only with link-cut and seconds only with slow-db", () => {
  const rows = [
    [["a"], "crash", { sites: ["a"], kind: "crash" }],
    [["a", "d"], "link-cut", { sites: ["a", "d"], kind: "link-cut", minutes: 3 }],
    [[CENTRAL], "slow-db", { central: true, kind: "slow-db", seconds: 3 }],
    [[CENTRAL], "error", { central: true, kind: "error" }],
    [[CENTRAL], "crash", null],
  ] as const;
  for (const [picked, kind, want] of rows) assert.deepEqual(simulateRequest([...picked], kind, 3), want);
});

test("simulate asks naming targets and kind, sends nothing on no, and the toast names each command id", async () => {
  s.queryClient.setQueryData(s.trpc.sites.queryKey(), [site("a"), site("d")] as never);
  const sent: unknown[] = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(await new Response(init?.body).json());
    return new Response(
      JSON.stringify({
        result: {
          data: {
            commands: [
              { site: "a", id: 41 },
              { site: "d", id: 42 },
            ],
          },
        },
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  const input = { sites: ["a", "d"], kind: "link-cut" as const, minutes: 2 };
  await simulate(input);
  assert.deepEqual(sent, []);
  yes = true;
  await simulate(input);
  const title = "Simulate link-cut for 2 min on Site a, Site d?";
  assert.deepEqual(asked, [
    { title, yes: false },
    { title, yes: true },
  ]);
  assert.deepEqual(sent, [input]);
  assert.deepEqual(
    [toast.toasts()[0]?.title, toast.toasts()[0]?.description],
    ["Simulate link-cut requested", "Site a: command #41 · Site d: command #42"],
  );
});

const run = (status: string) => ({
  id: 7,
  site: "a",
  scenario: "recovery",
  requestedBy: "QA Anna",
  startedAt: "2026-12-07T10:00:00.000Z",
  finishedAt: null,
  status,
  steps: [
    { step: "crash", expect: "restarted, green again", ok: true, seen: "green after 12 s", commandId: 41 },
    { step: "hang", expect: "red, then autoheal", ok: false, seen: "not seen within 45 s", commandId: 42 },
    { step: "stuck queue", expect: "queue failing", ok: null, seen: null, commandId: null },
  ],
});

test("a run lists each step with its expect, pending/ok/failed and seen, polled every 2 s only while running", () => {
  const html = renderToString(createElement(ScenarioRunView, { run: run("running") })).replaceAll("<!-- -->", "");
  for (const [step, expect, state, seen] of [
    ["crash", "restarted, green again", "ok", "green after 12 s"],
    ["hang", "red, then autoheal", "failed", "not seen within 45 s"],
    ["stuck queue", "queue failing", "pending", ""],
  ])
    assert.match(
      html,
      new RegExp(
        `<li data-state="${state}"><b>${step}</b> ${state}<br/><span class="muted">${expect}${seen && ` · ${seen}`}</span></li>`,
      ),
    );
  assert.deepEqual(
    [s.runsPoll([run("running")]), s.runsPoll([run("passed")]), s.runsPoll(undefined)],
    [2000, false, false],
  );
});

test("Cancel asks, sends nothing on no, then the run shows cancelled and start is free again", async () => {
  let status = "running";
  const posted: unknown[] = [];
  globalThis.fetch = async (_url, init) => {
    if (init?.method !== "POST") return json([run(status)]);
    posted.push(await new Response(init?.body).json());
    status = "cancelled";
    return json({ ok: true });
  };
  s.adoptSession({ sid: "s1", actor: "QA Anna" });
  const initial = await s.queryClient.fetchQuery(s.scenarioRunsQuery("a"));
  assert.equal(initial[0]?.status, "running");
  const shown = run("running");
  assert.match(renderToString(createElement(ScenarioRunView, { run: shown })), />Cancel</);
  yes = false;
  await cancelScenario(shown);
  assert.deepEqual(posted, []);
  yes = true;
  await cancelScenario(shown);
  assert.deepEqual(
    asked.slice(-2).map((a) => a.title),
    ["Cancel recovery on Site a?", "Cancel recovery on Site a?"],
  );
  const after = await s.queryClient.fetchQuery(s.scenarioRunsQuery("a"));
  assert.deepEqual([posted, after[0]?.status], [[{ id: 7 }], "cancelled"]);
  const html = renderToString(createElement(ScenarioRunView, { run: run("cancelled") }));
  assert.match(html, /cancelled/);
  assert.doesNotMatch(html, />Cancel</);
});

test("start is disabled on a site with a running run, a failed runs load rejects, and a refused start asks first and shows the refusal", async () => {
  const posted: unknown[] = [];
  const fail = (code: string, httpStatus: number) =>
    new Response(JSON.stringify({ error: { message: `${code} test`, code: -32000, data: { code, httpStatus } } }), {
      status: httpStatus,
      headers: { "content-type": "application/json" },
    });
  globalThis.fetch = async (url, init) => {
    if (init?.method === "POST") return (posted.push(await new Response(init.body).json()), fail("CONFLICT", 409));
    const at = url instanceof Request ? url.url : url.toString();
    const site = at.includes("%22b%22") ? "b" : at.includes("%22c%22") ? "c" : "e";
    return site === "e"
      ? fail("INTERNAL_SERVER_ERROR", 500)
      : json([{ ...run(site === "b" ? "running" : "passed"), site }]);
  };
  for (const [site, disabled] of [
    ["b", true],
    ["c", false],
  ] as const) {
    await s.queryClient.fetchQuery(s.scenarioRunsQuery(site));
    const html = renderToString(
      createElement(Provider, { store: s.store }, createElement(ScenarioRuns, { site, scenario: "recovery" })),
    ).replaceAll("<!-- -->", "");
    assert.equal(/<button[^>]*disabled=""[^>]*>Run scenario</.test(html), disabled, site);
  }
  await assert.rejects(
    s.queryClient.fetchQuery({ ...s.scenarioRunsQuery("e"), retry: false }),
    /INTERNAL_SERVER_ERROR test/,
  );
  yes = false;
  await startScenario("b", "recovery");
  assert.deepEqual(posted, []);
  yes = true;
  await startScenario("b", "recovery");
  assert.deepEqual([asked.at(-2)?.title, posted], ["Run recovery on b?", [{ site: "b", scenario: "recovery" }]]);
  assert.ok(
    toast.toasts().some((t) => t.title === "Scenario recovery failed to start" && t.description === "CONFLICT test"),
  );
});

test("the scenario picker offers only the scenarios whose kinds the site advertises", () => {
  const rows = [
    [
      ["crash", "hang", "stuck-queue", "error", "link-cut"],
      ["recovery", "outage", "errors"],
    ],
    [["crash", "hang"], []],
    [["crash", "hang", "stuck-queue"], ["recovery"]],
    [
      ["link-cut", "error"],
      ["outage", "errors"],
    ],
    [[], []],
  ] as const;
  for (const [kinds, offered] of rows) assert.deepEqual(scenariosFor(kinds), offered, kinds.join(","));
});

test("the picked scenario site lives in the store, so a remounted panel still shows its running run", () => {
  s.queryClient.setQueryData(s.scenarioRunsQuery("a").queryKey, [run("running")]);
  s.store.set(s.scenarioSiteAtom, "a");
  s.store.set(s.scenarioNameAtom, "recovery");
  const sites = [{ value: "a", label: "Site a", kinds: ["crash", "hang", "stuck-queue"] as const }];
  const html = renderToString(createElement(Provider, { store: s.store }, createElement(ScenarioSection, { sites })));
  assert.match(html.replaceAll("<!-- -->", ""), /Run #7 recovery: <b>running<\/b>/);
  assert.match(html, />Clear</);
});
