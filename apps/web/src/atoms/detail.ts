import { atom } from "jotai";
import { atomFamily } from "jotai-family";
import { atomWithSuspenseQuery } from "jotai-tanstack-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { toast } from "@ui-sdk/react/toast";
import type { trpc } from "./client.ts";
import { failingCheckAtom, matches, readFilter, searchAtom, statusFilterAtom, type Filter } from "./filters.ts";
import { seriesRangeAtom } from "./history.ts";
import { siteLogsQuery, siteProblemsQuery, prefetchSite } from "./site-queries.ts";
import { sitesByIdAtom } from "./sites.ts";
import { sessionEpochAtom } from "./session.ts";
import { peekData, suspendData } from "./suspense.ts";

const selectedIdAtom = atom<string | null>(null);
export const selectedSiteIdAtom = atom((get) => get(selectedIdAtom));
export const selectSiteAtom = atom(null, (get, set, id: string | null) => {
  if (id !== null) prefetchSite(id, get(seriesRangeAtom));
  set(selectedIdAtom, id);
});
const NO_FILTER: Filter = { status: "all", search: "", failing: "" };
export const openSiteAtom = atom(null, (get, set, id: string) => {
  const site = get(sitesByIdAtom).get(id);
  if (!site) throw new Error(`No site "${id}"`);
  const f = readFilter(get);
  if (!matches(site, { ...NO_FILTER, status: f.status })) set(statusFilterAtom, "all");
  if (!matches(site, { ...NO_FILTER, search: f.search })) set(searchAtom, "");
  if (!matches(site, { ...NO_FILTER, failing: f.failing })) set(failingCheckAtom, "");
  set(selectSiteAtom, id);
  if (!matches(site, f)) toast(`Filters cleared to show ${site.name}`);
});
export type DetailTab = "warnings" | "containers" | "commands" | "uptime" | "audit";
export const detailTabAtom = atom<DetailTab>("warnings");
export type LogsView = "warnings" | "logs" | "issues" | "traces";
export const logsViewAtom = atom<LogsView>("warnings");
export const openCommandAtom = atom<number | null>(null);
export const showCommandAtom = atom(null, (_get, set, id: number) => {
  set(detailTabAtom, "commands");
  set(openCommandAtom, id);
});
export const panelOpenAtom = atom((get) => get(selectedSiteIdAtom) !== null);
export const isActiveAtom = atomFamily((id: string) => atom((get) => get(selectedSiteIdAtom) === id));

export const logsQueryAtom = atomFamily((site: string) =>
  atomWithSuspenseQuery((get) => {
    get(sessionEpochAtom);
    return siteLogsQuery(site);
  }),
);
export const siteLogsAtom = atomFamily((site: string) => suspendData(logsQueryAtom(site)));
export const logsKeepAliveAtom = atomFamily((site: string) => peekData(logsQueryAtom(site), null));

const HIDDEN = new Set(["level", "time", "service", "release", "site", "event", "traceId"]);
export function formatLine(line: string): { level: "info" | "warn" | "error"; text: string } {
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(line);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object")
    return { level: /error|fatal|panic/i.test(line) ? "error" : "info", text: line };
  const n = Number(parsed.level ?? 30);
  const rest = Object.entries(parsed)
    .filter(([k]) => !HIDDEN.has(k))
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`);
  return {
    level: n >= 50 ? "error" : n >= 40 ? "warn" : "info",
    text: [typeof parsed.event === "string" ? parsed.event : typeof parsed.msg === "string" ? parsed.msg : "", ...rest]
      .join(" ")
      .trim(),
  };
}

export const siteProblemsQueryAtom = atomFamily((site: string) =>
  atomWithSuspenseQuery((get) => {
    get(sessionEpochAtom);
    return siteProblemsQuery(site);
  }),
);
export const siteProblemsAtom = atomFamily((site: string) => suspendData(siteProblemsQueryAtom(site), (d) => d.site));
export const problemCountAtom = atomFamily((site: string) =>
  peekData(siteProblemsQueryAtom(site), 0, (r) => r.data.site.length),
);
export const problemHasErrorAtom = atomFamily((site: string) =>
  peekData(siteProblemsQueryAtom(site), false, (r) => r.data.site.some((p) => p.level === "error")),
);
export type SiteIssues = inferOutput<typeof trpc.siteIssues>;
