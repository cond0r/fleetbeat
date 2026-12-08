import { useAtomValue } from "jotai";
import { detectionStatsAtom } from "../atoms/annotations.ts";

export function DetectionsPanel() {
  const stats = useAtomValue(detectionStatsAtom);
  return stats ? (
    <p className="detections">
      In view: {stats.total.toLocaleString()} detections{stats.truncated ? "+" : ""} ·{" "}
      <span className="k1">{stats.total ? Math.round((stats.building / stats.total) * 100) : 0} % buildings</span> ·{" "}
      <span className="k2">{stats.vehicle.toLocaleString()} vehicles</span>
    </p>
  ) : (
    <p className="muted sub">Zoom in to see the detection layer for the visible area.</p>
  );
}
