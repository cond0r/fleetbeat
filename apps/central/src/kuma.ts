import { ttlCache } from "./cache.ts";

type Verdict = { up: boolean | null; uptime1d: number | null };
export type Outside = { sites: Record<string, Verdict>; central: (Verdict & { responseMs: number | null }) | null };

const LINE = /^(\w+)\{([^}]*)\}\s+(\S+)$/;
const LABEL = /(\w+)="((?:[^"\\]|\\.)*)"/g;
const labelsOf = (raw: string) => Object.fromEntries([...raw.matchAll(LABEL)].map((m) => [m[1], m[2]]));

function upOf(status: number): boolean | null {
  if (status === 1) return true;
  if (status === 0) return false;
  return null;
}

export function parseKuma(text: string): Outside {
  const sites: Record<string, Verdict> = {};
  let central: Outside["central"] = null;
  const target = (name: string) => {
    const site = /^Site (\S+)/.exec(name)?.[1];
    if (site) return (sites[site] ??= { up: null, uptime1d: null });
    if (name.startsWith("Central")) return (central ??= { up: null, uptime1d: null, responseMs: null });
    return null;
  };
  for (const line of text.split("\n")) {
    const m = LINE.exec(line.trim());
    if (!m) continue;
    const [, metric, raw, value] = m;
    const l = labelsOf(raw);
    const v = Number(value);
    const t = target(l.monitor_name ?? "");
    if (!t) continue;
    if (metric === "monitor_status") t.up = upOf(v);
    else if (metric === "monitor_uptime_ratio" && l.window === "1d") t.uptime1d = v;
    else if (metric === "monitor_response_time" && "responseMs" in t) t.responseMs = v;
  }
  return { sites, central };
}

function basicAuth() {
  const credentials = `${process.env.KUMA_USER ?? ""}:${process.env.KUMA_PASSWORD ?? ""}`;
  return `Basic ${Buffer.from(credentials).toString("base64")}`;
}

async function fetchOutside() {
  const url = process.env.KUMA_URL;
  if (!url) return { configured: false as const };
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/metrics`, {
      headers: { authorization: basicAuth() },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { configured: true as const, error: `HTTP ${res.status}` };
    return { configured: true as const, checkedAt: new Date().toISOString(), ...parseKuma(await res.text()) };
  } catch (err) {
    return { configured: true as const, error: err instanceof Error ? err.message : "unreachable" };
  }
}

const cachedOutside = ttlCache(
  () => fetchOutside(),
  (v) => "error" in v,
  1,
);

export function readOutside(maxAgeMs = 15_000) {
  return cachedOutside("outside", maxAgeMs);
}
