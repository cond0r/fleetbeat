import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { heartbeatHost } from "../src/restarts.ts";
import { advertiser, chaos, forward, linkCut, parseSimulate, settle, startCut } from "../src/simulate.ts";
import { openOutbox } from "../src/outbox.ts";

test("SIMULATE lists the advertised kinds; an unknown kind stops the agent at boot", () => {
  assert.deepEqual(parseSimulate(undefined), []);
  assert.deepEqual(parseSimulate(" crash,link-cut ,crash,device-off,cut,slow"), [
    "crash",
    "link-cut",
    "device-off",
    "cut",
    "slow",
  ]);
  assert.deepEqual(
    [parseSimulate("crash,link-cut"), parseSimulate("")].map((kinds) => heartbeatHost({ cpus: 2 }, null, kinds)),
    [{ cpus: 2, simulate: ["crash", "link-cut"] }, { cpus: 2 }],
  );
  const boot = spawnSync(process.execPath, [new URL("../src/index.ts", import.meta.url).pathname], {
    encoding: "utf8",
    timeout: 20_000,
    env: { PATH: process.env.PATH, SITE_ID: "t", SIMULATE: "crash,disk-fill" },
  });
  assert.match(
    `${boot.status} ${boot.stderr}`,
    /^[1-9]\d* [\s\S]*SIMULATE lists kinds this agent cannot simulate: disk-fill/,
  );
});

test("each appserver kind POSTs its chaos endpoint with the command id on the HEALTH_URL host; a 404 fails with the status", async () => {
  const calls: string[] = [];
  const appserver = (status: number) => async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method} ${input instanceof Request ? input.url : input.toString()}`);
    return new Response(`simulated ref=7\n`, { status });
  };
  for (const kind of ["crash", "hang", "stuck-queue", "error", "reset"])
    assert.deepEqual(await chaos("http://appserver:3000/health", kind, 7, appserver(200)), {
      ok: true,
      output: "simulated ref=7",
    });
  assert.deepEqual(await chaos("http://appserver:3000/health", "crash", 7, appserver(404)), {
    ok: false,
    output: "appserver /chaos/crash -> 404",
  });
  assert.deepEqual(
    calls,
    ["crash", "unhealthy", "stuck-queue", "error", "reset", "crash"].map(
      (p) => `POST http://appserver:3000/chaos/${p}?ref=7`,
    ),
  );
});

test("each host kind goes to the simulator with its ref and minutes and reports its answer; reset goes to both; an unreachable simulator fails", async () => {
  const calls: string[] = [];
  const box = (status: number | null) => async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method} ${input instanceof Request ? input.url : input.toString()}`);
    if (status === null) throw new TypeError("fetch failed");
    return new Response("simulated ref=7\n", { status });
  };
  const sim = (target: string, minutes: number | null = 3) => ({ id: 7, kind: "simulate", target, minutes });
  const [appserver, simulator] = ["http://appserver:3000/health", "http://127.0.0.1:8740"];
  for (const kind of ["device-off", "cut", "slow"])
    assert.deepEqual(await forward(sim(kind), appserver, simulator, box(200)), { ok: true, output: "simulated ref=7" });
  assert.deepEqual(await forward(sim("reset", null), appserver, simulator, box(200)), {
    ok: true,
    output: "simulated ref=7\nsimulated ref=7",
  });
  assert.deepEqual(await forward(sim("slow"), appserver, simulator, box(404)), {
    ok: false,
    output: "simulator /slow -> 404",
  });
  assert.deepEqual(await forward(sim("cut"), appserver, simulator, box(null)), {
    ok: false,
    output: "simulator /cut unreachable: TypeError: fetch failed",
  });
  assert.deepEqual(calls, [
    ...["device-off", "cut", "slow"].map((k) => `POST ${simulator}/${k}?ref=7&minutes=3`),
    "POST http://appserver:3000/chaos/reset?ref=7",
    `POST ${simulator}/reset?ref=7`,
    `POST ${simulator}/slow?ref=7&minutes=3`,
    `POST ${simulator}/cut?ref=7&minutes=3`,
  ]);
});

test("host kinds are advertised only while the simulator's GET /kinds answers with them", async () => {
  const [calls, warned]: [string[], string[]] = [[], []];
  const kinds = (simulate: string[], answer: string[] | null, base: string | null = "http://127.0.0.1:8740") =>
    advertiser(
      simulate,
      base,
      (event) => {
        warned.push(event);
      },
      async (input) => {
        calls.push(input instanceof Request ? input.url : input.toString());
        if (!answer) throw new TypeError("fetch failed");
        return Response.json(answer);
      },
    )();
  assert.deepEqual(
    await Promise.all([
      kinds(["crash", "cut", "slow"], ["cut", "slow"]),
      kinds(["crash", "cut", "slow"], ["cut"]),
      kinds(["crash", "cut"], null),
      kinds(["crash"], null, null),
    ]),
    [["crash", "cut", "slow"], ["crash", "cut"], ["crash"], ["crash"]],
  );
  assert.deepEqual([calls, warned], [Array(3).fill("http://127.0.0.1:8740/kinds"), ["simulator.unreachable"]]);
});

test("a cut starts on the simulator only after its result is reported", async () => {
  const order: string[] = [];
  const report = async () => {
    order.push("report");
  };
  const start = (ref: number) =>
    startCut("http://127.0.0.1:8740", ref, async (input, init) => {
      order.push(`${init?.method} ${input instanceof Request ? input.url : input.toString()}`);
      return new Response("ok");
    });
  const cmd = { id: 9, kind: "simulate", target: "cut", minutes: 2 };
  assert.deepEqual(
    [await settle(cmd, false, report, linkCut(), start), await settle(cmd, true, report, linkCut(), start)],
    [false, false],
  );
  assert.deepEqual(order, ["report", "report", "POST http://127.0.0.1:8740/cut/start?ref=9"]);
});

test("a link-cut reports its result, then pauses what reaches central until its minutes pass while the outbox keeps filling, then the backlog syncs; a sync in flight sends nothing added after the cut", async () => {
  let now = 0;
  const cut = linkCut(() => now);
  const outbox = openOutbox(":memory:", 1_000_000);
  const sent: string[] = [];
  const sync = cut.online(async () => {
    await outbox.push(
      async (items) => {
        sent.push(...items.map((i) => i.body));
      },
      () => false,
    );
  });
  const report = cut.online(async () => {
    sent.push("result");
  });
  const cmd = { id: 9, kind: "simulate", target: "link-cut", minutes: 2 };
  assert.deepEqual([await settle(cmd, false, report, cut), await settle(cmd, true, report, cut)], [false, true]);
  outbox.add("heartbeat", "agent", "during");
  await Promise.all([sync(), report()]);
  assert.deepEqual(sent, ["result", "result"]);
  now = 2 * 60_000;
  await sync();
  assert.deepEqual(sent, ["result", "result", "during"]);
  outbox.add("log", "agent", "before");
  await outbox.push(
    async (items) => {
      sent.push(...items.map((i) => i.body));
      if (items.some((i) => i.body === "before")) {
        await settle(cmd, true, report, cut);
        outbox.add("log", "agent", "simulated link-cut ref=9");
      }
    },
    () => false,
    500,
    cut.up,
  );
  assert.deepEqual([sent.slice(3), outbox.size().count], [["before", "result"], 1]);
});
