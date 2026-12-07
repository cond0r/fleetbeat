import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { scenario, type Observer } from "../src/scenario.ts";

async function play() {
  let t = 0;
  let restartAt = Infinity;
  let greenAt = 0;
  const observer: Observer = {
    site: async () => ({ id: "x", status: t >= greenAt ? "green" : "red", lastSeen: null, health: null }),
    audit: async () => [],
    startedAt: async () => (t >= restartAt ? "after" : "before"),
    inject: async (fault) => {
      if (fault === "hang") restartAt = t + 12_000;
      else greenAt = t + 30_000;
    },
    restart: async () => 0,
    commandStatus: async () => undefined,
    anyLate: async () => false,
  };
  const run = scenario(observer, {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  });
  await run.step(run.steps.hang);
  await run.step(run.steps.crash);
  return { results: run.results.map(({ step, ok, seen }) => ({ step, ok, seen })), endedAt: t };
}

test("a step passes with the time its effect appeared; a missed deadline fails and waits for recovery", async () => {
  const first = await play();
  assert.deepEqual(first, {
    results: [
      { step: "hang", ok: true, seen: "restarted after 12.0 s, green after 12.0 s" },
      { step: "crash", ok: false, seen: "container restart not seen within 10 s" },
    ],
    endedAt: 42_000,
  });
  assert.deepEqual(await play(), first);
});
