import { z } from "zod";
import { sql } from "../db.ts";
import { siteIssues } from "../glitchtip.ts";
import { lokiSiteProblems } from "../loki.ts";
import { errors } from "../observe.ts";
import { clientError } from "../schemas.ts";
import { getTrace, siteErrorTraces } from "../tempo.ts";
import { adminProcedure } from "../trpc.ts";

export const CLIENT_ERRORS_PER_MIN = 20;
let clientWindow = { start: 0, n: 0 };

type CentralGroup = { procedure: string | null; message: string; count: number; first: Date; last: Date };

const centralProblems = (hours: number) => sql<CentralGroup[]>`
  SELECT procedure, message, count(*)::int AS count, min(at) AS first, max(at) AS last FROM central_errors
  WHERE at >= now() - make_interval(hours => ${hours}) GROUP BY procedure, message ORDER BY last DESC LIMIT 50`;

const problems = adminProcedure
  .input(z.object({ site: z.string().optional(), hours: z.number().int().min(1).max(720).default(24) }))
  .query(async ({ input }) => {
    const [site, central] = await Promise.all([
      input.site ? lokiSiteProblems(input.site, input.hours).then((r) => r ?? []) : Promise.resolve([]),
      centralProblems(input.hours),
    ]);
    return {
      site,
      central: central.map((g) => ({ ...g, first: g.first.toISOString(), last: g.last.toISOString() })),
    };
  });

const reportClientError = adminProcedure.input(clientError).mutation(({ input }) => {
  const now = Date.now();
  if (now - clientWindow.start >= 60_000) clientWindow = { start: now, n: 0 };
  if (++clientWindow.n > CLIENT_ERRORS_PER_MIN) return { stored: false };
  const err = Object.assign(new Error(input.message), { name: input.name, stack: input.stack ?? "" });
  errors.report(err, { procedure: "web", service: "web", kind: input.kind });
  return { stored: true };
});

export const problemsRoutes = {
  problems,
  siteIssues: adminProcedure
    .input(z.object({ site: z.string().regex(/^[a-z0-9-]+$/) }))
    .query(({ input }) => siteIssues(input.site)),
  siteErrorTraces: adminProcedure
    .input(z.object({ site: z.string().regex(/^[a-z0-9-]+$/) }))
    .query(({ input }) => siteErrorTraces(input.site)),
  trace: adminProcedure
    .input(z.object({ traceId: z.string().regex(/^[0-9a-f]{16,32}$/i) }))
    .query(({ input }) => getTrace(input.traceId)),
  clientError: reportClientError,
};
