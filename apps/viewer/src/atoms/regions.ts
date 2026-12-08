import { atom, type Getter } from "jotai";
import { selectAtom, unwrap } from "jotai/utils";
import { atomFamily } from "jotai-family";
import { KINDS, type Rect, type RegionKind } from "../collab.ts";
import { annotationAtom, annotationIdsAtom } from "./annotations.ts";

export const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

export type RegionStats = { detections: number; building: number; vehicle: number; areaKm2: number };
export const regionFetcherAtom = atom<{ fetch: (r: Rect, signal?: AbortSignal) => Promise<RegionStats> } | null>(null);
const regionRectAtom = atomFamily((id: string) =>
  selectAtom(annotationAtom(id), (a) => (a ? { x: a.x, y: a.y, w: a.w, h: a.h } : null), sameRect),
);
type Loaded<T> = { state: "loading" } | { state: "hasData"; data: T } | { state: "hasError" };
const LOADING = { state: "loading" } as const;
export const regionStatsAtom = atomFamily((id: string) =>
  unwrap(
    atom(async (get, { signal }): Promise<Loaded<RegionStats | null>> => {
      const rect = get(regionRectAtom(id)),
        fetcher = get(regionFetcherAtom);
      try {
        return { state: "hasData", data: rect && fetcher ? await fetcher.fetch(rect, signal) : null };
      } catch {
        return { state: "hasError" };
      }
    }),
    (): Loaded<RegionStats | null> => LOADING,
  ),
);

function summarize(get: Getter) {
  const byKind: Partial<Record<RegionKind, number>> = {};
  let detections = 0,
    building = 0,
    pending = 0,
    areaKm2 = 0;
  for (const id of get(annotationIdsAtom)) {
    const kind = get(annotationAtom(id))?.kind ?? "other";
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    const stats = get(regionStatsAtom(id));
    if (stats.state === "loading") {
      pending++;
      continue;
    }
    if (stats.state !== "hasData" || !stats.data) continue;
    areaKm2 += stats.data.areaKm2;
    if (kind === "urban") {
      detections += stats.data.detections;
      building += stats.data.building;
    }
  }
  return { byKind, pending, areaKm2, detections, building };
}

export const pendingAtom = atom((get) => summarize(get).pending);
export const areaAtom = atom((get) => Math.round(summarize(get).areaKm2 * 100) / 100);
export const builtShareAtom = atom((get) => {
  const { detections, building } = summarize(get);
  return detections ? Math.round((building / detections) * 1000) / 10 : null;
});
export const kindCountsAtom = atom((get) => {
  const { byKind } = summarize(get);
  return (Object.keys(KINDS) as RegionKind[])
    .filter((k) => byKind[k])
    .map((k) => `${byKind[k]} ${KINDS[k].label.toLowerCase()}`)
    .join(" · ");
});

export function removeRegion(id: string) {
  regionStatsAtom.remove(id);
  regionRectAtom.remove(id);
}
