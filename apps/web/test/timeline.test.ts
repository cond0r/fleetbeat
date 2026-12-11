import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { timeline } from "../src/lib/timeline.ts";

const row = (id: number, action: string, detail: Record<string, unknown>, actor = "agent") => ({
  id,
  at: `2026-12-11T10:0${id}:00Z`,
  actor,
  action,
  detail,
});

test("audit rows become plain events, newest first, with a tone", () => {
  const events = timeline([
    row(1, "health.changed", { from: null, to: "ok" }),
    row(2, "health.changed", { from: "ok", to: "down" }),
    row(3, "health.changed", { from: "down", to: "ok" }),
    row(4, "backfill", { count: 10, oldestS: 150 }),
    row(5, "command.requested", { kind: "restart", target: "appserver" }, "demo"),
    row(6, "command.done", { commandId: 1 }),
  ]);
  assert.deepEqual(
    events.map((e) => [e.title, e.tone]),
    [
      ["Command done", "ok"],
      ["restart requested by demo", "muted"],
      ["Backlog synced", "ok"],
      ["Healthy again", "ok"],
      ["App down", "bad"],
      ["First heartbeat", "ok"],
    ],
  );
  assert.equal(events[2]!.detail, "10 heartbeats arrived late with their original times");
});

test("picked commands are left out and unknown actions keep their name", () => {
  const events = timeline([row(1, "command.picked", {}), row(2, "scenario.started", { scenario: "crash" }, "demo")]);
  assert.deepEqual(
    events.map((e) => e.title),
    ["Scenario crash started"],
  );
  assert.deepEqual(
    timeline([row(3, "custom.thing", {})]).map((e) => [e.title, e.tone]),
    [["custom.thing", "muted"]],
  );
});
