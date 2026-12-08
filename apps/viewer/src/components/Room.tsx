import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createStore, Provider } from "jotai";
import { connect, KINDS, roleOf, type Collab, type Session, type Rect, type RegionKind } from "../collab.ts";
import { regionFetcherAtom, type RegionStats } from "../atoms/regions.ts";
import { bindAnnotations, bindAwareness } from "../sync.ts";
import { Viewer } from "../Viewer.tsx";
import { SurveySummary } from "./SurveySummary.tsx";
import { DetectionsPanel } from "./DetectionsPanel.tsx";
import { Network } from "./Network.tsx";
import { People } from "./People.tsx";
import { Regions } from "./Regions.tsx";
import { useUndoKeys } from "./undoKeys.ts";

export type GoTo = (rect: Rect) => void;
type Store = ReturnType<typeof createStore>;

function makeRegionFetcher(sid: string) {
  return {
    fetch: async (r: Rect, signal?: AbortSignal) => {
      const res = await fetch(`/api/region?x=${r.x}&y=${r.y}&w=${r.w}&h=${r.h}`, {
        headers: { "x-sv-session": sid },
        signal,
      });
      if (!res.ok) throw new Error(`region stats: HTTP ${res.status}`);
      return (await res.json()) as RegionStats;
    },
  };
}

function useCollab(session: Session, onDenied: () => void) {
  const denied = useRef(onDenied);
  useLayoutEffect(() => {
    denied.current = onDenied;
  });
  const [conn, setConn] = useState<{ collab: Collab; store: Store } | null>(null);
  useEffect(() => {
    const collab = connect(session, () => denied.current());
    const store = createStore();
    store.set(regionFetcherAtom, makeRegionFetcher(session.sid));
    const offAwareness = bindAwareness(store, collab.provider.awareness!, collab.doc.clientID);
    const offAnnotations = bindAnnotations(store, collab.annotations);
    setConn({ collab, store });
    return () => {
      offAwareness();
      offAnnotations();
      collab.provider.destroy();
      collab.doc.destroy();
    };
  }, [session]);
  return conn;
}

export function Room({ session, onLeave, onDenied }: { session: Session; onLeave: () => void; onDenied: () => void }) {
  const conn = useCollab(session, onDenied);
  if (!conn) return null;
  return <RoomView session={session} c={conn.collab} store={conn.store} onLeave={onLeave} />;
}

function RoomView({ session, c, store, onLeave }: { session: Session; c: Collab; store: Store; onLeave: () => void }) {
  const [offline, setOffline] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [kind, setKind] = useState<RegionKind>("urban");
  const [showDetections, setShowDetections] = useState(true);
  const [goTo, setGoTo] = useState<{ rect: Rect; n: number } | null>(null);
  const goToSeq = useRef(0);
  const [presenting, setPresenting] = useState(false);
  const [role, setRole] = useState(() => roleOf(c.provider));
  const canEdit = role === "edit";
  const show = useCallback<GoTo>((rect) => setGoTo({ rect, n: ++goToSeq.current }), []);
  const togglePresenting = () => {
    c.provider.setAwarenessField("presenting", !presenting);
    setPresenting(!presenting);
  };

  useEffect(() => {
    const sync = () => setRole(roleOf(c.provider));
    sync();
    c.provider.on("authenticated", sync);
    return () => {
      c.provider.off("authenticated", sync);
    };
  }, [c]);

  useUndoKeys(c, canEdit);

  const toggleOffline = () => {
    if (offline) void c.provider.connect();
    else c.provider.disconnect();
    setOffline(!offline);
  };

  return (
    <Provider store={store}>
      <div className="room">
        <Viewer
          collab={c}
          kind={kind}
          drawing={drawing && canEdit}
          presenting={presenting}
          onDrawn={() => setDrawing(false)}
          showDetections={showDetections}
          goTo={goTo}
          sid={session.sid}
        />
        <aside>
          <header>
            <div className="title">
              <b>{session.surveyId}</b>
              <Connection c={c} offline={offline} />
            </div>
            <button className="link" onClick={onLeave}>
              Leave
            </button>
          </header>

          {canEdit && <AnnotateCard c={c} kind={kind} onKind={setKind} drawing={drawing} onDrawing={setDrawing} />}

          <SurveySummary />
          <Regions c={c} canEdit={canEdit} onShow={show} />
          <People me={session.name} color={c.color} presenting={presenting} onGoTo={show} />

          <ViewCard
            showDetections={showDetections}
            onToggleDetections={() => setShowDetections(!showDetections)}
            presenting={presenting}
            onTogglePresenting={togglePresenting}
            offline={offline}
            onToggleOffline={toggleOffline}
          />
          <Network c={c} />
        </aside>
      </div>
    </Provider>
  );
}

type AnnotateProps = {
  c: Collab;
  kind: RegionKind;
  onKind: (k: RegionKind) => void;
  drawing: boolean;
  onDrawing: (on: boolean) => void;
};

function AnnotateCard({ c, kind, onKind, drawing, onDrawing }: AnnotateProps) {
  const label = KINDS[kind].label.toLowerCase();
  return (
    <section className="card">
      <h2>Annotate</h2>
      <div className="kinds" role="radiogroup" aria-label="Region type">
        {(Object.keys(KINDS) as RegionKind[]).map((k) => (
          <button
            key={k}
            role="radio"
            aria-checked={kind === k}
            className={`chip ${kind === k ? "on" : ""}`}
            style={{ "--kind": KINDS[k].color } as React.CSSProperties}
            onClick={() => onKind(k)}
          >
            {KINDS[k].label}
          </button>
        ))}
      </div>
      <div className="tools">
        <button className="primary" aria-pressed={drawing} onClick={() => onDrawing(!drawing)}>
          {drawing ? `Drag a ${label} region…` : `Draw ${label} region`}
        </button>
        <button className="small" onClick={() => c.undo.undo()} title="Ctrl+Z, only your own changes">
          Undo
        </button>
        <button className="small" onClick={() => c.undo.redo()} title="Ctrl+Shift+Z">
          Redo
        </button>
      </div>
    </section>
  );
}

type ViewProps = {
  showDetections: boolean;
  onToggleDetections: () => void;
  presenting: boolean;
  onTogglePresenting: () => void;
  offline: boolean;
  onToggleOffline: () => void;
};

function ViewCard({
  showDetections,
  onToggleDetections,
  presenting,
  onTogglePresenting,
  offline,
  onToggleOffline,
}: ViewProps) {
  return (
    <section className="card">
      <h2>View</h2>
      <div className="tools">
        <button className="small" aria-pressed={showDetections} onClick={onToggleDetections}>
          Detections {showDetections ? "on" : "off"}
        </button>
        <button className="small" aria-pressed={presenting} onClick={onTogglePresenting}>
          {presenting ? "Stop presenting" : "Present"}
        </button>
        <button className="small" aria-pressed={offline} onClick={onToggleOffline}>
          {offline ? "Go online" : "Go offline"}
        </button>
      </div>
      {showDetections && <DetectionsPanel />}
    </section>
  );
}

function connectionPill(offline: boolean, status: string, synced: boolean): [tone: string, text: string] {
  if (offline) return ["off", "Offline, edits merge on reconnect"];
  if (status === "connected") return synced ? ["live", "Live"] : ["wait", "Syncing…"];
  if (status === "connecting") return ["wait", "Connecting…"];
  return ["off", "Reconnecting…"];
}

function Connection({ c, offline }: { c: Collab; offline: boolean }) {
  const [status, setStatus] = useState(c.provider.synced ? "connected" : "connecting");
  const [synced, setSynced] = useState(c.provider.synced);
  useEffect(() => {
    const onStatus = ({ status }: { status: string }) => setStatus(status);
    const onSynced = () => {
      setSynced(true);
      setStatus("connected");
    };
    c.provider.on("status", onStatus);
    c.provider.on("synced", onSynced);
    if (c.provider.synced) onSynced();
    return () => {
      c.provider.off("status", onStatus);
      c.provider.off("synced", onSynced);
    };
  }, [c]);
  const [tone, text] = connectionPill(offline, status, synced);
  return (
    <span className={`pill ${tone}`} role="status">
      {text}
    </span>
  );
}
