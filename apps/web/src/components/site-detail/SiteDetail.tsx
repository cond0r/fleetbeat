import { useAtom, useAtomValue } from "jotai";
import { signedInAtom } from "../../atoms/session.ts";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { auditKeepAliveAtom, commandsKeepAliveAtom } from "../../atoms/commands.ts";
import {
  detailTabAtom,
  logsKeepAliveAtom,
  logsViewAtom,
  problemCountAtom,
  problemHasErrorAtom,
  type LogsView,
} from "../../atoms/detail.ts";
import { SiteIssues, SiteProblems } from "./Problems.tsx";
import { ErrorTraces } from "./TraceView.tsx";
import { Containers } from "./Containers.tsx";
import { CommandsPanel } from "./CommandsPanel.tsx";
import { AuditPanel } from "./AuditPanel.tsx";
import { LogsPanel } from "./LogsPanel.tsx";
import { Happened } from "./Happened.tsx";
import { Uptime } from "../uptime/Uptime.tsx";
import { Trends } from "../trends/Trends.tsx";
import { SiteOperations } from "../trends/SiteOperations.tsx";

const PRIVATE = new Set(["warnings", "containers", "commands"]);

export function SiteDetail({ id }: { id: string }) {
  const [tab, setTab] = useAtom(detailTabAtom);
  const signedIn = useAtomValue(signedInAtom);
  const shown = signedIn || !PRIVATE.has(tab) ? tab : "happened";
  return (
    <div className="detailbody">
      <Tabs value={shown} onValueChange={(v) => v && setTab(v)}>
        <TabsList aria-label="Site detail">
          <TabsTab value="happened">What happened</TabsTab>
          {signedIn && (
            <>
              <TabsTab value="warnings">
                Logs &amp; warnings
                <WarningsCount id={id} />
              </TabsTab>
              <TabsTab value="containers">Containers</TabsTab>
              <TabsTab value="commands">Commands</TabsTab>
            </>
          )}
          <TabsTab value="uptime">Uptime &amp; trends</TabsTab>
          <TabsTab value="audit">Audit</TabsTab>
          <TabsIndicator />
        </TabsList>
        <TabsPanel value="happened">
          <Happened id={id} />
        </TabsPanel>
        <TabsPanel value="warnings">
          <LogsAndWarnings id={id} />
        </TabsPanel>
        <TabsPanel value="containers">
          <Containers id={id} />
        </TabsPanel>
        <TabsPanel value="commands">
          <CommandsPanel id={id} />
        </TabsPanel>
        <TabsPanel value="audit">
          <AuditPanel id={id} />
        </TabsPanel>
        <TabsPanel value="uptime">
          <Uptime id={id} />
          <Trends id={id} />
          <SiteOperations id={id} />
        </TabsPanel>
      </Tabs>
      {signedIn && <DetailQueries id={id} />}
    </div>
  );
}

function LogsAndWarnings({ id }: { id: string }) {
  const [view, setView] = useAtom(logsViewAtom);
  return (
    <div>
      <div className="subbar">
        <SegmentedControl
          aria-label="Logs and warnings view"
          value={view}
          onValueChange={(v) => v && setView(v as LogsView)}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="warnings">Warnings</SegmentedControlItem>
          <SegmentedControlItem value="logs">Logs</SegmentedControlItem>
          <SegmentedControlItem value="issues">Issues</SegmentedControlItem>
          <SegmentedControlItem value="traces">Error traces</SegmentedControlItem>
        </SegmentedControl>
      </div>
      {view === "warnings" && <SiteProblems id={id} />}
      {view === "logs" && <LogsPanel id={id} />}
      {view === "issues" && <SiteIssues id={id} />}
      {view === "traces" && <ErrorTraces id={id} />}
    </div>
  );
}

function WarningsCount({ id }: { id: string }) {
  const n = useAtomValue(problemCountAtom(id));
  const hasError = useAtomValue(problemHasErrorAtom(id));
  return n ? <span className={hasError ? "count err" : "count"}>{n}</span> : null;
}

// Keeps the hidden tabs' queries polling while the detail is open; they stop when it unmounts
function DetailQueries({ id }: { id: string }) {
  useAtomValue(commandsKeepAliveAtom(id));
  useAtomValue(auditKeepAliveAtom);
  useAtomValue(logsKeepAliveAtom(id));
  return null;
}
