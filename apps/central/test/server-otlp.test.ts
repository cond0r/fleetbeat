import { afterAll, beforeAll, beforeEach, test, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { METRICS_TOKEN, servers, start } from "./server-helpers.ts";

const queries = vi.hoisted(() => [] as string[]);
vi.mock("../src/db.ts", async (load) => ({
  ...(await load<typeof import("../src/db.ts")>()),
  sql: Object.assign(
    async (q: TemplateStringsArray) => {
      queries.push(q.join("?"));
      return [];
    },
    { end: async () => {} },
  ),
  migrate: async () => {},
  seedSites: async () => {},
  prune: async () => ({ heartbeats: 0 }),
}));
const envelopes = vi.hoisted(
  () =>
    [] as {
      tags: Record<string, string>;
      exception: {
        values: {
          type: string;
          value: string;
          stacktrace?: { frames: { function?: string; filename: string; lineno: number }[] };
        }[];
      };
    }[],
);
vi.mock("../src/observe.ts", async (load) => {
  const [real, { createErrorReporter }] = await Promise.all([
    load<typeof import("../src/observe.ts")>(),
    import("@fleetbeat/telemetry"),
  ]);
  return {
    ...real,
    siteErrors: createErrorReporter({
      log: real.log,
      service: "site",
      release: "test",
      dsn: "https://k@glitch.example/1",
      send: async (_, init) => {
        envelopes.push(JSON.parse(init.body));
      },
    }),
  };
});
vi.mock("postgres", async () => {
  const { createHash } = await import("node:crypto");
  const sites = new Map(["a", "b"].map((id) => [id, createHash("sha256").update(`tok-${id}`).digest("hex")]));
  return {
    default: () => async (_: TemplateStringsArray, id?: unknown) =>
      sites.has(String(id)) ? [{ token_hash: sites.get(String(id)) }] : [],
  };
});

const RELAY_TOKEN = "relay-secret";
const received: { url?: string; headers: IncomingHttpHeaders; body: Buffer }[] = [];
let reply: number | "hang" = 200;
const ingest = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
  if (reply !== "hang") res.writeHead(reply).end();
});

let open: Awaited<ReturnType<typeof start>>, relay: typeof open, ingestUrl: string;

beforeAll(async () => {
  open = await start({});
  await once(ingest.listen(0, "127.0.0.1"), "listening");
  ingestUrl = `http://127.0.0.1:${(ingest.address() as AddressInfo).port}`;
  relay = await start({ OTLP_INGEST_URL: ingestUrl, INGEST_RELAY_TOKEN: RELAY_TOKEN });
});

beforeEach(() => {
  received.length = 0;
  envelopes.length = 0;
  reply = 200;
});

afterAll(() => {
  servers.forEach((s) => s.close());
  ingest.closeAllConnections();
  ingest.close();
});

const site = (id: string, token: string, extra: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "x-site": id, authorization: `Bearer ${token}`, ...extra },
  body: "x",
});

test.each([
  ["no bearer", { method: "POST", headers: { "x-site": "a" }, body: "x" }],
  ["a wrong token", site("a", "wrong")],
  ["site a's token for site b", site("b", "tok-a")],
  ["the admin token", { method: "POST", headers: { authorization: `Bearer ${"a".repeat(32)}` }, body: "x" }],
  ["the admin token for a site", site("a", "a".repeat(32))],
  ["the metrics token", site("a", METRICS_TOKEN)],
  ["an unknown site", site("nope", "tok-a")],
])("OTLP ingest answers 401 to %s and forwards nothing", async (_, init) => {
  assert.equal(await relay("/otlp/v1/traces", init), 401);
  assert.equal(received.length, 0);
});

test("OTLP ingest forwards the body as sent, with only the verified site and the relay bearer added", async () => {
  const body = randomBytes(256);
  const extra = {
    "content-type": "application/x-protobuf",
    "content-encoding": "gzip",
    "x-site-id": "b",
    "x-other": "1",
    traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
  };
  assert.equal(await relay("/otlp/v1/logs", { ...site("a", "tok-a", extra), body }), 200);
  const [{ url, headers, body: sent }] = received;
  assert.equal(url, "/v1/logs");
  assert.deepEqual(sent, body);
  assert.deepEqual(
    [headers["x-site-id"], headers.authorization, headers["content-type"], headers["content-encoding"]],
    ["a", `Bearer ${RELAY_TOKEN}`, "application/x-protobuf", "gzip"],
  );
  for (const name of ["x-site", "x-other", "traceparent"]) assert.equal(headers[name], undefined, name);
});

test("OTLP ingest relays the upstream status and answers 503 when the gateway is unset, refuses the relay, or is slower than 10 s", async () => {
  const send = (call: typeof open) => call("/otlp/v1/metrics", site("a", "tok-a"));
  for (const [status, relayed] of [
    [429, 429],
    [503, 503],
    [400, 400],
    [401, 503],
    [403, 503],
    [404, 503],
  ]) {
    reply = status;
    assert.equal(await send(relay), relayed, String(status));
  }
  reply = "hang";
  const timeouts: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    timeouts.push(ms);
    return timeout(20);
  });
  assert.equal(await send(relay), 503);
  spy.mockRestore();
  assert.deepEqual(timeouts, [10_000]);
  assert.equal(await send(open), 503);
  assert.equal(await send(await start({ OTLP_INGEST_URL: ingestUrl, INGEST_RELAY_TOKEN: "" })), 503);
  assert.equal(
    await send(await start({ OTLP_INGEST_URL: "http://127.0.0.1:1", INGEST_RELAY_TOKEN: RELAY_TOKEN })),
    503,
  );
});

test("OTLP ingest answers 413 over 10 MB and 404 off its three POST paths, forwarding nothing", async () => {
  assert.equal(await relay("/otlp/v1/traces", { ...site("a", "tok-a"), body: "x".repeat(10 * 1024 * 1024 + 1) }), 413);
  for (const path of ["/otlp/v1/profiles", "/otlp/v1/traces/x", "/otlp/v1/traces?x=1", "/otlp/traces"])
    assert.equal(await relay(path, site("a", "tok-a")), 404, path);
  assert.equal(await relay("/otlp/v1/traces", { headers: site("a", "tok-a").headers }), 404);
  assert.equal(received.length, 0);
  assert.equal(await relay("/otlp/v1/traces", { ...site("a", "tok-a"), body: "x".repeat(10 * 1024 * 1024) }), 200);
});

const kv = (key: string, stringValue: string) => ({ key, value: { stringValue } });
const otlp = (events: object[]) =>
  JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: [kv("service.name", "appserver"), kv("site", "b")] },
        scopeSpans: [
          { spans: [{ traceId: "ab".repeat(16), spanId: "cd".repeat(8), attributes: [kv("site", "b")], events }] },
        ],
      },
    ],
  });
const crash = {
  name: "exception",
  attributes: [
    kv("exception.type", "TypeError"),
    kv("exception.message", "no image for max@example.com order 1234567890"),
    kv("site", "b"),
    kv(
      "exception.stacktrace",
      "TypeError: no image for max@example.com\n    at crash (file:///srv/1234567890/appserver.ts:40:11)\n    at file:///srv/run.ts:3:5",
    ),
  ],
};
const json = (extra: Record<string, string> = {}) =>
  site("a", "tok-a", { "content-type": "application/json", ...extra });

test.each([
  ["JSON", Buffer.from(otlp([{ name: "log" }, crash])), {}],
  ["gzipped JSON", gzipSync(otlp([{ name: "log" }, crash])), { "content-encoding": "gzip" }],
])(
  "OTLP ingest relays a %s trace body and reports its exception once, scrubbed and tagged with the verified site",
  async (_, body, extra) => {
    assert.equal(await relay("/otlp/v1/traces", { ...json(extra), body }), 200);
    assert.deepEqual(received[0].body, body);
    assert.equal(envelopes.length, 1);
    const [
      {
        tags,
        exception: {
          values: [error],
        },
      },
    ] = envelopes;
    assert.deepEqual(tags, { site: "a", service: "appserver", traceId: "ab".repeat(16), status: "500" });
    assert.deepEqual(
      [error.type, error.value, error.stacktrace?.frames.map((f) => [f.function, f.filename, f.lineno])],
      [
        "TypeError",
        "no image for [email] order [number]",
        [
          [undefined, "file:///srv/run.ts", 3],
          ["crash", "file:///srv/[number]/appserver.ts", 40],
        ],
      ],
    );
  },
);

test.each([
  ["no exception events", {}, otlp([{ name: "log" }]), 200, 0],
  ["a protobuf body", { "content-type": "application/x-protobuf" }, otlp([crash]), 200, 0],
  ["malformed JSON", {}, '{"resourceSpans": [', 200, 0],
  [
    "a gzip body over 10 MB inflated",
    { "content-encoding": "gzip" },
    gzipSync(otlp([crash]) + " ".repeat(10 * 1024 * 1024)),
    200,
    0,
  ],
  ["a body the gateway refused", {}, otlp([crash]), 503, 0],
  ["51 exception events", {}, otlp(Array(51).fill(crash)), 200, 50],
  [
    "a hostile stack line, in linear time",
    {},
    otlp([{ name: "exception", attributes: [kv("exception.stacktrace", `    at ${"a (b:1:".repeat(300_000)}`)] }]),
    200,
    1,
  ],
])("OTLP ingest relays %s and reports %i exceptions", async (_, extra, body, status, reports) => {
  reply = status;
  assert.equal(await relay("/otlp/v1/traces", { ...json(extra), body }), status);
  assert.equal(received.length, 1);
  assert.equal(envelopes.length, reports);
});
