import { memo, useMemo, useState } from "react";
import { useAtomValue, type ExtractAtomValue } from "jotai";
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { lokiAtom, NO_LOKI } from "../../atoms/central.ts";
import { formatLine, siteLogsAtom, logsQueryAtom } from "../../atoms/detail.ts";
import { siteLogsQuery } from "../../atoms/site-queries.ts";
import { Boundary } from "../boundary/Boundary.tsx";
import { TraceButton } from "./TraceView.tsx";

type Line = Awaited<ExtractAtomValue<ReturnType<typeof siteLogsAtom>>>[number];
type LogLevel = "all" | "info" | "warn" | "error";

export const LogsPanel = memo(function LogsPanel({ id }: { id: string }) {
  return (
    <Boundary queryKeys={[siteLogsQuery(id).queryKey]} atoms={[logsQueryAtom(id)]} box="tab">
      <LogsBody id={id} />
    </Boundary>
  );
});

function LogsBody({ id }: { id: string }) {
  const logs = useAtomValue(siteLogsAtom(id));
  const [level, setLevel] = useState<LogLevel>("all");
  const loki = useAtomValue(lokiAtom);
  const parsed = useMemo(() => logs.map((l) => ({ line: l, formatted: formatLine(l.line) })), [logs]);
  const shown = level === "all" ? parsed : parsed.filter((p) => p.formatted.level === level);
  return (
    <>
      <div className="trends-head">
        <span className="muted">Newest first</span>
        <SegmentedControl
          aria-label="Log level"
          value={level}
          onValueChange={(v) => setLevel((v as LogLevel) || "all")}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="all">All</SegmentedControlItem>
          <SegmentedControlItem value="info">Info</SegmentedControlItem>
          <SegmentedControlItem value="warn">Warning</SegmentedControlItem>
          <SegmentedControlItem value="error">Error</SegmentedControlItem>
        </SegmentedControl>
      </div>
      {shown.length ? (
        <ScrollArea className="logscroll">
          <ScrollAreaViewport role="region" aria-label="Logs">
            <ScrollAreaContent>
              <ol className="loglines">
                {shown.map(({ line, formatted }) => (
                  <LogLine key={line.key} line={line} formatted={formatted} />
                ))}
              </ol>
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar>
            <ScrollAreaThumb />
          </ScrollAreaScrollbar>
        </ScrollArea>
      ) : (
        <p className="muted">{logs.length ? "No matching logs." : loki ? "No logs recorded yet." : NO_LOKI}</p>
      )}
    </>
  );
}

function LogLine({ line: l, formatted: f }: { line: Line; formatted: ReturnType<typeof formatLine> }) {
  return (
    <li className={f.level}>
      <time>{new Date(l.at).toLocaleTimeString()}</time>
      <span className="src">{l.source}</span>
      <span className="msg">{f.text}</span>
      {(l.traceId || l.late) && (
        <span className="log-meta">
          {l.traceId && <TraceButton traceId={l.traceId} />}
          {l.late && <span className="late">synced late</span>}
        </span>
      )}
    </li>
  );
}
