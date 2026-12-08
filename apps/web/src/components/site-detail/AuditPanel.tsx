import { useAtomValue } from "jotai";
import { auditQueryAtom, siteAuditAtom } from "../../atoms/commands.ts";
import { auditQuery } from "../../atoms/site-queries.ts";
import { Boundary } from "../boundary/Boundary.tsx";

const AUDIT_KEYS = [auditQuery().queryKey];
const AUDIT_ATOMS = [auditQueryAtom];

export function AuditPanel({ id }: { id: string }) {
  return (
    <Boundary queryKeys={AUDIT_KEYS} atoms={AUDIT_ATOMS} box="tab">
      <AuditBody id={id} />
    </Boundary>
  );
}

function AuditBody({ id }: { id: string }) {
  const audit = useAtomValue(siteAuditAtom(id));
  return (
    <>
      {audit.length ? (
        <div className="detail-card">
          <ul className="cmds">
            {audit.map((a) => (
              <li key={a.id} className="audit-row">
                <time className="muted mono">{new Date(a.at).toLocaleTimeString()}</time>
                <span className="audit-actor">{a.actor}</span>
                <span className="audit-action">{a.action}</span>
                <span className="mono muted audit-detail">{JSON.stringify(a.detail)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="muted">Nothing recorded recently.</p>
      )}
    </>
  );
}
