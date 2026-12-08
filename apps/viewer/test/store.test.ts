import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { store } from "../server/store.ts";

test("a stored document survives a new store on the same file", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "viewer-")), "collab.sqlite");
  const doc = new Y.Doc();
  doc.getArray("annotations").push(["region"]);
  const state = Buffer.from(Y.encodeStateAsUpdate(doc));
  await store(file).configuration.store!({ documentName: "survey-2026-0142", state } as never);
  const loaded = await store(file).configuration.fetch!({ documentName: "survey-2026-0142" } as never);
  const copy = new Y.Doc();
  Y.applyUpdate(copy, loaded!);
  assert.deepEqual(copy.getArray("annotations").toArray(), ["region"]);
  assert.equal(await store(file).configuration.fetch!({ documentName: "survey-2026-9999" } as never), null);
});
