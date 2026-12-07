import { statfs } from "node:fs/promises";
import os from "node:os";
import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import type { AppRouter } from "@fleetbeat/central/router";
import {
  createErrorReporter,
  createLogger,
  errorFields,
  exitOnUncaught,
  newTraceparent,
  outgoingTraceparent,
  shutdown,
  startTracing,
  traced as span,
  traceIdFrom,
  withContext,
  type Fields,
} from "@fleetbeat/telemetry";
import { capOutput, validate, type Command } from "./commands.ts";
import * as config from "./config.ts";
import { dockerApi, type ContainerState } from "./docker.ts";
import { timeoutFetch } from "./fetch.ts";
import { openOutbox } from "./outbox.ts";
import { heartbeatHost, markRestarts, seenOf, type Health, type Seen } from "./restarts.ts";
import { advertiser, forward, linkCut, settle, startCut } from "./simulate.ts";

type Outcome = { ok: boolean; output: string };
type Polled = Command & { traceId: string | null };

const cut = linkCut();
const docker = dockerApi(config.DOCKER_API);
const outbox = openOutbox(config.OUTBOX_FILE, config.OUTBOX_MAX_BYTES, undefined, (event, fields) =>
  log.warn(event, fields),
);
startTracing({ service: "agent", release: config.RELEASE });
const log = createLogger({ service: "agent", site: config.SITE, release: config.RELEASE });
exitOnUncaught(createErrorReporter({ log, service: "agent", release: config.RELEASE }));
const advertised = advertiser(config.SIMULATE, config.SIMULATOR, (event, fields) => log.warn(event, fields));

const traced = <T>(name: string, traceparent: string, fn: () => Promise<T>, fields: Fields = {}) =>
  withContext({ traceparent, traceId: traceIdFrom(traceparent) }, () => span(name, fields, fn));
const client = createTRPCClient<AppRouter>({
  links: [
    httpLink({
      url: `${config.CENTRAL_URL}/trpc`,
      fetch: timeoutFetch(config.CENTRAL_TIMEOUT_MS),
      headers: () => ({
        authorization: `Bearer ${config.siteToken()}`,
        "x-site": config.SITE,
        traceparent: outgoingTraceparent(),
      }),
    }),
  ],
});

const code = (err: unknown) => (err instanceof TRPCClientError ? err.data?.code : undefined);

async function readHealth(): Promise<Health> {
  try {
    const res = await fetch(config.HEALTH_URL, { signal: AbortSignal.timeout(3000) });
    const body = (await res.json()) as Health;
    return { status: body.status ?? (res.ok ? "ok" : "degraded"), checks: body.checks ?? {} };
  } catch {
    return { status: "down", checks: { appserver: { ok: false } } };
  }
}

async function hostStats() {
  const fs = await statfs("/");
  const total = fs.blocks * fs.bsize;
  const diskPct = Math.round(((total - fs.bavail * fs.bsize) / total) * 100);
  const memPct = Math.round((1 - os.freemem() / os.totalmem()) * 100);
  return { load1: os.loadavg()[0], memPct, diskPct, uptimeS: Math.round(os.uptime()), cpus: os.availableParallelism() };
}

let dockerUp = true;
async function containerStates() {
  try {
    const list = await docker.containers(config.PROJECT);
    if (!dockerUp) log.info("docker.reachable", { count: list.length });
    dockerUp = true;
    return list;
  } catch (err) {
    if (dockerUp) log.warn("docker.unreachable", errorFields(err));
    dockerUp = false;
    return null;
  }
}

let centralUp = true;
async function pushOutbox() {
  outbox.trim();
  let sent: number;
  try {
    sent = await outbox.push(
      (items) => client.agent.sync.mutate({ stream: outbox.stream, items }),
      (err) => code(err) === "BAD_REQUEST",
      undefined,
      cut.up,
    );
  } catch (err) {
    if (centralUp) log.warn("central.unreachable", errorFields(err));
    centralUp = false;
    return;
  }
  if (sent && !centralUp) {
    centralUp = true;
    log.info("central.reachable", { count: outbox.size().count });
  }
}

let syncing: Promise<void> | null = null;
const sync = cut.online(
  () =>
    (syncing ??= traced("agent.sync", newTraceparent(), pushOutbox).finally(() => {
      syncing = null;
    })),
);

const kuma = cut.online(async () => {
  if (!config.KUMA_PUSH_URL) return;
  const u = new URL(config.KUMA_PUSH_URL);
  u.searchParams.set("status", "up");
  u.searchParams.set("msg", "ok");
  await fetch(u, { signal: AbortSignal.timeout(3000) })
    .then((res) => res.body?.cancel())
    .catch(() => {});
});

function recordHeartbeat(health: Health, host: object, containers: ContainerState[] | null, simulate: string[]) {
  const before = JSON.parse(outbox.meta("restarts") ?? "{}") as Seen;
  const marked = containers ? markRestarts(health, containers, before) : health;
  const body = { release: config.RELEASE, health: marked, host: heartbeatHost(host, containers, simulate) };
  outbox.tx(() => {
    outbox.add("heartbeat", "agent", JSON.stringify(body));
    if (containers) outbox.setMeta("restarts", JSON.stringify(seenOf(containers)));
  });
}

const heartbeat = async () => {
  await traced("agent.heartbeat", newTraceparent(), async () => {
    const [health, host, containers, simulate] = await Promise.all([
      readHealth(),
      hostStats(),
      containerStates(),
      advertised(),
    ]);
    recordHeartbeat(health, host, containers, simulate);
    if (config.KUMA_PUSH_URL && health.status === "ok") void kuma();
  });
  await sync();
};

async function run(cmd: Command): Promise<Outcome> {
  const refused = validate(cmd, config.ALLOWED, config.SIMULATING);
  if (refused) return { ok: false, output: `refused: ${refused}` };
  if (cmd.kind === "simulate" && cmd.target === "link-cut") {
    return { ok: true, output: `simulated link-cut ref=${cmd.id} for ${cmd.minutes} min` };
  }
  if (cmd.kind === "simulate") return forward(cmd, config.HEALTH_URL, config.SIMULATOR);
  await docker.restart(config.TARGETS.get(cmd.target!)!);
  return { ok: true, output: `restarted ${cmd.target}` };
}

const report = cut.online(() =>
  outbox
    .deliver(
      (r) => client.agent.result.mutate(r),
      (err) => code(err) === "NOT_FOUND",
    )
    .catch((err) => log.warn("command.report_failed", errorFields(err))),
);

const startSimulatedCut = async (ref: number) => {
  const started = config.SIMULATOR ? await startCut(config.SIMULATOR, ref) : { ok: false, output: "no simulator" };
  if (!started.ok) log.warn("simulator.cut_failed", { commandId: ref, error: started.output });
};

async function execute(cmd: Polled) {
  const started = performance.now();
  let result: Outcome;
  try {
    result = await run(cmd);
  } catch (err) {
    result = { ok: false, output: errorFields(err).error as string };
  }
  const durationMs = Math.round(performance.now() - started);
  log.info("command.finished", {
    commandId: cmd.id,
    kind: cmd.kind,
    target: cmd.target ?? undefined,
    ok: result.ok,
    durationMs,
  });
  outbox.keepResult({ id: cmd.id, ok: result.ok, output: capOutput(result.output), traceId: cmd.traceId });
  if (await settle(cmd, result.ok, report, cut, startSimulatedCut)) {
    log.warn(`simulated link-cut ref=${cmd.id}`, { commandId: cmd.id, minutes: cmd.minutes });
  }
}

const poll = cut.online(async () => {
  await report();
  let cmds: Polled[];
  try {
    cmds = await traced("agent.poll", newTraceparent(), () => client.agent.poll.mutate());
  } catch {
    return;
  }
  const stale = outbox.picked(cmds.map((c) => c.id));
  if (stale) log.warn("command.stale_result", { count: stale });
  for (const cmd of cmds) {
    const fields = { commandId: cmd.id, kind: cmd.kind };
    await traced("agent.command", newTraceparent(cmd.traceId ?? undefined), () => execute(cmd), fields);
  }
});

const timers: ReturnType<typeof setInterval>[] = [];
const every = (ms: number, fn: () => Promise<void>) => {
  let busy = false;
  timers.push(
    setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        await fn();
      } finally {
        busy = false;
      }
    }, ms),
  );
};
log.info("agent.started", { count: config.ALLOWED.size });
await heartbeat();
every(config.HEARTBEAT_MS, heartbeat);
every(config.POLL_MS, poll);
every(config.SYNC_MS, sync);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    log.info("agent.stopping", { code: signal });
    for (const t of timers) clearInterval(t);
    void shutdown()
      .finally(() => outbox.close())
      .finally(() => process.exit(0));
  });
}
