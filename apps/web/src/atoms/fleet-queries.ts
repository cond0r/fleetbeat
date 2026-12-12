import { queryClient, trpc, currentSessionId } from "./client.ts";

export const sitesQuery = () => trpc.sites.queryOptions();
export const centralStatusQuery = () => ({ ...trpc.centralStatus.queryOptions(), refetchInterval: 15_000 });
export const fleetProblemsQuery = () => ({ ...trpc.problems.queryOptions({ hours: 24 }), refetchInterval: 30_000 });

export function prefetchFleet() {
  void queryClient.prefetchQuery(sitesQuery());
  if (!currentSessionId()) return;
  void queryClient.prefetchQuery(centralStatusQuery());
  void queryClient.prefetchQuery(fleetProblemsQuery());
}
export const fleetBeatsQuery = () => ({ ...trpc.fleetBeats.queryOptions(), refetchInterval: 5_000 });
