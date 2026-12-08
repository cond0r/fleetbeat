import type { createStore, PrimitiveAtom } from "jotai";
import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import type { Annotation, Presence } from "./collab.ts";
import { annotationAtom, annotationIdsAtom } from "./atoms/annotations.ts";
import { isHoveredAtom } from "./atoms/hover.ts";
import {
  followIdAtom,
  peerCursorAtom,
  peerIdsAtom,
  peerPresentingAtom,
  peerUserAtom,
  peerViewAtom,
  removePeer,
  type Point,
} from "./atoms/peers.ts";
import { removeRegion, sameRect } from "./atoms/regions.ts";

type Store = ReturnType<typeof createStore>;

const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const samePoint = (a: Point | null, b: Point | null) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y);
const sameUser = (a: Presence["user"] | null, b: Presence["user"] | null) =>
  a === b || (!!a && !!b && a.name === b.name && a.color === b.color && a.role === b.role);
const sameAnnotation = (a: Annotation | null, b: Annotation | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.label === b.label &&
    a.author === b.author &&
    a.color === b.color &&
    a.kind === b.kind &&
    sameRect(a, b));

function setIf<T>(store: Store, a: PrimitiveAtom<T>, value: T, same: (x: T, y: T) => boolean) {
  if (!same(store.get(a), value)) store.set(a, value);
}

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };

export function bindAwareness(store: Store, awareness: Awareness, self: number) {
  const seen = new Set<number>();
  const apply = (ids: Iterable<number>) => {
    for (const id of ids) {
      if (id === self) continue;
      seen.add(id);
      const s = awareness.getStates().get(id) as Partial<Presence> | undefined;
      const wasPresenting = store.get(peerPresentingAtom(id));
      setIf(store, peerUserAtom(id), s?.user ?? null, sameUser);
      setIf(store, peerCursorAtom(id), s?.cursor ?? null, samePoint);
      setIf(store, peerViewAtom(id), s?.view ?? null, sameRect);
      setIf(store, peerPresentingAtom(id), !!s?.presenting, Object.is);
      if (!wasPresenting && s?.presenting) store.set(followIdAtom, id);
    }
    const present = [...awareness.getStates()]
      .filter(([id, s]) => id !== self && (s as Partial<Presence>).user)
      .map(([id]) => id)
      .sort((a, b) => a - b);
    setIf(store, peerIdsAtom, present, sameList);
    const followed = store.get(followIdAtom);
    if (followed !== null && !present.includes(followed)) store.set(followIdAtom, null);
  };
  const onChange = ({ added, updated, removed }: AwarenessChange) => {
    apply([...added, ...updated, ...removed]);
    for (const id of removed) {
      if (id !== self && !awareness.getStates().has(id)) {
        seen.delete(id);
        removePeer(id);
      }
    }
  };
  apply(awareness.getStates().keys());
  awareness.on("change", onChange);
  return () => {
    awareness.off("change", onChange);
    for (const id of seen) removePeer(id);
    seen.clear();
  };
}

export function bindAnnotations(store: Store, list: Y.Array<Y.Map<unknown>>) {
  const seen = new Set<string>();
  const sync = () => {
    const maps = list.toArray();
    const ids = maps.map((m) => m.get("id") as string);
    for (const m of maps) {
      const id = m.get("id") as string;
      seen.add(id);
      setIf(store, annotationAtom(id), m.toJSON() as Annotation, sameAnnotation);
    }
    // keep annotationAtom(id) while in the room: regionRectAtom(id) holds it, and undo brings the same id back
    setIf(store, annotationIdsAtom, ids, sameList);
  };
  sync();
  list.observeDeep(sync);
  return () => {
    list.unobserveDeep(sync);
    for (const id of seen) {
      annotationAtom.remove(id);
      removeRegion(id);
      isHoveredAtom.remove(id);
    }
    seen.clear();
  };
}
