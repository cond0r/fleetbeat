import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { allowlist, newTraceparent, scrub, traceIdFrom, errorFields } from "../src/index.ts";

test("allowlist keeps only safe scalar fields", () => {
  const { kept, dropped } = allowlist({
    site: "berlin-1",
    ownerName: "Max Muster",
    query: "?token=x",
    body: { a: 1 },
    durationMs: 12,
  });
  assert.deepEqual(kept, { site: "berlin-1", durationMs: 12 });
  assert.equal(dropped, 3);
});

test("allowlist drops objects even under a safe key", () => {
  const { kept, dropped } = allowlist({ error: { stack: "x", body: "secret" } });
  assert.deepEqual(kept, {});
  assert.equal(dropped, 1);
});

test("allowlist truncates long strings", () => {
  assert.equal((allowlist({ error: "x".repeat(500) }).kept.error as string).length, 200);
});

test("traceparent round-trips and rejects junk", () => {
  const tp = newTraceparent();
  const id = traceIdFrom(tp);
  assert.match(id ?? "", /^[0-9a-f]{32}$/);
  assert.equal(traceIdFrom(newTraceparent(id)), id);
  assert.equal(traceIdFrom("garbage"), undefined);
  assert.equal(traceIdFrom(`00-${"0".repeat(32)}-${"a".repeat(16)}-01`), undefined);
});

test("scrub removes emails and long numbers", () => {
  assert.equal(
    scrub("sent to max@example.com order 1234567890 id 1234 010180"),
    "sent to [email] order [number] id [number]",
  );
  assert.equal(scrub("retry 3 of 5 took 120ms"), "retry 3 of 5 took 120ms");
  assert.equal(scrub("contact alice@example.com+bob@clinic.at now"), "contact [email][email] now");
});

test("scrub stays linear on a long run with no email in it", () => {
  for (const run of ["a".repeat(200_000), "+a".repeat(100_000)]) {
    const start = performance.now();
    assert.equal(scrub(`${run} x_a@b.com`), `${run} [email]`);
    assert.ok(performance.now() - start < 200, run.slice(0, 2));
  }
});

test("errorFields never serialises the whole error", () => {
  const err = Object.assign(new Error("db down"), { body: "personal data" });
  assert.deepEqual(errorFields(err), { error: "Error: db down" });
});

test("allowlist scrubs kept strings", () => {
  assert.deepEqual(allowlist({ error: "failed for max@example.com order 1234567890" }).kept, {
    error: "failed for [email] order [number]",
  });
});

test("errorFields scrubs the message", () => {
  assert.deepEqual(errorFields(new Error("no person 1234567890 for max@example.com")), {
    error: "Error: no person [number] for [email]",
  });
});

test("ensureTraceparent keeps a valid header and fills a missing one", async () => {
  const { ensureTraceparent } = await import("../src/index.ts");
  const valid = `00-${"a".repeat(32)}-${"b".repeat(16)}-01`;
  assert.equal(ensureTraceparent(valid), valid);
  assert.match(ensureTraceparent(undefined), /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  assert.match(ensureTraceparent("junk"), /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
});
