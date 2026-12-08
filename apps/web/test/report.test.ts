import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { createClientReporter } from "../src/lib/report.ts";

test("browser errors are sent once per message per 10 s, trimmed, and only while signed in", async () => {
  const sent: unknown[] = [];
  let signedIn = false,
    t = 0;
  const report = createClientReporter(
    async (e) => {
      sent.push(e);
    },
    () => signedIn,
    () => t,
  );
  report(new Error("early"), "error");
  assert.equal(sent.length, 0);
  signedIn = true;
  const err = Object.assign(new TypeError("m".repeat(300)), { stack: "s".repeat(5000) });
  report(err, "error");
  report(err, "render");
  t = 10_001;
  report(err, "rejection");
  report("plain string", "rejection");
  assert.deepEqual(
    sent.map((e) => (e as { kind: string }).kind),
    ["error", "rejection", "rejection"],
  );
  assert.deepEqual(sent[0], { name: "TypeError", message: "m".repeat(200), stack: "s".repeat(4000), kind: "error" });
  assert.deepEqual(sent[2], { name: "Error", message: "plain string", stack: undefined, kind: "rejection" });
});
