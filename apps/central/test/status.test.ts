import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { siteStatus } from "../src/status.ts";

const now = new Date("2026-12-07T10:00:00Z");
const ago = (s: number) => new Date(now.getTime() - s * 1000);

test("never seen is red", () => assert.equal(siteStatus(null, undefined, now), "red"));
test("fresh and ok is green", () => assert.equal(siteStatus(ago(10), "ok", now), "green"));
test("fresh but degraded is yellow", () => assert.equal(siteStatus(ago(10), "degraded", now), "yellow"));
test("app down is red even with fresh heartbeat", () => assert.equal(siteStatus(ago(10), "down", now), "red"));
test("silent for four missed polls is yellow", () => assert.equal(siteStatus(ago(21), "ok", now), "yellow"));
test("silent for 20 s is still green", () => assert.equal(siteStatus(ago(20), "ok", now), "green"));
test("silent for over 90 s is red", () => assert.equal(siteStatus(ago(91), "ok", now), "red"));
test("silent for 90 s is still yellow", () => assert.equal(siteStatus(ago(90), "ok", now), "yellow"));
