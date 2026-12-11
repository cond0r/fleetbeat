import { useSuspenseQuery } from "@tanstack/react-query";
import { useAtomValue, useSetAtom } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { restart } from "../../actions.ts";
import { queryClient } from "../../atoms/client.ts";
import { siteAuditQuery } from "../../atoms/site-queries.ts";
import {
  detailTabAtom,
  logsViewAtom,
  selectedSiteIdAtom,
  selectSiteAtom,
  showCommandAtom,
  type LogsView,
} from "../../atoms/detail.ts";
import { siteAtom } from "../../atoms/sites.ts";
import { timeline } from "../../lib/timeline.ts";
import { Boundary } from "../boundary/Boundary.tsx";

export function SidePanel() {
  const id = useAtomValue(selectedSiteIdAtom);
  if (!id) return null;
  return (
    <aside className="sidepanel" aria-label="Selected site">
      <PanelHead id={id} />
      <section className="happened">
        <h3>What happened</h3>
        <Boundary queryKeys={[siteAuditQuery(id).queryKey]} box="tab">
          <Happenings id={id} />
        </Boundary>
      </section>
    </aside>
  );
}

function PanelHead({ id }: { id: string }) {
  const site = useAtomValue(siteAtom(id));
  const select = useSetAtom(selectSiteAtom);
  const showCommand = useSetAtom(showCommandAtom);
  const setTab = useSetAtom(detailTabAtom);
  const setView = useSetAtom(logsViewAtom);
  const open = (view: LogsView) => {
    setTab("warnings");
    setView(view);
  };
  const onRestart = () =>
    void restart(id).then((cmd) => {
      if (cmd !== null) showCommand(cmd);
    });
  return (
    <div className="sidehead">
      <div className="sidetitle">
        <span className={`dot ${site?.status ?? ""}`} />
        <b>{site?.name ?? id}</b>
        <Button className="close" aria-label="Close panel" onClick={() => select(null)}>
          ×
        </Button>
      </div>
      <p className="mono muted">
        {id} · release {site?.release ?? "none"}
      </p>
      <div className="sideactions">
        <Button onClick={onRestart}>Restart app</Button>
        <Button onClick={() => open("logs")}>Logs</Button>
        <Button onClick={() => open("traces")}>Traces</Button>
      </div>
    </div>
  );
}

const SHOWN = 10;

function Happenings({ id }: { id: string }) {
  const { data } = useSuspenseQuery(siteAuditQuery(id), queryClient);
  const events = timeline(data);
  const setTab = useSetAtom(detailTabAtom);
  if (!events.length) return <p className="muted">Nothing yet. Heartbeats every 15 s.</p>;
  return (
    <>
      <ol className="events">
        {events.slice(0, SHOWN).map((e) => (
          <li key={e.id}>
            <time className="mono muted">{new Date(e.at).toLocaleTimeString()}</time>
            <span>
              <b className={e.tone}>{e.title}</b>
              {e.detail && <span className="muted">{e.detail}</span>}
            </span>
          </li>
        ))}
      </ol>
      {events.length > SHOWN && (
        <Button className="more" onClick={() => setTab("audit")}>
          Full audit log
        </Button>
      )}
    </>
  );
}
