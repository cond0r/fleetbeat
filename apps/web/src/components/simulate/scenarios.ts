import { confirm } from "@ui-sdk/react/alert-dialog";
import { toast } from "@ui-sdk/react/toast";
import { errorMessage } from "../../actions.ts";
import { client, store } from "../../atoms/client.ts";
import { siteName } from "../../atoms/sites.ts";
import { scenarioStartAtom, settleRuns, type ScenarioName, type ScenarioRun } from "../../atoms/simulate.ts";
import type { Kind } from "./targets.ts";

const NEEDS = {
  recovery: ["crash", "hang", "stuck-queue"],
  outage: ["link-cut"],
  errors: ["error"],
} as const satisfies Record<ScenarioName, readonly Kind[]>;
const SCENARIOS = Object.keys(NEEDS) as ScenarioName[];
export const scenariosFor = (kinds: readonly string[]) => {
  const have = new Set(kinds);
  return SCENARIOS.filter((n) => NEEDS[n].every((k) => have.has(k)));
};

export async function startScenario(site: string, scenario: ScenarioName) {
  const name = siteName(site);
  const ok = await confirm({
    title: `Run ${scenario} on ${name}?`,
    description: "Each step simulates an incident that shows like a real one. The run is logged under your name.",
    confirmLabel: "Run",
  });
  if (!ok) return;
  try {
    const { id } = await store.get(scenarioStartAtom).mutateAsync({ site, scenario });
    toast.success(`Scenario ${scenario} started`, { description: `${name}: run #${id}` });
  } catch (e) {
    toast.error(`Scenario ${scenario} failed to start`, { description: errorMessage(e) });
  }
}

export async function cancelScenario(run: ScenarioRun) {
  const name = run.site ? siteName(run.site) : "central";
  const ok = await confirm({
    title: `Cancel ${run.scenario} on ${name}?`,
    description: "The run stops at its next tick and the site gets a reset. The cancel is logged under your name.",
    confirmLabel: "Cancel run",
  });
  if (!ok) return;
  try {
    await client.scenarioCancel.mutate({ id: run.id });
    toast.success(`Scenario ${run.scenario} cancelled`, { description: `${name}: run #${run.id}` });
  } catch (e) {
    toast.error(`Cancel ${run.scenario} failed`, { description: errorMessage(e) });
  } finally {
    settleRuns();
  }
}
