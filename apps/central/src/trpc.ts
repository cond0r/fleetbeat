import { initTRPC, TRPCError } from "@trpc/server";
import { traced, withContext, type Logger } from "@fleetbeat/telemetry";
import { verifySite } from "./db.ts";
import { procedureDuration, QUIET, recordCall } from "./observe.ts";

export type Context = {
  site?: string;
  siteToken?: string;
  actor?: string;
  admin: boolean;
  traceId: string;
  log: Logger;
};

const t = initTRPC.context<Context>().create();
export const router = t.router;

type CallResult = { ok: true } | { ok: false; error: { code: string } };

function logCall(ctx: Context, path: string, seconds: number, result: CallResult) {
  const fields = {
    procedure: path,
    ok: result.ok,
    code: result.ok ? undefined : result.error.code,
    durationMs: Math.round(seconds * 1000),
  };
  if (!result.ok) ctx.log.warn("trpc", fields);
  else if (QUIET.has(path)) ctx.log.debug("trpc", fields);
  else ctx.log.info("trpc", fields);
}

const observed = t.procedure.use(async ({ ctx, path, type, next }) => {
  const started = performance.now();
  return withContext({ traceId: ctx.traceId, site: ctx.site }, () =>
    traced(`trpc ${path}`, { procedure: path, kind: type }, async () => {
      const result = await next();
      const seconds = (performance.now() - started) / 1000;
      procedureDuration.observe({ procedure: path, type, ok: String(result.ok) }, seconds);
      recordCall(path, seconds, result.ok);
      logCall(ctx, path, seconds, result);
      return result;
    }),
  );
});

export const agentProcedure = observed.use(async ({ ctx, next }) => {
  if (!ctx.site || !(await verifySite(ctx.site, ctx.siteToken))) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { ...ctx, site: ctx.site } });
});

export const viewerProcedure = observed.use(({ ctx, next }) => {
  if (ctx.site) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { ...ctx, admin: ctx.admin === true && !!ctx.actor } });
});

export const adminProcedure = observed.use(({ ctx, next }) => {
  if (!ctx.admin || !ctx.actor) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { ...ctx, actor: ctx.actor } });
});
