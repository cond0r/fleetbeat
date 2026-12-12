import { z } from "zod";
import { sql } from "../db.ts";
import { lokiSiteLogs } from "../loki.ts";
import type { Host } from "../schemas.ts";
import { siteStatus } from "../status.ts";
import { ttlCache, VISITOR_TTL_MS } from "../cache.ts";
import { adminProcedure, viewerProcedure } from "../trpc.ts";

type SiteRow = {
  id: string;
  name: string;
  last_seen: Date | null;
  release: string | null;
  health: { status: string; checks: Record<string, unknown> } | null;
  host: Host | null;
};

async function loadSites() {
  const now = new Date();
  const rows = await sql<SiteRow[]>`SELECT id, name, last_seen, release, health, host FROM sites ORDER BY name`;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    lastSeen: r.last_seen?.toISOString() ?? null,
    release: r.release,
    health: r.health,
    host: r.host,
    status: siteStatus(r.last_seen, r.health?.status, now),
  }));
}
const visitorSites = ttlCache(async () =>
  (await loadSites()).map((s) => ({ ...s, host: s.host && { ...s.host, containers: undefined } })),
);

const sites = viewerProcedure.query(({ ctx }) => (ctx.admin ? loadSites() : visitorSites("", VISITOR_TTL_MS)));

const siteLogs = adminProcedure
  .input(z.object({ site: z.string(), limit: z.number().int().min(1).max(500).default(200) }))
  .query(async ({ input }) => (await lokiSiteLogs(input.site, input.limit)) ?? []);

export const sitesRoutes = { sites, siteLogs };
