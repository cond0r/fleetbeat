import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { parseIssues, readSiteIssues } from "../src/glitchtip.ts";

const row = {
  id: "2",
  shortId: "SITES-2",
  title: "Error: chaos crash requested",
  culprit: "crash(server.ts)",
  level: "error",
  count: "3",
  firstSeen: "2026-12-04T09:00:00Z",
  lastSeen: "2026-12-04T10:00:00Z",
  lastRelease: { version: "1.4.2" },
  permalink: "https://glitchtip.example/sites/issues/2",
};

test("GlitchTip issues become rows with a count, release and a link to the issue", () => {
  assert.deepEqual(parseIssues([row]), [
    {
      id: "2",
      shortId: "SITES-2",
      title: "Error: chaos crash requested",
      culprit: "crash(server.ts)",
      level: "error",
      count: 3,
      firstSeen: "2026-12-04T09:00:00Z",
      lastSeen: "2026-12-04T10:00:00Z",
      release: "1.4.2",
      url: "https://glitchtip.example/sites/issues/2",
    },
  ]);
});

test("an issue link that is not http(s) is dropped, and a missing release is null", () => {
  const [i] = parseIssues([{ ...row, permalink: "javascript:alert(1)", lastRelease: null }]);
  assert.equal(i.url, null);
  assert.equal(i.release, null);
});

test("central asks GlitchTip for the site's unresolved issues with its API token", async () => {
  const calls: { url: string; auth: string | null }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify([row]), { status: 200 });
  }) as typeof fetch;
  const r = await readSiteIssues("berlin-1", { url: "http://glitchtip:8000/", token: "tok", org: "sites", fetchFn });
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, "http://glitchtip:8000/api/0/organizations/sites/issues/");
  assert.equal(u.searchParams.get("query"), "is:unresolved site:berlin-1");
  assert.equal(calls[0].auth, "Bearer tok");
  assert.ok(r.configured && "issues" in r && r.issues);
  assert.equal(r.issues[0].count, 3);
});

test("without a GlitchTip URL or token the site shows not configured, and a failing GlitchTip an error", async () => {
  assert.deepEqual(await readSiteIssues("berlin-1", { url: "", token: "tok", org: "sites" }), { configured: false });
  const down = (async () => new Response("no", { status: 502 })) as unknown as typeof fetch;
  assert.deepEqual(await readSiteIssues("berlin-1", { url: "http://g", token: "tok", org: "sites", fetchFn: down }), {
    configured: true,
    error: "HTTP 502",
  });
  const gone = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;
  assert.deepEqual(await readSiteIssues("berlin-1", { url: "http://g", token: "tok", org: "sites", fetchFn: gone }), {
    configured: true,
    error: "ECONNREFUSED",
  });
});
