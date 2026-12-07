import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { Logger } from "@fleetbeat/telemetry";
import { audit, sql } from "./db.ts";

export const SITE_KINDS = [
  "crash",
  "hang",
  "stuck-queue",
  "error",
  "link-cut",
  "reset",
  "device-off",
  "cut",
  "slow",
] as const;
const CentralKind = z.enum(["error", "slow-db"]);
const TIMED = new Set<string>(["link-cut", "device-off", "cut", "slow"]);

export function centralKinds(spec = process.env.SIMULATE ?? "") {
  const listed = spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const unknown = listed.filter((k) => !CentralKind.safeParse(k).success);
  if (unknown.length) throw new Error(`SIMULATE lists kinds central cannot simulate: ${unknown.join(", ")}`);
  return listed.map((k) => CentralKind.parse(k));
}
centralKinds();

const offered = (v: unknown) => (Array.isArray(v) ? SITE_KINDS.filter((k) => v.includes(k)) : undefined);
export const advertised = z.unknown().optional().transform(offered);

const sitesInput = z
  .object({
    sites: z.array(z.string().min(1).max(40)).min(1).max(20),
    kind: z.enum(SITE_KINDS),
    minutes: z.number().int().min(1).max(10).optional(),
  })
  .refine(
    (i) => TIMED.has(i.kind) === (i.minutes !== undefined),
    "minutes are required for a timed kind, and only for one",
  );

export const simulateInput = z.union([
  sitesInput,
  z.discriminatedUnion("kind", [
    z.object({ central: z.literal(true), kind: z.literal("error") }).strict(),
    z
      .object({ central: z.literal(true), kind: z.literal("slow-db"), seconds: z.number().int().min(1).max(5) })
      .strict(),
  ]),
]);
type SimulateInput = z.infer<typeof simulateInput>;
export type Ctx = { actor: string; traceId: string; log: Logger; run?: number };

export async function simulate(ctx: Ctx, input: SimulateInput) {
  return "sites" in input ? simulateSites(ctx, input) : simulateCentral(ctx, input);
}

export async function simulateSites(ctx: Ctx, input: Extract<SimulateInput, { sites: string[] }>) {
  const sites = [...new Set(input.sites)];
  const minutes = input.minutes ?? null;
  const run = ctx.run ?? null;
  const rows = await sql<{ id: string; site_id: string }[]>`
    WITH allowed AS (
      SELECT id FROM sites WHERE id IN ${sql(sites)}
        AND (host->'simulate' ? ${input.kind} OR (${input.kind} = 'reset' AND host->'simulate' <> '[]'::jsonb))
        AND NOT EXISTS (
          SELECT FROM scenario_runs r
          WHERE r.site_id = sites.id AND r.status = 'running' AND r.id IS DISTINCT FROM ${run}::bigint
        )
    ), cmd AS (
      INSERT INTO commands (site_id, kind, target, minutes, requested_by, trace_id)
      SELECT id, 'simulate', ${input.kind}, ${minutes}::int, ${ctx.actor}, ${ctx.traceId}
      FROM allowed WHERE (SELECT count(*) FROM allowed) = ${sites.length}
      RETURNING id, site_id
    ), logged AS (
      INSERT INTO audit (actor, site_id, action, detail, trace_id)
      SELECT ${ctx.actor}, site_id, 'simulate.requested',
        jsonb_build_object('commandId', id, 'kind', ${input.kind}::text, 'minutes', ${minutes}::int), ${ctx.traceId}
      FROM cmd
    )
    SELECT id, site_id FROM cmd ORDER BY id`;
  if (!rows.length) throw await refusal(sites, input.kind, run);
  for (const r of rows) {
    const fields = { site: r.site_id, commandId: Number(r.id), kind: input.kind, minutes };
    ctx.log.info("simulate.requested", { ...fields, actor: ctx.actor, traceId: ctx.traceId });
  }
  return { commands: rows.map((r) => ({ site: r.site_id, id: Number(r.id) })) };
}

async function refusal(sites: string[], kind: string, run: number | null): Promise<TRPCError> {
  const known = await sql`SELECT id FROM sites WHERE id IN ${sql(sites)}`;
  if (known.length < sites.length) return new TRPCError({ code: "NOT_FOUND" });
  const busy = await sql<{ site_id: string }[]>`SELECT site_id FROM scenario_runs
    WHERE site_id IN ${sql(sites)} AND status = 'running' AND id IS DISTINCT FROM ${run}::bigint`;
  if (busy.length) {
    const message = `a scenario is running on ${busy.map((b) => b.site_id).join(", ")}`;
    return new TRPCError({ code: "CONFLICT", message });
  }
  return new TRPCError({ code: "PRECONDITION_FAILED", message: `not every site offers ${kind}` });
}

export async function requestRestart(ctx: Ctx, site: string, target: string) {
  const [row] = await sql<{ id: string }[]>`INSERT INTO commands (site_id, kind, target, requested_by, trace_id)
    SELECT id, 'restart', ${target}::text, ${ctx.actor}, ${ctx.traceId} FROM sites WHERE id = ${site} RETURNING id`;
  if (!row) throw new TRPCError({ code: "NOT_FOUND" });
  const id = Number(row.id);
  await audit(ctx.actor, site, "command.requested", { commandId: id, kind: "restart", target }, ctx.traceId);
  ctx.log.info("command.requested", { site, kind: "restart", target, actor: ctx.actor, traceId: ctx.traceId });
  return { id };
}

let slowDbRunning = false;

async function simulateCentral(ctx: Ctx, input: Extract<SimulateInput, { central: true }>) {
  if (!centralKinds().includes(input.kind)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `central does not offer ${input.kind}` });
  }
  if (input.kind === "slow-db") {
    if (slowDbRunning) throw new TRPCError({ code: "CONFLICT", message: "a slow-db simulation is running" });
    slowDbRunning = true;
  }
  try {
    const detail = { kind: input.kind, seconds: input.kind === "slow-db" ? input.seconds : null };
    const [row] = await sql<{ id: string }[]>`INSERT INTO audit (actor, site_id, action, detail, trace_id)
      VALUES (${ctx.actor}, NULL, 'simulate.requested', ${sql.json(detail)}, ${ctx.traceId}) RETURNING id`;
    const ref = Number(row.id);
    ctx.log.info("simulate.requested", { kind: input.kind, actor: ctx.actor, traceId: ctx.traceId });
    if (input.kind === "error")
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `simulated error ref=${ref}` });
    await sql`SELECT pg_sleep(${input.seconds})`;
    return { ref };
  } finally {
    if (input.kind === "slow-db") slowDbRunning = false;
  }
}
