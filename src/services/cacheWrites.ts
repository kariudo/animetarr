import { type Database, explain, StorageError, withoutWaiting } from "./db";

/** How long to do without the database after it could not be written. */
export const PAUSE_MS = 60_000;

/**
 * Writes what can be done without, such as caches. That never waits for another
 * process, because the whole server would wait too, and it stops for a while
 * after a failure. What the user saves is not written here: that has to wait,
 * and to say so if it fails.
 */
export class CacheWrites {
  private pausedUntil = 0;
  /** The problem that the log already has. */
  private problem?: string;

  constructor(private readonly db: Database) {}

  get isPaused(): boolean {
    return Date.now() < this.pausedUntil;
  }

  /** Write all of it or nothing. @returns Whether it is stored. */
  run(work: () => void): boolean {
    if (this.isPaused || !this.db.isOpen) return false;
    try {
      withoutWaiting(this.db, () => this.inTransaction(work));
    } catch (failure) {
      const error = explain(failure);
      if (!(error instanceof StorageError)) throw error;
      this.pausedUntil = Date.now() + PAUSE_MS;
      this.report(error);
      return false;
    }
    if (this.problem !== undefined) console.log("The database can be written again.");
    this.problem = undefined;
    return true;
  }

  /** Log a problem, but only once: it can affect every show of a season. */
  report(error: StorageError): void {
    if (this.problem === error.message) return;
    this.problem = error.message;
    console.warn(`Continuing without the caches in the database. ${error.message}`);
  }

  private inTransaction(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      // SQLite has already rolled back after some errors, such as a full disk.
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

const known = new WeakMap<Database, CacheWrites>();

/** The same one for everything that uses a database, so that one failure stops them all. */
export function cacheWritesOf(db: Database): CacheWrites {
  const writes = known.get(db) ?? new CacheWrites(db);
  known.set(db, writes);
  return writes;
}
