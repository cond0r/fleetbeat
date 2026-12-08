import { atom } from "jotai";
import { atomFamily } from "jotai-family";
import type { Presence, Rect } from "../collab.ts";
import { annotationAtom, annotationIdsAtom } from "./annotations.ts";

export type Point = { x: number; y: number };

export const peerIdsAtom = atom<number[]>([]);
export const peerUserAtom = atomFamily((_id: number) => atom<Presence["user"] | null>(null));
export const peerCursorAtom = atomFamily((_id: number) => atom<Point | null>(null));
export const peerViewAtom = atomFamily((_id: number) => atom<Rect | null>(null));
export const peerPresentingAtom = atomFamily((_id: number) => atom(false));
export const followIdAtom = atom<number | null>(null);
export const isFollowedAtom = atomFamily((id: number) => atom((get) => get(followIdAtom) === id));
export const followedViewAtom = atom((get) => {
  const id = get(followIdAtom);
  return id === null ? null : get(peerViewAtom(id));
});
export const peerHasViewAtom = atomFamily((id: number) => atom((get) => get(peerViewAtom(id)) !== null));

export const peerFocusAtom = atomFamily((id: number) =>
  atom((get) => {
    const view = get(peerViewAtom(id));
    if (!view) return null;
    const cx = view.x + view.w / 2,
      cy = view.y + view.h / 2;
    for (const rid of get(annotationIdsAtom)) {
      const a = get(annotationAtom(rid));
      if (a && cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h) return a.label;
    }
    return null;
  }),
);

export function removePeer(id: number) {
  peerUserAtom.remove(id);
  peerCursorAtom.remove(id);
  peerViewAtom.remove(id);
  peerPresentingAtom.remove(id);
  isFollowedAtom.remove(id);
  peerHasViewAtom.remove(id);
  peerFocusAtom.remove(id);
}
