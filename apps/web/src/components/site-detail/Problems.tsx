import { useSuspenseQuery } from "@tanstack/react-query";
import { useAtomValue, type ExtractAtomValue } from "jotai";
import { lokiAtom, NO_LOKI } from "../../atoms/central.ts";
import { queryClient } from "../../atoms/client.ts";
import { siteProblemsAtom, siteProblemsQueryAtom, type SiteIssues as SiteIssuesData } from "../../atoms/detail.ts";
import { siteIssuesQuery, siteProblemsQuery } from "../../atoms/site-queries.ts";
import { ago } from "../../lib/format.ts";
import { Boundary } from "../boundary/Boundary.tsx";
import { TraceButton } from "./TraceView.tsx";

type ProblemGroup = Awaited<ExtractAtomValue<ReturnType<typeof siteProblemsAtom>>>[number];
type Issue = Extract<NonNullable<SiteIssuesData>, { issues: unknown }>["issues"][number];

export function SiteProblems({ id }: { id: string }) {
  return (
    <Boundary queryKeys={[siteProblemsQuery(id).queryKey]} atoms={[siteProblemsQueryAtom(id)]} box="tab">
      <ProblemsBody id={id} />
    </Boundary>
  );
}

export function SiteIssues({ id }: { id: string }) {
  return (
    <Boundary queryKeys={[siteIssuesQuery(id).queryKey]} box="tab">
      <IssuesBody id={id} />
    </Boundary>
  );
}

function IssuesBody({ id }: { id: string }) {
  const { data: issues } = useSuspenseQuery(siteIssuesQuery(id), queryClient);
  return (
    <div className="problems">
      <GlitchTipIssues data={issues} />
    </div>
  );
}

function ProblemsBody({ id }: { id: string }) {
  const groups = useAtomValue(siteProblemsAtom(id));
  const loki = useAtomValue(lokiAtom);
  return (
    <div className="problems">
      {groups.length ? (
        <div className="detail-card">
          <table>
            <thead>
              <tr>
                <th>Level</th>
                <th>Source</th>
                <th>Message</th>
                <th className="num">Count</th>
                <th>Last</th>
                <th>First</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <ProblemRow key={`${g.source}:${g.message}`} g={g} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{loki ? "No warnings or errors in the last 24 hours." : NO_LOKI}</p>
      )}
    </div>
  );
}

function ProblemRow({ g }: { g: ProblemGroup }) {
  return (
    <tr className={g.level}>
      <td>
        <span className={`lvl ${g.level}`}>{g.level === "error" ? "Error" : "Warning"}</span>
      </td>
      <td>{g.source}</td>
      <td className="msg">
        {g.message || "(no message)"}
        {g.traceId && (
          <>
            {" "}
            <TraceButton traceId={g.traceId} />
          </>
        )}
        {g.detail && <div className="muted detail">{g.detail}</div>}
      </td>
      <td className="num">{g.count}</td>
      <td title={g.last}>{ago(g.last)}</td>
      <td title={g.first}>{ago(g.first)}</td>
    </tr>
  );
}

export function GlitchTipIssues({ data }: { data: SiteIssuesData | undefined }) {
  if (!data?.configured) return null;
  if ("error" in data) return <p className="muted">Issues unavailable ({data.error}).</p>;
  return data.issues.length ? (
    <div className="detail-card">
      <table>
        <thead>
          <tr>
            <th>Issue</th>
            <th className="num">Events</th>
            <th>Release</th>
            <th>Last</th>
            <th>First</th>
          </tr>
        </thead>
        <tbody>
          {data.issues.map((i) => (
            <IssueRow key={i.id} i={i} />
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="muted">No open issues.</p>
  );
}

function IssueRow({ i }: { i: Issue }) {
  return (
    <tr className={i.level === "error" || i.level === "fatal" ? "error" : "warn"}>
      <td className="msg">
        {i.url ? (
          <a href={i.url} target="_blank" rel="noreferrer">
            {i.title}
          </a>
        ) : (
          i.title
        )}
        {i.culprit && <div className="muted detail">{i.culprit}</div>}
      </td>
      <td className="num">{i.count}</td>
      <td>{i.release ?? "–"}</td>
      <td title={i.lastSeen}>{ago(i.lastSeen)}</td>
      <td title={i.firstSeen}>{ago(i.firstSeen)}</td>
    </tr>
  );
}
