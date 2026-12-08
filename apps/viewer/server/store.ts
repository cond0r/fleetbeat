import { DatabaseSync } from "node:sqlite";
import { Database } from "@hocuspocus/extension-database";

export function store(file: string): Database {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS "documents" ("name" varchar(255) NOT NULL, "data" blob NOT NULL, UNIQUE(name))`);
  const select = db.prepare(`SELECT data FROM "documents" WHERE name = ?`);
  const upsert = db.prepare(
    `INSERT INTO "documents" ("name", "data") VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data = excluded.data`,
  );
  return new Database({
    fetch: async ({ documentName }) => {
      const row = select.get(documentName) as { data: Uint8Array } | undefined;
      return row ? new Uint8Array(row.data) : null;
    },
    store: async ({ documentName, state }) => {
      upsert.run(documentName, state);
    },
  });
}
