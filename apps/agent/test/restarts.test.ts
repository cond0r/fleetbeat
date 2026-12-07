import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { markRestarts } from "../src/restarts.ts";

test("a restart count that rose since the previous heartbeat degrades the health with a failing restarted check", () => {
  const c = (restarts: number, startedAt = "2026-12-04T10:00:00.1Z") => [
    { name: "fb-a-appserver", state: "running", health: "healthy", restarts, startedAt },
  ];
  const ok = { status: "ok" as const, checks: { disk: { ok: true, pct: 40 } } };
  const marked = { status: "degraded", checks: { disk: { ok: true, pct: 40 }, restarted: { ok: false } } };
  for (const [health, now, before, expected] of [
    [ok, c(2), { "fb-a-appserver": 1 }, marked],
    [ok, c(1), { "fb-a-appserver": 1 }, ok],
    [ok, c(0), { "fb-a-appserver": 4 }, ok],
    [ok, c(5), {}, ok],
    [
      ok,
      c(1, "2026-12-04T10:05:00.2Z"),
      { "fb-a-appserver": { restarts: 1, startedAt: "2026-12-04T10:00:00.1Z" } },
      marked,
    ],
    [ok, c(1), { "fb-a-appserver": { restarts: 1, startedAt: "2026-12-04T10:00:00.1Z" } }, ok],
    [
      ok,
      c(0, "2026-12-04T10:05:00.2Z"),
      { "fb-a-appserver": { restarts: 4, startedAt: "2026-12-04T10:00:00.1Z" } },
      ok,
    ],
    [{ ...ok, status: "down" as const }, c(2), { "fb-a-appserver": 1 }, { ...marked, status: "down" }],
  ] as const)
    assert.deepEqual(markRestarts(health, now, before), expected);
});
