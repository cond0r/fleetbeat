import { memo } from "react";
import { useAtomValue } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { queryClient } from "../../atoms/client.ts";
import { sitesQuery } from "../../atoms/fleet-queries.ts";
import { siteContainersAtom, sitesErrorAtom, sitesQueryAtom } from "../../atoms/sites.ts";
import { Boundary } from "../boundary/Boundary.tsx";

const SITES_KEYS = [sitesQuery().queryKey];
const SITES_ATOMS = [sitesQueryAtom];

export const Containers = memo(function Containers({ id }: { id: string }) {
  return (
    <Boundary queryKeys={SITES_KEYS} atoms={SITES_ATOMS} box="tab">
      <RefreshError />
      <ContainersTable id={id} />
    </Boundary>
  );
});

function RefreshError() {
  const error = useAtomValue(sitesErrorAtom);
  return (
    error && (
      <div className="boundary-error containers-error" role="alert">
        <p className="err">Could not refresh containers: {error}</p>
        <Button onClick={() => void queryClient.refetchQueries({ queryKey: SITES_KEYS[0] })}>Retry</Button>
      </div>
    )
  );
}

function stateTone(v: string) {
  if (v === "running" || v === "healthy") return "ok";
  if (v === "exited" || v === "dead" || v === "unhealthy") return "bad";
  return "warn";
}

function ContainersTable({ id }: { id: string }) {
  const containers = useAtomValue(siteContainersAtom(id));
  if (!containers?.length) return <p className="muted">No containers reported.</p>;
  return (
    <div className="detail-card">
      <table className="containers">
        <thead>
          <tr>
            <th>Container</th>
            <th>State</th>
            <th>Health</th>
            <th className="num">Restarts</th>
          </tr>
        </thead>
        <tbody>
          {containers.map((c) => (
            <tr key={c.name}>
              <td className="mono">{c.name}</td>
              <td>
                <span className={`pill ${stateTone(c.state)}`}>{c.state}</span>
              </td>
              <td>
                {c.health ? (
                  <span className={`pill ${stateTone(c.health)}`}>{c.health}</span>
                ) : (
                  <span className="muted">–</span>
                )}
              </td>
              <td className={c.restarts > 0 ? "num restarts-warn" : "num"}>{c.restarts}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
