import { errorFields, type Fields } from "@fleetbeat/telemetry";
import type { Command } from "./commands.ts";
import { timeoutFetch, type Fetch } from "./fetch.ts";

type Outcome = { ok: boolean; output: string };

const CHAOS: Record<string, string> = {
  crash: "crash",
  hang: "unhealthy",
  "stuck-queue": "stuck-queue",
  error: "error",
  reset: "reset",
};
const SIDECAR = new Set(["device-off", "cut", "slow"]);
export const TIMED = new Set(["link-cut", ...SIDECAR]);
const KINDS = new Set([...Object.keys(CHAOS), ...TIMED]);
export const usesSimulator = (simulate: string[]) => simulate.some((k) => SIDECAR.has(k));

export function parseSimulate(spec = ""): string[] {
  const listed = [
    ...new Set(
      spec
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const unknown = listed.filter((k) => !KINDS.has(k));
  if (unknown.length) throw new Error(`SIMULATE lists kinds this agent cannot simulate: ${unknown.join(", ")}`);
  return listed;
}

export async function chaos(healthUrl: string, kind: string, ref: number, f: Fetch = fetch): Promise<Outcome> {
  const name = CHAOS[kind];
  const url = new URL(`/chaos/${name}`, healthUrl);
  url.searchParams.set("ref", String(ref));
  const res = await timeoutFetch(10_000, f)(url, { method: "POST" });
  if (!res.ok) return { ok: false, output: `appserver /chaos/${name} -> ${res.status}` };
  return { ok: true, output: (await res.text()).trim() };
}

async function simulator(base: string, path: string, f: Fetch = fetch): Promise<Outcome> {
  const route = path.split("?")[0];
  try {
    const res = await timeoutFetch(30_000, f)(new URL(path, base), { method: "POST" });
    if (!res.ok) return { ok: false, output: `simulator ${route} -> ${res.status}` };
    return { ok: true, output: (await res.text()).trim() };
  } catch (err) {
    return { ok: false, output: `simulator ${route} unreachable: ${String(err)}` };
  }
}

export const startCut = (base: string, ref: number, f: Fetch = fetch) => simulator(base, `/cut/start?ref=${ref}`, f);

export async function forward(
  cmd: Command,
  healthUrl: string,
  simulatorUrl: string | null,
  f: Fetch = fetch,
): Promise<Outcome> {
  const kind = cmd.target ?? "";
  if (simulatorUrl && SIDECAR.has(kind)) {
    return simulator(simulatorUrl, `/${kind}?ref=${cmd.id}&minutes=${cmd.minutes}`, f);
  }
  if (kind !== "reset" || !simulatorUrl) return chaos(healthUrl, kind, cmd.id, f);
  const both = await Promise.all([
    chaos(healthUrl, kind, cmd.id, f),
    simulator(simulatorUrl, `/reset?ref=${cmd.id}`, f),
  ]);
  return { ok: both.every((r) => r.ok), output: both.map((r) => r.output).join("\n") };
}

export function advertiser(
  simulate: string[],
  base: string | null,
  warn: (event: string, fields: Fields) => void,
  f: Fetch = fetch,
) {
  let up = true;
  return async (): Promise<string[]> => {
    if (!base) return simulate;
    let listed: unknown = [];
    try {
      const res = await timeoutFetch(3000, f)(new URL("/kinds", base));
      if (!res.ok) throw new Error(`simulator /kinds -> ${res.status}`);
      listed = await res.json();
      up = true;
    } catch (err) {
      if (up) warn("simulator.unreachable", errorFields(err));
      up = false;
    }
    return simulate.filter((k) => !SIDECAR.has(k) || (Array.isArray(listed) && listed.includes(k)));
  };
}

export function linkCut(now: () => number = Date.now) {
  let until = 0;
  const up = () => now() >= until;
  return {
    start: (minutes: number) => {
      until = now() + minutes * 60_000;
    },
    up,
    online: (fn: () => Promise<void>) => (): Promise<void> => (up() ? fn() : Promise.resolve()),
  };
}

export async function settle(
  cmd: Command,
  ok: boolean,
  report: () => Promise<void>,
  cut: ReturnType<typeof linkCut>,
  start: (ref: number) => Promise<unknown> = async () => {},
): Promise<boolean> {
  await report();
  const simulated = ok && cmd.kind === "simulate";
  if (simulated && cmd.target === "cut") await start(cmd.id);
  if (!simulated || cmd.target !== "link-cut" || !cmd.minutes) return false;
  cut.start(cmd.minutes);
  return true;
}
