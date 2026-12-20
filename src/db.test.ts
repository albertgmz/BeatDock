import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { openDatabase } from "./db.ts";
import { errorSummary } from "./runtime.ts";

let db: Database | undefined;
let tempDir: string | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
  if (tempDir) {
    chmodSync(tempDir, 0o755);
    rmSync(tempDir, { recursive: true, force: true });
  }
  tempDir = undefined;
});

function makeTempDir(): string {
  tempDir = mkdtempSync(join(tmpdir(), "beatdock-db-"));
  return tempDir;
}

function openError(path: string): unknown {
  try {
    openDatabase(path).close();
  } catch (error) {
    return error;
  }
  throw new Error("openDatabase did not throw");
}

describe("openDatabase", () => {
  test("creates the parent directory and uses WAL", () => {
    const path = join(makeTempDir(), "nested", "dir", "beatdock.sqlite");
    db = openDatabase(path);
    expect(existsSync(path)).toBe(true);
    expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
  });

  test("a folder it cannot create is one clear line naming the absolute path and the setting", () => {
    const dir = makeTempDir();
    chmodSync(dir, 0o555);
    const path = join(dir, "data", "beatdock.sqlite");
    const error = openError(path);
    expect(errorSummary(error)).toBe(
      `Cannot open database at ${path} (DATABASE_PATH): EACCES: permission denied, mkdir '${join(dir, "data")}'. Set DATABASE_PATH to a writable file.`,
    );
  });

  test("an existing file it cannot write is refused at startup, not on the first write", () => {
    const path = join(makeTempDir(), "beatdock.sqlite");
    openDatabase(path).close();
    chmodSync(path, 0o444);
    expect(errorSummary(openError(path))).toBe(
      `Cannot open database at ${path} (DATABASE_PATH): attempt to write a readonly database. Set DATABASE_PATH to a writable file.`,
    );
  });

  test("a relative path whose parent is a file is reported with its absolute path", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "file"), "");
    const error = openError(relative(process.cwd(), join(dir, "file", "beatdock.sqlite")));
    expect(error).toBeInstanceOf(Error);
    expect(errorSummary(error)).toStartWith(`Cannot open database at ${join(dir, "file", "beatdock.sqlite")} (DATABASE_PATH): `);
    expect(errorSummary(error)).toEndWith(". Set DATABASE_PATH to a writable file.");
  });
});
