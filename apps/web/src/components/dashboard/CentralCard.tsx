import { useAtomValue, type ExtractAtomValue } from "jotai";
import { centralProblemsAtom, centralStatusDataAtom } from "../../atoms/central.ts";
import { ago, fmtUptime } from "../../lib/format.ts";

type Outside = Awaited<ExtractAtomValue<typeof centralStatusDataAtom>>["outside"];

function outsideText(o: Outside) {
  if (!o.configured) return null;
  if ("error" in o) return `outside check unavailable (${o.error})`;
  if (o.central?.up === false) return "outside check: central unreachable";
  if (!o.central?.up) return null;
  const ms = o.central.responseMs;
  return `outside check: reachable${ms !== null ? `, ${Math.round(ms)} ms` : ""}`;
}

const errorsText = (errors: number) =>
  errors ? `${errors} server error${errors === 1 ? "" : "s"} in 24 h` : "no server errors in 24 h";

export function CentralCard() {
  const groups = useAtomValue(centralProblemsAtom);
  const status = useAtomValue(centralStatusDataAtom);
  const errors = groups.reduce((n, g) => n + g.count, 0);
  const calls = status.procedures.reduce((n, p) => n + p.calls, 0);
  const failures = status.procedures.reduce((n, p) => n + p.failures, 0);
  const o = status.outside;
  const outside = outsideText(o);
  const bad = errors > 0 || failures > 0 || ("central" in o && o.central?.up === false);
  return (
    <details className={`central-errors ${bad ? "bad" : "ok"}`}>
      <summary>
        <b>Central</b> · up {fmtUptime(status.uptimeS)} · {(calls / (status.windowS / 60)).toFixed(1)} calls/min ·{" "}
        {failures} failed in {status.windowS / 60} min · {errorsText(errors)}
        {outside && <> · {outside}</>}
      </summary>
      <div className="centralbody">
        <table>
          <thead>
            <tr>
              <th>Procedure</th>
              <th className="num">Calls, {status.windowS / 60} min</th>
              <th className="num">Failed</th>
              <th className="num">p50</th>
              <th className="num">p95</th>
              <th className="num">p99</th>
            </tr>
          </thead>
          <tbody>
            {status.procedures.map((p) => (
              <tr key={p.procedure}>
                <td className="msg">{p.procedure}</td>
                <td className="num">{p.calls}</td>
                <td className="num">{p.failures}</td>
                <td className="num">{p.p50Ms} ms</td>
                <td className="num">{p.p95Ms} ms</td>
                <td className="num">{p.p99Ms} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
        {errors > 0 && (
          <table>
            <thead>
              <tr>
                <th>Procedure</th>
                <th>Server error</th>
                <th className="num">Count</th>
                <th>Last</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={`${g.procedure}:${g.message}`}>
                  <td>{g.procedure ?? "–"}</td>
                  <td className="msg">{g.message}</td>
                  <td className="num">{g.count}</td>
                  <td title={g.last}>{ago(g.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">
          Memory {status.rssMb} MB · last {status.windowS / 60} min.
        </p>
      </div>
    </details>
  );
}
