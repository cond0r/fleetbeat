import { createHash, randomBytes } from "node:crypto";
import { CENTRAL } from "./lib.ts";

const [mode, countArg] = process.argv.slice(2);
const COUNT = Number(countArg ?? 200);
const SECRET = process.env.FLEET_SECRET;
if (!SECRET) {
  console.error("FLEET_SECRET is required: every simulated site token is derived from it");
  process.exit(1);
}
const ids = Array.from({ length: COUNT }, (_, i) => `sim-${String(i + 1).padStart(3, "0")}`);
const token = (id: string) => createHash("sha256").update(`${SECRET}:${id}`).digest("hex").slice(0, 32);

if (mode === "sites") {
  const own = process.env.SITES ? `${process.env.SITES},` : "";
  console.log(
    `SITES=${own}${ids.map((id, i) => `${id}:Sim site ${String(i + 1).padStart(3, "0")}:${token(id)}`).join(",")}`,
  );
  process.exit(0);
}
if (mode !== "run") throw new Error("usage: bun scripts/fleet.ts sites|run [count]");

type Status = "ok" | "degraded" | "down";
const rnd = (n: number) => Math.round(Math.random() * n);
const state = new Map(
  ids.map((id) => [
    id,
    { status: "ok" as Status, disk: 40 + rnd(40), load: rnd(300) / 100, mem: 30 + rnd(20), latency: 1 + rnd(4) },
  ]),
);

async function beat(id: string) {
  const s = state.get(id)!;
  const roll = Math.random();
  if (s.status === "ok" && roll < 0.01) s.status = roll < 0.003 ? "down" : "degraded";
  else if (s.status !== "ok" && roll < 0.2) s.status = "ok";
  if (Math.random() < 0.3) s.load = Math.max(0, Math.round((s.load + (Math.random() - 0.5)) * 100) / 100);
  if (Math.random() < 0.1) s.mem = Math.min(95, Math.max(20, s.mem + rnd(4) - 2));
  if (Math.random() < 0.02) s.disk = Math.min(99, s.disk + 1);
  if (Math.random() < 0.1) s.latency = 1 + rnd(4);
  const health = {
    status: s.status,
    checks: {
      disk: { ok: s.disk < 90, pct: s.disk },
      db: { ok: s.status !== "down" },
      device: { ok: true, latencyMs: s.latency },
      queue: { ok: s.status !== "degraded", oldestS: s.status === "degraded" ? 900 : 0 },
      app: { ok: s.status !== "down" },
    },
  };
  const host = { load1: s.load, memPct: s.mem, diskPct: s.disk, uptimeS: 86_400 };
  await fetch(`${CENTRAL}/trpc/agent.heartbeat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token(id)}`,
      "x-site": id,
      traceparent: `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`,
    },
    body: JSON.stringify({ release: "1.4.2", health, host }),
  }).catch(() => {});
}

const EVERY_MS = Number(process.env.HEARTBEAT_MS ?? 10_000);
const loop = (id: string, wait: number) =>
  setTimeout(() => {
    void beat(id);
    loop(id, EVERY_MS * (0.5 + Math.random()));
  }, wait);
ids.forEach((id) => loop(id, Math.random() * EVERY_MS));
console.log(`fleet: ${COUNT} sites beating every ${EVERY_MS / 2}-${EVERY_MS * 1.5} ms against ${CENTRAL}`);
