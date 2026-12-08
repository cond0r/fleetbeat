import { atom, type Getter } from "jotai";
import { selectAtom } from "jotai/utils";
import { sitesAtom, sameList, type Check, type Site } from "./sites.ts";

export type StatusFilter = "all" | Site["status"];
export const statusFilterAtom = atom<StatusFilter>("all");
export const searchAtom = atom("");
export const failingCheckAtom = atom("");
export const checkNamesAtom = selectAtom(
  sitesAtom,
  (sites) => [...new Set(sites.flatMap((l) => Object.keys(l.health?.checks ?? {})))].sort(),
  sameList,
);
export type Filter = { status: StatusFilter; search: string; failing: string };
export const toFilter = (status: StatusFilter, search: string, failing: string): Filter => ({
  status,
  search: search.trim().toLowerCase(),
  failing,
});
export const readFilter = (get: Getter) => toFilter(get(statusFilterAtom), get(searchAtom), get(failingCheckAtom));
export const matches = (l: Site, f: Filter) =>
  (f.status === "all" || l.status === f.status) &&
  (!f.search || l.name.toLowerCase().includes(f.search) || l.id.toLowerCase().includes(f.search)) &&
  (!f.failing || (l.health?.checks[f.failing] as Check | undefined)?.ok === false);
const visibleKeyAtom = atom((get) => {
  const f = readFilter(get);
  return get(sitesAtom)
    .filter((l) => matches(l, f))
    .map((l) => l.id)
    .join("\n");
});
const NO_IDS: string[] = [];
export const visibleSiteIdsAtom = atom((get) => {
  const key = get(visibleKeyAtom);
  return key ? key.split("\n") : NO_IDS;
});
