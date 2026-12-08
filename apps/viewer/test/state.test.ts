import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import { createStore, type Atom } from "jotai";
import { annotationAtom, annotationIdsAtom } from "../src/atoms/annotations.ts";
import {
  followIdAtom,
  peerCursorAtom,
  peerFocusAtom,
  peerIdsAtom,
  peerPresentingAtom,
  peerUserAtom,
  peerViewAtom,
} from "../src/atoms/peers.ts";
import {
  areaAtom,
  builtShareAtom,
  kindCountsAtom,
  pendingAtom,
  regionFetcherAtom,
  regionStatsAtom,
} from "../src/atoms/regions.ts";
import { bindAnnotations, bindAwareness } from "../src/sync.ts";

const peer = (name: string) => {
  const aw = new Awareness(new Y.Doc());
  aw.setLocalState({ user: { name, color: "#000", role: "edit" }, cursor: null, view: null });
  return aw;
};
const room = () => {
  const store = createStore();
  const me = new Awareness(new Y.Doc());
  const relay = (from: Awareness) => applyAwarenessUpdate(me, encodeAwarenessUpdate(from, [from.clientID]), "remote");
  bindAwareness(store, me, me.clientID);
  return { store, me, relay };
};
const watch = (store: ReturnType<typeof createStore>, atoms: Record<string, Atom<unknown>>) => {
  const hits: string[] = [];
  for (const [name, a] of Object.entries(atoms)) store.sub(a, () => hits.push(name));
  return hits;
};
const peerAtoms = (id: number, tag: string) => ({
  [`${tag}.user`]: peerUserAtom(id),
  [`${tag}.cursor`]: peerCursorAtom(id),
  [`${tag}.view`]: peerViewAtom(id),
  [`${tag}.presenting`]: peerPresentingAtom(id),
});

test("a peer's cursor move updates only that peer's cursor", () => {
  const { store, relay } = room();
  const anna = peer("Anna"),
    ben = peer("Ben");
  relay(anna);
  relay(ben);
  assert.deepEqual(
    store.get(peerIdsAtom),
    [anna.clientID, ben.clientID].sort((a, b) => a - b),
  );
  const hits = watch(store, {
    ids: peerIdsAtom,
    ...peerAtoms(anna.clientID, "anna"),
    ...peerAtoms(ben.clientID, "ben"),
  });
  anna.setLocalStateField("cursor", { x: 10, y: 20 });
  relay(anna);
  assert.deepEqual(hits, ["anna.cursor"]);
  assert.deepEqual(store.get(peerCursorAtom(anna.clientID)), { x: 10, y: 20 });
});

test("presenting makes the room follow; leaving ends it and removes the person", () => {
  const { store, me, relay } = room();
  const anna = peer("Anna");
  relay(anna);
  const before = {
    user: peerUserAtom(anna.clientID),
    cursor: peerCursorAtom(anna.clientID),
    focus: peerFocusAtom(anna.clientID),
  };
  anna.setLocalStateField("presenting", true);
  relay(anna);
  assert.equal(store.get(followIdAtom), anna.clientID);
  removeAwarenessStates(me, [anna.clientID], "remote");
  assert.deepEqual(store.get(peerIdsAtom), []);
  assert.equal(store.get(followIdAtom), null);
  assert.notEqual(peerUserAtom(anna.clientID), before.user);
  assert.notEqual(peerCursorAtom(anna.clientID), before.cursor);
  assert.notEqual(peerFocusAtom(anna.clientID), before.focus);
  assert.equal(store.get(peerUserAtom(anna.clientID)), null);
});

test("my own presence never shows up as a peer", () => {
  const { store, me } = room();
  me.setLocalState({ user: { name: "Me", color: "#000", role: "edit" }, cursor: { x: 1, y: 1 }, view: null });
  assert.deepEqual(store.get(peerIdsAtom), []);
});

const region = (list: Y.Array<Y.Map<unknown>>, id: string, label: string) => {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries({ id, label, x: 0, y: 0, w: 10, h: 10, author: "Anna", color: "#000", at: 1 }))
    m.set(k, v);
  list.push([m]);
  return m;
};

test("a label change updates only that region; a new region adds itself and the list, nothing else", () => {
  const store = createStore();
  const list = new Y.Doc().getArray<Y.Map<unknown>>("annotations");
  const a = region(list, "a", "Town");
  region(list, "b", "Outskirts");
  bindAnnotations(store, list);
  assert.deepEqual(store.get(annotationIdsAtom), ["a", "b"]);
  const hits = watch(store, { ids: annotationIdsAtom, a: annotationAtom("a"), b: annotationAtom("b") });
  a.set("label", "Old town");
  assert.deepEqual(hits, ["a"]);
  assert.equal(store.get(annotationAtom("a"))?.label, "Old town");
  hits.length = 0;
  region(list, "c", "Damage");
  assert.deepEqual(hits, ["ids"]);
  assert.equal(store.get(annotationAtom("c"))?.label, "Damage");
});

test("a deleted region leaves the list", () => {
  const store = createStore();
  const list = new Y.Doc().getArray<Y.Map<unknown>>("annotations");
  region(list, "a", "Town");
  region(list, "b", "Outskirts");
  bindAnnotations(store, list);
  list.delete(0, 1);
  assert.deepEqual(store.get(annotationIdsAtom), ["b"]);
});

const statsFor = (r: { x: number; w: number }) => ({
  detections: r.w,
  building: r.x === 0 ? r.w / 2 : 0,
  vehicle: 1,
  areaKm2: 1,
});
const analysed = async (store: ReturnType<typeof createStore>, id: string) => {
  for (let i = 0; i < 20 && store.get(regionStatsAtom(id)).state === "loading"; i++)
    await new Promise((r) => setTimeout(r, 5));
  return store.get(regionStatsAtom(id));
};

test("a region's counts load once; a label edit does not reload them, moving the region does", async () => {
  const store = createStore();
  const asked: number[] = [];
  store.set(regionFetcherAtom, {
    fetch: async (r) => {
      asked.push(r.x);
      return statsFor(r);
    },
  });
  const list = new Y.Doc().getArray<Y.Map<unknown>>("annotations");
  const a = region(list, "a", "Town");
  bindAnnotations(store, list);
  store.sub(regionStatsAtom("a"), () => {});
  assert.deepEqual(await analysed(store, "a"), { state: "hasData", data: statsFor({ x: 0, w: 10 }) });
  a.set("label", "Old town");
  await analysed(store, "a");
  assert.deepEqual(asked, [0]);
  a.set("x", 500);
  await analysed(store, "a");
  assert.deepEqual(asked, [0, 500]);
});

test("a deleted region brought back by undo still reloads its counts when moved", async () => {
  const store = createStore();
  store.set(regionFetcherAtom, { fetch: async (r) => statsFor(r) });
  const list = new Y.Doc().getArray<Y.Map<unknown>>("annotations");
  region(list, "a", "Town");
  bindAnnotations(store, list);
  store.sub(regionStatsAtom("a"), () => {});
  await analysed(store, "a");
  const undo = new Y.UndoManager(list);
  list.delete(0, 1);
  undo.undo();
  list.get(0).set("x", 500);
  assert.deepEqual(await analysed(store, "a"), { state: "hasData", data: statsFor({ x: 500, w: 10 }) });
});

test("the survey summary weighs built-up share over urban zones only, and a label edit changes no figure", async () => {
  const store = createStore();
  store.set(regionFetcherAtom, { fetch: async (r) => statsFor(r) });
  const list = new Y.Doc().getArray<Y.Map<unknown>>("annotations");
  region(list, "a", "Town").set("kind", "urban");
  const b = region(list, "b", "Outskirts");
  b.set("kind", "outskirts");
  b.set("w", 30);
  bindAnnotations(store, list);
  const figures = { builtShare: builtShareAtom, kinds: kindCountsAtom, pending: pendingAtom, area: areaAtom };
  for (const a of Object.values(figures)) store.sub(a, () => {});
  await analysed(store, "a");
  await analysed(store, "b");
  assert.equal(store.get(builtShareAtom), 50);
  assert.equal(store.get(kindCountsAtom), "1 urban · 1 outskirts");
  assert.equal(store.get(pendingAtom), 0);
  assert.equal(store.get(areaAtom), 2);
  const hits = watch(store, figures);
  b.set("label", "Outskirts edge");
  assert.deepEqual(hits, []);
});

test("a person's focus names the region under their view and changes only when they move to another one", () => {
  const { store, relay } = room();
  const list = new Y.Doc().getArray<Y.Map<unknown>>("annotations");
  region(list, "a", "Town").set("w", 1000);
  bindAnnotations(store, list);
  const anna = peer("Anna");
  anna.setLocalStateField("view", { x: 100, y: -100, w: 200, h: 200 });
  relay(anna);
  assert.equal(store.get(peerFocusAtom(anna.clientID)), "Town");
  const hits = watch(store, { focus: peerFocusAtom(anna.clientID) });
  anna.setLocalStateField("view", { x: 300, y: -100, w: 200, h: 200 });
  relay(anna);
  assert.deepEqual(hits, []);
  anna.setLocalStateField("view", { x: 5000, y: 5000, w: 200, h: 200 });
  relay(anna);
  assert.deepEqual(hits, ["focus"]);
  assert.equal(store.get(peerFocusAtom(anna.clientID)), null);
});
