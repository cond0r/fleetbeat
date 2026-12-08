import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { createServer, request } from "node:http";
import { promisify } from "node:util";

const KINDS = ["device-off", "cut", "slow"] as const;
type Kind = (typeof KINDS)[number];
const NETEM = ["delay", "300ms", "loss", "5%"];

export type Deps = {
  docker: (path: string, body?: object) => Promise<{ status: number; message: string }>;
  tc: (args: string[]) => Promise<string>;
  interfaces: () => Promise<string[]>;
  after: (ms: number, fn: () => void) => () => void;
  log: (event: string, fields?: Record<string, unknown>) => void;
};

export function createSimulator(
  simulate: string | undefined,
  site: string,
  { docker, tc, interfaces, after, log }: Deps,
) {
  const listed = new Set((simulate ?? "").split(",").map((s) => s.trim()));
  const kinds = KINDS.filter((k) => listed.has(k));
  const device = `/containers/fb-site-${site}-device-1`;
  const linked = [`fb-site-${site}-agent-1`, `fb-${site}-collector`];
  const call = async (path: string, body?: object) => {
    const { status, message } = await docker(path, body);
    if (status === 304 || (status === 403 && message.includes("already exists in network"))) return;
    if (status >= 300) throw new Error(`docker ${path}${body ? ` ${JSON.stringify(body)}` : ""} -> ${status}`);
  };
  const link = (action: string) =>
    Promise.all(linked.map((c) => call(`/networks/fb-central_default/${action}`, { Container: c }))).then(() => {});
  const netem = async (apply: boolean) => {
    for (const i of await interfaces()) {
      if (apply) await tc(["qdisc", "replace", "dev", i, "root", "netem", ...NETEM]);
      else if (/\bnetem\b/.test(await tc(["qdisc", "show", "dev", i]))) await tc(["qdisc", "del", "dev", i, "root"]);
    }
  };
  const faults: Record<Kind, { apply: () => Promise<void>; undo: () => Promise<void> }> = {
    "device-off": { apply: () => call(`${device}/stop`), undo: () => call(`${device}/start`) },
    cut: { apply: () => link("disconnect"), undo: () => link("connect") },
    slow: { apply: () => netem(true), undo: () => netem(false) },
  };
  const timers = new Map<Kind, () => void>();
  let armedCut: { ref: string; minutes: number } | null = null;

  const undo = async (kind: Kind) => {
    timers.get(kind)?.();
    timers.delete(kind);
    try {
      await faults[kind].undo();
      return true;
    } catch (err) {
      log("simulator.undo_failed", { kind, error: String(err) });
      return false;
    }
  };
  const undoAll = async () => {
    armedCut = null;
    const done = await Promise.all(KINDS.map(undo));
    return KINDS.filter((_, i) => !done[i]);
  };
  const apply = async (kind: Kind, ref: string, minutes: number) => {
    timers.get(kind)?.();
    try {
      await faults[kind].apply();
    } catch (err) {
      await undo(kind);
      return { status: 502, body: `simulate ${kind} failed: ${String(err)}\n` };
    }
    timers.set(
      kind,
      after(minutes * 60_000, () => void undo(kind)),
    );
    const message = `simulated ${kind} ref=${ref} for ${minutes} min`;
    log(message, { kind, minutes });
    return { status: 200, body: `${message}\n` };
  };

  const handle = async (
    method: string | undefined,
    url: string | undefined,
  ): Promise<{ status: number; body: string }> => {
    if (!url?.startsWith("/") || !URL.canParse(url, "http://simulator")) return { status: 404, body: "" };
    const u = new URL(url, "http://simulator");
    if (method === "GET" && u.pathname === "/kinds") return { status: 200, body: JSON.stringify(kinds) };
    const path = u.pathname.slice(1);
    const route =
      path === "reset" ? path : path === "cut/start" && kinds.includes("cut") ? "start" : kinds.find((k) => k === path);
    if (method !== "POST" || !kinds.length || !route) return { status: 404, body: "" };
    const [ref, ...more] = u.searchParams.getAll("ref");
    if (!ref || more.length || !/^[1-9]\d{0,15}$/.test(ref)) return { status: 400, body: "ref must be a command id\n" };
    if (route === "reset") {
      const failed = await undoAll();
      return failed.length
        ? { status: 502, body: `reset ref=${ref} failed to undo ${failed.join(",")}\n` }
        : { status: 200, body: `simulated reset ref=${ref}\n` };
    }
    if (route === "start") {
      if (armedCut?.ref !== ref) return { status: 409, body: `no cut ref=${ref} is waiting\n` };
      const { minutes } = armedCut;
      armedCut = null;
      return apply("cut", ref, minutes);
    }
    const minutes = Number(u.searchParams.get("minutes"));
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10)
      return { status: 400, body: "minutes must be 1-10\n" };
    if (route !== "cut") return apply(route, ref, minutes);
    armedCut = { ref, minutes };
    return { status: 200, body: `simulated cut ref=${ref} for ${minutes} min, starts once reported\n` };
  };
  return { handle, undoAll };
}

const dockerPost = (socketPath: string) => (path: string, body?: object) =>
  new Promise<{ status: number; message: string }>((resolve, reject) => {
    const data = body ? JSON.stringify(body) : "";
    const req = request(
      {
        socketPath,
        path,
        method: "POST",
        timeout: 30_000,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) },
      },
      (res) => {
        let message = "";
        res
          .setEncoding("utf8")
          .on("data", (chunk: string) => {
            message += chunk;
          })
          .on("end", () => resolve({ status: res.statusCode ?? 0, message }));
      },
    );
    req
      .on("timeout", () => req.destroy(new Error(`docker ${path} timed out`)))
      .on("error", reject)
      .end(data);
  });

if (import.meta.main) {
  const site = process.env.SITE_ID;
  if (!site) throw new Error("SITE_ID is required");
  const log = (event: string, fields: Record<string, unknown> = {}) =>
    process.stdout.write(
      `${JSON.stringify({ time: new Date().toISOString(), service: "simulator", site, event, ...fields })}\n`,
    );
  const run = promisify(execFile);
  const simulator = createSimulator(process.env.SIMULATE, site, {
    docker: dockerPost(process.env.DOCKER_SOCKET ?? "/run/simulator/docker.sock"),
    tc: async (args) => (await run("tc", args, { timeout: 10_000 })).stdout,
    interfaces: async () => (await readdir("/sys/class/net")).filter((i) => i !== "lo"),
    after: (ms, fn) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
    log,
  });
  await simulator.undoAll();
  const server = createServer((req, res) => {
    simulator.handle(req.method, req.url).then(
      ({ status, body }) => res.writeHead(status, { "content-type": "text/plain" }).end(body),
      (err) => {
        log("simulator.failed", { error: String(err) });
        res.writeHead(500).end();
      },
    );
  }).listen(Number(process.env.PORT ?? 8740), "127.0.0.1", () =>
    log("simulator.started", { kinds: process.env.SIMULATE ?? "" }),
  );
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      log("simulator.stopping", { code: signal });
      server.close();
      void simulator.undoAll().finally(() => process.exit(0));
    });
  }
}
