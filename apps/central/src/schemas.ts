import { z } from "zod";
import { advertised } from "./simulate.ts";

const MAX_AHEAD_MS = 5 * 60_000;
const RELEASE = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;
export const siteId = z.string().regex(/^[a-z0-9-]{1,40}$/);

const check = z.object({
  ok: z.boolean(),
  pct: z.number().optional(),
  latencyMs: z.number().optional(),
  oldestS: z.number().optional(),
});

const health = z.object({
  status: z.enum(["ok", "degraded", "down"]),
  checks: z.record(z.string().max(40), check).default({}),
});

const container = z.object({
  name: z.string().max(128),
  state: z.string().max(20),
  health: z.string().max(20).nullable(),
  restarts: z.number().int().min(0),
  startedAt: z.string().datetime().optional(),
});

const host = z.object({
  load1: z.number(),
  memPct: z.number(),
  diskPct: z.number(),
  uptimeS: z.number(),
  cpus: z.number().int().positive().optional(),
  containers: z.array(container).optional(),
  simulate: advertised,
});
export type Host = z.infer<typeof host>;

export const heartbeatBody = z.object({
  release: z
    .string()
    .max(40)
    .transform((v) => (RELEASE.test(v) ? v : null)),
  health,
  host,
});
export type HeartbeatBody = z.infer<typeof heartbeatBody>;

export const syncItem = z.object({
  seq: z.number().int().positive(),
  kind: z.enum(["log", "heartbeat"]),
  at: z
    .string()
    .datetime()
    .refine((at) => Date.parse(at) <= Date.now() + MAX_AHEAD_MS, "more than 5 minutes ahead"),
  source: z.string().min(1).max(40),
  body: z.string().max(8000),
});

export const clientError = z.object({
  name: z.string().max(60),
  message: z.string().max(200),
  stack: z.string().max(4000).optional(),
  kind: z.enum(["error", "rejection", "render"]),
});
