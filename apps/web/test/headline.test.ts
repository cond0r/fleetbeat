import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { headline } from "../src/lib/headline.ts";

test("the headline states the fleet's finding: healthy, or how many sites need attention", () => {
  const rows = [
    [{ green: 0, yellow: 0, red: 0 }, "Fleet"],
    [{ green: 1, yellow: 0, red: 0 }, "The site is healthy"],
    [{ green: 3, yellow: 0, red: 0 }, "All 3 sites healthy"],
    [{ green: 2, yellow: 1, red: 0 }, "1 site needs attention"],
    [{ green: 0, yellow: 1, red: 2 }, "3 sites need attention"],
  ] as const;
  for (const [c, text] of rows) assert.equal(headline(c), text);
});

test("sites that are up now but had degraded or down heartbeats in the strip make the headline say they are unsteady", () => {
  const ok = { green: 2, yellow: 0, red: 0 };
  assert.equal(headline(ok, 2), "2 sites unsteady in the last 12 min");
  assert.equal(headline(ok, 1), "1 site unsteady in the last 12 min");
  assert.equal(headline(ok, 0), "All 2 sites healthy");
  assert.equal(headline({ green: 1, yellow: 1, red: 0 }, 2), "1 site needs attention");
});
