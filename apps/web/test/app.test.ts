import { test } from "vite-plus/test";
import assert from "node:assert/strict";

Object.assign(globalThis, {
  location: new URL("http://localhost/"),
  sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
});
const { CheckPill } = await import("../src/components/site-table/cells.tsx");
const { checkText } = await import("../src/components/site-table/cellParts.ts");
const { ToolLinks } = await import("../src/components/dashboard/Dashboard.tsx");
const { GlitchTipIssues } = await import("../src/components/site-detail/Problems.tsx");
const { renderToString } = await import("react-dom/server");
const { createElement } = await import("react");

test("the check tooltip says ok or failing and every field with its unit", () => {
  const rows = [
    [{ ok: true, pct: 42 }, "x ok · used 42 %"],
    [{ ok: false, latencyMs: 120 }, "x failing · latency 120 ms"],
    [{ ok: true, oldestS: 0 }, "x ok · oldest waiting 0 s"],
    [{ ok: false }, "x failing"],
    [{ ok: false, pct: 95, latencyMs: 7, oldestS: 30 }, "x failing · used 95 % · latency 7 ms · oldest waiting 30 s"],
  ] as const;
  for (const [c, text] of rows) assert.equal(checkText("x", c), text);
});

test("a check pill is a focusable button and leads with failing, so the ellipsis cannot hide it", () => {
  const bad = renderToString(createElement(CheckPill, { id: "a", name: "disk", c: { ok: false, pct: 95 } })).replaceAll(
    "<!-- -->",
    "",
  );
  const ok = renderToString(createElement(CheckPill, { id: "a", name: "disk", c: { ok: true, pct: 40 } }));
  assert.match(bad, /^<button[^>]*type="button"/);
  assert.match(bad, /<b>failing<\/b> disk 95%<\/button>$/);
  assert.doesNotMatch(ok, /failing|40%/);
});

test("the site's GlitchTip issues list each issue with its count and release, linked to GlitchTip", () => {
  const issue = {
    id: "2",
    shortId: "SITES-2",
    title: "Error: chaos crash requested",
    culprit: null,
    level: "error",
    count: 3,
    firstSeen: "2026-12-04T09:00:00Z",
    lastSeen: "2026-12-04T10:00:00Z",
    release: "1.4.2",
    url: "https://g.example/sites/issues/2",
  };
  const html = renderToString(
    createElement(GlitchTipIssues, { data: { configured: true, issues: [issue] } }),
  ).replaceAll("<!-- -->", "");
  assert.match(
    html,
    /<a href="https:\/\/g.example\/sites\/issues\/2" target="_blank" rel="noreferrer">Error: chaos crash requested<\/a>/,
  );
  assert.match(html, />3<\/td>/);
  assert.match(html, />1.4.2<\/td>/);
  assert.match(
    renderToString(createElement(GlitchTipIssues, { data: { configured: true, issues: [] } })),
    /No open issues\./,
  );
  assert.match(
    renderToString(createElement(GlitchTipIssues, { data: { configured: true, error: "HTTP 502" } })).replaceAll(
      "<!-- -->",
      "",
    ),
    /Issues unavailable \(HTTP 502\)/,
  );
  assert.equal(renderToString(createElement(GlitchTipIssues, { data: { configured: false } })), "");
});

test("the Tools menu shows without tool links", () =>
  assert.match(renderToString(createElement(ToolLinks)), />Tools</));
