import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { Server } from "@hocuspocus/server";
import { connect } from "../src/collab.ts";

test("a refused session reaches the viewer instead of leaving it syncing", async () => {
  const server = new Server({
    port: 0,
    quiet: true,
    stopOnSignals: false,
    onAuthenticate: async () => {
      throw new Error();
    },
  });
  await server.listen();
  Object.assign(globalThis, { location: { protocol: "http:", host: `127.0.0.1:${server.address.port}` } });
  const denied = Promise.withResolvers<void>();
  const c = connect({ name: "Hostile", surveyId: "survey-2026-0142", sid: "" }, denied.resolve);
  await denied.promise;
  assert.equal(c.provider.synced, false);
  c.provider.destroy();
  await server.destroy();
});
