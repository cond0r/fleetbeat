import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";

const COOKIE = "fb-admin";
const LEGACY_ACTOR_COOKIE = "fb-admin-actor";
const MAX_AGE_S = 43200;
const MAX_AGE = `; Max-Age=${MAX_AGE_S}`;
const CLEAR = "; Max-Age=0";
const MAX_BODY = 4096;
const Actor = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((s) => !/[\uD800-\uDFFF]/u.test(s));
const SID = /^[0-9a-f]{32}$/;

type Session = { sid: string; actor: string };
type SignedPayload = Session & { exp: number };

const sameStr = (a: string, b: string) => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

const sessionKey = (secret: string) => createHmac("sha256", secret).update("fb-admin-session-v1").digest();

function signSession(session: Session, secret: string): string {
  const payload: SignedPayload = { ...session, exp: Math.floor(Date.now() / 1000) + MAX_AGE_S };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", sessionKey(secret)).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function verifySession(raw: string, secret: string): Session | null {
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot !== raw.lastIndexOf(".")) return null;
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expected = createHmac("sha256", sessionKey(secret)).update(body).digest("base64url");
  if (!sameStr(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<SignedPayload>;
    if (typeof parsed.sid !== "string" || !SID.test(parsed.sid)) return null;
    if (typeof parsed.exp !== "number" || parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    const named = Actor.safeParse(parsed.actor);
    return named.success ? { sid: parsed.sid, actor: named.data } : null;
  } catch {
    return null;
  }
}

function readCookie(req: IncomingMessage, name: string): string {
  const pair = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${name}=`)) ?? "";
  try {
    return decodeURIComponent(pair.slice(name.length + 1));
  } catch {
    return "";
  }
}

function cookie(req: IncomingMessage, name: string, value: string, age: string) {
  const tls = "encrypted" in req.socket && req.socket.encrypted === true;
  const https = tls || req.headers["x-forwarded-proto"] === "https";
  return `${name}=${value}${age}; HttpOnly; SameSite=Strict; Path=/${https ? "; Secure" : ""}`;
}

function sessionOf(req: IncomingMessage, secret: string): Session | null {
  return verifySession(readCookie(req, COOKIE), secret);
}

export function adminOf(
  req: IncomingMessage,
  isAdmin: (token: string) => boolean,
  secret: string,
  bearer: string,
  headerActor: string | undefined,
): { actor?: string; admin: boolean } {
  if (bearer) return { actor: headerActor, admin: isAdmin(bearer) };
  const session = sessionOf(req, secret);
  const headerSid = typeof req.headers["x-session"] === "string" ? req.headers["x-session"] : "";
  return { actor: session?.actor, admin: session !== null && sameStr(headerSid, session.sid) };
}

async function bodyIn(req: IncomingMessage): Promise<{ token: string; actor?: unknown }> {
  let text = "";
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > MAX_BODY) return { token: "" };
  }
  try {
    const body = JSON.parse(text) as { token?: unknown; actor?: unknown } | null;
    return { token: typeof body?.token === "string" ? body.token : "", actor: body?.actor };
  } catch {
    return { token: "" };
  }
}

const json = (res: ServerResponse, body: Session, cookies: string[] = []) =>
  res.writeHead(200, { "content-type": "application/json", "set-cookie": cookies }).end(JSON.stringify(body));

export async function adminSession(
  req: IncomingMessage,
  res: ServerResponse,
  isAdmin: (token: string) => boolean,
  secret: string,
) {
  res.setHeader("cache-control", "no-store");
  if (req.method === "DELETE") {
    res
      .writeHead(204, { "set-cookie": [cookie(req, COOKIE, "", CLEAR), cookie(req, LEGACY_ACTOR_COOKIE, "", CLEAR)] })
      .end();
    return;
  }
  if (req.method === "GET") {
    const session = sessionOf(req, secret);
    if (session) json(res, session);
    else res.writeHead(401).end();
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return;
  }
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    res.writeHead(415).end();
    return;
  }
  const { token, actor } = await bodyIn(req);
  const named = Actor.safeParse(actor);
  if (!named.success) {
    res.writeHead(400).end();
    return;
  }
  if (!token || !isAdmin(token)) {
    res.writeHead(401).end();
    return;
  }
  const session = { sid: randomBytes(16).toString("hex"), actor: named.data };
  json(res, session, [cookie(req, COOKIE, signSession(session, secret), MAX_AGE)]);
}
