// @vitest-environment happy-dom
import { test } from "vite-plus/test";
import assert from "node:assert/strict";

type Fiber = {
  type: { name?: string; type?: { name?: string } } | null;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
};
const counted: Record<string, number> = {};
let last = new Set<Fiber>();
const walk = (f: Fiber | null, tree: Set<Fiber>): void => {
  for (; f; f = f.sibling) {
    tree.add(f);
    const name = f.type?.name || f.type?.type?.name;
    if (name && !last.has(f) && f.flags & 1) counted[name] = (counted[name] ?? 0) + 1;
    walk(f.child, tree);
  }
};
const onCommitFiberRoot = (_: number, root: { current: Fiber }) => {
  const tree = new Set<Fiber>();
  walk(root.current, tree);
  last = tree;
};
const hook = { supportsFiber: true, inject: () => 1, onCommitFiberRoot, onCommitFiberUnmount: () => {} };
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __REACT_DEVTOOLS_GLOBAL_HOOK__: hook });
globalThis.fetch = () => new Promise<Response>(() => {});
const { act, createElement: h, Suspense } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Provider } = await import("jotai");
const { queryClient, store, trpc } = await import("../src/atoms/client.ts");
(await import("../src/atoms/session.ts")).adoptSession({ sid: "s1", actor: "ana" });
const { LiveTable } = await import("../src/components/site-table/LiveTable.tsx");

const checks = { disk: { ok: true, pct: 40 }, db: { ok: true } };
const host = { load1: 1, memPct: 30, diskPct: 50, uptimeS: 1, cpus: 4, containers: [] };
const site = (id: string, s: number) => ({
  id,
  name: id,
  lastSeen: `2026-12-07T09:00:0${s}Z`,
  release: "1",
  status: "green",
  health: { status: "ok", checks },
  host,
});
const seed = (sites: unknown) =>
  act(async () => {
    queryClient.setQueryData(trpc.sites.queryKey(), sites as never);
    await new Promise((r) => setTimeout(r, 0));
  });

test("a poll that only moves last seen rerenders the heartbeat cell and no check pill, meter or name", async () => {
  await seed([site("a", 0), site("b", 0)]);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(Provider, { store }, h(Suspense, { fallback: null }, h(LiveTable)))));
  for (const k in counted) delete counted[k];
  await seed([site("a", 5), site("b", 0)]);
  const cells = ["StripCell", "CheckPill", "HostCell", "NameCell", "ReleaseCell", "ActionsCell"];
  assert.deepEqual(
    cells.map((c) => counted[c] ?? 0),
    [1, 0, 0, 0, 0, 0],
  );
  await act(async () => root.unmount());
});
