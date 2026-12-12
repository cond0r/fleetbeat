import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit, sql } from "../db.ts";
import { SCENARIOS, startScenario, type StoredStep } from "../scenario.ts";
import { siteId } from "../schemas.ts";
import { adminProcedure, viewerProcedure } from "../trpc.ts";

type RunRow = {
  id: string;
  site_id: string | null;
  scenario: string;
  requested_by: string;
  started_at: Date;
  finished_at: Date | null;
  status: string;
  steps: StoredStep[];
};

const scenarioStart = adminProcedure
  .input(z.object({ site: siteId, scenario: z.enum(SCENARIOS) }))
  .mutation(async ({ ctx, input }) => ({ id: (await startScenario(ctx, input.site, input.scenario)).id }));

const scenarioCancel = adminProcedure
  .input(z.object({ id: z.number().int().positive() }))
  .mutation(async ({ ctx, input }) => {
    const [row] = await sql<{ site_id: string | null }[]>`
      UPDATE scenario_runs SET status = 'cancelled', finished_at = now()
      WHERE id = ${input.id} AND status = 'running' RETURNING site_id`;
    if (!row) throw new TRPCError({ code: "NOT_FOUND" });
    await audit(ctx.actor, row.site_id, "scenario.cancelled", { runId: input.id }, ctx.traceId);
    return { ok: true };
  });

const scenarioRuns = viewerProcedure
  .input(z.object({ site: z.string().max(40).optional() }).default({}))
  .query(async ({ input }) => {
    const rows = await sql<RunRow[]>`
      SELECT id, site_id, scenario, requested_by, started_at, finished_at, status, steps FROM scenario_runs
      WHERE ${input.site ?? null}::text IS NULL OR site_id = ${input.site ?? null} ORDER BY id DESC LIMIT 20`;
    return rows.map((r) => ({
      id: Number(r.id),
      site: r.site_id,
      scenario: r.scenario,
      requestedBy: r.requested_by,
      startedAt: r.started_at.toISOString(),
      finishedAt: r.finished_at?.toISOString() ?? null,
      status: r.status,
      steps: r.steps,
    }));
  });

export const scenariosRoutes = { scenarioStart, scenarioCancel, scenarioRuns };
