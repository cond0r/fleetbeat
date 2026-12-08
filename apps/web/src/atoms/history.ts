import { atom, type createStore } from "jotai";
import { atomFamily } from "jotai-family";
import { client } from "./client.ts";
import type { SeriesRange } from "./site-queries.ts";
import { HOUR_MS, lastHour, type Beat } from "../lib/history.ts";

export const seriesRangeAtom = atom<SeriesRange>("24h");
export const fetchBeats = (site: string) => (after: number) => client.heartbeats.query({ site, after });

export type FetchBeats = (after: number) => Promise<Beat[]>;
type Store = ReturnType<typeof createStore>;

export const beatsAtom = atomFamily((_site: string) => atom<Beat[]>([]));
export const lastHourAtom = atomFamily((site: string) => atom((get) => lastHour(get(beatsAtom(site)))));

export function startFeed(store: Store, site: string, fetchBeats: FetchBeats, everyMs = 5000) {
  let after = store.get(beatsAtom(site)).reduce((max, b) => Math.max(max, b.id), 0),
    stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    const rows = await fetchBeats(after).catch(() => [] as Beat[]);
    if (stopped) return;
    const cutoff = Date.now() - HOUR_MS;
    const held = store.get(beatsAtom(site));
    const have = new Set(held.map((b) => b.id));
    const fresh = rows.filter((r) => Date.parse(r.at) >= cutoff && !have.has(r.id));
    const kept = held.filter((b) => Date.parse(b.at) >= cutoff);
    after = rows.reduce((max, r) => Math.max(max, r.id), after);
    if (fresh.length || kept.length !== held.length) store.set(beatsAtom(site), [...kept, ...fresh]);
    if (!stopped) timer = setTimeout(() => void tick(), everyMs);
  };
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
