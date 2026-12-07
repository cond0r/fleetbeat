import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { context, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import {
  allowlist,
  createErrorReporter,
  createLogger,
  createRegistry,
  newTraceparent,
  outgoingTraceparent,
  SAFE_FIELDS,
  shutdown,
  traced,
  traceIdFrom,
  withContext,
} from "../src/index.ts";

const capture = () => {
  const lines: string[] = [];
  const log = createLogger(
    { service: "test" },
    { destination: { write: (s: string) => lines.push(s) }, level: "debug" },
  );
  return { log, lines, parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
};

test("a field called event can never collide with the message key", () => {
  assert.equal(SAFE_FIELDS.has("event"), false);
  assert.equal(SAFE_FIELDS.has("procedure"), true);
  const { log, lines, parsed } = capture();
  log.warn("trpc.error", { event: "agent.poll", procedure: "agent.poll" });
  assert.equal(lines[0].match(/"event":/g)?.length, 1);
  assert.equal(parsed()[0].event, "trpc.error");
  assert.equal(parsed()[0].procedure, "agent.poll");
  assert.equal(parsed()[0].droppedFields, 1);
});

test("log lines inside a request context carry its trace id and site without passing them", () => {
  const { log, parsed } = capture();
  const tp = newTraceparent();
  withContext({ traceId: traceIdFrom(tp), traceparent: tp, site: "berlin-1" }, () => log.info("inside"));
  log.info("outside");
  const [inside, outside] = parsed();
  assert.equal(inside.traceId, traceIdFrom(tp));
  assert.equal(inside.site, "berlin-1");
  assert.equal(inside.traceparent, undefined);
  assert.equal(outside.traceId, undefined);
});

test("the context survives awaits and nested contexts add to it", async () => {
  const { log, parsed } = capture();
  await withContext({ traceId: "a".repeat(32) }, async () => {
    await new Promise((r) => setTimeout(r, 1));
    await withContext({ site: "lisbon-2" }, async () => log.info("nested"));
  });
  assert.deepEqual([parsed()[0].traceId, parsed()[0].site], ["a".repeat(32), "lisbon-2"]);
});

test("traced passes results and errors through when tracing is off", async () => {
  assert.equal(await traced("x", {}, async () => 42), 42);
  await assert.rejects(
    traced("x", {}, async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
});

test("histogram buckets render in numeric order, cumulative, with +Inf last", async () => {
  const reg = createRegistry();
  const h = reg.histogram("d_seconds", "help", [1, 0.1, 10, 0.5, 0.1]);
  h.observe({ procedure: "sites" }, 0.3);
  h.observe({ procedure: "sites" }, 2);
  const lines = (await reg.render()).split("\n").filter((l) => l.startsWith("d_seconds_bucket"));
  assert.deepEqual(
    lines.map((l) => /le="([^"]+)"/.exec(l)?.[1]),
    ["0.1", "0.5", "1", "10", "+Inf"],
  );
  assert.deepEqual(
    lines.map((l) => Number(l.split(" ").pop())),
    [0, 1, 1, 2, 2],
  );
});

test("metric label values are escaped", async () => {
  const reg = createRegistry();
  reg.counter("c_total", "help").inc({ kind: 'a"b\\c' });
  assert.match(await reg.render(), /c_total\{kind="a\\"b\\\\c"\} 1/);
});

test("the error reporter logs every error but sends only server errors, allowlisted and scrubbed", async () => {
  const { log, parsed } = capture();
  const sent: { url: string; body: string }[] = [];
  const reporter = createErrorReporter({
    log,
    service: "central",
    release: "1.0",
    dsn: "https://key123@errors.example/7",
    send: async (url, init) => {
      sent.push({ url, body: init.body });
    },
  });
  reporter.report(new Error("bad input"), { procedure: "request", status: 400 });
  reporter.report(new Error("no image for max@example.com order 1234567890"), {
    procedure: "sites",
    status: 500,
    ownerName: "Max Muster",
  });
  await shutdown();
  assert.equal(parsed().length, 2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://errors.example/api/7/store/");
  const event = JSON.parse(sent[0].body);
  assert.equal(event.exception.values[0].value, "no image for [email] order [number]");
  assert.deepEqual(Object.keys(event.tags).sort(), ["procedure", "service", "status"]);
  assert.equal(sent[0].body.includes("Max Muster"), false);
});

test("without a DSN the error reporter only logs", () => {
  const { log, parsed } = capture();
  let calls = 0;
  createErrorReporter({
    log,
    service: "central",
    release: "1.0",
    dsn: "",
    send: async () => {
      calls++;
    },
  }).report(new Error("x"));
  assert.equal(calls, 0);
  assert.equal(parsed()[0].event, "error");
});

test("shutdown waits for reports still being sent", async () => {
  const { log } = capture();
  let done = false;
  createErrorReporter({
    log,
    service: "central",
    release: "1.0",
    dsn: "https://k@e.example/1",
    send: () =>
      new Promise((r) =>
        setTimeout(() => {
          done = true;
          r(undefined);
        }, 20),
      ),
  }).report(new Error("x"));
  await shutdown();
  assert.equal(done, true);
});

test("spans keep only allowlisted attributes and join the request's trace", async () => {
  const exporter = new InMemorySpanExporter();
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
  try {
    const tp = newTraceparent();
    let outgoing = "";
    await withContext({ traceparent: tp, traceId: traceIdFrom(tp) }, () =>
      traced("trpc sites", { procedure: "sites", ownerName: "Max", body: { a: 1 } }, async () => {
        outgoing = outgoingTraceparent();
      }),
    );
    const [span] = exporter.getFinishedSpans();
    assert.deepEqual(span.attributes, allowlist({ procedure: "sites" }).kept);
    assert.equal(span.spanContext().traceId, traceIdFrom(tp));
    assert.equal(outgoing, `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`);
  } finally {
    trace.disable();
    context.disable();
  }
});

test("report() records a scrubbed exception on the active span, or on a one-off span when none is live, and nothing for a 4xx or a relayed error", async () => {
  const exporter = new InMemorySpanExporter();
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
  try {
    const reporter = createErrorReporter({ log: capture().log, service: "test", release: "1.0", dsn: "" });
    const err = new Error("no image for max@example.com order 1234567890");
    await assert.rejects(
      traced("job", {}, async () => {
        reporter.report(err);
        throw err;
      }),
    );
    reporter.report(err);
    context.with(await traced("ended", {}, async () => context.active()), () => reporter.report(err));
    await traced("ok", {}, async () => reporter.report(new Error("bad input max@example.com"), { status: 400 }));
    reporter.report(new Error("not found"), { status: 404 });
    const relayedLog = capture();
    createErrorReporter({ log: relayedLog.log, service: "site", release: "1.0", dsn: "", relayed: true }).report(err);
    const spans = exporter.getFinishedSpans();
    assert.deepEqual(
      spans.map((s) => [s.name, s.status.code, s.events.length]),
      [
        ["job", SpanStatusCode.ERROR, 1],
        ["error", SpanStatusCode.ERROR, 1],
        ["ended", SpanStatusCode.UNSET, 0],
        ["error", SpanStatusCode.ERROR, 1],
        ["ok", SpanStatusCode.UNSET, 0],
      ],
    );
    assert.deepEqual(relayedLog.lines, []);
    for (const {
      events: [event],
    } of spans.filter((s) => s.events.length)) {
      assert.equal(event.name, "exception");
      assert.equal(event.attributes?.["exception.message"], "no image for [email] order [number]");
      assert.match(
        String(event.attributes?.["exception.stacktrace"]),
        /^Error: no image for \[email\] order \[number\]\n {4}at /,
      );
      assert.doesNotMatch(String(event.attributes?.["exception.stacktrace"]), /max@site|1234567890/);
    }
  } finally {
    trace.disable();
    context.disable();
  }
});

test.each([
  ["thrown error", "throw err"],
  ["rejected promise", "void Promise.reject(err)"],
])("an uncaught %s is logged, flushed, then exits 1", (_, fail) => {
  const src = new URL("../src/index.ts", import.meta.url).pathname;
  const script = `import { createErrorReporter, createLogger, exitOnUncaught, onShutdown } from ${JSON.stringify(src)};
exitOnUncaught(createErrorReporter({ log: createLogger({ service: "t" }), service: "t", release: "1", dsn: "" }));
onShutdown(async () => console.log("flushed"));
const err = new Error("loop failed");
setTimeout(() => { ${fail}; });`;
  const run = spawnSync("bun", ["-e", script], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /"kind":"uncaught".*"event":"error"}\nflushed/);
});
