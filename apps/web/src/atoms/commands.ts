import { atom } from "jotai";
import { selectAtom } from "jotai/utils";
import { atomFamily } from "jotai-family";
import { atomWithSuspenseQuery } from "jotai-tanstack-query";
import type { inferInput, inferOutput } from "@trpc/tanstack-react-query";
import { queryClient, trpc } from "./client.ts";
import { auditQuery, commandsQuery } from "./site-queries.ts";
import { sessionEpochAtom } from "./session.ts";
import { peekData, suspendData } from "./suspense.ts";

export const commandsQueryAtom = atomFamily((site: string) =>
  atomWithSuspenseQuery((get) => {
    get(sessionEpochAtom);
    return commandsQuery(site);
  }),
);
export const commandsAtom = atomFamily((site: string) => suspendData(commandsQueryAtom(site)));
export const commandsKeepAliveAtom = atomFamily((site: string) => peekData(commandsQueryAtom(site), null));
export const auditQueryAtom = atomWithSuspenseQuery((get) => {
  get(sessionEpochAtom);
  return auditQuery();
});
type AuditRow = inferOutput<typeof trpc.audit>[number];
const NO_AUDIT: AuditRow[] = [];
const sameAudit = (a: AuditRow[], b: AuditRow[]) => a.length === b.length && a.every((row, i) => row.id === b[i].id);
const ofSite = (site: string) => (rows: AuditRow[]) => rows.filter((a) => a.site_id === site);
export const auditKeepAliveAtom = peekData(auditQueryAtom, NO_AUDIT);
const auditAtom = suspendData(auditQueryAtom);
const auditForSiteAtom = atomFamily((site: string) => selectAtom(auditKeepAliveAtom, ofSite(site), sameAudit));
export const siteAuditAtom = atomFamily((site: string) =>
  atom((get) => {
    const rows = get(auditAtom);
    return rows instanceof Promise ? rows.then(ofSite(site)) : get(auditForSiteAtom(site));
  }),
);

export type CommandRequest = inferInput<typeof trpc.request>;
export const refreshCommands = () => {
  void queryClient.invalidateQueries({ queryKey: trpc.commands.queryKey() });
  void queryClient.invalidateQueries({ queryKey: trpc.audit.queryKey() });
};
