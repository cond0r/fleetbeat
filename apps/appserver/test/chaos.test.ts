import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { createErrorReporter, createLogger } from "@fleetbeat/telemetry";
import { createChaos } from "../src/chaos.ts";

const setup = (simulate?: string) => {
  const [lines, sent, crashed]: [{ level: number; error?: string }[], string[], string[]] = [[], [], []];
  const log = createLogger(
    { service: "appserver" },
    {
      destination: {
        write: (l: string) => {
          lines.push(JSON.parse(l));
        },
      },
    },
  );
  const reporter = createErrorReporter({
    log,
    service: "appserver",
    release: "t",
    dsn: "http://key@glitchtip:8000/1",
    send: async (_url, init) => {
      sent.push(init.body);
    },
  });
  const state = { forcedUnhealthy: false, oldestWaiting: null as number | null };
  return {
    handle: createChaos(simulate, {
      log,
      reporter,
      state,
      crash: (err) => {
        crashed.push(err.message);
      },
    }),
    lines,
    sent,
    crashed,
    state,
  };
};

test("chaos answers only the kinds SIMULATE lists, reset when any is, and refuses a ref that is not a command id before any effect", () => {
  for (const [simulate, method, path, status] of [
    [undefined, "POST", "/chaos/crash", 404],
    ["", "POST", "/chaos/reset", 404],
    ["crash", "POST", "/chaos/unhealthy", 404],
    ["crash", "GET", "/chaos/crash", 404],
    ["hang", "POST", "/chaos/hang", 404],
    [undefined, "POST", "http://[x/chaos/crash", 404],
    ["crash", "POST", "/chaos/crash", 200],
    ["hang", "POST", "/chaos/unhealthy?ref=4", 200],
    ["stuck-queue", "POST", "/chaos/stuck-queue", 200],
    ["error", "POST", "/chaos/error", 200],
    ["link-cut", "POST", "/chaos/reset", 200],
    ...["", "abc", "1%0Aevil", "9".repeat(17), "1&ref=2"].map(
      (ref) => ["hang", "POST", `/chaos/unhealthy?ref=${ref}`, 400] as const,
    ),
  ] as const) {
    const { handle, state, lines } = setup(simulate);
    assert.equal(handle(method, path)?.status, status === 404 ? undefined : status, `${simulate} ${method} ${path}`);
    if (status !== 200) assert.deepEqual([state.forcedUnhealthy, lines.length], [false, 0], path);
  }
});

test("each kind names itself with its ref and does its effect", () => {
  const { handle, state, crashed } = setup("crash,hang,stuck-queue");
  assert.deepEqual(handle("POST", "/chaos/unhealthy?ref=5"), { status: 200, body: "simulated hang ref=5\n" });
  for (const path of ["/chaos/stuck-queue?ref=6", "/chaos/crash?ref=8"]) handle("POST", path);
  assert.deepEqual(
    [state.forcedUnhealthy, state.oldestWaiting !== null, crashed],
    [true, true, ["simulated crash ref=8"]],
  );
  handle("POST", "/chaos/reset");
  assert.deepEqual(state, { forcedUnhealthy: false, oldestWaiting: null });
});

test("error logs and reports one simulated exception with its ref and keeps serving", () => {
  const { handle, lines, sent, crashed } = setup("error");
  assert.deepEqual(handle("POST", "/chaos/error?ref=12"), { status: 200, body: "simulated error ref=12\n" });
  assert.deepEqual(
    [lines.filter((l) => l.level === 50).map((l) => l.error), crashed],
    [["Error: simulated error ref=12"], []],
  );
  assert.deepEqual(
    sent.map((body) => body.includes("simulated error ref=12")),
    [true],
  );
});
