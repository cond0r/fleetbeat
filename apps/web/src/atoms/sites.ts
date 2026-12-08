import { atom } from "jotai";
import { selectAtom } from "jotai/utils";
import { atomFamily } from "jotai-family";
import { atomWithSuspenseQuery } from "jotai-tanstack-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "./client.ts";
import { store } from "./client.ts";
import { sitesQuery } from "./fleet-queries.ts";
import { sessionEpochAtom } from "./session.ts";
import { peekData, suspendData } from "./suspense.ts";

export type Site = inferOutput<typeof trpc.sites>[number];
export const sitesQueryAtom = atomWithSuspenseQuery((get) => {
  get(sessionEpochAtom);
  return sitesQuery();
});
const NO_SITES: Site[] = [];
export const sitesAtom = peekData(sitesQueryAtom, NO_SITES);
export const sitesErrorAtom = peekData(sitesQueryAtom, null, (r) => r.error?.message ?? null);
export const noSitesAtom = suspendData(sitesQueryAtom, (sites) => sites.length === 0);
export const sitesByIdAtom = atom((get) => new Map(get(sitesAtom).map((l) => [l.id, l])));

export const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
export const siteIdsAtom = selectAtom(sitesAtom, (sites) => sites.map((l) => l.id), sameList);
export const siteAtom = atomFamily((id: string) => atom((get) => get(sitesByIdAtom).get(id)));

export const siteContainersAtom = atomFamily((id: string) => atom((get) => get(siteAtom(id))?.host?.containers));

export type Check = { ok: boolean; pct?: number; latencyMs?: number; oldestS?: number };
export type HostField = "load1" | "memPct" | "diskPct";
export const siteName = (id: string) => store.get(sitesByIdAtom).get(id)?.name ?? id;
export const fleetSummaryAtom = selectAtom(
  sitesAtom,
  (sites) => {
    const count = { green: 0, yellow: 0, red: 0 };
    for (const l of sites) count[l.status]++;
    return count;
  },
  (a, b) => a.green === b.green && a.yellow === b.yellow && a.red === b.red,
);
