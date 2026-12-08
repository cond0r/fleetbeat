import { readFile } from "node:fs/promises";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { extname, resolve, sep } from "node:path";
import { Hocuspocus } from "@hocuspocus/server";
import { store } from "./store.ts";
import { createLogger } from "@fleetbeat/telemetry";
import { detectionsIn, countDetectionsIn, HEIGHT, MAX_LEVEL, renderTile, TILE, WIDTH } from "./image.ts";
import { GSD, TILE_STYLE } from "../shared/image.ts";

const PORT = Number(process.env.PORT ?? 8710);
const log = createLogger({ service: "viewer", release: process.env.RELEASE ?? "dev" });
const TOKEN = process.env.VIEWER_TOKEN ?? "";
if (!TOKEN) throw new Error("VIEWER_TOKEN is required");
const VIEW_TOKEN = process.env.VIEWER_VIEW_TOKEN ?? "";
if (!VIEW_TOKEN) throw new Error("VIEWER_VIEW_TOKEN is required");
if (VIEW_TOKEN === TOKEN) throw new Error("VIEWER_VIEW_TOKEN must differ from VIEWER_TOKEN");
const DIST = resolve(process.env.DIST ?? new URL("../dist", import.meta.url).pathname);
const DOC_NAME = /^survey-[0-9]{4}-[0-9]{4}$/;
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

const digest = (s: string) => createHash("sha256").update(s).digest();
const roleOf = (t: string) => {
  const edit = timingSafeEqual(digest(t), digest(TOKEN)),
    view = timingSafeEqual(digest(t), digest(VIEW_TOKEN));
  return edit ? "edit" : view ? "view" : null;
};
const SESSION_KEY = createHmac("sha256", TOKEN).update(VIEW_TOKEN).update("sv-session-v1").digest();
const SESSION_MAX_AGE_S = 43200;
const sameStr = (a: string, b: string) => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};
const signRole = (sid: string, role: "edit" | "view") => {
  const exp = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_S;
  const body = `${sid}.${role}.${exp}`;
  const sig = createHmac("sha256", SESSION_KEY).update(body).digest("base64url");
  return `${body}.${sig}`;
};
const verifyCookieRole = (raw: string, sid: string): "edit" | "view" | null => {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const [tokenSid, role, expStr, sig] = parts;
  if (tokenSid !== sid || (role !== "edit" && role !== "view")) return null;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return null;
  const expected = createHmac("sha256", SESSION_KEY).update(`${tokenSid}.${role}.${expStr}`).digest("base64url");
  return sameStr(sig, expected) ? role : null;
};
const SID = /^[0-9a-f]{32}$/;
const cookieRole = (headers: Headers, sid: string | null) => {
  if (!sid || !SID.test(sid)) return null;
  const pair = (headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`sv-${sid}=`)) ?? "";
  try {
    return verifyCookieRole(decodeURIComponent(pair.slice(sid.length + 4)), sid);
  } catch {
    return null;
  }
};
const requestRole = (headers: Headers) => {
  const bearer = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  return bearer ? roleOf(bearer) : cookieRole(headers, headers.get("x-sv-session"));
};
const authed = (request: Request) => requestRole(request.headers) !== null;
const sessionCookie = (request: Request, sid: string, value: string, extra = `; Max-Age=${SESSION_MAX_AGE_S}`) => {
  const https = new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
  return `sv-${sid}=${value}; HttpOnly; SameSite=Strict; Path=/${extra}${https ? "; Secure" : ""}`;
};

async function session(request: Request): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (request.method === "DELETE") {
    const sid = request.headers.get("x-sv-session") ?? "";
    if (!SID.test(sid)) return new Response(null, { status: 400, headers });
    const cleared = sessionCookie(request, sid, "", "; Max-Age=0");
    return new Response(null, { status: 204, headers: { ...headers, "set-cookie": cleared } });
  }
  if (request.method !== "POST") return send(405, "text/plain", "method not allowed");
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const role = roleOf(token);
  if (!role) {
    log.warn("auth.refused", { code: "bad_token" });
    return new Response(null, { status: 401, headers });
  }
  const sid = randomBytes(16).toString("hex");
  const cookie = sessionCookie(request, sid, signRole(sid, role));
  return new Response(JSON.stringify({ sid }), {
    headers: { ...headers, "content-type": "application/json", "set-cookie": cookie },
  });
}

const COMPRESSIBLE = /^(text\/|image\/svg|application\/(json|javascript))/;
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const secure = (res: Response) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.headers.set(name, value);
  return res;
};

function send(status: number, type: string, body: string | Buffer, cache = "no-store", accept = ""): Response {
  const headers: Record<string, string> = { "content-type": type, "cache-control": cache, vary: "accept-encoding" };
  let out = typeof body === "string" ? Buffer.from(body) : body;
  if (COMPRESSIBLE.test(type) && out.length > 512) {
    if (/\bzstd\b/.test(accept)) {
      out = zstdCompressSync(out);
      headers["content-encoding"] = "zstd";
    } else if (/\bgzip\b/.test(accept)) {
      out = gzipSync(out, { level: 6 });
      headers["content-encoding"] = "gzip";
    }
  }
  return new Response(new Uint8Array(out), { status, headers });
}

const hocuspocus = new Hocuspocus({
  quiet: true,
  extensions: [store(process.env.DB_FILE ?? "collab.sqlite")],

  async onAuthenticate({ token, documentName, requestHeaders, requestParameters, connectionConfig }) {
    const role = cookieRole(requestHeaders, requestParameters.get("sid")) || (token ? roleOf(token) : null);
    if (!role) {
      log.warn("auth.refused", { code: "bad_token" });
      throw new Error();
    }
    if (!DOC_NAME.test(documentName)) {
      log.warn("auth.refused", { code: "unknown_document" });
      throw new Error();
    }
    connectionConfig.readOnly = role === "view";
    return { name: (requestParameters.get("name") ?? "guest").slice(0, 30), role };
  },

  async beforeHandleAwareness({ context, states }) {
    for (const state of states.values())
      if (state.user && typeof state.user === "object") state.user.role = context?.role ?? "view";
  },

  async connected({ instance }) {
    log.info("collab.connected", { count: instance.getConnectionsCount() });
  },

  async onDisconnect({ instance }) {
    log.info("collab.disconnected", { count: instance.getConnectionsCount() });
  },
});

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const accept = request.headers.get("accept-encoding") ?? "";
  const tile = /^\/tiles\/v(\d+)\/(\d+)\/(\d+)_(\d+)\.svg$/.exec(url.pathname);
  if (tile) {
    const svg = Number(tile[1]) === TILE_STYLE && renderTile(Number(tile[2]), Number(tile[3]), Number(tile[4]));
    return svg
      ? send(200, "image/svg+xml", svg, "public, max-age=31536000, immutable", accept)
      : send(404, "text/plain", "no tile");
  }
  if (url.pathname === "/api/image") {
    return send(
      200,
      "application/json",
      JSON.stringify({ width: WIDTH, height: HEIGHT, tileSize: TILE, maxLevel: MAX_LEVEL, gsd: GSD }),
      "public, max-age=3600",
    );
  }
  if (url.pathname === "/api/session") return session(request);
  if (url.pathname === "/api/detections") {
    if (!authed(request)) return send(401, "text/plain", "unauthorized");
    const [x, y, w, h] = ["x", "y", "w", "h"].map((k) => Number(url.searchParams.get(k)));
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return send(400, "text/plain", "x, y, w, h required");
    const { detections, truncated } = detectionsIn(x, y, w, h);
    const flat = new Float32Array(detections.length * 4);
    detections.forEach((c, i) => flat.set([c.x, c.y, c.r, c.kind], i * 4));
    return new Response(flat.buffer, {
      headers: {
        "content-type": "application/octet-stream",
        "x-truncated": String(truncated),
        "x-count": String(detections.length),
        "cache-control": "private, max-age=3600",
      },
    });
  }
  if (url.pathname === "/api/region") {
    if (!authed(request)) return send(401, "text/plain", "unauthorized");
    const [x, y, w, h] = ["x", "y", "w", "h"].map((k) => Number(url.searchParams.get(k)));
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return send(400, "text/plain", "x, y, w, h required");
    const cw = Math.max(0, Math.min(WIDTH, x + w) - Math.max(0, x));
    const ch = Math.max(0, Math.min(HEIGHT, y + h) - Math.max(0, y));
    if (cw * ch > 256_000_000) return send(400, "text/plain", "region too large");
    return send(
      200,
      "application/json",
      JSON.stringify(countDetectionsIn(x, y, w, h)),
      "private, max-age=3600",
      accept,
    );
  }
  if (url.pathname === "/healthz") return send(200, "text/plain", "ok");
  const rel = url.pathname === "/" || !extname(url.pathname) ? "index.html" : url.pathname.replace(/^\/+/, "");
  const file = resolve(DIST, rel);
  if (file !== DIST && !file.startsWith(DIST + sep)) return send(400, "text/plain", "bad path");
  try {
    const body = await readFile(file);
    return send(
      200,
      types[extname(file)] ?? "application/octet-stream",
      body,
      file.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      accept,
    );
  } catch {
    return send(404, "text/plain", "not found");
  }
}

Bun.serve<{ request: Request; conn?: ReturnType<Hocuspocus["handleConnection"]> }>({
  port: PORT,
  hostname: process.env.HOST ?? "127.0.0.1",
  fetch(request, server) {
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      return server.upgrade(request, { data: { request } })
        ? undefined
        : secure(send(400, "text/plain", "upgrade failed"));
    }
    return handle(request).then(secure);
  },
  websocket: {
    maxPayloadLength: 2 * 1024 * 1024,
    open(ws) {
      ws.data.conn = hocuspocus.handleConnection(ws, ws.data.request);
    },
    message(ws, message) {
      ws.data.conn?.handleMessage(
        typeof message === "string" ? new TextEncoder().encode(message) : new Uint8Array(message),
      );
    },
    pong(ws) {
      ws.data.conn?.touch();
    },
    close(ws, code, reason) {
      ws.data.conn?.handleClose({ code, reason } as CloseEvent);
    },
  },
});
log.info("viewer.started", { port: PORT });
