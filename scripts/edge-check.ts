import { run, setting, sleep } from "./lib.ts";

const SITE = "berlin-1";
const OTHER = "lisbon-2";
const GRAFANA = `http://127.0.0.1:${setting("GRAFANA_PORT") ?? 8730}/api/datasources/proxy/uid`;
const GLITCHTIP = `http://127.0.0.1:${setting("GLITCHTIP_PORT") ?? 8731}/api/0`;
const [grafanaPassword, glitchtipToken] = [setting("GRAFANA_PASSWORD"), setting("GLITCHTIP_API_TOKEN")];
if (!grafanaPassword || !glitchtipToken)
  throw new Error("GRAFANA_PASSWORD or GLITCHTIP_API_TOKEN missing: run make observability first");
const grafanaAuth = `Basic ${Buffer.from(`admin:${grafanaPassword}`).toString("base64")}`;
const glitchtipAuth = `Bearer ${glitchtipToken}`;

const make = (target: string, id = SITE) => run("make", "-s", target, `ID=${id}`);
const get = async <T>(url: string, authorization: string): Promise<T> => {
  const res = await fetch(url, { headers: { authorization }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${url.split("?")[0]}: HTTP ${res.status}`);
  return (await res.json()) as T;
};
const grafana = <T>(path: string, query: Record<string, string>) =>
  get<T>(`${GRAFANA}/${path}?${new URLSearchParams(query)}`, grafanaAuth);
const glitchtip = <T>(path: string) => get<T>(`${GLITCHTIP}/${path}`, glitchtipAuth);

async function until(what: string, deadline: number, check: () => Promise<string | false>): Promise<string> {
  let last = "nothing yet";
  do {
    const seen = await check().catch((err: Error) => {
      last = err.message;
      return false as const;
    });
    if (seen) return seen;
    if (Date.now() < deadline) await sleep(5000);
  } while (Date.now() < deadline);
  throw new Error(`${what} not seen in time (${last})`);
}

type Streams = { data: { result: { stream: Record<string, string>; values: [string, string][] }[] } };
const lokiLines = async (query: string, from: number, to: number) =>
  (
    await grafana<Streams>("loki/loki/api/v1/query_range", {
      query,
      start: `${from}000000`,
      end: `${to}000000`,
      limit: "5000",
      direction: "forward",
    })
  ).data.result.flatMap(({ stream, values }) => values.map(([ns, line]) => ({ stream, ns, line })));
const spansIn = (service: string, from: number, to: number) => async () => {
  const q = `{ resource.service.name = "${service}" && resource.site = "${SITE}" }`;
  const { traces = [] } = await grafana<{ traces?: { startTimeUnixNano: string }[] }>("tempo/api/search", {
    q,
    start: String(Math.floor(from / 1000)),
    end: String(Math.ceil(to / 1000)),
    limit: "100",
  });
  const inside = traces.filter((t) => {
    const ms = Number(BigInt(t.startTimeUnixNano) / 1_000_000n);
    return ms >= from && ms <= to;
  });
  return inside.length > 0 && `${inside.length} traces`;
};

type Issue = { id: string; title: string; lastSeen: string };
type Event = {
  tags: { key: string; value: string }[];
  entries: { type: string; data: { values?: { stacktrace?: { frames?: unknown[] } }[] } }[];
};
const crashIssue = (since: number) => async () => {
  for (const issue of (await glitchtip<Issue[]>("organizations/sites/issues/")).filter(
    (i) => Date.parse(i.lastSeen) >= since && i.title.includes("simulated crash"),
  )) {
    const event = await glitchtip<Event>(`issues/${issue.id}/events/latest/`);
    const tag = (key: string) => event.tags.find((t) => t.key === key)?.value;
    const frames = event.entries
      .filter((e) => e.type === "exception")
      .flatMap((e) => e.data.values ?? [])
      .flatMap((v) => v.stacktrace?.frames ?? []);
    if (tag("site") === SITE && tag("service") === "appserver" && frames.length > 0)
      return `issue ${issue.id}, ${frames.length} frames`;
  }
  return false;
};

const containerIds = (id: string) =>
  run("docker", "ps", "-aq", "--no-trunc", "--filter", `label=com.docker.compose.project=fb-site-${id}`)
    .split("\n")
    .filter(Boolean);

type Result = { step: string; ok: boolean; seen: string };
const results: Result[] = [];
async function step(name: string, fn: () => Promise<string>) {
  process.stdout.write(`${name} ... `);
  const seen = await fn().then(
    (s) => ({ ok: true, s }),
    (err: Error) => ({ ok: false, s: err.message }),
  );
  results.push({ step: name, ok: seen.ok, seen: seen.s });
  console.log(seen.ok ? `ok (${seen.s})` : `FAILED: ${seen.s}`);
}

const cutAt = Date.now();
make("cut");
let reconnectAt: number;
try {
  make("crash");
  await sleep(120_000);
  run("docker", "restart", `fb-${SITE}-collector`);
} finally {
  make("reconnect");
  reconnectAt = Date.now();
}
console.log(`cut ${new Date(cutAt).toISOString()} .. ${new Date(reconnectAt).toISOString()}`);
const deadline = reconnectAt + 120_000;

await step("agent spans from the cut in Tempo", () =>
  until("agent spans", deadline, spansIn("agent", cutAt, reconnectAt)),
);
await step("appserver spans from the cut in Tempo", () =>
  until("appserver spans", deadline, spansIn("appserver", cutAt, reconnectAt)),
);
await step("agent log lines from the cut in Loki", () =>
  until("agent log lines", deadline, async () => {
    const lines = await lokiLines(`{service_name="agent"} | site="${SITE}"`, cutAt, reconnectAt);
    return lines.length > 0 && `${lines.length} lines`;
  }),
);
await step("crash issue in GlitchTip with site tag and stack", () => until("crash issue", deadline, crashIssue(cutAt)));
await step("span metrics in Prometheus", () =>
  until("span metrics", deadline, async () => {
    const { data } = await grafana<{ data: { result: unknown[] } }>("prom/api/v1/query", {
      query: `{__name__=~"traces_span_metrics_calls.*", site="${SITE}"}`,
    });
    return data.result.length > 0 && `${data.result.length} series`;
  }),
);
await step("each site line once in Loki, under its own site", async () => {
  const owner = new Map([
    ...containerIds(SITE).map((c) => [c, SITE] as const),
    ...containerIds(OTHER).map((c) => [c, OTHER] as const),
  ]);
  const lines = await lokiLines(`{service_name=~"agent|appserver"} | site=~"${SITE}|${OTHER}"`, cutAt, Date.now());
  if (!lines.length) throw new Error("no site lines in Loki, so nothing to check");
  const seen = new Map<string, number>();
  for (const { stream, ns, line } of lines) {
    const container = /containers\/([0-9a-f]{64})\//.exec(stream.log_file_path ?? "")?.[1];
    const from = container ? owner.get(container) : undefined;
    if (!from) throw new Error(`a line from no ${SITE} or ${OTHER} container (${stream.log_file_path}): ${line}`);
    if (from !== stream.site) throw new Error(`a ${from} line carries site=${stream.site}: ${line}`);
    const key = `${stream.log_file_path}|${ns}|${line}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const twice = [...seen].filter(([, n]) => n > 1).length;
  if (twice) throw new Error(`${twice} lines appear more than once`);
  return `${lines.length} lines, none duplicated or under the other site`;
});

console.log(`\n| Step | Result |\n|---|---|`);
for (const r of results) console.log(`| ${r.step} | ${r.ok ? "PASS" : "FAIL"}: ${r.seen} |`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
