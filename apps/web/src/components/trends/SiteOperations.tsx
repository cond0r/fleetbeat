import { useSuspenseQuery } from "@tanstack/react-query";
import { queryClient } from "../../atoms/client.ts";
import { siteMetricsQuery } from "../../atoms/site-queries.ts";
import { Boundary } from "../boundary/Boundary.tsx";

export function SiteOperations({ id }: { id: string }) {
  return (
    <Boundary queryKeys={[siteMetricsQuery(id).queryKey]} fallback={null}>
      <OperationsBody id={id} />
    </Boundary>
  );
}

function OperationsBody({ id }: { id: string }) {
  const { data } = useSuspenseQuery(siteMetricsQuery(id), queryClient);
  if (!data.configured) return null;
  if ("error" in data) return <p className="muted ops">Operations unavailable ({data.error}).</p>;
  return (
    <div className="ops">
      <h3>
        Operations <span className="muted">last {data.windowS / 60} min</span>
      </h3>
      {data.operations.length === 0 ? (
        <p className="muted">No operations recorded in the last {data.windowS / 60} min.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Service</th>
              <th>Operation</th>
              <th className="num">Calls</th>
              <th className="num">Errors</th>
              <th className="num">p50</th>
              <th className="num">p95</th>
              <th className="num">p99</th>
            </tr>
          </thead>
          <tbody>
            {data.operations.map((op) => (
              <tr key={`${op.service}:${op.name}`}>
                <td>{op.service}</td>
                <td className="mono">{op.name}</td>
                <td className="num">{op.calls}</td>
                <td className="num">{op.failures}</td>
                <td className="num">{op.p50Ms} ms</td>
                <td className="num">{op.p95Ms} ms</td>
                <td className="num">{op.p99Ms} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
