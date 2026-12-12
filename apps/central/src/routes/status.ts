import { z } from "zod";
import { readOutside } from "../kuma.ts";
import { CALL_WINDOW_S, callStats } from "../observe.ts";
import { centralProcedures, siteProcedures } from "../prometheus.ts";
import { centralKinds } from "../simulate.ts";
import { viewerProcedure } from "../trpc.ts";

const TOOL_LINKS = [
  ["Uptime Kuma", "LINK_KUMA"],
  ["Grafana", "LINK_GRAFANA"],
  ["GlitchTip", "LINK_GLITCHTIP"],
] as const;

const toolLinks = () =>
  TOOL_LINKS.flatMap(([name, key]) => {
    const url = process.env[key];
    return url ? [{ name, url }] : [];
  });

export const statusRoutes = {
  centralStatus: viewerProcedure.query(async ({ ctx }) => {
    const [outside, prom] = await Promise.all([readOutside(), centralProcedures()]);
    return {
      uptimeS: Math.round(process.uptime()),
      rssMb: Math.round(process.memoryUsage().rss / 1048576),
      windowS: prom ? prom.windowS : CALL_WINDOW_S,
      procedures: prom ? prom.procedures : callStats(),
      statsSource: prom ? ("prometheus" as const) : ("memory" as const),
      outside,
      links: ctx.admin ? toolLinks() : [],
      loki: !!process.env.LOKI_URL,
      simulate: ctx.admin ? centralKinds() : [],
    };
  }),
  siteMetrics: viewerProcedure
    .input(z.object({ site: z.string().regex(/^[a-z0-9-]+$/) }))
    .query(({ input }) => siteProcedures(input.site)),
};
