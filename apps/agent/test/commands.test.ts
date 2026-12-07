import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { capOutput, MAX_OUTPUT, validate } from "../src/commands.ts";

const allowed = new Set(["appserver"]);

test("restart of an allowlisted service passes", () =>
  assert.equal(validate({ id: 1, kind: "restart", target: "appserver", minutes: null }, allowed), null));
test("restart of anything else is refused", () =>
  assert.match(validate({ id: 1, kind: "restart", target: "postgres", minutes: null }, allowed)!, /not allowlisted/));
test("logs and diagnostics are refused even for an allowlisted target", () => {
  for (const kind of "logs diagnostics".split(" "))
    assert.match(validate({ id: 1, kind, target: "appserver", minutes: 15 }, allowed)!, /kind "\w+" is not allowed/);
});

test("simulate passes only kinds in SIMULATE, reset when any is set, minutes 1-10 only for timed kinds", () => {
  const on = new Set(["crash", "link-cut", "cut"]);
  const sim = (target: string | null, minutes: number | null = null) => ({ id: 1, kind: "simulate", target, minutes });
  for (const [cmd, kinds, refused] of [
    [sim("crash"), on, null],
    [sim("reset"), on, null],
    [sim("link-cut", 1), on, null],
    [sim("link-cut", 10), on, null],
    [sim("hang"), on, /not enabled/],
    [sim(null), on, /not enabled/],
    [sim("link-cut", 0), on, /minutes/],
    [sim("link-cut", 11), on, /minutes/],
    [sim("link-cut", 1.5), on, /minutes/],
    [sim("link-cut"), on, /minutes/],
    [sim("crash", 5), on, /minutes/],
    [sim("crash"), new Set<string>(), /off/],
    [sim("reset"), new Set<string>(), /off/],
    [sim("cut", 10), on, null],
    [sim("cut"), on, /minutes/],
    [sim("cut", 11), on, /minutes/],
    [sim("slow", 1), on, /not enabled/],
  ] as const)
    assert.match(String(validate(cmd, allowed, kinds)), refused ?? /^null$/, `${cmd.target} ${cmd.minutes}`);
});

test("output is scrubbed and capped", () => {
  assert.equal(capOutput("mail max@example.com"), "mail [email]");
  const big = capOutput("x".repeat(MAX_OUTPUT + 10));
  assert.ok(big.startsWith("[truncated"));
  assert.ok(big.length <= MAX_OUTPUT + 60);
});
