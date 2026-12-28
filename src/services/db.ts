// Opens the SQLite database and brings its tables up to date.
//
// node:sqlite is a release candidate in Node 26 (stability 1.2) and prints no
// warning. Node 26.11 renamed DatabaseSync to Database and kept the old name as
// an alias; it is used here because earlier 26 releases and @types/node only
// have that one.
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

import { HttpError } from "../errors";
import { APPLICATION_ID, MIGRATIONS } from "./migrations";

export type Database = DatabaseSync;

/** The data can't be used. The message says why and what to do about it. */
export class StorageError extends HttpError {
  constructor(message: string, options?: ErrorOptions) {
    super(500, message, options);
    this.name = "StorageError";
  }
}

/** A newer version of Animetarr wrote it, so this one can't know its form. */
export class NewerDatabaseError extends StorageError {}

/** Wait this long for another process, such as a backup, to release its lock. */
const BUSY_TIMEOUT_MS = 5_000;

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_NOMEM = 7;
const SQLITE_READONLY = 8;
const SQLITE_IOERR = 10;
const SQLITE_CORRUPT = 11;
const SQLITE_FULL = 13;
const SQLITE_CANTOPEN = 14;
const SQLITE_PROTOCOL = 15;
const SQLITE_NOTADB = 26;

/** @throws StorageError if the file can't be opened or brought up to date. */
export function openDatabase(path: string, migrations = MIGRATIONS): Database {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    let db: Database | undefined;
    try {
      db = new DatabaseSync(path, {
        timeout: BUSY_TIMEOUT_MS,
        enableForeignKeyConstraints: true,
      });
      // Before anything is written, so that a refused database stays as it is.
      checkDatabase(db, path, migrations.length);
      if (path !== ":memory:") useWriteAheadLog(db);
      migrate(db, migrations, path);
      return db;
    } catch (error) {
      if (db?.isOpen) db.close();
      // SQLite doesn't wait for the lock when it switches to the write-ahead
      // log, which fails if two processes create the database together.
      if (!isBusy(error) || Date.now() >= deadline) {
        throw explain(error, `The database ${path}`);
      }
      sleep(50);
    }
  }
}

/**
 * Fail at once if another process holds the lock. Waiting for it stops the whole
 * server, not only the request that needs it, because node:sqlite is synchronous.
 */
export function withoutWaiting<T>(db: Database, work: () => T): T {
  db.exec("PRAGMA busy_timeout = 0");
  try {
    return work();
  } finally {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  }
}

/** Block, because everything at startup needs the database. */
function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Run the steps that this database is missing: either all of them or none. */
function migrate(db: Database, migrations: readonly string[], path: string): void {
  if (pragma(db, "user_version") === migrations.length) return;
  // Takes the write lock at once, so the version can't change after it is read.
  db.exec("BEGIN IMMEDIATE");
  try {
    const version = identify(db, path, migrations.length);
    for (const sql of migrations.slice(version)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${migrations.length}`);
    db.exec("COMMIT");
  } catch (error) {
    // SQLite has already rolled back after some errors, such as a full disk.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function pragma(db: Database, name: "application_id" | "user_version"): number {
  return z.object({ [name]: z.int() }).parse(db.prepare(`PRAGMA ${name}`).get())[name];
}

/**
 * Check that a database is Animetarr's, is not too new and is not damaged.
 *
 * @returns Its version, or 0 if it is new and empty.
 */
export function checkDatabase(db: Database, path: string, supported = MIGRATIONS.length): number {
  let version: number;
  // In a transaction, so that another process can't create the tables between
  // two of the questions. It only reads, so it can always be rolled back.
  db.exec("BEGIN");
  try {
    version = identify(db, path, supported);
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
  // Reads the whole file: about 20 ms for 50 MB, far more than is expected.
  const row: unknown = db.prepare("PRAGMA quick_check(1)").get();
  if (!z.object({ quick_check: z.literal("ok") }).safeParse(row).success) {
    throw damaged(`The database ${path}`);
  }
  return version;
}

function identify(db: Database, path: string, supported: number): number {
  const id = pragma(db, "application_id");
  const version = pragma(db, "user_version");
  const isNew =
    id === 0 &&
    version === 0 &&
    db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get() === undefined;
  if (isNew) return 0;
  if (id !== APPLICATION_ID || version < 1) {
    throw new StorageError(
      `${path} is not an Animetarr database. It has not been changed. ` +
        "Move it away, or set DATA_DIR to another directory."
    );
  }
  if (version > supported) {
    throw new NewerDatabaseError(
      `The database ${path} was written by a newer version of Animetarr (database version ${version}; ` +
        `this version supports up to ${supported}). It has not been changed. ` +
        "Run the newer version again, or restore a backup made before the upgrade."
    );
  }
  return version;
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

/** The kind of an SQLite error. The higher bytes, which say more, are left out. */
export function sqliteCode(error: unknown): number | undefined {
  const { data } = sqliteError.safeParse(error);
  return data && data.errcode & 0xff;
}

export const isBusy = (error: unknown) => sqliteCode(error) === SQLITE_BUSY;

/** What is wrong with the whole database, so that nothing else can be written either. */
const UNAVAILABLE = [
  SQLITE_BUSY,
  SQLITE_LOCKED,
  SQLITE_NOMEM,
  SQLITE_READONLY,
  SQLITE_IOERR,
  SQLITE_CORRUPT,
  SQLITE_FULL,
  SQLITE_CANTOPEN,
  SQLITE_PROTOCOL,
  SQLITE_NOTADB,
];

/** Whether SQLite refused only what was written, e.g. because of a constraint. */
export function isRefusal(error: unknown): boolean {
  const code = sqliteCode(error instanceof StorageError ? error.cause : error);
  return code !== undefined && !UNAVAILABLE.includes(code);
}

/**
 * Turn an error from SQLite into one with a clear message. Any other error is
 * returned as it is.
 *
 * @param subject What the message is about, e.g. "The database /data/x.db".
 */
export function explain(error: unknown, subject = "The database"): unknown {
  // errstr is SQLite's fixed text for the code, so it holds no data.
  const { data } = sqliteError.safeParse(error);
  if (!data) return error;
  switch (sqliteCode(error)) {
    case SQLITE_BUSY:
      return new StorageError(
        `${subject} is in use by another process. Run only one Animetarr on it.`,
        { cause: error }
      );
    case SQLITE_FULL:
      return new StorageError(`${subject} can't be written: the disk is full. Free some space.`, {
        cause: error,
      });
    case SQLITE_CORRUPT:
    case SQLITE_NOTADB:
      return damaged(subject, error);
    default:
      return new StorageError(`${subject} can't be used: ${data.errstr}.`, { cause: error });
  }
}

function damaged(subject: string, cause?: unknown): StorageError {
  return new StorageError(
    `${subject} is damaged or is not a database. Restore a backup (see the README), or move the file away to start with an empty one.`,
    { cause }
  );
}
