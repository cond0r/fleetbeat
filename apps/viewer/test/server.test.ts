import { afterAll, beforeAll, test } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addAnnotation, connect, type Collab } from "../src/collab.ts";
import { TILE_STYLE } from "../shared/image.ts";

const TOKEN = "viewer-secret";
const VIEW_TOKEN = "viewer-view-secret";
const dir = mkdtempSync(join(tmpdir(), "viewer-server-"));
writeFileSync(join(dir, "index.html"), "<!DOCTYPE html>");
let base = "";
let child: ReturnType<typeof spawn>;
const serve = (env: Record<string, string>) =>
  spawn("bun", [new URL("../server/index.ts", import.meta.url).pathname], {
    env: { ...process.env, DB_FILE: join(dir, "collab.sqlite"), DIST: dir, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

beforeAll(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  base = `http://127.0.0.1:${port}`;
  Object.assign(globalThis, { location: { protocol: "http:", host: `127.0.0.1:${port}` } });
  child = serve({ PORT: String(port), VIEWER_TOKEN: TOKEN, VIEWER_VIEW_TOKEN: VIEW_TOKEN });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on("data", (d) => String(d).includes("viewer.started") && resolve());
    child.once("exit", (code) => reject(new Error(`viewer exited ${code}`)));
  });
});

afterAll(() => {
  child?.kill();
  rmSync(dir, { recursive: true, force: true });
});

test("tile URLs carry the render style, so a new look never reuses year-long cached tiles", async () => {
  const fresh = await fetch(`${base}/tiles/v${TILE_STYLE}/0/0_0.svg`);
  assert.equal(fresh.status, 200);
  assert.equal((await fetch(`${base}/tiles/v${TILE_STYLE - 1}/0/0_0.svg`)).status, 404);
  assert.equal((await fetch(`${base}/tiles/0/0_0.svg`)).status, 404);
});

test("viewer responses carry security headers", async () => {
  const res = await fetch(`${base}/`);
  await res.arrayBuffer();
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
});

test.each([
  ["missing", { VIEWER_TOKEN: TOKEN }, /VIEWER_VIEW_TOKEN is required/],
  ["empty", { VIEWER_TOKEN: TOKEN, VIEWER_VIEW_TOKEN: "" }, /VIEWER_VIEW_TOKEN is required/],
  [
    "equal to the edit token",
    { VIEWER_TOKEN: TOKEN, VIEWER_VIEW_TOKEN: TOKEN },
    /VIEWER_VIEW_TOKEN must differ from VIEWER_TOKEN/,
  ],
])("the viewer refuses to start with the view token %s", async (_, env, message) => {
  const server = serve({ PORT: "0", ...env });
  let stderr = "";
  server.stderr?.on("data", (d) => {
    stderr += d;
  });
  const [code] = await once(server, "close").finally(() => server.kill());
  assert.notEqual(code, 0);
  assert.match(stderr, message);
});

test.each([
  [TOKEN, 200],
  [VIEW_TOKEN, 200],
  ["", 401],
  ["wrong", 401],
])("detections and region stats with token %j answer %i", async (token, status) => {
  for (const path of ["/api/region", "/api/detections"]) {
    const res = await fetch(`${base}${path}?x=0&y=0&w=10&h=10`, { headers: { authorization: `Bearer ${token}` } });
    await res.arrayBuffer();
    assert.equal(res.status, status, path);
  }
});

const signIn = async (token: string) => {
  const res = await fetch(`${base}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const { sid = "" } = JSON.parse((await res.text()) || "{}") as { sid?: string };
  return { status: res.status, sid, cookie: res.headers.get("set-cookie") ?? "" };
};
const room = async (sid: string, cookie: string) => {
  class CookieSocket extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, { protocols, headers: { cookie } } as never);
    }
  }
  const c = connect({ name: "T", surveyId: "survey-2026-0007", sid }, () => {}, CookieSocket);
  await new Promise((resolve) => c.provider.on("synced", resolve));
  return c;
};
const enter = async (token: string) => {
  const { sid, cookie } = await signIn(token);
  return room(sid, cookie.split(";")[0]);
};
const statusOf = async (path: string, headers: Record<string, string>, method = "GET") => {
  const res = await fetch(`${base}${path}?x=0&y=0&w=10&h=10`, { method, headers });
  await res.arrayBuffer();
  return [res.status, res.headers.get("set-cookie")];
};

test.each([
  [TOKEN, 200],
  [VIEW_TOKEN, 200],
  ["wrong", 401],
  ["", 401],
])(
  "joining with token %j answers %i, and only a valid token comes back as an HttpOnly cookie for that tab",
  async (token, status) => {
    const res = await signIn(token);
    assert.equal(res.status, status);
    if (status !== 200) return assert.deepEqual([res.sid, res.cookie], ["", ""]);
    assert.ok(res.cookie.startsWith(`sv-${res.sid}=`), res.cookie);
    for (const attr of ["HttpOnly", "SameSite=Strict", "Path=/"]) assert.ok(res.cookie.includes(attr), attr);
  },
);

test("two tabs in one browser keep their own role and access, and leaving one keeps the other", async () => {
  const jar = new Map<string, string>();
  const keep = (setCookie: string) => {
    const [name, value] = setCookie.split(";")[0].split("=");
    if (setCookie.includes("Max-Age=0")) jar.delete(name);
    else jar.set(name, value);
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const [a, b] = [await signIn(TOKEN), await signIn(VIEW_TOKEN)];
  for (const s of [a, b]) keep(s.cookie);
  const tabA = await room(a.sid, cookie());
  assert.equal(tabA.provider.authorizedScope, "read-write");
  tabA.provider.destroy();
  const [left, cleared] = await statusOf("/api/session", { cookie: cookie(), "x-sv-session": b.sid }, "DELETE");
  assert.equal(left, 204);
  keep(String(cleared));
  for (const path of ["/api/region", "/api/detections"]) {
    const tab = async (sid: string) => (await statusOf(path, { cookie: cookie(), "x-sv-session": sid }))[0];
    assert.deepEqual([await tab(a.sid), await tab(b.sid)], [200, 401], path);
  }
});

test.each(["", "../x", "0".repeat(31), "a; Domain=evil.example", "A".repeat(32)])(
  "a session id %j that the server did not issue opens nothing and clears nothing",
  async (sid) => {
    const { cookie } = await signIn(TOKEN);
    const headers = { cookie: cookie.split(";")[0], "x-sv-session": sid };
    assert.deepEqual(await statusOf("/api/detections", headers), [401, null]);
    assert.deepEqual(await statusOf("/api/session", headers, "DELETE"), [400, null]);
  },
);

test("a room without the cookie is refused", async () => {
  const denied = await new Promise<boolean>((resolve) => {
    const c = connect({ name: "T", surveyId: "survey-2026-0007", sid: "" }, () => resolve(true));
    c.provider.on("synced", () => resolve(false));
  });
  assert.equal(denied, true);
});

test("a view token cannot change the document even when the client asks to edit", async () => {
  const editor: Collab = await enter(TOKEN),
    viewer: Collab = await enter(VIEW_TOKEN);
  assert.deepEqual([editor.provider.authorizedScope, viewer.provider.authorizedScope], ["read-write", "readonly"]);
  addAnnotation(viewer, { x: 0, y: 0, w: 1, h: 1, label: "forged", author: "T", color: "#000" });
  const seen = new Promise<void>((resolve) =>
    editor.provider.awareness?.on("change", () => {
      if ([...(editor.provider.awareness?.getStates().values() ?? [])].some((s) => s.done)) resolve();
    }),
  );
  viewer.provider.setAwarenessField("done", true);
  await seen;
  assert.equal(editor.annotations.length, 0);
  for (const c of [editor, viewer]) c.provider.destroy();
});

test("the role peers see comes from the token, not from what the client claims", async () => {
  const editor: Collab = await enter(TOKEN),
    viewer: Collab = await enter(VIEW_TOKEN);
  const role = () =>
    [...(editor.provider.awareness?.getStates().values() ?? [])].find((s) => s.user?.color === "#000")?.user?.role;
  const seen = new Promise<void>((resolve) => editor.provider.awareness?.on("change", () => role() && resolve()));
  viewer.provider.setAwarenessField("user", { name: "T", color: "#000", role: "edit" });
  await seen;
  assert.equal(role(), "view");
  for (const c of [editor, viewer]) c.provider.destroy();
});
