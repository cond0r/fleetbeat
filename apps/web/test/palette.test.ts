import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { overlays } from "@ui-sdk/react/overlays";
import { toast } from "@ui-sdk/react/toast";

const mem = new Map<string, string>();
Object.assign(globalThis, {
  sessionStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, v),
    removeItem: (k: string) => mem.delete(k),
  },
});
const s = { ...(await import("../src/atoms/client.ts")), ...(await import("../src/atoms/detail.ts")) };
const { paletteItems, runPaletteItem } = await import("../src/components/palette/items.ts");

const site = (id: string, name: string) => ({
  id,
  name,
  lastSeen: "2026-12-07T10:00:00.000Z",
  release: "1.4.2",
  health: { status: "ok", checks: {} },
  host: { load1: 1, memPct: 30, diskPct: 50, uptimeS: 1 },
  status: "green",
});

test("paletteItems gives Open and Restart per site with name and id as keywords", () => {
  const keywords = ["Cluj", "site-7"];
  assert.deepEqual(paletteItems([site("site-7", "Cluj")] as never), [
    { value: "open\nsite-7", label: "Open Cluj", keywords },
    { value: "restart\nsite-7", label: "Restart: Cluj", keywords },
  ]);
});

test("Open sets the site, Restart asks in the confirm dialog first and sends nothing when cancelled", async () => {
  s.queryClient.setQueryData(s.trpc.sites.queryKey(), [site("a", "Site a"), site("c", "Site c")] as never);
  const sent: unknown[] = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(await new Response(init?.body).json());
    return new Response(JSON.stringify({ result: { data: { id: sent.length } } }), {
      headers: { "content-type": "application/json" },
    });
  };
  const asked: string[] = [];
  const stop = overlays.subscribe(() => {
    for (const e of overlays.entries()) {
      const d = e.data as { payload: { title: string }; done: () => void };
      if (e.type === "confirm" && !asked.includes(d.payload.title)) {
        asked.push(d.payload.title);
        queueMicrotask(d.done);
      }
    }
  });
  for (const value of ["open\nc", "restart\nc", "open\nzz"]) await runPaletteItem(value);
  stop();
  assert.equal(s.store.get(s.selectedSiteIdAtom), "c");
  assert.deepEqual(sent, []);
  assert.deepEqual(asked, ["Restart the appserver at Site c?"]);
  assert.equal(toast.toasts()[0]?.title, "Open failed");
});
