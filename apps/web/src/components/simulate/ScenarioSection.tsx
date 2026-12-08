import { useSuspenseQuery } from "@tanstack/react-query";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { queryClient } from "../../atoms/client.ts";
import {
  scenarioSiteAtom,
  scenarioNameAtom,
  scenarioRunsQuery,
  scenarioStartAtom,
  type ScenarioName,
  type ScenarioRun,
} from "../../atoms/simulate.ts";
import { Boundary } from "../boundary/Boundary.tsx";
import { cancelScenario, scenariosFor, startScenario } from "./scenarios.ts";
import type { Target } from "./targets.ts";

function stepState(ok: boolean | null) {
  if (ok === null) return "pending";
  return ok ? "ok" : "failed";
}

export function ScenarioRunView({ run }: { run: ScenarioRun }) {
  return (
    <div>
      <p>
        Run #{run.id} {run.scenario}: <b>{run.status}</b> <span className="muted">by {run.requestedBy}</span>
      </p>
      <ol>
        {run.steps.map((s) => (
          <li key={s.step} data-state={stepState(s.ok)}>
            <b>{s.step}</b> {stepState(s.ok)}
            <br />
            <span className="muted">
              {s.expect}
              {s.seen && ` · ${s.seen}`}
            </span>
          </li>
        ))}
      </ol>
      {run.status === "running" && <Button onClick={() => void cancelScenario(run)}>Cancel</Button>}
    </div>
  );
}

export function ScenarioSection({ sites }: { sites: Target[] }) {
  const [site, setSite] = useAtom(scenarioSiteAtom);
  const [picked, setScenario] = useAtom(scenarioNameAtom);
  const target = sites.find((t) => t.value === site);
  const live = target ? target.value : null;
  const offered = scenariosFor(target?.kinds ?? []);
  const scenario = picked && offered.includes(picked) ? picked : null;
  return (
    <>
      <h3 className="scenario-head">Run a scenario</h3>
      <Select value={live} onValueChange={(v) => setSite(v)}>
        <SelectTrigger aria-label="Scenario site">
          <SelectValue placeholder="Site" />
        </SelectTrigger>
        <SelectContent>
          {sites.map((t) => (
            <SelectItem key={t.value} value={t.value}>
              {t.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={scenario} onValueChange={(v) => setScenario(v)}>
        <SelectTrigger aria-label="Scenario">
          <SelectValue placeholder="Scenario" />
        </SelectTrigger>
        <SelectContent>
          {offered.map((n) => (
            <SelectItem key={n} value={n}>
              {n}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {live && !offered.length && <p className="muted">This site does not opt into the kinds any scenario needs.</p>}
      {scenario === "outage" && (
        <p className="muted">
          Outage cuts the link for 2 minutes; Cancel cannot end the cut early, only an agent restart does.
        </p>
      )}
      {live ? (
        <Boundary key={live} queryKeys={[scenarioRunsQuery(live).queryKey]} box="runs">
          <ScenarioRuns site={live} scenario={scenario} />
        </Boundary>
      ) : (
        <div className="actions">
          <Button data-variant="solid" disabled>
            Run scenario
          </Button>
        </div>
      )}
    </>
  );
}

export function ScenarioRuns({ site, scenario }: { site: string; scenario: ScenarioName | null }) {
  const { data: runs } = useSuspenseQuery(scenarioRunsQuery(site), queryClient);
  const busy = runs.some((run) => run.status === "running");
  const starting = useAtomValue(scenarioStartAtom).isPending;
  const latest = runs[0];
  return (
    <>
      <div className="actions">
        <Button
          data-variant="solid"
          disabled={!scenario || busy || starting}
          onClick={() => {
            if (scenario) void startScenario(site, scenario);
          }}
        >
          Run scenario
        </Button>
        <ClearScenario />
      </div>
      {latest && <ScenarioRunView run={latest} />}
    </>
  );
}

function ClearScenario() {
  const setSite = useSetAtom(scenarioSiteAtom);
  const setScenario = useSetAtom(scenarioNameAtom);
  return (
    <Button
      onClick={() => {
        setSite(null);
        setScenario(null);
      }}
    >
      Clear
    </Button>
  );
}
