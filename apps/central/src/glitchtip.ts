import { ttlCache } from "./cache.ts";

const SITE_ID = /^[a-z0-9-]+$/;

type Row = {
  id: string;
  shortId?: string;
  title?: string;
  culprit?: string | null;
  level?: string;
  count?: string | number;
  firstSeen: string;
  lastSeen: string;
  lastRelease?: { version?: string } | null;
  permalink?: string;
};
export type Issue = {
  id: string;
  shortId: string | null;
  title: string;
  culprit: string | null;
  level: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  release: string | null;
  url: string | null;
};
type Options = { url: string; token: string; org: string; fetchFn?: typeof fetch };

const webLink = (link: string | undefined) => (link && /^https?:\/\//.test(link) ? link : null);

export const parseIssues = (rows: Row[]): Issue[] =>
  rows.map((r) => ({
    id: String(r.id),
    shortId: r.shortId ?? null,
    title: r.title ?? "",
    culprit: r.culprit || null,
    level: r.level ?? "error",
    count: Number(r.count ?? 0),
    firstSeen: r.firstSeen,
    lastSeen: r.lastSeen,
    release: r.lastRelease?.version ?? null,
    url: webLink(r.permalink),
  }));

function issuesUrl(url: string, org: string, site: string) {
  const q = new URLSearchParams({ query: `is:unresolved site:${site}`, limit: "20" });
  return `${url.replace(/\/$/, "")}/api/0/organizations/${org}/issues/?${q}`;
}

export async function readSiteIssues(site: string, { url, token, org, fetchFn = fetch }: Options) {
  if (!url || !token) return { configured: false as const };
  if (!SITE_ID.test(site)) return { configured: true as const, issues: [] };
  try {
    const res = await fetchFn(issuesUrl(url, org, site), {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { configured: true as const, error: `HTTP ${res.status}` };
    return { configured: true as const, issues: parseIssues((await res.json()) as Row[]) };
  } catch (err) {
    return { configured: true as const, error: err instanceof Error ? err.message : "unreachable" };
  }
}

const fromEnv = (): Options => ({
  url: process.env.GLITCHTIP_URL ?? "",
  token: process.env.GLITCHTIP_API_TOKEN ?? "",
  org: process.env.GLITCHTIP_ORG || "sites",
});

const cachedIssues = ttlCache(
  (site) => readSiteIssues(site, fromEnv()),
  (v) => "error" in v,
);
export function siteIssues(site: string, maxAgeMs = 30_000) {
  return cachedIssues(site, maxAgeMs);
}
