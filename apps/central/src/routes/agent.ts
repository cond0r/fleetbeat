import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { scrub, type Logger } from "@fleetbeat/telemetry";
import { audit, sql } from "../db.ts";
import { commandsFinished } from "../observe.ts";
import { heartbeatBody, syncItem, type HeartbeatBody } from "../schemas.ts";
import { BACKFILL_AFTER_S } from "../status.ts";
import { agentProcedure, router } from "../trpc.ts";

export const COMMAND_EXPIRY_MIN = 10;

type AgentCtx = { site: string; traceId: string; log: Logger };
type SyncItem = z.infer<typeof syncItem>;
type Beat = { seq: number; at: Date; hb: HeartbeatBody };
type Picked = {
  id: string;
  kind: "restart" | "simulate";
  target: string | null;
  minutes: number | null;
  trace_id: string | null;
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

async function applyState(ctx: AgentCtx, hb: HeartbeatBody, at: Date) {
  const [before] = await sql<{ health: { status?: string } | null }[]>`SELECT health FROM sites WHERE id = ${ctx.site}`;
  const updated = await sql`UPDATE sites SET last_seen = now(), state_at = ${at}, release = ${hb.release},
    health = ${sql.json(hb.health as never)}, host = ${sql.json(hb.host as never)}
    WHERE id = ${ctx.site} AND (state_at IS NULL OR state_at <= ${at}) RETURNING id`;
  if (!updated.length) {
    await sql`UPDATE sites SET last_seen = now() WHERE id = ${ctx.site}`;
    return;
  }
  if (before?.health?.status !== hb.health.status) {
    const change = { from: before?.health?.status ?? null, to: hb.health.status };
    await audit("agent", ctx.site, "health.changed", change, ctx.traceId);
    ctx.log.warn("health.changed", { site: ctx.site, status: hb.health.status, traceId: ctx.traceId });
  }
}

function parseBeats(items: SyncItem[]) {
  const beats: Beat[] = [];
  let invalid = 0;
  for (const i of items.filter((i) => i.kind === "heartbeat")) {
    const parsed = heartbeatBody.safeParse(parseJson(i.body));
    if (parsed.success) beats.push({ seq: i.seq, at: new Date(i.at), hb: parsed.data });
    else invalid++;
  }
  return { beats, invalid };
}

async function storeBeats(site: string, stream: string, beats: Beat[]) {
  if (!beats.length) return [];
  const rows = beats.map((b) => ({
    site_id: site,
    stream,
    seq: b.seq,
    at: b.at,
    status: b.hb.health.status,
    release: b.hb.release,
    health: sql.json(b.hb.health as never),
    host: sql.json(b.hb.host as never),
  }));
  return sql<{ at: Date }[]>`INSERT INTO site_heartbeats ${sql(rows)} ON CONFLICT DO NOTHING RETURNING at`;
}

async function auditBackfill(ctx: AgentCtx, stored: { at: Date }[]) {
  const now = Date.now();
  const late = stored.filter((b) => now - b.at.getTime() > BACKFILL_AFTER_S * 1000);
  if (!late.length) return;
  const oldestS = Math.round((now - Math.min(...late.map((b) => b.at.getTime()))) / 1000);
  await audit("agent", ctx.site, "backfill", { count: late.length, oldestS }, ctx.traceId);
  ctx.log.info("sync.backfill", { site: ctx.site, count: late.length, oldestS });
}

const sync = agentProcedure
  .input(z.object({ stream: z.string().uuid(), items: z.array(syncItem).max(1000) }))
  .mutation(async ({ ctx, input }) => {
    const { beats, invalid } = parseBeats(input.items);
    const storedBeats = await storeBeats(ctx.site, input.stream, beats);
    const newest = beats.reduce<Beat | null>((a, b) => (!a || b.at > a.at ? b : a), null);
    if (newest) await applyState(ctx, newest.hb, newest.at);
    else await sql`UPDATE sites SET last_seen = now() WHERE id = ${ctx.site}`;
    await auditBackfill(ctx, storedBeats);
    return { logs: 0, heartbeats: storedBeats.length, invalid };
  });

const poll = agentProcedure.mutation(async ({ ctx }) => {
  await sql`UPDATE sites SET last_seen = now() WHERE id = ${ctx.site}`;
  await sql`UPDATE commands SET status = 'expired', finished_at = now()
    WHERE site_id = ${ctx.site}
      AND ((status = 'pending' AND requested_at < now() - make_interval(mins => ${COMMAND_EXPIRY_MIN}))
        OR (status = 'running' AND picked_at < now() - make_interval(mins => ${COMMAND_EXPIRY_MIN})))`;
  const picked = await sql<Picked[]>`
    UPDATE commands SET status = 'running', picked_at = now()
    WHERE id IN (SELECT id FROM commands WHERE site_id = ${ctx.site} AND status = 'pending'
                 ORDER BY requested_at LIMIT 5 FOR UPDATE SKIP LOCKED)
    RETURNING id, kind, target, minutes, trace_id`;
  picked.sort((a, b) => Number(a.id) - Number(b.id));
  for (const c of picked) {
    await audit(
      "agent",
      ctx.site,
      "command.picked",
      { commandId: Number(c.id), kind: c.kind },
      c.trace_id ?? undefined,
    );
  }
  return picked.map((c) => ({
    id: Number(c.id),
    kind: c.kind,
    target: c.target,
    minutes: c.minutes,
    traceId: c.trace_id,
  }));
});

const result = agentProcedure
  .input(
    z.object({ id: z.number().int(), ok: z.boolean(), output: z.string().max(65536), traceId: z.string().nullish() }),
  )
  .mutation(async ({ ctx, input }) => {
    const status = input.ok ? "done" : "failed";
    const rows = await sql`UPDATE commands SET status = ${status}, finished_at = now(), output = ${scrub(input.output)}
      WHERE id = ${input.id} AND site_id = ${ctx.site} AND status = 'running'
        AND trace_id IS NOT DISTINCT FROM ${input.traceId ?? null} RETURNING trace_id, kind`;
    if (!rows.length) throw new TRPCError({ code: "NOT_FOUND" });
    commandsFinished.inc({ kind: rows[0].kind, result: status });
    await audit("agent", ctx.site, `command.${status}`, { commandId: input.id }, rows[0].trace_id ?? undefined);
    return { ok: true };
  });

export const agentRouter = router({
  heartbeat: agentProcedure.input(heartbeatBody).mutation(async ({ ctx, input }) => {
    await applyState(ctx, input, new Date());
    return { ok: true };
  }),
  sync,
  poll,
  result,
});
