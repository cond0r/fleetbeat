import { useState } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { queryClient } from "../../atoms/client.ts";
import { siteErrorTracesQuery, traceQuery } from "../../atoms/site-queries.ts";
import { ago } from "../../lib/format.ts";
import { Boundary } from "../boundary/Boundary.tsx";

export function TraceButton({ traceId }: { traceId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="trace-wrap">
      <button type="button" className="trace-chip" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? "hide" : "trace"} {traceId.slice(0, 8)}
      </button>
      {open && (
        <Boundary
          queryKeys={[traceQuery(traceId).queryKey]}
          fallback={<div className="muted trace-box">Loading trace…</div>}
        >
          <TraceWaterfall traceId={traceId} />
        </Boundary>
      )}
    </span>
  );
}

function TraceWaterfall({ traceId }: { traceId: string }) {
  const { data } = useSuspenseQuery(traceQuery(traceId), queryClient);
  if (!data.configured) return <div className="muted trace-box">Traces unavailable.</div>;
  if ("error" in data) return <div className="muted trace-box">Trace unavailable ({data.error}).</div>;
  if (!data.spans.length) return <div className="muted trace-box">Trace {traceId} not found.</div>;
  const total = Math.max(data.durationMs, 0.1);
  return (
    <div className="trace-box">
      <div className="trace-head muted">
        Trace <span className="mono">{traceId}</span> · {data.spans.length} spans · {data.durationMs} ms
      </div>
      <ol className="trace-spans">
        {data.spans.map((s) => {
          const left = Math.min(100, (s.startMs / total) * 100);
          const width = Math.max(2, Math.min(100 - left, (s.durationMs / total) * 100));
          return (
            <li key={`${s.id}:${s.startMs}:${s.name}`} className={s.error ? "err" : undefined}>
              <span className="trace-svc">{s.service}</span>
              <span className="trace-name mono">{s.name}</span>
              <span className="trace-track" aria-hidden="true">
                <span className="trace-bar" style={{ left: `${left}%`, width: `${width}%` }} />
              </span>
              <span className="trace-ms num">{s.durationMs} ms</span>
              {s.errorMessage && <div className="trace-err">{s.errorMessage}</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function ErrorTraces({ id }: { id: string }) {
  return (
    <Boundary queryKeys={[siteErrorTracesQuery(id).queryKey]} fallback={null}>
      <ErrorTracesBody id={id} />
    </Boundary>
  );
}

function ErrorTracesBody({ id }: { id: string }) {
  const { data } = useSuspenseQuery(siteErrorTracesQuery(id), queryClient);
  if (!data.configured) return null;
  if ("error" in data) return <p className="muted">Error traces unavailable ({data.error}).</p>;
  return data.traces.length ? (
    <div className="detail-card">
      <table>
        <thead>
          <tr>
            <th>Service</th>
            <th>Trace</th>
            <th className="num">Spans</th>
            <th className="num">Duration</th>
            <th>When</th>
          </tr>
        </thead>
        <tbody>
          {data.traces.map((t) => (
            <tr key={t.traceId} className="error">
              <td>{t.service}</td>
              <td className="msg">
                <span className="mono">{t.name}</span> <TraceButton traceId={t.traceId} />
              </td>
              <td className="num">{t.spans}</td>
              <td className="num">{t.durationMs} ms</td>
              <td title={t.at}>{ago(t.at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="muted">No error traces in the last 24 hours.</p>
  );
}
