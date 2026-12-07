import { parseSimulate, usesSimulator } from "./simulate.ts";

const env = (name: string, fallback?: string) => {
  const v = process.env[name] || fallback;
  if (v === undefined) throw new Error(`${name} is required`);
  return v;
};

const pairs = (spec: string) =>
  spec
    .split(",")
    .map((pair) => pair.trim().split("=") as [string, string])
    .filter(([k, v]) => k && v);

export const SITE = env("SITE_ID");
export const PROJECT = env("COMPOSE_PROJECT", `fb-site-${SITE}`);
export const RELEASE = env("RELEASE", "dev");
export const HEALTH_URL = env("HEALTH_URL", "http://appserver:3000/health");
export const TARGETS = new Map(pairs(env("TARGETS", "appserver=appserver")));
export const ALLOWED = new Set(TARGETS.keys());
export const SIMULATE = parseSimulate(process.env.SIMULATE);
export const SIMULATING = new Set(SIMULATE);
export const SIMULATOR = usesSimulator(SIMULATE) ? env("SIMULATOR_URL", "http://127.0.0.1:8740") : null;
export const KUMA_PUSH_URL = process.env.KUMA_PUSH_URL;
export const DOCKER_API = env("DOCKER_API", "http://socket-proxy:2375");
export const OUTBOX_FILE = env("OUTBOX_FILE", "outbox.sqlite");
export const OUTBOX_MAX_BYTES = Number(env("OUTBOX_MAX_BYTES", String(200 * 1024 * 1024)));
export const CENTRAL_URL = env("CENTRAL_URL");
export const CENTRAL_TIMEOUT_MS = Number(env("CENTRAL_TIMEOUT_MS", "15000"));
// read per request, as before: a missing token fails each sync, not the boot
export const siteToken = () => env("SITE_TOKEN");
export const HEARTBEAT_MS = Number(env("HEARTBEAT_MS", "15000"));
export const POLL_MS = Number(env("POLL_MS", "5000"));
export const SYNC_MS = Number(env("SYNC_MS", "5000"));
