import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { levelOf } from "../src/lib/gauges.ts";

test("host values map to ok, warning and critical at their limits", () => {
  const rows = [
    ["diskPct", 79, null, "ok"],
    ["diskPct", 80, null, "warning"],
    ["diskPct", 89, null, "warning"],
    ["diskPct", 90, null, "critical"],
    ["memPct", 84, null, "ok"],
    ["memPct", 85, null, "warning"],
    ["memPct", 94, null, "warning"],
    ["memPct", 95, null, "critical"],
    ["load1", 3.99, 4, "ok"],
    ["load1", 4, 4, "warning"],
    ["load1", 7.99, 4, "warning"],
    ["load1", 8, 4, "critical"],
    ["load1", 8, null, null],
  ] as const;
  for (const [field, value, cpus, level] of rows)
    assert.equal(levelOf(field, value, cpus), level, `${field} ${value} cpus ${cpus}`);
});
