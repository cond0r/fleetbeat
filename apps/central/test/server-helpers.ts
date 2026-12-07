import { vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const METRICS_TOKEN = "metrics-secret";
const web = mkdtempSync(join(tmpdir(), "central-web-"));
writeFileSync(join(web, "index.html"), "<!DOCTYPE html>");
export const servers: Server[] = [];

export async function start(env: Record<string, string>) {
  vi.resetModules();
  Object.assign(process.env, { ADMIN_TOKEN: "a".repeat(32), METRICS_TOKEN: "", PORT: "0", WEB_ROOT: web }, env);
  const { server } = await import("../src/server.ts");
  servers.push(server);
  if (!server.listening) await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const call = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${base}${path}`, init);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer", path);
    assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, path);
    await res.arrayBuffer();
    return res.status;
  };
  return Object.assign(call, { base });
}
