import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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

function readCookie(req: Request, name: string): string {
  const pair = (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${name}=`)) ?? "";
  try {
    return decodeURIComponent(pair.slice(name.length + 1));
  } catch {
    return "";
  }
}

function cookie(req: Request, name: string, value: string, age: string) {
  const https = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  return `${name}=${value}${age}; HttpOnly; SameSite=Strict; Path=/${https ? "; Secure" : ""}`;
}

function sessionOf(req: Request, secret: string): Session | null {
  return verifySession(readCookie(req, COOKIE), secret);
}

export function adminOf(
  req: Request,
  isAdmin: (token: string) => boolean,
  secret: string,
  bearer: string,
  headerActor: string | undefined,
): { actor?: string; admin: boolean } {
  if (bearer) return { actor: headerActor, admin: isAdmin(bearer) };
  const session = sessionOf(req, secret);
  return { actor: session?.actor, admin: session !== null && sameStr(req.headers.get("x-session") ?? "", session.sid) };
}

async function bodyIn(req: Request): Promise<{ token: string; actor?: unknown }> {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of req.body ?? []) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > MAX_BODY) return { token: "" };
  }
  try {
    const body = JSON.parse(text) as { token?: unknown; actor?: unknown } | null;
    return { token: typeof body?.token === "string" ? body.token : "", actor: body?.actor };
  } catch {
    return { token: "" };
  }
}

function headersOf(cookies: string[]) {
  const headers = new Headers({ "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return headers;
}
const empty = (status: number, cookies: string[] = []) => new Response(null, { status, headers: headersOf(cookies) });
const json = (body: Session, cookies: string[] = []) => {
  const headers = headersOf(cookies);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status: 200, headers });
};

export async function adminSession(
  req: Request,
  isAdmin: (token: string) => boolean,
  secret: string,
): Promise<Response> {
  if (req.method === "DELETE")
    return empty(204, [cookie(req, COOKIE, "", CLEAR), cookie(req, LEGACY_ACTOR_COOKIE, "", CLEAR)]);
  if (req.method === "GET") {
    const session = sessionOf(req, secret);
    return session ? json(session) : empty(401);
  }
  if (req.method !== "POST") return empty(405);
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return empty(415);
  const { token, actor } = await bodyIn(req);
  const named = Actor.safeParse(actor);
  if (!named.success) return empty(400);
  if (!token || !isAdmin(token)) return empty(401);
  const session = { sid: randomBytes(16).toString("hex"), actor: named.data };
  return json(session, [cookie(req, COOKIE, signSession(session, secret), MAX_AGE)]);
}
