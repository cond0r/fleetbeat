import { z } from "zod";
import { readOutside } from "../kuma.ts";
import { CALL_WINDOW_S, callStats } from "../observe.ts";
import { centralProcedures, siteProcedures } from "../prometheus.ts";
import { centralKinds } from "../simulate.ts";
import { adminProcedure } from "../trpc.ts";

const TOOL_LINKS = [
  ["Image viewer", "LINK_VIEWER"],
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
  centralStatus: adminProcedure.query(async () => {
    const [outside, prom] = await Promise.all([readOutside(), centralProcedures()]);
    return {
      uptimeS: Math.round(process.uptime()),
      rssMb: Math.round(process.memoryUsage().rss / 1048576),
      windowS: prom ? prom.windowS : CALL_WINDOW_S,
      procedures: prom ? prom.procedures : callStats(),
      statsSource: prom ? ("prometheus" as const) : ("memory" as const),
      outside,
      links: toolLinks(),
      loki: !!process.env.LOKI_URL,
      simulate: centralKinds(),
    };
  }),
  siteMetrics: adminProcedure
    .input(z.object({ site: z.string().regex(/^[a-z0-9-]+$/) }))
    .query(({ input }) => siteProcedures(input.site)),
};
