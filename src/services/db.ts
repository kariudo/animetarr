// Opens the SQLite database and brings its tables up to date.
//
// node:sqlite is a release candidate in Node 26 (stability 1.2) and prints no
// warning. Node 26.11 renamed DatabaseSync to Database and kept the old name as
// an alias; it is used here because earlier 26 releases and @types/node only
// have that one.
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

import { MIGRATIONS } from "./migrations";

export type Database = DatabaseSync;

/** The data can't be used. The message says why and what to do about it. */
export class StorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StorageError";
  }
}

/** Wait this long for another process, such as a backup, to release its lock. */
const BUSY_TIMEOUT_MS = 5_000;

/** @throws StorageError if the file can't be opened or brought up to date. */
export function openDatabase(path: string, migrations = MIGRATIONS): Database {
  let db: Database | undefined;
  try {
    db = new DatabaseSync(path, {
      timeout: BUSY_TIMEOUT_MS,
      enableForeignKeyConstraints: true,
    });
    // Before anything is written, so that a newer database stays as it is.
    refuseNewer(schemaVersion(db), migrations.length, path);
    if (path !== ":memory:") useWriteAheadLog(db);
    migrate(db, migrations, path);
    return db;
  } catch (error) {
    if (db?.isOpen) db.close();
    throw explain(error, path);
  }
}

/** Run the steps that this database is missing: either all of them or none. */
function migrate(db: Database, migrations: readonly string[], path: string): void {
  if (schemaVersion(db) === migrations.length) return;
  // Takes the write lock at once, so the version can't change after it is read.
  db.exec("BEGIN IMMEDIATE");
  try {
    const version = schemaVersion(db);
    refuseNewer(version, migrations.length, path);
    for (const sql of migrations.slice(version)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${migrations.length}`);
    db.exec("COMMIT");
  } catch (error) {
    // SQLite has already rolled back after some errors, such as a full disk.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

const versionRow = z.object({ user_version: z.int().min(0) });

function schemaVersion(db: Database): number {
  return versionRow.parse(db.prepare("PRAGMA user_version").get()).user_version;
}

function refuseNewer(version: number, supported: number, path: string): void {
  if (version <= supported) return;
  throw new StorageError(
    `The database ${path} was written by a newer version of Animetarr (database version ${version}; ` +
      `this version supports up to ${supported}). It has not been changed. ` +
      "Run the newer version again, or restore a backup made before the upgrade."
  );
}

/** Lets a backup read while the server writes, and survives being killed. */
function useWriteAheadLog(db: Database): void {
  const row: unknown = db.prepare("PRAGMA journal_mode = WAL").get();
  const mode = z.object({ journal_mode: z.string() }).parse(row).journal_mode;
  // Some network file systems can't do it. SQLite's default is as safe there.
  if (mode !== "wal") {
    console.warn(`The database can't use write-ahead logging here, so it uses "${mode}" instead.`);
  }
}

const sqliteError = z.object({ errcode: z.number(), errstr: z.string() });

function explain(error: unknown, path: string): unknown {
  // errstr is SQLite's fixed text for the code, so it holds no data.
  const { success, data } = sqliteError.safeParse(error);
  if (!success) return error;
  const { errcode, errstr } = data;
  // The low byte is the kind of error; the rest says more about it.
  switch (errcode & 0xff) {
    case 5: // SQLITE_BUSY
      return new StorageError(
        `The database ${path} is in use by another process. Run only one Animetarr on it.`,
        { cause: error }
      );
    case 11: // SQLITE_CORRUPT
    case 26: // SQLITE_NOTADB
      return new StorageError(
        `The database ${path} is damaged or is not a database. Restore a backup, or move the file away to start with an empty one.`,
        { cause: error }
      );
    default:
      return new StorageError(`The database ${path} can't be opened or updated: ${errstr}.`, {
        cause: error,
      });
  }
}
