import { type Database, explain, isRefusal, StorageError, withoutWaiting } from "./db";

/** How long to do without the database after it could not be written. */
export const PAUSE_MS = 60_000;

/**
 * - `postponed`: the database can't be written now, so it can be tried again.
 * - `refused`: it would not take this, so trying again would not help.
 */
export type WriteResult = "stored" | "postponed" | "refused";

/**
 * Writes what can be done without, such as caches. That never waits for another
 * process, because the whole server would wait too, and it stops for a while
 * after a failure. What the user saves is not written here: that has to wait,
 * and to say so if it fails.
 */
export class CacheWrites {
  /** By a clock that nobody can set. */
  private pausedUntil = 0;
  /** The problem that the log already has. */
  private problem?: string;
  private refusal?: string;

  constructor(private readonly db: Database) {}

  get isPaused(): boolean {
    return performance.now() < this.pausedUntil;
  }

  /** Write all of it or nothing. */
  run(work: () => void): WriteResult {
    if (this.isPaused || !this.db.isOpen) return "postponed";
    try {
      withoutWaiting(this.db, () => this.inTransaction(work));
    } catch (failure) {
      const error = explain(failure);
      if (!(error instanceof StorageError)) throw error;
      if (isRefusal(error)) {
        this.reportRefusal(error);
        return "refused";
      }
      this.pausedUntil = performance.now() + PAUSE_MS;
      this.report(error);
      return "postponed";
    }
    if (this.problem !== undefined) console.log("The database can be written again.");
    this.problem = undefined;
    return "stored";
  }

  /** Log a problem, but only once: it can affect every show of a season. */
  report(error: StorageError): void {
    if (this.problem === error.message) return;
    this.problem = error.message;
    console.warn(`Continuing without the caches in the database. ${error.message}`);
  }

  /** As part of `run`: do one of several writes, and leave it out if it is refused. */
  attempt(write: () => void): void {
    try {
      write();
    } catch (error) {
      // Only this statement was undone, unless the transaction is over.
      if (!isRefusal(error) || !this.db.isTransaction) throw error;
      this.reportRefusal(explain(error));
    }
  }

  private reportRefusal(error: unknown): void {
    const message = error instanceof Error ? error.message : "";
    if (this.refusal === message) return;
    this.refusal = message;
    console.warn(`Something was left out of the caches in the database. ${message}`);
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
