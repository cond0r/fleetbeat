import { test, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { createSimulator } from "../src/index.ts";

const setup = (simulate?: string, answer = (_path: string): [number, string] => [204, ""]) => {
  const calls: string[] = [];
  const logs: string[] = [];
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  let qdisc = "qdisc noqueue 0: root refcnt 2";
  const sim = createSimulator(simulate, "a", {
    docker: async (path, body) => {
      calls.push(`${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
      const [status, message] = answer(path);
      return { status, message };
    },
    tc: async (args) => {
      calls.push(`tc ${args.join(" ")}`);
      if (args[1] !== "show")
        qdisc = args[1] === "replace" ? "qdisc netem 8001: root refcnt 2 delay 300ms loss 5%" : "qdisc noqueue 0: root";
      return args[1] === "show" ? qdisc : "";
    },
    interfaces: async () => ["eth0"],
    after: (ms, fn) => {
      const t = { ms, fn, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
    log: (event) => {
      logs.push(event);
    },
  });
  return { sim, calls, timers, logs };
};
const link = (action: string) =>
  ["fb-site-a-agent-1", "fb-a-collector"].map((c) => `/networks/fb-central_default/${action} {"Container":"${c}"}`);

test("the simulator serves only the host kinds SIMULATE lists and refuses a ref or minutes out of shape before any effect", async () => {
  assert.deepEqual(await setup("crash,cut,slow").sim.handle("GET", "/kinds"), { status: 200, body: '["cut","slow"]' });
  for (const [simulate, method, url, status] of [
    [undefined, "POST", "/cut?ref=1&minutes=1", 404],
    ["slow", "POST", "/cut?ref=1&minutes=1", 404],
    ["crash", "POST", "/reset?ref=1", 404],
    ["cut", "GET", "/cut?ref=1&minutes=1", 404],
    ["cut", "POST", "/crash?ref=1", 404],
    ["slow", "POST", "/cut/start?ref=1", 404],
    ["cut", "POST", "//[x/cut", 404],
    ["cut", "POST", "/cut/../slow?ref=1&minutes=1", 404],
    ...["", "abc", "1%0Aevil", "9".repeat(17), "1&ref=2"].map(
      (ref) => ["slow", "POST", `/slow?ref=${ref}&minutes=1`, 400] as const,
    ),
    ...["0", "11", "1.5", "", "x"].map((m) => ["device-off", "POST", `/device-off?ref=1&minutes=${m}`, 400] as const),
    ["cut", "POST", "/cut/start?ref=1", 409],
  ] as const) {
    const { sim, calls } = setup(simulate);
    assert.equal((await sim.handle(method, url)).status, status, `${simulate} ${method} ${url}`);
    assert.deepEqual(calls, [], url);
  }
});

test("each fault is undone at its own deadline; reset and boot undo all; a fault that fails to apply is undone and fails", async () => {
  const { sim, calls, timers } = setup("device-off,cut,slow");
  assert.deepEqual(await sim.handle("POST", "/device-off?ref=4&minutes=2"), {
    status: 200,
    body: "simulated device-off ref=4 for 2 min\n",
  });
  await sim.handle("POST", "/slow?ref=5&minutes=3");
  assert.deepEqual(
    [calls.splice(0), timers.map((t) => t.ms)],
    [
      ["/containers/fb-site-a-device-1/stop", "tc qdisc replace dev eth0 root netem delay 300ms loss 5%"],
      [120_000, 180_000],
    ],
  );
  timers[0]!.fn();
  await vi.waitFor(() => assert.deepEqual(calls, ["/containers/fb-site-a-device-1/start"]));
  calls.splice(0);
  await sim.handle("POST", "/reset?ref=6");
  const all = ["/containers/fb-site-a-device-1/start", ...link("connect"), "tc qdisc show dev eth0"];
  assert.deepEqual([calls.splice(0), timers[1]!.cancelled], [[...all, "tc qdisc del dev eth0 root"], true]);
  const boot = setup();
  await boot.sim.undoAll();
  assert.deepEqual(boot.calls, all);
  const failing = setup("device-off", () => [403, ""]);
  assert.equal((await failing.sim.handle("POST", "/device-off?ref=7&minutes=1")).status, 502);
  assert.deepEqual(
    [failing.calls, failing.timers],
    [["/containers/fb-site-a-device-1/stop", "/containers/fb-site-a-device-1/start"], []],
  );
});

test("reset fails when an undo fails; a container already running or connected counts as undone", async () => {
  for (const [start, connect, status] of [
    [304, "endpoint with name x already exists in network y", 200],
    [500, "", 502],
    [204, "Request forbidden by administrative rules.", 502],
  ] as const) {
    const { sim, logs } = setup("device-off,cut,slow", (p) =>
      p.endsWith("/start") ? [start, ""] : [connect ? 403 : 204, connect],
    );
    assert.deepEqual(
      [(await sim.handle("POST", "/reset?ref=9")).status, logs.length],
      [status, status === 200 ? 0 : 1],
      `${start} ${connect}`,
    );
  }
});

test("a cut answers first and disconnects agent and collector only when the agent starts it after reporting", async () => {
  const { sim, calls, timers } = setup("cut");
  assert.equal((await sim.handle("POST", "/cut?ref=7&minutes=1")).status, 200);
  assert.deepEqual([calls, (await sim.handle("POST", "/cut/start?ref=8")).status], [[], 409]);
  assert.deepEqual(await sim.handle("POST", "/cut/start?ref=7"), {
    status: 200,
    body: "simulated cut ref=7 for 1 min\n",
  });
  assert.deepEqual(
    [calls, timers.map((t) => t.ms), (await sim.handle("POST", "/cut/start?ref=7")).status],
    [link("disconnect"), [60_000], 409],
  );
});
