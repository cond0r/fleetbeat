import { atom } from "jotai";
import { atomFamily } from "jotai-family";
import { atomWithSuspenseQuery } from "jotai-tanstack-query";
import { fleetBeatsQuery } from "./fleet-queries.ts";
import { sessionEpochAtom } from "./session.ts";
import { peekData } from "./suspense.ts";
import { strip, stripNote } from "../lib/strip.ts";

const fleetBeatsQueryAtom = atomWithSuspenseQuery((get) => {
  get(sessionEpochAtom);
  return fleetBeatsQuery();
});
const fleetBeatsAtom = peekData(fleetBeatsQueryAtom, null);

export const stripAtom = atomFamily((site: string) =>
  atom((get) => {
    const d = get(fleetBeatsAtom);
    if (!d) return null;
    const ticks = strip(d.sites[site] ?? [], Date.parse(d.now));
    return { ticks, note: stripNote(ticks) };
  }),
);

export const unsteadyAtom = atom((get) => {
  const d = get(fleetBeatsAtom);
  if (!d) return 0;
  const now = Date.parse(d.now);
  return Object.values(d.sites).filter((beats) => strip(beats, now).some((t) => t === "warn" || t === "down")).length;
});
