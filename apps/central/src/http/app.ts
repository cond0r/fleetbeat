import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { ensureTraceparent, traceIdFrom, withContext } from "@fleetbeat/telemetry";
import { sameHash } from "../db.ts";
import { adminOf, adminSession } from "../admin-session.ts";
import { hashToken } from "../token.ts";
import { errors, log, registry, reportTrpcError } from "../observe.ts";
import { appRouter } from "../router.ts";
import { bearerOf, MAX_BODY, otlp } from "./otlp.ts";

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};
const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
const securityHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": CSP,
};

type Options = { adminToken: string; webRoot: string; metricsToken?: string };

export function createApp({ adminToken, webRoot, metricsToken }: Options) {
  const adminHash = hashToken(adminToken);
  const isAdmin = (token: string) => sameHash(hashToken(token), adminHash);
  const metricsAuth = metricsToken ? hashToken(metricsToken) : null;
  const app = new Hono<{ Variables: { traceparent: string } }>();

  const contextOf = (req: Request, traceparent: string) => {
    const site = req.headers.get("x-site") ?? undefined;
    const bearer = bearerOf(req);
    const actor = req.headers.get("x-actor")?.slice(0, 40);
    return {
      site,
      siteToken: site ? bearer : undefined,
      ...(site ? { admin: false } : adminOf(req, isAdmin, adminToken, bearer, actor)),
      traceId: traceIdFrom(traceparent)!,
      log,
    };
  };

  app.use(async (c, next) => {
    const traceparent = ensureTraceparent(c.req.header("traceparent"));
    c.set("traceparent", traceparent);
    await withContext({ traceId: traceIdFrom(traceparent), traceparent }, () => next());
    for (const [name, value] of Object.entries(securityHeaders)) c.res.headers.set(name, value);
  });

  app.onError((err, c) => {
    errors.report(err, { procedure: "http" });
    return c.text("internal error", 500);
  });

  app.all("/trpc/*", bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.body(null, 413) }), (c) =>
    fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router: appRouter,
      createContext: () => contextOf(c.req.raw, c.get("traceparent")),
      onError: reportTrpcError(errors),
    }),
  );

  app.all("/otlp/*", (c) => {
    const url = new URL(c.req.url);
    return otlp(c.req.raw, url.pathname + url.search);
  });

  app.all("/api/session", (c) => adminSession(c.req.raw, isAdmin, adminToken));

  app.all("/healthz", (c) => c.text("ok"));

  app.all("/metrics", async (c) => {
    if (!metricsAuth || !sameHash(hashToken(bearerOf(c.req.raw)), metricsAuth)) return c.body(null, 401);
    return c.body(await registry.render(), 200, { "content-type": "text/plain; version=0.0.4" });
  });

  app.all("*", async (c) => {
    const started = performance.now();
    const res = await serveStatic(webRoot, c.req.path);
    log.info("http", { status: res.status, durationMs: Math.round(performance.now() - started) });
    return res;
  });

  return app;
}

async function serveStatic(webRoot: string, pathname: string): Promise<Response> {
  const rel = pathname === "/" || !extname(pathname) ? "index.html" : pathname.replace(/^\/+/, "");
  const file = resolve(webRoot, rel);
  if (file !== webRoot && !file.startsWith(webRoot + sep)) return new Response(null, { status: 400 });
  try {
    const body = await readFile(file);
    return new Response(new Uint8Array(body), {
      headers: { "content-type": types[extname(file)] ?? "application/octet-stream" },
    });
  } catch {
    return new Response("not found", { status: 404 });
  }
}
