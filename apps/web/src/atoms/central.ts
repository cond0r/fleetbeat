import { atom, type ExtractAtomValue } from "jotai";
import { atomFamily } from "jotai-family";
import { atomWithSuspenseQuery } from "jotai-tanstack-query";
import { centralStatusQuery, fleetProblemsQuery } from "./fleet-queries.ts";
import { sessionEpochAtom } from "./session.ts";
import { peekData, suspendData } from "./suspense.ts";

export const centralProblemsQueryAtom = atomWithSuspenseQuery((get) => {
  get(sessionEpochAtom);
  return fleetProblemsQuery();
});
export const centralProblemsAtom = suspendData(centralProblemsQueryAtom, (d) => d.central);
export const centralStatusQueryAtom = atomWithSuspenseQuery((get) => {
  get(sessionEpochAtom);
  return centralStatusQuery();
});
export const centralStatusAtom = peekData(centralStatusQueryAtom, undefined);
export const centralStatusDataAtom = suspendData(centralStatusQueryAtom);
export const NO_LOKI = "Site logs come from Loki, which is not set up: run make observability.";
export const lokiAtom = peekData(centralStatusQueryAtom, true, (r) => r.data.loki);
export const centralKindsAtom = peekData(centralStatusQueryAtom, [], (r) => r.data.simulate);
export const outsideSiteAtom = atomFamily((site: string) =>
  atom((get) => {
    const s = get(centralStatusAtom);
    return s?.outside.configured && "sites" in s.outside ? (s.outside.sites[site] ?? null) : null;
  }),
);
type Link = NonNullable<ExtractAtomValue<typeof centralStatusAtom>>["links"][number];
const NO_LINKS: Link[] = [];
export const centralLinksAtom = atom((get) => get(centralStatusAtom)?.links ?? NO_LINKS);
