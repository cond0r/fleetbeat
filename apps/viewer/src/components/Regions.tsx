import { memo } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import {
  KINDS,
  removeAnnotation,
  updateKind,
  updateLabel,
  type Collab,
  type Rect,
  type RegionKind,
} from "../collab.ts";
import { annotationAtom, annotationIdsAtom } from "../atoms/annotations.ts";
import { hoveredRegionAtom, isHoveredAtom } from "../atoms/hover.ts";
import { regionStatsAtom } from "../atoms/regions.ts";
import { GSD } from "../../shared/image.ts";
import type { GoTo } from "./Room.tsx";

const fmtSize = (r: Rect) => {
  const w = r.w * GSD,
    h = r.h * GSD;
  return Math.max(w, h) >= 1000
    ? `${(w / 1000).toFixed(1)} × ${(h / 1000).toFixed(1)} km`
    : `${Math.round(w)} × ${Math.round(h)} m`;
};

export const Regions = memo(function Regions({ c, canEdit, onShow }: { c: Collab; canEdit: boolean; onShow: GoTo }) {
  const ids = useAtomValue(annotationIdsAtom);
  const setHovered = useSetAtom(hoveredRegionAtom);
  return (
    <section className="card">
      <h2>
        Regions <span className="count">{ids.length}</span>
      </h2>
      <ul className="anns" onMouseLeave={() => setHovered(null)}>
        {ids.map((id) => (
          <RegionRow key={id} id={id} c={c} canEdit={canEdit} onShow={onShow} />
        ))}
        {!ids.length && <li className="muted sub">No regions yet. Pick a type and draw on the map.</li>}
      </ul>
    </section>
  );
});

function RegionRow({ id, c, canEdit, onShow }: { id: string; c: Collab; canEdit: boolean; onShow: GoTo }) {
  const a = useAtomValue(annotationAtom(id));
  const hovered = useAtomValue(isHoveredAtom(id));
  const setHovered = useSetAtom(hoveredRegionAtom);
  if (!a) return null;
  const kind = a.kind ?? "other";
  return (
    <li
      className={hovered ? "hovered" : ""}
      style={{ "--kind": a.color } as React.CSSProperties}
      onMouseEnter={() => setHovered(id)}
    >
      <div className="row">
        {canEdit ? (
          <select
            aria-label="Region type"
            value={kind}
            onChange={(e) => updateKind(c, id, e.target.value as RegionKind)}
          >
            {(Object.keys(KINDS) as RegionKind[]).map((k) => (
              <option key={k} value={k}>
                {KINDS[k].label}
              </option>
            ))}
          </select>
        ) : (
          <span className="chip on">{KINDS[kind].label}</span>
        )}
        {canEdit ? (
          <input aria-label="Region label" value={a.label} onChange={(e) => updateLabel(c, a.id, e.target.value)} />
        ) : (
          <b className="grow">{a.label}</b>
        )}
      </div>
      <RegionFigures id={id} />
      <div className="row meta">
        <span className="muted sub grow">
          {a.author} · {fmtSize(a)}
        </span>
        <button className="small ghost" onClick={() => onShow(a)}>
          Show
        </button>
        {canEdit && (
          <button
            className="small ghost danger"
            aria-label={`Delete ${a.label}`}
            onClick={() => removeAnnotation(c, a.id)}
          >
            Delete
          </button>
        )}
      </div>
    </li>
  );
}

function RegionFigures({ id }: { id: string }) {
  const stats = useAtomValue(regionStatsAtom(id));
  if (stats.state === "loading") return <p className="figs muted">Analysis…</p>;
  if (stats.state === "hasError" || !stats.data) return <p className="figs muted">Analysis unavailable</p>;
  const s = stats.data;
  const pct = s.detections ? Math.round((s.building / s.detections) * 1000) / 10 : 0;
  return (
    <p className="figs">
      <span>
        <b>{s.detections.toLocaleString()}</b> detections
      </span>
      <span className="k1">
        <b>{pct} %</b> buildings
      </span>
      <span className="k2">
        <b>{s.vehicle.toLocaleString()}</b> vehicles
      </span>
      <span>
        <b>{s.areaKm2 < 0.01 ? "<0.01" : s.areaKm2.toFixed(2)}</b> km²
      </span>
      <span className="bar" aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </span>
    </p>
  );
}
