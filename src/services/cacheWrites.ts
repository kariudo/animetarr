import { describeUnexpected } from "../errors";
import { type Database, explain, isRefusal, StorageError, withoutWaiting } from "./db";

/** What is set within this time is written together, instead of one by one. */
const WRITE_DELAY_MS = 1_000;
/** While the database can't be written, so many are kept in memory. */
const MAX_UNWRITTEN = 2_000;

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
  /** The problem with writing that the log already has. */
  private problem?: string;
  private refusal?: string;
  /** The same for reading. It stays, because one table can be damaged while others work. */
  private unreadable?: string;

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
      this.reportUnwritable(error);
      return "postponed";
    }
    if (this.problem !== undefined) console.log("The database can be written again.");
    this.problem = undefined;
    return "stored";
  }

  /** Log that a cache can't be read, but only once: it can affect every show of a season. */
  reportUnreadable(error: StorageError): void {
    if (this.unreadable === error.message) return;
    const isLogged = this.problem === error.message;
    this.unreadable = error.message;
    if (!isLogged) this.log(error);
  }

  private reportUnwritable(error: StorageError): void {
    if (this.problem === error.message || this.unreadable === error.message) return;
    this.problem = error.message;
    this.log(error);
  }

  private log(error: StorageError): void {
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

/**
 * Rows for a cache that are written together a little later, or once the
 * database works again. Until then they are here.
 */
export class LaterWrites<Key> {
  private readonly rows = new Map<Key, Record<string, string | number>>();
  private readonly writes: CacheWrites;
  private timer?: NodeJS.Timeout;

  /** @param sql Writes one row, whose columns are its named parameters. */
  constructor(
    private readonly db: Database,
    private readonly sql: string
  ) {
    this.writes = cacheWritesOf(db);
  }

  get(key: Key): Record<string, string | number> | undefined {
    return this.rows.get(key);
  }

  set(key: Key, row: Record<string, string | number>): void {
    this.rows.delete(key);
    this.rows.set(key, row);
    const [oldest] = this.rows.keys();
    if (this.rows.size > MAX_UNWRITTEN) this.rows.delete(oldest);
    this.writeLater(WRITE_DELAY_MS);
  }

  delete(key: Key): void {
    this.rows.delete(key);
  }

  /** Write what is left. Call this before the database is closed. */
  stop(): void {
    this.write();
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private writeLater(ms: number): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      try {
        this.write();
      } catch (error) {
        // Not a problem of the database, so trying again would not help.
        this.rows.clear();
        console.error(`Writing a cache failed: ${describeUnexpected(error)}`);
      }
    }, ms).unref();
  }

  private write(): void {
    if (this.rows.size === 0 || !this.db.isOpen) return;
    const result = this.writes.run(() => {
      const statement = this.db.prepare(this.sql);
      for (const row of this.rows.values()) this.writes.attempt(() => statement.run(row));
    });
    // A little later than the pause, which a timer can otherwise just miss.
    if (result === "postponed") this.writeLater(PAUSE_MS + WRITE_DELAY_MS);
    else this.rows.clear();
  }
}
