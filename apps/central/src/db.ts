import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { hashToken } from "./token.ts";

const DEFAULT_URL = "postgres://postgres:postgres@localhost:5432/watch";

export const sql = postgres(process.env.DATABASE_URL ?? DEFAULT_URL, { max: 5, onnotice: () => {} });

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function verifySite(id: string | undefined, token: string | undefined): Promise<boolean> {
  if (!id || !token) return false;
  const [row] = await sql<{ token_hash: string }[]>`SELECT token_hash FROM sites WHERE id = ${id}`;
  return !!row && sameHash(row.token_hash, hashToken(token));
}

export async function migrate(): Promise<void> {
  await sql.unsafe(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
}

export async function seedSites(spec: string | undefined): Promise<void> {
  const entries = (spec ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const [id, name, token] = entry.split(":");
    if (!id || !name || !token) throw new Error(`SITES entry must be id:name:token, got "${entry}"`);
    await sql`INSERT INTO sites (id, name, token_hash) VALUES (${id}, ${name}, ${hashToken(token)})
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, token_hash = excluded.token_hash`;
  }
}

export async function audit(
  actor: string,
  siteId: string | null,
  action: string,
  detail: Record<string, unknown>,
  traceId?: string,
) {
  await sql`INSERT INTO audit (actor, site_id, action, detail, trace_id)
    VALUES (${actor}, ${siteId}, ${action}, ${sql.json(detail as never)}, ${traceId ?? null})`;
}

export async function prune(heartbeatDays: number): Promise<{ heartbeats: number }> {
  const heartbeats = await sql`DELETE FROM site_heartbeats WHERE at < now() - make_interval(days => ${heartbeatDays})`;
  await sql`DELETE FROM central_errors WHERE at < now() - make_interval(days => ${heartbeatDays})`;
  return { heartbeats: heartbeats.count };
}
