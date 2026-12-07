import assert from "node:assert/strict";
import { db, it, site, useDb } from "./helpers.ts";

useDb("router_sites");

it("a command poll counts as contact, so a site with nothing to sync stays fresh", async () => {
  await db.sql`UPDATE sites SET last_seen = now() - interval '10 minutes' WHERE id = 'a'`;
  await site("a", "tok-a").agent.poll();
  const [{ last_seen }] = await db.sql<{ last_seen: Date }[]>`SELECT last_seen FROM sites WHERE id = 'a'`;
  assert.ok(Date.now() - last_seen.getTime() < 5_000);
});

it("migrate drops the old site_logs table on a database that still has it", async () => {
  await db.sql`CREATE TABLE IF NOT EXISTS site_logs (site_id text)`;
  await db.migrate();
  const [{ t }] = await db.sql<{ t: string | null }[]>`SELECT to_regclass('site_logs') AS t`;
  assert.equal(t, null);
});
