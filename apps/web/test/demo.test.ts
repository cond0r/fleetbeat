import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { demoState, STEPS } from "../src/demo/model.ts";
import { strip, stripNote } from "../src/lib/strip.ts";

const at = (step: number) => demoState(step);
const site = (step: number, id: string) => at(step).sites.find((s) => s.id === id)!;
const ticks = (step: number, id: string) => strip(at(step).beats.sites[id] ?? [], Date.parse(at(step).beats.now));

test("the demo has six steps and the same seed gives the same fleet every time", () => {
  assert.equal(STEPS.length, 6);
  assert.deepEqual(JSON.stringify(at(3)), JSON.stringify(demoState(3)));
  assert.deepEqual(
    at(0).sites.map((s) => [s.id, s.status]),
    [
      ["berlin-1", "green"],
      ["lisbon-2", "green"],
      ["porto-3", "green"],
    ],
  );
});

test("each step shows its fault: crash, hang, link cut, late backlog, full disk", () => {
  assert.ok(ticks(1, "lisbon-2").includes("down"));
  assert.ok(at(2).audit.some((a) => a.site_id === "berlin-1" && a.action === "health.changed"));
  assert.equal(site(3, "porto-3").status, "red");
  assert.match(stripNote(ticks(3, "porto-3")), /^No contact/);
  assert.ok(ticks(4, "porto-3").includes("late"));
  assert.equal(site(4, "porto-3").status, "green");
  assert.ok(at(4).audit.some((a) => a.action === "backfill"));
  assert.equal(site(5, "lisbon-2").status, "yellow");
  assert.equal(site(5, "lisbon-2").host!.diskPct, 91);
});
