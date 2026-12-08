import { useAtom, useAtomValue } from "jotai";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { commandsAtom, commandsQueryAtom } from "../../atoms/commands.ts";
import { openCommandAtom } from "../../atoms/detail.ts";
import { commandsQuery } from "../../atoms/site-queries.ts";
import { Boundary } from "../boundary/Boundary.tsx";

export function CommandsPanel({ id }: { id: string }) {
  return (
    <Boundary queryKeys={[commandsQuery(id).queryKey]} atoms={[commandsQueryAtom(id)]} box="tab">
      <CommandsBody id={id} />
    </Boundary>
  );
}

function CommandsBody({ id }: { id: string }) {
  const commands = useAtomValue(commandsAtom(id));
  const [open, setOpen] = useAtom(openCommandAtom);
  return (
    <>
      {commands.length ? (
        <div className="detail-card">
          <ul className="cmds">
            {commands.map((c) => (
              <li key={c.id}>
                <Collapsible open={open === c.id} onOpenChange={(o) => setOpen(o ? c.id : null)}>
                  <CollapsibleTrigger className="cmd-row">
                    <svg className="chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path
                        d="M4.5 2.5L8 6L4.5 9.5"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span className="cmd-id mono muted">#{c.id}</span>
                    <span className="cmd-title">
                      {c.kind}
                      {c.target ? ` ${c.target}` : ""}
                    </span>
                    <span className={`pill st ${c.status}`}>{c.status}</span>
                    <span className="cmd-meta muted">
                      {c.requested_by} · {new Date(c.requested_at).toLocaleTimeString()}
                    </span>
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
                    <pre className="cmd-out">{c.output ?? "waiting for the agent…"}</pre>
                  </CollapsiblePanel>
                </Collapsible>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="muted">No commands yet.</p>
      )}
    </>
  );
}
