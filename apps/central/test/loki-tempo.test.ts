import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readLokiLogs, readLokiProblems } from "../src/loki.ts";
import { readErrorTraces, readTrace } from "../src/tempo.ts";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("readLokiLogs formats structured logs newest-first and rejects hostile site ids", async () => {
  assert.equal(await readLokiLogs("berlin-1", { url: "" }), null);
  let called = 0;
  const fetchFn: typeof fetch = async () => {
    called++;
    return jsonRes({
      status: "success",
      data: {
        result: [
          {
            stream: {
              service_name: "appserver",
              level: "50",
              event: "scan.failed",
              traceId: "a".repeat(32),
              err: "boom",
            },
            values: [["1796499658385000000", "scan.failed"]],
          },
          {
            stream: { service_name: "agent", level: "30", event: "heartbeat.ok" },
            values: [["1796499659385000000", "heartbeat.ok"]],
          },
        ],
      },
    });
  };
  assert.equal(await readLokiLogs('berlin-1"} or 1=1', { url: "http://loki:3100", fetchFn }), null);
  assert.equal(called, 0);

  const lines = await readLokiLogs("berlin-1", { url: "http://loki:3100", fetchFn });
  assert.equal(lines?.length, 2);
  assert.equal(lines?.[0].source, "agent");
  assert.equal(lines?.[0].loki, true);
  assert.equal(lines?.[1].source, "appserver");
  assert.equal(lines?.[1].traceId, "a".repeat(32));
  assert.deepEqual(JSON.parse(lines?.[1].line ?? "{}"), { level: 50, event: "scan.failed", err: "boom" });
});

test("readLokiProblems groups warnings and errors by source and event with latest detail and traceId", async () => {
  assert.equal(await readLokiProblems("berlin-1", { url: "" }), null);
  const fetchFn: typeof fetch = async () =>
    jsonRes({
      status: "success",
      data: {
        result: [
          {
            stream: {
              service_name: "agent",
              level: "40",
              event: "central.unreachable",
              error: "ECONNREFUSED",
              traceId: "c".repeat(32),
            },
            values: [
              ["1796499658000000000", "central.unreachable"],
              ["1796499659000000000", "central.unreachable"],
            ],
          },
          {
            stream: { service_name: "appserver", level: "50", event: "error", error: "boom" },
            values: [["1796499660000000000", "error"]],
          },
        ],
      },
    });
  const groups = await readLokiProblems("berlin-1", { url: "http://loki:3100", fetchFn });
  assert.equal(groups?.length, 2);
  assert.equal(groups?.[0].level, "error");
  assert.equal(groups?.[0].source, "appserver");
  assert.equal(groups?.[1].count, 2);
  assert.equal(groups?.[1].detail, "ECONNREFUSED");
  assert.equal(groups?.[1].traceId, "c".repeat(32));
});

test("readErrorTraces and readTrace parse Tempo responses and guard hostile inputs", async () => {
  assert.deepEqual(await readErrorTraces("berlin-1", { url: "" }), { configured: false });
  assert.deepEqual(await readTrace("a".repeat(32), { url: "" }), { configured: false });

  let called = 0;
  const fetchFn: typeof fetch = async (input) => {
    called++;
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (u.includes("/api/search")) {
      return jsonRes({
        traces: [
          {
            traceID: "b".repeat(32),
            rootServiceName: "appserver",
            rootTraceName: "appserver.request",
            startTimeUnixNano: "1796499068000000000",
            durationMs: 42,
            serviceStats: { appserver: { spanCount: 2 } },
          },
        ],
      });
    }
    return jsonRes({
      batches: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "appserver" } }] },
          scopeSpans: [
            {
              spans: [
                {
                  spanId: "s1",
                  name: "appserver.request",
                  startTimeUnixNano: "1000000000",
                  endTimeUnixNano: "1012500000",
                  status: { code: "STATUS_CODE_ERROR" },
                  events: [
                    {
                      name: "exception",
                      attributes: [
                        { key: "exception.type", value: { stringValue: "TypeError" } },
                        { key: "exception.message", value: { stringValue: "no image" } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  };

  assert.deepEqual(await readErrorTraces("bad site!", { url: "http://tempo:3200", fetchFn }), {
    configured: true,
    traces: [],
  });
  assert.deepEqual(await readTrace("not-hex!", { url: "http://tempo:3200", fetchFn }), {
    configured: true,
    traceId: "not-hex!",
    durationMs: 0,
    spans: [],
  });
  assert.equal(called, 0);

  const found = await readErrorTraces("berlin-1", { url: "http://tempo:3200", fetchFn });
  assert.ok("traces" in found && found.traces);
  assert.equal(found.traces.length, 1);
  assert.equal(found.traces[0].traceId, "b".repeat(32));

  const trace = await readTrace("b".repeat(32), { url: "http://tempo:3200", fetchFn });
  assert.ok("spans" in trace && trace.spans);
  assert.equal(trace.durationMs, 12.5);
  assert.equal(trace.spans[0].error, true);
  assert.equal(trace.spans[0].errorMessage, "TypeError: no image");
});

test("Loki failures reach the caller and Tempo clients return them as an error", async () => {
  const down = (async () => new Response("err", { status: 502 })) as unknown as typeof fetch;
  const thrown = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;
  const broken = (async () => jsonRes({ status: "error" })) as unknown as typeof fetch;

  for (const read of [readLokiLogs, readLokiProblems]) {
    await assert.rejects(read("berlin-1", { url: "http://loki:3100", fetchFn: down }), /Loki HTTP 502/);
    await assert.rejects(read("berlin-1", { url: "http://loki:3100", fetchFn: thrown }), /ECONNREFUSED/);
    await assert.rejects(read("berlin-1", { url: "http://loki:3100", fetchFn: broken }), /Loki query failed/);
  }
  assert.deepEqual(await readErrorTraces("berlin-1", { url: "http://tempo:3200", fetchFn: down }), {
    configured: true,
    error: "HTTP 502",
  });
  assert.deepEqual(await readTrace("a".repeat(32), { url: "http://tempo:3200", fetchFn: thrown }), {
    configured: true,
    error: "ECONNREFUSED",
  });
});
