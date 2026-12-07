import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readCentralProcedures, readSiteProcedures } from "../src/prometheus.ts";

const promJson = (result: { metric: Record<string, string>; value: [number, string] }[]) =>
  new Response(JSON.stringify({ status: "success", data: { result } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const queryParam = (input: Parameters<typeof fetch>[0]) =>
  new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).searchParams.get(
    "query",
  ) ?? "";

test("readCentralProcedures merges calls, failures and p95 from Prometheus and returns null on error or unconfigured", async () => {
  assert.equal(await readCentralProcedures({ url: "" }), null);
  const fetchFn: typeof fetch = async (input) => {
    const q = queryParam(input);
    if (q.includes('ok="false"')) return promJson([{ metric: { procedure: "request" }, value: [1, "2.4"] }]);
    if (q.includes("histogram_quantile(0.5,")) {
      return promJson([
        { metric: { procedure: "agent.poll" }, value: [1, "4.2"] },
        { metric: { procedure: "request" }, value: [1, "NaN"] },
      ]);
    }
    if (q.includes("histogram_quantile(0.95,")) {
      return promJson([
        { metric: { procedure: "agent.poll" }, value: [1, "12.6"] },
        { metric: { procedure: "request" }, value: [1, "NaN"] },
      ]);
    }
    if (q.includes("histogram_quantile(0.99,")) {
      return promJson([
        { metric: { procedure: "agent.poll" }, value: [1, "24.8"] },
        { metric: { procedure: "request" }, value: [1, "NaN"] },
      ]);
    }
    return promJson([
      { metric: { procedure: "agent.poll" }, value: [1, "1500.2"] },
      { metric: { procedure: "request" }, value: [1, "10"] },
    ]);
  };
  const out = await readCentralProcedures({ url: "http://prometheus:9090", fetchFn });
  assert.deepEqual(out, {
    windowS: 3600,
    procedures: [
      { procedure: "agent.poll", calls: 1500, failures: 0, p50Ms: 4, p95Ms: 13, p99Ms: 25 },
      { procedure: "request", calls: 10, failures: 2, p50Ms: 0, p95Ms: 0, p99Ms: 0 },
    ],
  });
  const failFetch: typeof fetch = async () => new Response("down", { status: 503 });
  assert.equal(await readCentralProcedures({ url: "http://prometheus:9090", fetchFn: failFetch }), null);
});

test("readSiteProcedures merges span metrics per site and refuses hostile site ids without querying", async () => {
  assert.deepEqual(await readSiteProcedures("berlin-1", { url: "" }), { configured: false });
  let called = 0;
  const fetchFn: typeof fetch = async (input) => {
    called++;
    const q = queryParam(input);
    if (q.includes("STATUS_CODE_ERROR"))
      return promJson([{ metric: { service_name: "appserver", span_name: "appserver.request" }, value: [1, "3"] }]);
    if (q.includes("histogram_quantile(0.5,"))
      return promJson([
        { metric: { service_name: "appserver", span_name: "appserver.health" }, value: [1, "2.1"] },
        { metric: { service_name: "appserver", span_name: "appserver.request" }, value: [1, "7.4"] },
      ]);
    if (q.includes("histogram_quantile(0.95,"))
      return promJson([
        { metric: { service_name: "appserver", span_name: "appserver.health" }, value: [1, "4.7"] },
        { metric: { service_name: "appserver", span_name: "appserver.request" }, value: [1, "18.2"] },
      ]);
    if (q.includes("histogram_quantile(0.99,"))
      return promJson([
        { metric: { service_name: "appserver", span_name: "appserver.health" }, value: [1, "9.3"] },
        { metric: { service_name: "appserver", span_name: "appserver.request" }, value: [1, "41.6"] },
      ]);
    return promJson([
      { metric: { service_name: "appserver", span_name: "appserver.health" }, value: [1, "240"] },
      { metric: { service_name: "appserver", span_name: "appserver.request" }, value: [1, "12"] },
    ]);
  };
  const hostile = await readSiteProcedures('berlin-1"} or 1=1 #', { url: "http://prometheus:9090", fetchFn });
  assert.deepEqual(hostile, { configured: true, windowS: 3600, operations: [] });
  assert.equal(called, 0);

  const ok = await readSiteProcedures("berlin-1", { url: "http://prometheus:9090", fetchFn });
  assert.deepEqual(ok, {
    configured: true,
    windowS: 3600,
    operations: [
      { service: "appserver", name: "appserver.health", calls: 240, failures: 0, p50Ms: 2, p95Ms: 5, p99Ms: 9 },
      { service: "appserver", name: "appserver.request", calls: 12, failures: 3, p50Ms: 7, p95Ms: 18, p99Ms: 42 },
    ],
  });
});
