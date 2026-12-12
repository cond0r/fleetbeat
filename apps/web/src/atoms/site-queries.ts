import { currentSessionId, queryClient, trpc } from "./client.ts";

export type SeriesRange = "24h" | "7d";
export const siteLogsQuery = (site: string) => trpc.siteLogs.queryOptions({ site, limit: 200 });
export const siteProblemsQuery = (site: string) => ({
  ...trpc.problems.queryOptions({ site, hours: 24 }),
  refetchInterval: 30_000,
});
export const siteIssuesQuery = (site: string) => ({
  ...trpc.siteIssues.queryOptions({ site }),
  refetchInterval: 60_000,
});
export const siteErrorTracesQuery = (site: string) => ({
  ...trpc.siteErrorTraces.queryOptions({ site }),
  refetchInterval: 60_000,
});
export const traceQuery = (traceId: string) => ({
  ...trpc.trace.queryOptions({ traceId }),
  staleTime: 60_000,
  refetchInterval: false as const,
});
export const siteHistoryQuery = (site: string) => ({
  ...trpc.siteHistory.queryOptions({ site }),
  refetchInterval: 60_000,
});
export const siteSeriesQuery = (site: string, range: SeriesRange) => ({
  ...trpc.siteSeries.queryOptions({ site, range }),
  refetchInterval: 60_000,
});
export const siteMetricsQuery = (site: string) => ({
  ...trpc.siteMetrics.queryOptions({ site }),
  refetchInterval: 60_000,
});
export const commandsQuery = (site: string) => trpc.commands.queryOptions({ site });
export const auditQuery = () => trpc.audit.queryOptions();
export const siteAuditQuery = (site: string) => ({ ...trpc.audit.queryOptions({ site }), refetchInterval: 5_000 });

export function prefetchSite(site: string, range: SeriesRange) {
  void queryClient.prefetchQuery(siteHistoryQuery(site));
  void queryClient.prefetchQuery(siteSeriesQuery(site, range));
  void queryClient.prefetchQuery(siteMetricsQuery(site));
  void queryClient.prefetchQuery(auditQuery());
  if (!currentSessionId()) return;
  void queryClient.prefetchQuery(siteLogsQuery(site));
  void queryClient.prefetchQuery(siteProblemsQuery(site));
  void queryClient.prefetchQuery(siteIssuesQuery(site));
  void queryClient.prefetchQuery(siteErrorTracesQuery(site));
  void queryClient.prefetchQuery(commandsQuery(site));
}
