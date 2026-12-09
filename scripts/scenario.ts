import { scenario, s, type Audit, type Fault, type Site } from "../apps/central/src/scenario.ts";
import { CENTRAL, run, setting, sleep } from "./lib.ts";

const ID = process.env.ID ?? "scenario";
const TOKEN = setting("ADMIN_TOKEN");
if (!TOKEN) throw new Error("ADMIN_TOKEN not set and not in deploy/.env");
const SERVER = `fb-${ID}-appserver`;
const headers = { authorization: `Bearer ${TOKEN}`, "x-actor": "scenario", "content-type": "application/json" };

const call = async <T>(path: string, input?: unknown, mutation = false): Promise<T> => {
  const query = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const res = await fetch(
    `${CENTRAL}/trpc/${path}${mutation ? "" : query}`,
    mutation ? { method: "POST", headers, body: JSON.stringify(input) } : { headers },
  );
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return ((await res.json()) as { result: { data: T } }).result.data;
};
const make = (target: string, vars: Record<string, string> = {}) =>
  run("make", "-s", target, `ID=${ID}`, ...Object.entries(vars).map(([k, v]) => `${k}=${v}`));

const { results, step, steps, until, green, silent, failing, lastAuditId, backfillsAfter } = scenario(
  {
    site: async () => (await call<Site[]>("sites")).find((l) => l.id === ID),
    audit: async () => (await call<Audit[]>("audit")).filter((a) => a.site_id === ID),
    startedAt: async () => run("docker", "inspect", "-f", "{{.State.StartedAt}}", SERVER).trim(),
    inject: async (fault: Fault) => {
      make(fault);
    },
    restart: async () =>
      (await call<{ id: number }>("request", { site: ID, kind: "restart", target: "appserver" }, true)).id,
    commandStatus: async (id) =>
      (await call<{ id: number; status: string }[]>("commands", { site: ID })).find((c) => c.id === id)?.status,
    anyLate: async () =>
      (await call<{ delayS: number }[]>("heartbeats", { site: ID, after: 0 })).some((b) => b.delayS > 45),
  },
  { now: Date.now, sleep },
  {
    start: (name) => process.stdout.write(`${name} ... `),
    end: (r) => console.log(r.ok ? `ok (${r.seen})` : `FAILED: ${r.seen}`),
  },
);

make("rm-site");
make("add-site", { NAME: "Scenario", SIMULATE: "crash,hang,stuck-queue,error,link-cut" });
try {
  await step({ name: "start", expect: "new site reports green", fn: async () => s(await until("green", 90, green)) });
  await step(steps.crash);
  await step(steps.hang);
  await step(steps.stuck);

  await step({
    name: "device unplugged",
    expect: "degraded on the device check, green after replug",
    fn: async () => {
      make("device-off");
      const seen = await until("device check failing", 20, failing("device"));
      make("device-on");
      return `degraded after ${s(seen)}, green after ${s(await until("green", 30, green))}`;
    },
  });

  await step(steps.linkCut);

  await step({
    name: "bad link",
    expect: "400 ms delay and 10 % loss for 60 s: heartbeats keep arriving, site stays green",
    fn: async () => {
      make("slow", { DELAY: "400ms", LOSS: "10%" });
      try {
        for (let t = 0; t < 60; t += 2) {
          if (!(await green())) throw new Error(`site left green after ${t} s`);
          await sleep(2000);
        }
      } finally {
        make("fast");
      }
      return "green for 60 s";
    },
  });

  await step({
    name: "site down",
    expect: "silent while down; after start the gap stays empty (server down, not the network)",
    fn: async () => {
      const mark = await lastAuditId();
      make("stop-site");
      const quiet = await until("silence", 90, silent);
      make("start-site");
      const back = await until("green", 60, green);
      const filled = (await backfillsAfter(mark)).reduce((n, a) => n + a.detail.count, 0);
      if (filled > 1) throw new Error(`${filled} heartbeats backfilled, expected an empty gap`);
      return `silent after ${s(quiet)}, green ${s(back)} after start, ${filled} heartbeats in the gap`;
    },
  });
} finally {
  if (process.env.KEEP !== "1") make("rm-site");
}

console.log(`\n| Step | Expect | Result |\n|---|---|---|`);
for (const r of results) console.log(`| ${r.step} | ${r.expect} | ${r.ok ? "PASS" : "FAIL"}: ${r.seen} |`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
