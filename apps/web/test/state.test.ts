import { atom } from "jotai";
import { selectAtom } from "jotai/utils";
import { beforeAll, test, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { toast } from "@ui-sdk/react/toast";

const mem = new Map<string, string>([["fb-session", JSON.stringify({ actor: "old", token: "leaked" })]]);
Object.assign(globalThis, {
  location: { search: "?signin" },
  sessionStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, v),
    removeItem: (k: string) => mem.delete(k),
  },
});
const s = {
  ...(await import("../src/atoms/client.ts")),
  ...(await import("../src/atoms/session.ts")),
  ...(await import("../src/atoms/sites.ts")),
  ...(await import("../src/atoms/filters.ts")),
  ...(await import("../src/atoms/detail.ts")),
  ...(await import("../src/atoms/central.ts")),
  ...(await import("../src/atoms/commands.ts")),
};

const site = (id: string, status: string, load1 = 1) => ({
  id,
  name: `Site ${id}`,
  lastSeen: "2026-12-07T10:00:00.000Z",
  release: "1.4.2",
  health: { status: "ok", checks: {} },
  host: { load1, memPct: 30, diskPct: 50, uptimeS: 1 },
  status,
});
const poll = async (sites: unknown[]) => {
  s.queryClient.setQueryData(s.trpc.sites.queryKey(), sites as never);
  await new Promise((r) => setTimeout(r, 5));
};
const watch = (a: Parameters<typeof s.store.sub>[0]) => {
  const n = { count: 0 };
  s.store.sub(a, () => n.count++);
  return n;
};

beforeAll(async () => {
  await poll([site("a", "green"), site("b", "green"), site("c", "red")]);
});

test("a poll that changes one site notifies only that site", async () => {
  const a = watch(s.siteAtom("a")),
    b = watch(s.siteAtom("b")),
    ids = watch(s.siteIdsAtom),
    summary = watch(s.fleetSummaryAtom);
  await poll([site("a", "green"), site("b", "green", 3), site("c", "red")]);
  assert.deepEqual([a.count, b.count, ids.count, summary.count], [0, 1, 0, 0]);
  await poll([site("a", "green"), site("b", "yellow", 3), site("c", "red")]);
  assert.deepEqual(s.store.get(s.fleetSummaryAtom), { green: 1, yellow: 1, red: 1 });
  assert.equal(summary.count, 1);
});

test("a heartbeat that changes only the load notifies only that site's load slice", async () => {
  const parts = [
    atom((get) => get(s.siteAtom("c"))?.host?.load1 ?? null),
    atom((get) => get(s.siteAtom("c"))?.host?.memPct ?? null),
    atom((get) => get(s.siteAtom("c"))?.lastSeen ?? null),
    atom((get) => get(s.siteAtom("c"))?.name ?? "c"),
    atom((get) => get(s.siteAtom("c"))?.status),
    selectAtom(s.siteAtom("c"), (l) => Object.keys(l?.health?.checks ?? {}), s.sameList),
    atom((get) => get(s.siteAtom("a"))?.host?.load1 ?? null),
  ].map(watch);
  await poll([site("a", "green"), site("b", "yellow", 3), site("c", "red", 2)]);
  assert.deepEqual(
    parts.map((p) => p.count),
    [1, 0, 0, 0, 0, 0, 0],
  );
});

test("a poll that brings equal containers, outside verdict and links notifies none of them", async () => {
  const withHost = (load1: number) => ({
    ...site("c", "red", load1),
    host: {
      load1,
      memPct: 30,
      diskPct: 50,
      uptimeS: 1,
      containers: [{ name: "db", state: "running", health: null, restarts: 0 }],
    },
  });
  const status = (uptimeS: number) => ({
    uptimeS,
    outside: { configured: true, sites: { c: { up: true, uptime1d: 99.9 } } },
    links: [{ name: "Grafana", url: "https://grafana.test" }],
  });
  await poll([site("a", "green"), site("b", "yellow", 3), withHost(1)]);
  s.queryClient.setQueryData(s.trpc.centralStatus.queryKey(), status(1) as never);
  const parts = [s.siteContainersAtom("c"), s.outsideSiteAtom("c"), s.centralLinksAtom].map(watch);
  await poll([site("a", "green"), site("b", "yellow", 3), withHost(4)]);
  s.queryClient.setQueryData(s.trpc.centralStatus.queryKey(), status(2) as never);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(
    parts.map((p) => p.count),
    [0, 0, 0],
  );
  assert.equal(s.store.get(s.siteContainersAtom("c"))?.[0]?.name, "db");
  assert.equal(s.store.get(s.outsideSiteAtom("c"))?.uptime1d, 99.9);
});

test("selecting a site flips only the old and the new card", () => {
  const flips = ["a", "b", "c"].map((id) => watch(s.isActiveAtom(id)));
  s.store.set(s.selectSiteAtom, "a");
  const before = flips.map((f) => f.count);
  s.store.set(s.selectSiteAtom, "c");
  assert.deepEqual(before, [1, 0, 0]);
  assert.deepEqual(
    flips.map((f) => f.count),
    [2, 0, 1],
  );
});

test("the detail opens on What happened, the tab stays while the person switches sites, and a requested command opens on Commands", () => {
  assert.equal(s.store.get(s.detailTabAtom), "happened");
  s.store.set(s.selectSiteAtom, "a");
  s.store.set(s.detailTabAtom, "audit");
  s.store.set(s.selectSiteAtom, "b");
  assert.equal(s.store.get(s.detailTabAtom), "audit");
  s.store.set(s.showCommandAtom, 7);
  assert.deepEqual([s.store.get(s.detailTabAtom), s.store.get(s.openCommandAtom)], ["commands", 7]);
});

test("filters narrow the list, and a heartbeat that changes no match leaves it alone", async () => {
  s.store.set(s.statusFilterAtom, "red");
  assert.deepEqual(s.store.get(s.visibleSiteIdsAtom), ["c"]);
  const visible = watch(s.visibleSiteIdsAtom);
  await poll([site("a", "green"), site("b", "yellow", 5), site("c", "red", 4)]);
  assert.equal(visible.count, 0);
  s.store.set(s.statusFilterAtom, "all");
  s.store.set(s.searchAtom, " SITE B ");
  assert.deepEqual(s.store.get(s.visibleSiteIdsAtom), ["b"]);
  s.store.set(s.searchAtom, "");
});

test("opening a hidden site clears only the filters hiding it and says so", () => {
  s.store.set(s.statusFilterAtom, "green");
  s.store.set(s.searchAtom, "site");
  s.store.set(s.openSiteAtom, "c");
  assert.deepEqual(
    [
      s.store.get(s.statusFilterAtom),
      s.store.get(s.searchAtom),
      s.store.get(s.selectedSiteIdAtom),
      toast.toasts()[0]?.title,
    ],
    ["all", "site", "c", "Filters cleared to show Site c"],
  );
  const shown = toast.toasts().length;
  s.store.set(s.openSiteAtom, "a");
  assert.deepEqual([s.store.get(s.selectedSiteIdAtom), toast.toasts().length], ["a", shown]);
  s.store.set(s.searchAtom, "");
});

test("an audit poll with events for another site does not notify the selected site's audit list", async () => {
  const row = (id: number, site_id: string) => ({
    id,
    at: "2026-12-07T10:00:00.000Z",
    actor: "agent",
    site_id,
    action: "health.changed",
    detail: {},
    trace_id: null,
  });
  s.store.set(s.selectSiteAtom, "a");
  s.queryClient.setQueryData(s.trpc.audit.queryKey(), [row(1, "a")] as never);
  await new Promise((r) => setTimeout(r, 5));
  const audit = watch(s.siteAuditAtom("a"));
  s.queryClient.setQueryData(s.trpc.audit.queryKey(), [row(2, "b"), row(1, "a")] as never);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(audit.count, 0);
  s.queryClient.setQueryData(s.trpc.audit.queryKey(), [row(3, "a"), row(2, "b"), row(1, "a")] as never);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(audit.count, 1);
  assert.deepEqual(
    (await s.store.get(s.siteAuditAtom("a"))).map((r) => r.id),
    [3, 1],
  );
});

test("a render crash is still logged to the console, not only reported", () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {}),
    err = new Error("x");
  s.reportRenderError(err);
  assert.deepEqual(spy.mock.calls, [[err]]);
  spy.mockRestore();
});

test.each([
  ["s1", 401, null, "Session ended, sign in again", []],
  ["s1", 200, "s2", null, ["Session changed to Bob"]],
  [null, 200, null, null, []],
])(
  "a refused poll signed in as %s rechecks the session, and its answer %i decides what follows",
  async (from, status, sid, error, toasts) => {
    const body = {
      error: { message: "UNAUTHORIZED", code: -32001, data: { code: "UNAUTHORIZED", httpStatus: 401, path: "sites" } },
    };
    let refusing = true;
    globalThis.fetch = async (url) => {
      if (url !== "/api/session")
        return refusing ? Response.json(body, { status: 401 }) : new Promise<Response>(() => {});
      refusing = false;
      return status === 200 ? Response.json({ sid, actor: "Bob" }) : new Response(null, { status });
    };
    s.adoptSession(from ? { sid: from, actor: "QA Anna" } : null);
    s.queryClient.clear();
    s.store.set(s.signInErrorAtom, null);
    const shown = toast.toasts().length;
    await assert.rejects(s.queryClient.fetchQuery(s.trpc.sites.queryOptions()));
    await new Promise((r) => setTimeout(r, 5));
    await vi.waitFor(() => assert.equal(s.currentSessionId(), sid));
    const fresh = toast.toasts().slice(0, toast.toasts().length - shown);
    assert.deepEqual(
      [s.store.get(s.signInErrorAtom), refusing, fresh.map((t) => t.title)],
      [error, from === null, toasts],
    );
  },
);

test("sign-in sends the token and actor once, adopts central's session and fetches the fleet with its sid", async () => {
  assert.equal(mem.size, 0);
  const calls: { url: string; init?: RequestInit }[] = [];
  let respond = () => new Response(null, { status: 401 });
  globalThis.fetch = async (url, init) => {
    const href = url instanceof Request ? url.url : url.toString();
    calls.push({ url: href, init });
    return href.startsWith("/trpc/") ? new Promise<Response>(() => {}) : respond();
  };
  s.adoptSession(null);
  s.queryClient.clear();
  await s.signIn(" QA Anna ", "wrong-token");
  assert.equal(s.currentSessionId(), null);
  assert.equal(s.store.get(s.signInErrorAtom), "Admin token refused");
  calls.length = 0;
  respond = () => Response.json({ sid: "s9", actor: "QA Anna" });
  await s.signIn(" QA Anna ", "good-token");
  assert.deepEqual([s.currentSessionId(), s.store.get(s.signInErrorAtom)], ["s9", null]);
  await vi.waitFor(() => assert.ok(calls.length >= 4));
  const [post, ...fleet] = calls;
  assert.deepEqual(
    [post.url, post.init?.method, post.init?.body],
    ["/api/session", "POST", JSON.stringify({ token: "good-token", actor: " QA Anna " })],
  );
  const paths = fleet.map((c) => c.url.split("?")[0]);
  for (const path of ["/trpc/sites", "/trpc/centralStatus", "/trpc/problems"]) assert.ok(paths.includes(path), path);
  for (const c of fleet) {
    const headers = new Headers(c.init?.headers);
    assert.deepEqual([headers.get("x-session"), headers.get("authorization")], ["s9", null]);
  }
  assert.equal(mem.size, 0);
});
