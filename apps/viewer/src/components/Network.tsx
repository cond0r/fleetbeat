import { useEffect, useState } from "react";
import { docBytes, type Collab } from "../collab.ts";

const fmtBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;

export function Network({ c }: { c: Collab }) {
  const [net, setNet] = useState({ tiles: 0, tileBytes: 0, tileRaw: 0, detectionBytes: 0, ws: 0 });
  useEffect(() => {
    setNet({ tiles: 0, tileBytes: 0, tileRaw: 0, detectionBytes: 0, ws: docBytes(c.doc) });
    const add = { tiles: 0, tileBytes: 0, tileRaw: 0, detectionBytes: 0 };
    let flush: ReturnType<typeof setTimeout> | undefined;
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        if (e.name.includes("/tiles/")) {
          add.tiles++;
          add.tileBytes += e.encodedBodySize;
          add.tileRaw += e.decodedBodySize;
        } else if (e.name.includes("/api/detections")) add.detectionBytes += e.encodedBodySize;
      }
      if (flush || (!add.tiles && !add.detectionBytes)) return;
      flush = setTimeout(() => {
        flush = undefined;
        const d = { ...add };
        add.tiles = add.tileBytes = add.tileRaw = add.detectionBytes = 0;
        setNet((n) => ({
          ...n,
          tiles: n.tiles + d.tiles,
          tileBytes: n.tileBytes + d.tileBytes,
          tileRaw: n.tileRaw + d.tileRaw,
          detectionBytes: n.detectionBytes + d.detectionBytes,
        }));
      }, 1000);
    });
    obs.observe({ type: "resource", buffered: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onUpdate = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        const ws = docBytes(c.doc);
        setNet((n) => (ws === n.ws ? n : { ...n, ws }));
      }, 500);
    };
    c.doc.on("update", onUpdate);
    return () => {
      obs.disconnect();
      c.doc.off("update", onUpdate);
      clearTimeout(timer);
      clearTimeout(flush);
    };
  }, [c]);
  return (
    <details className="card net-card">
      <summary>
        <h2>Over the network</h2>
        <span className="muted sub">{fmtBytes(net.tileBytes + net.detectionBytes + net.ws)}</span>
      </summary>
      <dl className="net">
        <dt>
          Image tiles <span className="muted">HTTP, cached</span>
        </dt>
        <dd>
          {net.tiles} · {fmtBytes(net.tileBytes)}
          {net.tileRaw > net.tileBytes * 1.1 ? <span className="muted"> of {fmtBytes(net.tileRaw)}</span> : null}
        </dd>
        <dt>
          Detections <span className="muted">visible area only</span>
        </dt>
        <dd>{fmtBytes(net.detectionBytes)}</dd>
        <dt>
          Shared state <span className="muted">Yjs</span>
        </dt>
        <dd>{fmtBytes(net.ws)}</dd>
      </dl>
      <p className="muted sub">Pixels and detections never go through Yjs. Only regions, labels and presence do.</p>
    </details>
  );
}
