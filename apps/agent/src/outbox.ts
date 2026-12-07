import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const MAX_BODY = 8000;
export const MAX_SOURCE = 40;

export type Item = { seq: number; kind: "log" | "heartbeat"; at: string; source: string; body: string };
export type Result = { id: number; ok: boolean; output: string; traceId: string | null };

export type Warn = (event: string, fields: Record<string, unknown>) => void;

export function openOutbox(file: string, maxBytes: number, maxResultAgeMs = 24 * 3600_000, onWarn?: Warn) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS items (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, at TEXT NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, ok INTEGER NOT NULL, output TEXT NOT NULL);`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('results') WHERE name = 'kept_at'").get()) {
    db.exec("BEGIN");
    try {
      db.exec("ALTER TABLE results ADD COLUMN kept_at INTEGER NOT NULL DEFAULT 0");
      db.prepare("UPDATE results SET kept_at = ?").run(Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('results') WHERE name = 'trace_id'").get())
    db.exec("ALTER TABLE results ADD COLUMN trace_id TEXT");
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  const meta = (key: string) => (getMeta.get(key) as { value: string } | undefined)?.value;
  if (!meta("stream")) setMeta.run("stream", randomUUID());
  const insert = db.prepare("INSERT INTO items (kind, at, source, body) VALUES (?, ?, ?, ?)");
  const batch = db.prepare("SELECT seq, kind, at, source, body FROM items ORDER BY seq LIMIT ?");
  const ack = db.prepare("DELETE FROM items WHERE seq <= ?");
  const stats = db.prepare("SELECT coalesce(sum(length(body)), 0) AS bytes, count(*) AS count FROM items");
  const keepResult = db.prepare(
    "INSERT INTO results (id, ok, output, kept_at, trace_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
  );
  const results = db.prepare("SELECT id, ok, output, kept_at, trace_id FROM results ORDER BY id");
  const dropResult = db.prepare("DELETE FROM results WHERE id = ?");
  const dropResults = db.prepare("DELETE FROM results WHERE id IN (SELECT value FROM json_each(?))");
  const dropOldest = db.prepare(`DELETE FROM items WHERE seq <= (SELECT seq FROM
    (SELECT seq, sum(length(body)) OVER (ORDER BY seq) AS running FROM items) WHERE running >= ? ORDER BY seq LIMIT 1)`);

  const add = (kind: Item["kind"], source: string, body: string, at = new Date()) => {
    insert.run(kind, at.toISOString(), source.slice(0, MAX_SOURCE), body.slice(0, MAX_BODY));
  };
  const size = () => stats.get() as { bytes: number; count: number };
  const warn: Warn =
    onWarn ?? ((event, fields) => add("log", "agent", JSON.stringify({ level: 40, event, ...fields })));
  const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
  let batchLimit = Infinity;
  const next = (limit: number, maxBatchBytes = 512 * 1024): Item[] => {
    const out: Item[] = [];
    let bytes = 0;
    for (const item of batch.all(limit) as Item[]) {
      if (out.length && bytes + item.body.length > maxBatchBytes) break;
      out.push(item);
      bytes += item.body.length;
    }
    return out;
  };

  return {
    stream: meta("stream")!,
    add,
    meta,
    setMeta: (key: string, value: string) => {
      setMeta.run(key, value);
    },
    size,
    next,
    ack: (seq: number) => {
      ack.run(seq);
    },
    push: async (
      send: (items: Item[]) => Promise<unknown>,
      refused: (err: unknown) => boolean,
      max = 500,
      more = () => true,
    ): Promise<number> => {
      let sent = 0;
      let aside = 0;
      let error = "";
      try {
        for (let round = 0; round < 20 && more(); round++) {
          const items = next(Math.min(batchLimit, max));
          if (!items.length) break;
          try {
            await send(items);
            sent++;
            batchLimit = Math.min(max, batchLimit * 2);
          } catch (err) {
            if (!refused(err)) throw err;
            if (items.length > 1) {
              batchLimit = Math.ceil(items.length / 2);
              continue;
            }
            aside++;
            error = message(err);
          }
          ack.run(items.at(-1)!.seq);
        }
      } finally {
        if (aside) warn("outbox.set_aside", { count: aside, error });
      }
      return sent;
    },
    picked: (ids: number[]): number => Number(dropResults.run(JSON.stringify(ids)).changes),
    keepResult: (r: Result) => {
      keepResult.run(r.id, r.ok ? 1 : 0, r.output, Date.now(), r.traceId);
    },
    deliver: async (send: (r: Result) => Promise<unknown>, gone: (err: unknown) => boolean) => {
      const failed: unknown[] = [];
      for (const row of results.all() as {
        id: number;
        ok: number;
        output: string;
        kept_at: number;
        trace_id: string | null;
      }[]) {
        try {
          await send({ id: row.id, ok: row.ok === 1, output: row.output, traceId: row.trace_id });
        } catch (err) {
          if (!gone(err)) {
            if (Date.now() - row.kept_at < maxResultAgeMs) {
              failed.push(err);
              continue;
            }
            warn("command.result_dropped", { commandId: row.id, error: message(err) });
          }
        }
        dropResult.run(row.id);
      }
      if (failed.length) throw failed[0];
    },
    trim: (): number => {
      const over = size().bytes - maxBytes;
      const dropped = over > 0 ? Number(dropOldest.run(over).changes) : 0;
      if (dropped) warn("outbox.dropped", { count: dropped });
      return dropped;
    },
    tx: (fn: () => void) => {
      db.exec("BEGIN");
      try {
        fn();
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    close: () => db.close(),
  };
}
