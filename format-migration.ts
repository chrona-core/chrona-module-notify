import type { Database } from "bun:sqlite";

/** Additive, transactional v1→v2 upgrade. Existing text, leases, settings and receipts stay untouched. */
export function migrateFormat(db: Database) {
  try {
    db.transaction(() => {
      const columns = db.query("PRAGMA table_info(notifications)").all() as { name: string }[];
      // An empty data directory is initialized by openStore on first normal startup.
      if (columns.length && !columns.some(column => column.name === "format")) {
        db.exec("ALTER TABLE notifications ADD COLUMN format TEXT NOT NULL DEFAULT 'text' CHECK (format IN ('text', 'markdown'))");
      }
    })();
  } finally { db.close(); }
}
