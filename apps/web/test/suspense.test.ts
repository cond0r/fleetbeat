// @vitest-environment happy-dom
import { test } from "vite-plus/test";
import assert from "node:assert/strict";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const paths: string[] = [];
let reply = (_path: string) => new Promise<Response>(() => {});
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : typeof input === "string" ? input : input.href;
  const path = url.split("?")[0] ?? "";
  paths.push(path);
  return reply(path);
};
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Provider, useAtomValue } = await import("jotai");
const { atomWithSuspenseQuery } = await import("jotai-tanstack-query");
const { suspendData } = await import("../src/atoms/suspense.ts");
const { queryClient, store, trpc } = await import("../src/atoms/client.ts");
const { adoptSession, signIn, signOut } = await import("../src/atoms/session.ts");
const q = await import("../src/atoms/site-queries.ts");
const { detailTabAtom, openCommandAtom, selectedSiteIdAtom, selectSiteAtom } = await import("../src/atoms/detail.ts");
const { seriesRangeAtom } = await import("../src/atoms/history.ts");
const { App } = await import("../src/App.tsx");
const { Boundary } = await import("../src/components/boundary/Boundary.tsx");

const site = (id: string) => ({ id, name: `Site ${id}`, lastSeen: null, release: null, status: "green", health: null });
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const failure = {
  error: { message: "db down", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
};
const text = (sel: string) => [...document.querySelectorAll(sel)].map((e) => e.textContent).join("|");
const rows = () => document.querySelectorAll(".sitetable tbody tr").length;
const until = async (ok: () => boolean) => {
  for (let i = 0; !ok(); i++) {
    if (i > 50) throw new Error(`timed out on: ${document.body.textContent}`);
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
};
queryClient.setQueryDefaults(trpc.sites.queryKey(), { retry: false });
adoptSession({ sid: "s1", actor: "ana" });

test("the site table and the central card each wait behind their own skeleton", async () => {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el, { onCaughtError: (e) => console.error(String(e)) });
  await act(async () => root.render(h(Provider, { store }, h(App))));
  await until(() => document.querySelectorAll(".skeleton").length === 2);
  await act(async () => queryClient.setQueryData(trpc.sites.queryKey(), [site("a"), site("b")] as never));
  await until(() => rows() === 2);
  assert.equal(document.querySelectorAll(".skeleton.box-card").length, 1);
});

test("a poll error after data keeps the rows, shows the sites banner and an error with Retry in the Containers box", async () => {
  reply = () => json(failure, 500);
  await act(() => queryClient.refetchQueries({ queryKey: trpc.sites.queryKey() }));
  await until(() => text("main .page > .err") === "Could not load sites: db down");
  assert.equal(rows(), 2);
  await act(async () => {
    store.set(selectSiteAtom, "a");
    store.set(detailTabAtom, "containers");
  });
  await until(() => text(".detailbody .containers-error p") === "Could not refresh containers: db down");
  reply = (path) => (path === "/trpc/sites" ? json({ result: { data: [site("a"), site("b")] } }) : json(failure, 500));
  await act(async () => document.querySelector<HTMLButtonElement>(".detailbody .containers-error button")?.click());
  await until(() => !document.querySelector(".detailbody .containers-error"));
  assert.equal(text(".detailbody .muted"), "No containers reported.");
  await act(async () => {
    store.set(detailTabAtom, "warnings");
    store.set(selectSiteAtom, null);
  });
  reply = () => json(failure, 500);
});

test("a first-load error shows the panel, and Retry with the fleet summary still mounted shows the rows", async () => {
  await act(() => queryClient.resetQueries({ queryKey: trpc.sites.queryKey() }));
  await until(() => text(".boundary-error.box-table") === "Could not load: db downRetry");
  assert.ok(!paths.includes("/trpc/clientError"));
  assert.equal(text(".panelhead .n"), "0|0|0|0");
  reply = (path) => (path === "/trpc/sites" ? json({ result: { data: [site("c")] } }) : new Promise(() => {}));
  await act(async () => document.querySelector<HTMLButtonElement>(".boundary-error button")?.click());
  await until(() => rows() === 1);
  assert.deepEqual([text(".panelhead .n"), text(".boundary-error")], ["1|1|0|0", ""]);
});

test("after sign-out and sign-in the sites panel shows the new session's data, and an invalidate reaches it", async () => {
  let sites = [site("d")];
  reply = (path) =>
    path === "/trpc/sites"
      ? json({ result: { data: sites } })
      : path === "/api/session"
        ? json({ sid: "s2", actor: "bob" })
        : new Promise(() => {});
  await act(() => signOut());
  await act(() => signIn("bob", "t"));
  await until(() => text(".sitetable tbody tr td").includes("Site d"));
  assert.equal(rows(), 1);
  sites = [site("e"), site("f")];
  await act(() => queryClient.invalidateQueries({ queryKey: trpc.sites.queryKey() }));
  await until(() => rows() === 2);
});

test("selecting a site starts its 9 requests in one tick before any panel reads them, the series on the current range", async () => {
  let started: (string | undefined)[] = [];
  await act(async () => {
    store.set(seriesRangeAtom, "7d");
    store.set(selectSiteAtom, "e");
    const queries = [
      q.siteLogsQuery("e"),
      q.siteProblemsQuery("e"),
      q.siteIssuesQuery("e"),
      q.siteErrorTracesQuery("e"),
      q.siteHistoryQuery("e"),
    ];
    const more = [q.siteSeriesQuery("e", "7d"), q.siteMetricsQuery("e"), q.commandsQuery("e"), q.auditQuery()];
    started = [...queries, ...more].map((o) => queryClient.getQueryState(o.queryKey)?.fetchStatus);
  });
  assert.deepEqual(started, Array(9).fill("fetching"));
});

test("switching from site e to f shows a skeleton, never e's logs, and a failed first load shows that tab's panel only", async () => {
  const line = { key: "1", at: "2026-12-07T09:58:00.000Z", source: "appserver", line: "from e", late: false };
  queryClient.setQueryDefaults(trpc.problems.queryKey(), { retry: false });
  await act(async () => {
    store.set(detailTabAtom, "warnings");
    queryClient.setQueryData(q.siteLogsQuery("e").queryKey, [line] as never);
    queryClient.setQueryData(q.siteProblemsQuery("e").queryKey, { site: [], central: [] } as never);
  });
  await act(async () => {
    const logsBtn = [
      ...document.querySelectorAll<HTMLButtonElement>("[aria-label='Logs and warnings view'] button"),
    ].find((b) => b.textContent === "Logs");
    logsBtn?.click();
  });
  await until(() => text(".loglines").includes("from e"));
  reply = (path) => (path === "/trpc/problems" ? json(failure, 500) : new Promise(() => {}));
  await act(async () => store.set(selectSiteAtom, "f"));
  await until(() => document.querySelector(".detailbody .skeleton.box-tab") !== null);
  assert.equal(text(".loglines"), "");
  await act(async () => {
    const warnBtn = [
      ...document.querySelectorAll<HTMLButtonElement>("[aria-label='Logs and warnings view'] button"),
    ].find((b) => b.textContent === "Warnings");
    warnBtn?.click();
  });
  await until(() => text("[role=tabpanel] .boundary-error.box-tab") === "Could not load: db downRetry");
  assert.deepEqual(
    [document.querySelectorAll(".boundary-error").length, document.querySelectorAll("[role=tab]").length],
    [1, 5],
  );
});

test("on a range switch the chart waits behind its skeleton while the range control stays mounted", async () => {
  await act(async () => {
    store.set(detailTabAtom, "uptime");
    queryClient.setQueryData(q.siteSeriesQuery("f", "7d").queryKey, { points: [], bucketS: 3600 } as never);
  });
  await until(() => document.querySelector(".charts") !== null);
  const control = document.querySelector(".trends [aria-label=Range]");
  await act(async () => store.set(seriesRangeAtom, "24h"));
  await until(() => document.querySelector(".trends .skeleton") !== null);
  assert.equal(document.querySelector(".trends [aria-label=Range]"), control);
});

test("a range whose series failed does not carry its error panel to the other range", async () => {
  const noWin = { uptimePct: null, device: null, delay: null };
  await act(async () => {
    store.set(seriesRangeAtom, "7d");
    store.set(selectSiteAtom, "e");
    queryClient.setQueryData(q.siteHistoryQuery("e").queryKey, {
      days: [],
      windows: { "24h": noWin, "7d": noWin, "30d": noWin },
    } as never);
    queryClient.setQueryData(q.siteSeriesQuery("e", "7d").queryKey, { points: [], bucketS: 3600 } as never);
  });
  await until(() => document.querySelector(".charts") !== null);
  const rest = reply;
  reply = (path) => (path === "/trpc/siteSeries" ? json(failure, 500) : rest(path));
  queryClient.setQueryDefaults(trpc.siteSeries.queryKey(), { retry: false });
  await act(async () => store.set(seriesRangeAtom, "24h"));
  await until(() => text(".trends .boundary-error") === "Could not load: db downRetry");
  assert.ok(document.querySelector(".uptime .daygrid"), "uptime stays rendered while trends errors");
  await act(async () => store.set(seriesRangeAtom, "7d"));
  await until(() => document.querySelector(".charts") !== null);
});

test("Retry refetches a failed query no other reader keeps mounted, and the boundary reports that crash", async () => {
  let down = true;
  const cold = atomWithSuspenseQuery(() => ({
    queryKey: ["cold"],
    queryFn: async () => (down ? Promise.reject(new Error("cold down")) : "warm"),
    retry: false,
  }));
  const warm = suspendData(cold);
  const Cold = () => h("p", null, useAtomValue(warm));
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el, { onCaughtError: () => {} });
  await act(async () =>
    root.render(h(Provider, { store }, h(Boundary, { queryKeys: [["cold"]], atoms: [cold], children: h(Cold) }))),
  );
  await until(() => el.textContent === "Could not load: cold downRetry");
  assert.ok(paths.includes("/trpc/clientError"));
  const retry = async (done: () => boolean) => {
    const button = el.querySelector("button");
    await act(async () => {
      button?.focus();
      button?.click();
    });
    await until(() => el.querySelector("button") !== button && done());
    assert.ok(document.activeElement === el.querySelector("[data-boundary]"), "focus on the boundary region");
  };
  await retry(() => el.textContent === "Could not load: cold downRetry");
  down = false;
  await retry(() => el.textContent === "warm");
  root.unmount();
});

test("row actions menu restarts appserver after confirm and never toggles the row on cell or trigger click", async () => {
  let nextCmd = 41;
  reply = (path) => (path === "/trpc/request" ? json({ result: { data: { id: ++nextCmd } } }) : new Promise(() => {}));
  await act(async () => store.set(selectSiteAtom, null));
  await until(() => !document.querySelector(".detailbody"));
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Actions for e"]');
  assert.ok(trigger, "row actions trigger present");
  await act(async () => trigger.closest("td")?.click());
  assert.equal(document.querySelector(".detailbody"), null, "clicking actions cell does not expand row");
  const openRestart = async () => {
    await act(async () => trigger.click());
    await until(() => document.querySelector("[role=menuitem]")?.textContent === "Restart appserver");
    await act(async () => document.querySelector<HTMLElement>("[role=menuitem]")?.click());
    await until(() => document.querySelector("[role=alertdialog]") !== null);
  };
  await openRestart();
  await act(async () => document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")[0]?.click());
  await until(() => !document.querySelector("[role=alertdialog]"));
  assert.equal(store.get(selectedSiteIdAtom), null, "cancelling restart leaves row collapsed");
  await openRestart();
  await act(async () => document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")[1]?.click());
  await until(() => store.get(openCommandAtom) === 42);
  assert.deepEqual([store.get(selectedSiteIdAtom), store.get(detailTabAtom)], ["e", "commands"]);
  await openRestart();
  await act(async () => document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")[1]?.click());
  await until(() => store.get(openCommandAtom) === 43);
  assert.equal(store.get(selectedSiteIdAtom), "e", "restarting an already-expanded row keeps it open");
});
