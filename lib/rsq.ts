// One web process and one persistent Railway volume. No public database tables.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export function openStore(directory: string) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "rsq.sqlite"));
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY, v TEXT NOT NULL)",
  );
  const read = db.prepare("SELECT v FROM state WHERE k=?");
  const write = db.prepare("INSERT OR REPLACE INTO state VALUES (?,?)");
  return {
    get(k: string) {
      const r = read.get(k);
      return r ? JSON.parse(String(r.v)) : undefined;
    },
    set(k: string, v: unknown) {
      write.run(k, JSON.stringify(v));
    },
    keys(prefix: string) {
      return db
        .prepare("SELECT k FROM state WHERE substr(k,1,length(?))=?")
        .all(prefix, prefix)
        .map((r) => String(r.k));
    },
    del(k: string) {
      db.prepare("DELETE FROM state WHERE k=?").run(k);
    },
    close() {
      db.close();
    },
  };
}
export const rsqStore =
  process.env.RSQ_ENABLED === "true"
    ? openStore(process.env.RSQ_DIR || "/data/rsq")
    : null;
export function restricted(id: number) {
  return (
    process.env.RSQ_LIVE === "true" &&
    process.env.RSQ_ENFORCE === "true" &&
    !!rsqStore?.get("member:" + id)?.inactive
  );
}
