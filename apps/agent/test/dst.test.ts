import { afterAll, test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openOutbox, type Item } from "../src/outbox.ts";

const dir = mkdtempSync(join(tmpdir(), "agent-dst-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class BadRequest extends Error {}

async function runSeed(seed: number) {
  const rand = mulberry32(seed);
  const dbPath = join(dir, `seed-${seed}.sqlite`);
  let outbox = openOutbox(dbPath, 10 * 1024 * 1024, 24 * 3600_000, () => {});

  const stored = new Set<string>();
  let linkUp = true;
  let now = Date.parse("2026-12-06T00:00:00Z");

  const validSent = new Set<string>();
  let poisonInjected = 0;

  const centralSync = async (items: Item[]) => {
    if (!linkUp) throw new Error("ECONNRESET");
    for (const item of items) {
      const parsed = JSON.parse(item.body) as { poison?: boolean };
      if (parsed.poison) throw new BadRequest("invalid heartbeat");
    }
    for (const item of items) stored.add(`${outbox.stream}:${item.seq}`);
    if (rand() < 0.2) throw new Error("ETIMEDOUT after commit");
  };

  const syncOnce = async () => {
    try {
      await outbox.push(centralSync, (err) => err instanceof BadRequest, 25);
    } catch {}
  };

  for (let tick = 0; tick < 100; tick++) {
    now += 15_000;

    if (rand() < 0.08) linkUp = !linkUp;

    if (rand() < 0.05) {
      outbox.close();
      outbox = openOutbox(dbPath, 10 * 1024 * 1024, 24 * 3600_000, () => {});
    }

    const status = rand() < 0.15 ? "degraded" : "ok";
    if (rand() < 0.05) {
      poisonInjected++;
      outbox.add("heartbeat", "agent", JSON.stringify({ poison: true }), new Date(now));
    } else {
      outbox.add("heartbeat", "agent", JSON.stringify({ status }), new Date(now));
      const items = outbox.next(500);
      const newest = items.at(-1)!;
      validSent.add(`${outbox.stream}:${newest.seq}`);
    }

    if (linkUp) await syncOnce();
  }

  linkUp = true;
  for (let i = 0; i < 10 && outbox.size().count > 0; i++) await syncOnce();
  const remaining = outbox.size().count;
  outbox.close();

  assert.equal(remaining, 0, `seed=${seed}: outbox did not drain`);
  assert.equal(stored.size, validSent.size, `seed=${seed}: lost or duplicated heartbeats (poison=${poisonInjected})`);
  for (const key of validSent) assert.ok(stored.has(key), `seed=${seed}: missing heartbeat ${key}`);
}

test("deterministic simulation: 10 seeded fault timelines preserve delivery, idempotency and poison-pill invariants", async () => {
  for (let seed = 1; seed <= 10; seed++) await runSeed(seed);
}, 15_000);
