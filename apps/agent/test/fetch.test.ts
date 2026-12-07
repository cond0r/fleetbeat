import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { timeoutFetch } from "../src/fetch.ts";

const hang = (_url: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));

test("a request to central that hangs fails after the timeout, so sync and poll can retry", async () => {
  const started = Date.now();
  await assert.rejects(timeoutFetch(50, hang)("http://central/trpc"), { name: "TimeoutError" });
  assert.ok(Date.now() - started < 1000);
});

test("the caller's own abort still works next to the timeout", async () => {
  const caller = new AbortController();
  const pending = timeoutFetch(60_000, hang)("http://central/trpc", { signal: caller.signal });
  caller.abort(new Error("stopped"));
  await assert.rejects(pending, /stopped/);
});
