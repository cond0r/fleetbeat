import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { createStore } from "jotai";
import { dayTone, fillSeries, lastHour, linePath, niceMax, spread, type Beat } from "../src/lib/history.ts";

Object.assign(globalThis, { sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
const { beatsAtom, startFeed } = await import("../src/atoms/history.ts");

const NOW = Date.now();
const beat = (id: number, secondsAgo: number, status = "ok", deviceMs: number | null = 20, delayS = 1): Beat => ({
  id,
  at: new Date(NOW - secondsAgo * 1000).toISOString(),
  status,
  deviceMs,
  delayS,
  load1: 0.5,
  memPct: 40,
  diskPct: 60,
});

test("percentiles interpolate like Postgres percentile_cont", () => {
  assert.deepEqual(spread([1, 2, 3, 4, 5]), [3, 4.8, 4.96]);
  assert.equal(spread([]), null);
  assert.deepEqual(spread([7]), [7, 7, 7]);
});

test("a day is green from 99.5 % uptime, yellow from 95 %, red below, gray without data", () => {
  assert.equal(dayTone(99.5), "green");
  assert.equal(dayTone(97), "yellow");
  assert.equal(dayTone(94.9), "red");
  assert.equal(dayTone(undefined), "none");
});

test("the last hour counts ok heartbeats against what was expected since the first one", () => {
  const now = NOW;
  const beats = [beat(1, 600), beat(2, 585, "degraded", 80, 3), beat(3, 570), beat(4, 30, "ok", null)];
  const h = lastHour(beats, now);
  assert.equal(h.expected, 41);
  assert.equal(h.ok, 3);
  assert.equal(h.uptimePct, 7.32);
  assert.deepEqual(h.device, spread([20, 80, 20]));
  assert.deepEqual(h.delay, spread([1, 3, 1, 1]));
  assert.deepEqual(h.byStatus, { ok: 3, degraded: 1 });
});

test("the feed asks only for rows after the last one, drops rows older than an hour, and leaves the atom alone when nothing changed", async () => {
  const store = createStore();
  const asked: number[] = [];
  const pages = [[beat(1, 4000), beat(2, 30)], [beat(3, 15)], [], []];
  let sets = 0;
  store.sub(beatsAtom("a"), () => sets++);
  const stop = startFeed(
    store,
    "a",
    async (after) => {
      asked.push(after);
      return pages.shift() ?? [];
    },
    20,
  );
  await new Promise((r) => setTimeout(r, 90));
  stop();
  assert.deepEqual(asked.slice(0, 3), [0, 2, 3]);
  assert.deepEqual(
    store.get(beatsAtom("a")).map((b) => b.id),
    [2, 3],
  );
  assert.equal(sets, 2);
});

test("the series fills every bucket of the range, so an outage is a gap and not a line drawn across it", () => {
  const now = Date.parse("2026-12-03T12:07:00Z");
  const p = (at: string, load: number) => ({
    at,
    beats: 20,
    okPct: 100,
    load,
    mem: 40,
    disk: 60,
    deviceP95: 20,
    delayP95: 1,
  });
  const slots = fillSeries([p("2026-12-03T11:50:00Z", 1), p("2026-12-03T12:05:00Z", 2)], 300, 1, now);
  assert.equal(slots.length, 12);
  assert.equal(slots[0].at, "2026-12-03T11:10:00.000Z");
  assert.equal(slots.at(-1)!.at, "2026-12-03T12:05:00.000Z");
  assert.deepEqual(
    slots.slice(-4).map((s) => s.point?.load ?? null),
    [1, null, null, 2],
  );
});

test("a line path breaks at empty buckets", () => {
  assert.equal(linePath([1, 2, null, 4], 4, 300, 100), "M0,75L100,50M300,0");
  assert.equal(niceMax([0.3, 0.9]), 1);
  assert.equal(niceMax([37, 61]), 80);
  assert.equal(niceMax([]), 1);
});
