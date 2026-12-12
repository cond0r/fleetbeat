import { z } from "zod";
import { sql } from "../db.ts";
import { requestRestart, simulate, simulateInput } from "../simulate.ts";
import { adminProcedure, viewerProcedure } from "../trpc.ts";

type CommandRow = {
  id: string;
  kind: string;
  target: string | null;
  minutes: number | null;
  requested_by: string;
  requested_at: Date;
  status: string;
  output: string | null;
};
type AuditRow = {
  id: string;
  at: Date;
  actor: string;
  site_id: string | null;
  action: string;
  detail: Record<string, unknown>;
  trace_id: string | null;
};

const commands = adminProcedure.input(z.object({ site: z.string() })).query(async ({ input }) => {
  const rows = await sql<CommandRow[]>`
    SELECT id, kind, target, minutes, requested_by, requested_at, status, output FROM commands
    WHERE site_id = ${input.site} ORDER BY id DESC LIMIT 20`;
  return rows.map((r) => ({ ...r, id: Number(r.id), requested_at: r.requested_at.toISOString() }));
});

const request = adminProcedure
  .input(z.object({ site: z.string(), kind: z.literal("restart"), target: z.string().regex(/^[a-z0-9-]{1,40}$/) }))
  .mutation(({ ctx, input }) => requestRestart(ctx, input.site, input.target));

const audit = viewerProcedure.input(z.object({ site: z.string() }).optional()).query(async ({ input }) => {
  const rows = await sql<AuditRow[]>`
    SELECT id, at, actor, site_id, action, detail, trace_id FROM audit
    WHERE ${input ? sql`site_id = ${input.site}` : sql`true`} ORDER BY id DESC LIMIT 50`;
  return rows.map((r) => ({ ...r, id: Number(r.id), at: r.at.toISOString() }));
});

export const commandsRoutes = {
  commands,
  request,
  simulate: adminProcedure.input(simulateInput).mutation(({ ctx, input }) => simulate(ctx, input)),
  audit,
};
