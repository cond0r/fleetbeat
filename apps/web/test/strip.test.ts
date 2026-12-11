import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { strip, stripNote } from "../src/lib/strip.ts";

const NOW = Date.parse("2026-12-11T10:12:00Z");
const beat = (secAgo: number, status = "ok", delayS = 1) => ({
  at: new Date(NOW - secAgo * 1000).toISOString(),
  status,
  delayS,
});
const every = (from: number, to: number, status?: string, delayS?: number) =>
  Array.from({ length: (from - to) / 15 }, (_, i) => beat(from - i * 15 - 5, status, delayS));

test("the strip has 48 slots of 15 s, oldest first, coloured by status and delay", () => {
  const ticks = strip(
    [...every(720, 300), beat(300, "down"), beat(285, "degraded"), beat(270, "ok", 95), ...every(255, 0)],
    NOW,
  );
  assert.equal(ticks.length, 48);
  assert.equal(ticks[0], "ok");
  assert.deepEqual(ticks.slice(28, 31), ["down", "warn", "late"]);
  assert.equal(ticks.filter((t) => t === "gap").length, 0);
});

test("missing heartbeats are gaps, and the slot still due is not a gap yet", () => {
  const ticks = strip([...every(720, 120), beat(14)], NOW);
  assert.deepEqual(ticks.slice(40, 48), ["gap", "gap", "gap", "gap", "gap", "gap", "gap", "ok"]);
  assert.equal(strip(every(720, 15), NOW)[47], "none");
});

test("the note names silence first, then what went wrong, else all on time", () => {
  assert.equal(stripNote(strip(every(720, 0), NOW)), "All on time");
  assert.equal(stripNote(strip([...every(720, 60), beat(300, "down")], NOW)), "No contact for 1 min");
  assert.equal(stripNote(strip([...every(720, 0), beat(300, "down"), beat(270, "ok", 95)], NOW)), "1 down · 1 late");
});

test("two beats that jitter into one slot fill the empty slot next to it instead of showing a gap", () => {
  const beats = every(720, 0).map((b, i) =>
    i === 20 ? { ...b, at: new Date(Date.parse(b.at) + 11_000).toISOString() } : b,
  );
  const ticks = strip(beats, NOW);
  assert.equal(ticks.filter((t) => t === "gap").length, 0);
});

test("a beat stamped a little in the future by an agent clock lands in the newest slot", () => {
  const ticks = strip([...every(720, 15), beat(-20)], NOW);
  assert.equal(ticks[47], "ok");
});
