import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseKuma } from "../src/kuma.ts";

const text = readFileSync(new URL("./fixtures/kuma-metrics.txt", import.meta.url), "utf8");

test("Kuma's metrics give each site's outside verdict by monitor name, and central's own check", () => {
  const k = parseKuma(text);
  assert.deepEqual(k.sites["berlin-1"], { up: false, uptime1d: 0 });
  assert.equal(k.sites["lisbon-2"].up, true);
  assert.ok(k.sites["lisbon-2"].uptime1d! > 0.99);
  assert.equal(k.central?.up, true);
  assert.ok(k.central!.responseMs! > 0 && k.central!.responseMs! < 1000);
});

test("pending or maintenance is not reported as down, and unknown monitors are ignored", () => {
  const k = parseKuma(
    'monitor_status{monitor_id="9",monitor_name="Site x-1 (push)",monitor_type="push"} 2\nmonitor_status{monitor_id="8",monitor_name="Website",monitor_type="http"} 0\n',
  );
  assert.deepEqual(k.sites, { "x-1": { up: null, uptime1d: null } });
  assert.equal(k.central, null);
});
