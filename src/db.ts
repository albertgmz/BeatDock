// The bot's SQLite file, shared by every store.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

// A file the process cannot write opens read-only without an error, and an empty transaction writes nothing.
function assertWritable(db: Database): void {
  db.run("BEGIN");
  try {
    db.run("CREATE TABLE write_probe (x)");
  } finally {
    db.run("ROLLBACK");
  }
}

export function openDatabase(path: string): Database {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const db = new Database(path, { strict: true });
    db.run("PRAGMA journal_mode = WAL");
    try {
      assertWritable(db);
    } catch (error) {
      db.close();
      throw error;
    }
    return db;
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot open database at ${resolve(path)} (DATABASE_PATH): ${cause}. Set DATABASE_PATH to a writable file.`, { cause: error });
  }
}
