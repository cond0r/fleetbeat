import { createServer } from "node:http";
import { connect } from "node:net";
import { mkdir, statfs, writeFile } from "node:fs/promises";
import { createErrorReporter, createLogger, exitOnUncaught, startTracing, traced } from "@fleetbeat/telemetry";
import { createChaos } from "./chaos.ts";
import { dbWritable } from "./db-check.ts";

const SITE = process.env.SITE_ID ?? "demo";
const DATA = process.env.DATA_DIR ?? "/data";
const DEVICE = (process.env.DEVICE ?? "device:4000").split(":");
const DISK_LIMIT = Number(process.env.DISK_LIMIT_PCT ?? 90);
const QUEUE_LIMIT_S = Number(process.env.QUEUE_LIMIT_S ?? 600);
const RELEASE = process.env.RELEASE ?? "dev";
startTracing({ service: "appserver", release: RELEASE });
const log = createLogger({ service: "appserver", site: SITE, release: RELEASE });
const reporter = createErrorReporter({ log, service: "appserver", release: RELEASE });
exitOnUncaught(reporter);

const state = { forcedUnhealthy: false, oldestWaiting: null as number | null };
const chaos = createChaos(process.env.SIMULATE, {
  log,
  reporter,
  state,
  crash: (err) =>
    setTimeout(() => {
      throw err;
    }, 50),
});

await mkdir(DATA, { recursive: true });
await writeFile(`${DATA}/db.json`, "{}");

function deviceLatency(): Promise<number | null> {
  return new Promise((resolve) => {
    const started = performance.now();
    const sock = connect({ host: DEVICE[0], port: Number(DEVICE[1]) });
    const done = (v: number | null) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(1000, () => done(null));
    sock.once("connect", () => done(Math.round(performance.now() - started)));
    sock.once("error", () => done(null));
  });
}

async function health() {
  const fs = await statfs(DATA);
  const pct = Math.round((1 - fs.bavail / fs.blocks) * 100);
  const dbOk = await dbWritable(`${DATA}/.write-probe`);
  const latencyMs = await deviceLatency();
  const oldestS = state.oldestWaiting ? Math.round((Date.now() - state.oldestWaiting) / 1000) : 0;
  const checks = {
    disk: { ok: pct < DISK_LIMIT, pct },
    db: { ok: dbOk },
    device: { ok: latencyMs !== null, latencyMs: latencyMs ?? undefined },
    queue: { ok: oldestS < QUEUE_LIMIT_S, oldestS },
    app: { ok: !state.forcedUnhealthy },
  };
  const failing = Object.values(checks).filter((c) => !c.ok).length;
  const status = !checks.app.ok || !checks.db.ok ? "down" : failing ? "degraded" : "ok";
  return { status, checks };
}

createServer((req, res) => {
  void traced(req.url === "/health" ? "appserver.health" : "appserver.request", {}, async () => {
    if (req.url === "/health") {
      const h = await health();
      if (h.status !== "ok")
        log.warn("health.failing", { status: h.status, count: Object.values(h.checks).filter((c) => !c.ok).length });
      res.writeHead(h.status === "down" ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify(h));
      return;
    }
    const answer = chaos(req.method, req.url);
    if (answer) {
      res.writeHead(answer.status).end(answer.body);
      return;
    }
    res.writeHead(404).end();
  }).catch((err) => {
    reporter.report(err, { procedure: "http" });
    if (!res.headersSent) res.writeHead(500).end();
    else res.end();
  });
}).listen(3000, () => log.info("appserver.started"));

setInterval(() => log.info("jobs.processed", { count: Math.floor(Math.random() * 4) }), 10_000);
