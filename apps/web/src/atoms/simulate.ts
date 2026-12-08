import { atom } from "jotai";
import { atomWithMutation } from "jotai-tanstack-query";
import type { inferInput, inferOutput } from "@trpc/tanstack-react-query";
import { queryClient, trpc } from "./client.ts";
import { refreshCommands } from "./commands.ts";

export type SimulateRequest = inferInput<typeof trpc.simulate>;
export const simulateAtom = atomWithMutation(() => ({
  ...trpc.simulate.mutationOptions(),
  onSettled: refreshCommands,
}));

export type ScenarioRun = inferOutput<typeof trpc.scenarioRuns>[number];
export type ScenarioName = inferInput<typeof trpc.scenarioStart>["scenario"];
export const scenarioSiteAtom = atom<string | null>(null);
export const scenarioNameAtom = atom<ScenarioName | null>(null);
export const runsPoll = (runs: ScenarioRun[] | undefined) => (runs?.some((r) => r.status === "running") ? 2000 : false);
export const scenarioRunsQuery = (site: string) => ({
  ...trpc.scenarioRuns.queryOptions({ site }),
  refetchInterval: (q: { state: { data?: ScenarioRun[] } }) => runsPoll(q.state.data),
});
export const settleRuns = () => {
  void queryClient.invalidateQueries({ queryKey: trpc.scenarioRuns.queryKey() });
  refreshCommands();
};
export const scenarioStartAtom = atomWithMutation(() => ({
  ...trpc.scenarioStart.mutationOptions(),
  onSettled: settleRuns,
}));
