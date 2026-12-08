import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vite-plus/test";
import { dbWritable } from "../src/db-check.ts";

test("a probe that can be written and synced is writable", async () => {
  const probe = join(await mkdtemp(join(tmpdir(), "db-check-")), ".write-probe");
  assert.equal(await dbWritable(probe), true);
  assert.equal((await stat(probe)).size, 4096);
});

test.skipIf(!existsSync("/dev/full"))("a full disk is not writable, even with write permission", async () => {
  assert.equal(await dbWritable("/dev/full"), false);
});
