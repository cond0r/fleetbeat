import { useSuspenseQuery } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { queryClient } from "../../atoms/client.ts";
import { siteAuditQuery } from "../../atoms/site-queries.ts";
import { detailTabAtom } from "../../atoms/detail.ts";
import { timeline } from "../../lib/timeline.ts";
import { Boundary } from "../boundary/Boundary.tsx";

const SHOWN = 12;

export function Happened({ id }: { id: string }) {
  return (
    <Boundary queryKeys={[siteAuditQuery(id).queryKey]} box="tab">
      <Happenings id={id} />
    </Boundary>
  );
}

const when = (iso: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
};

function Happenings({ id }: { id: string }) {
  const { data } = useSuspenseQuery(siteAuditQuery(id), queryClient);
  const events = timeline(data);
  const setTab = useSetAtom(detailTabAtom);
  if (!events.length) return <p className="muted">Nothing yet. Heartbeats every 15 s.</p>;
  return (
    <div className="happened">
      <ol className="events">
        {events.slice(0, SHOWN).map((e) => (
          <li key={e.id}>
            <time className="mono muted">{when(e.at)}</time>
            <b className={e.tone}>{e.title}</b>
            {e.detail && <span className="muted">{e.detail}</span>}
          </li>
        ))}
      </ol>
      {events.length > SHOWN && (
        <Button className="more" onClick={() => setTab("audit")}>
          Full audit log
        </Button>
      )}
    </div>
  );
}
