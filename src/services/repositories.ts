// Typed access to the tables. Rows are checked like replies from other services:
// one that is not valid is logged and treated as missing, but never deleted.
import { z } from "zod";

import { describeIssues, describeUnexpected, errorCode } from "../errors";
import {
  type CachedMatch,
  cachedMatchSchema,
  type MatchDecision,
  type MatchOverride,
  type MatchTarget,
  type PreviousDecision,
  matchTargetSchema,
} from "../models";
import { type CacheWrites, cacheWritesOf, PAUSE_MS } from "./cacheWrites";
import { type Database, explain, StorageError } from "./db";

const id = z.int().positive();
const time = z.int();

const overrideRow = z
  .object({
    anilist_id: id,
    kind: z.enum(["series", "movie"]),
    state: z.enum(["matched", "not-listed", "hidden"]),
    tvdb_id: id.nullable(),
    tvdb_season: z.int().nullable(),
    tmdb_id: id.nullable(),
    previous_state: z.literal("not-listed").nullable(),
    updated_at: time,
  })
  .transform((row, context): MatchOverride => {
    const common = { anilistId: row.anilist_id, updatedAt: row.updated_at };
    const target = matchTargetSchema.safeParse(
      row.kind === "series"
        ? { kind: row.kind, tvdbId: row.tvdb_id, season: row.tvdb_season }
        : { kind: row.kind, tmdbId: row.tmdb_id }
    );
    if (row.state === "not-listed") return { ...common, state: row.state, kind: row.kind };
    // A hidden entry keeps what it was, so that showing it restores that.
    if (row.state === "hidden") {
      const previous: PreviousDecision | undefined = target.success
        ? { state: "matched", target: target.data }
        : row.previous_state === "not-listed"
          ? { state: "not-listed" }
          : undefined;
      return { ...common, state: row.state, kind: row.kind, ...(previous ? { previous } : {}) };
    }
    if (target.success) return { ...common, state: row.state, target: target.data };
    context.addIssue({ code: "custom", message: `Not a valid ${row.kind} match` });
    return z.NEVER;
  });

/** Text alone is from before there was a time, and often not in English. */
const storedTitle = z.union([
  z.object({ title: z.string(), checkedAt: time }),
  z.string().transform((title) => ({ title, checkedAt: 0 })),
]);

export type StoredTitle = z.infer<typeof storedTitle>;

/** The user's own decisions, which take precedence over any found match. */
export class MatchOverrides {
  private readonly titles: KeyValueStore;

  constructor(private readonly db: Database) {
    this.titles = new KeyValueStore(db);
  }

  /** What a series or movie that was chosen is called, if that is known, and since when. */
  titleOf(target: MatchTarget): StoredTitle | undefined {
    return this.titles.get(titleKey(target), storedTitle);
  }

  /** Remember it, so that a season can be shown without looking up each choice. */
  setTitle(target: MatchTarget, title: string, checkedAt = Date.now()): void {
    this.titles.set(titleKey(target), { title, checkedAt });
  }

  /**
   * Replace a title that was looked up again, unless another one was stored
   * meanwhile. @returns False if the database can't be written now.
   */
  renewTitle(target: MatchTarget, title: string, old: StoredTitle): boolean {
    const now = this.titleOf(target);
    if (now?.title !== old.title || now.checkedAt !== old.checkedAt) return true;
    return this.titles.setIfPossible(titleKey(target), { title, checkedAt: Date.now() });
  }

  get(anilistId: number): MatchOverride | undefined {
    return read(overrideRow, `match_override ${anilistId}`, () =>
      this.db.prepare("SELECT * FROM match_override WHERE anilist_id = ?").get(anilistId)
    );
  }

  /** Save a decision, replacing the earlier one for this AniList entry. */
  set(anilistId: number, decision: MatchDecision): void {
    const previous = decision.state === "hidden" ? decision.previous : undefined;
    const target =
      decision.state === "matched"
        ? decision.target
        : previous?.state === "matched"
          ? previous.target
          : undefined;
    const row = {
      anilist_id: anilistId,
      kind: decision.state === "matched" ? decision.target.kind : (target?.kind ?? decision.kind),
      state: decision.state,
      tvdb_id: target?.kind === "series" ? target.tvdbId : null,
      tvdb_season: target?.kind === "series" ? target.season : null,
      tmdb_id: target?.kind === "movie" ? target.tmdbId : null,
      previous_state: previous?.state === "not-listed" ? previous.state : null,
      updated_at: Date.now(),
    };
    // Never store what could not be read back.
    overrideRow.parse(row);
    access(() =>
      this.db
        .prepare(
          `INSERT OR REPLACE INTO match_override
             (anilist_id, kind, state, tvdb_id, tvdb_season, tmdb_id, previous_state, updated_at)
           VALUES
             (:anilist_id, :kind, :state, :tvdb_id, :tvdb_season, :tmdb_id, :previous_state,
              :updated_at)`
        )
        .run(row)
    );
  }

  delete(anilistId: number): void {
    access(() =>
      this.db.prepare("DELETE FROM match_override WHERE anilist_id = ?").run(anilistId)
    );
  }
}

export function titleKey(target: MatchTarget): string {
  return `match-title:${target.kind}:${target.kind === "series" ? target.tvdbId : target.tmdbId}`;
}

const json = z.string().transform((text, context): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    context.addIssue({ code: "custom", message: "Not valid JSON" });
    return z.NEVER;
  }
});

const cacheRow = cachedMatchSchema
  .extend({
    result: json.pipe(cachedMatchSchema.shape.result),
    reasons: json.pipe(cachedMatchSchema.shape.reasons),
    candidates: json.pipe(cachedMatchSchema.shape.candidates),
    resolved_at: time,
  })
  .transform(({ resolved_at, ...match }) => ({ ...match, resolvedAt: resolved_at }));

/** Matches found within this time are written together, instead of one by one. */
const WRITE_DELAY_MS = 1_000;
/** While the database can't be written, so many are kept in memory. */
const MAX_UNWRITTEN = 2_000;

/**
 * Matches that were found automatically, to be looked up again later. Losing
 * them does no harm, so a database that fails is logged instead of thrown.
 */
export class MatchCache {
  /** As rows of the table, by AniList id. */
  private readonly unwritten = new Map<number, Record<string, string | number>>();
  private readonly writes: CacheWrites;
  private timer?: NodeJS.Timeout;

  /**
   * @param matcher Identifies the rules that produce the matches. Entries made
   * under another name are ignored, so change it whenever the rules or the shape
   * of a match change.
   */
  constructor(
    private readonly db: Database,
    private readonly matcher: string
  ) {
    this.writes = cacheWritesOf(db);
  }

  /** @param inputs What the match would be made from now. Another one is out of date. */
  get(anilistId: number, inputs: string): (CachedMatch & { resolvedAt: number }) | undefined {
    const now = Date.now();
    const unwritten = this.unwritten.get(anilistId);
    if (unwritten && unwritten.inputs === inputs && Number(unwritten.expires_at) > now) {
      return read(cacheRow, `match_cache ${anilistId}`, () => unwritten);
    }
    try {
      return read(cacheRow, `match_cache ${anilistId}`, () =>
        this.db
          .prepare(
            `SELECT * FROM match_cache
             WHERE anilist_id = ? AND matcher = ? AND inputs = ? AND expires_at > ?`
          )
          .get(anilistId, this.matcher, inputs, now)
      );
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      this.writes.report(error);
      return undefined;
    }
  }

  /** It is written a little later, or once the database works again. */
  set(anilistId: number, inputs: string, match: CachedMatch, lifetimeMs: number): void {
    const { result, method, confidence, reasons, candidates } = cachedMatchSchema.parse(match);
    const now = Date.now();
    const key = id.parse(anilistId);
    this.unwritten.delete(key);
    this.unwritten.set(key, {
      anilist_id: key,
      matcher: this.matcher,
      inputs,
      result: JSON.stringify(result),
      method,
      confidence,
      reasons: JSON.stringify(reasons),
      candidates: JSON.stringify(candidates),
      resolved_at: now,
      expires_at: now + lifetimeMs,
    });
    const [oldest] = this.unwritten.keys();
    if (this.unwritten.size > MAX_UNWRITTEN) this.unwritten.delete(oldest);
    this.writeLater(WRITE_DELAY_MS);
  }

  /** Unlike the others, this throws if it fails: the old match would come back. */
  delete(anilistId: number): void {
    this.unwritten.delete(anilistId);
    access(() => this.db.prepare("DELETE FROM match_cache WHERE anilist_id = ?").run(anilistId));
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
        this.unwritten.clear();
        console.error(`Storing the matches failed: ${describeUnexpected(error)}`);
      }
    }, ms).unref();
  }

  private write(): void {
    if (this.unwritten.size === 0 || !this.db.isOpen) return;
    const result = this.writes.run(() => {
      const statement = this.db.prepare(
        `INSERT OR REPLACE INTO match_cache
           (anilist_id, matcher, inputs, result, method, confidence, reasons, candidates,
            resolved_at, expires_at)
         VALUES
           (:anilist_id, :matcher, :inputs, :result, :method, :confidence, :reasons, :candidates,
            :resolved_at, :expires_at)`
      );
      for (const row of this.unwritten.values()) this.writes.attempt(() => statement.run(row));
    });
    // A little later than the pause, which a timer can otherwise just miss.
    if (result === "postponed") this.writeLater(PAUSE_MS + WRITE_DELAY_MS);
    else this.unwritten.clear();
  }
}

/** Enough for three seasons, which have up to three lists each. */
const MAX_UNWRITTEN_VALUES = 9;

/** Single values, stored as JSON under a name. */
export class KeyValueStore {
  /** What `cache` could not store, as JSON. */
  private readonly unwritten = new Map<string, { value: string; expiresAt: number }>();

  constructor(private readonly db: Database) {}

  get<T>(key: string, schema: z.ZodType<T>): T | undefined {
    const row = this.getUnwritten(key) ?? read(z.object({ value: z.string() }), "kv entry", () =>
      this.db
        .prepare("SELECT value FROM kv WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)")
        .get(key, Date.now())
    );
    if (!row) return undefined;
    const value = json.pipe(schema).safeParse(row.value);
    if (value.success) return value.data;
    // Neither the key nor where the value is wrong, since both can hold secrets.
    console.warn("Ignoring a stored kv entry: its value does not have the expected form.");
    return undefined;
  }

  /** Every stored value whose key starts with the prefix, as far as it has the expected form. */
  getAll<T>(prefix: string, schema: z.ZodType<T>): T[] {
    const rows = access(() =>
      this.db
        .prepare(
          `SELECT key, value FROM kv
           WHERE substr(key, 1, length(?1)) = ?1 AND (expires_at IS NULL OR expires_at > ?2)`
        )
        .all(prefix, Date.now())
    );
    const texts = new Map(
      rows.map((row) => z.object({ key: z.string(), value: z.string() }).parse(row)).map((row) => [row.key, row.value])
    );
    for (const key of [...this.unwritten.keys()].filter((one) => one.startsWith(prefix))) {
      const known = this.getUnwritten(key);
      if (known) texts.set(key, known.value);
    }
    return [...texts.values()].flatMap((text) => {
      const value = json.pipe(schema).safeParse(text);
      return value.success ? [value.data] : [];
    });
  }

  /** @param lifetimeMs Forget the value after this time. By default it is kept. */
  set(key: string, value: unknown, lifetimeMs?: number): void {
    const now = Date.now();
    access(() => this.db.prepare("DELETE FROM kv WHERE expires_at <= ?").run(now));
    const expiresAt = lifetimeMs === undefined ? null : now + lifetimeMs;
    access(() =>
      this.db
        .prepare(
          "INSERT OR REPLACE INTO kv (key, value, updated_at, expires_at) VALUES (?, ?, ?, ?)"
        )
        .run(key, JSON.stringify(value), now, expiresAt)
    );
    this.unwritten.delete(key);
  }

  /**
   * Like `set`, but for what can be done without: it does not wait if another
   * process uses the database. @returns Whether it is stored.
   */
  setIfPossible(key: string, value: unknown, lifetimeMs?: number): boolean {
    return cacheWritesOf(this.db).run(() => this.set(key, value, lifetimeMs)) === "stored";
  }

  /**
   * Like `setIfPossible`, but a value that can't be stored is kept in memory.
   * Only the last few are, so this is for what can be looked up again.
   */
  cache(key: string, value: unknown, lifetimeMs: number): void {
    const expiresAt = Date.now() + lifetimeMs;
    if (this.setIfPossible(key, value, lifetimeMs)) return;
    this.unwritten.delete(key);
    this.unwritten.set(key, { value: JSON.stringify(value), expiresAt });
    const [oldest] = this.unwritten.keys();
    if (this.unwritten.size > MAX_UNWRITTEN_VALUES) this.unwritten.delete(oldest);
  }

  private getUnwritten(key: string): { value: string } | undefined {
    const known = this.unwritten.get(key);
    if (known && known.expiresAt > Date.now()) return known;
    this.unwritten.delete(key);
    return undefined;
  }

  delete(key: string): void {
    this.unwritten.delete(key);
    access(() => this.db.prepare("DELETE FROM kv WHERE key = ?").run(key));
  }
}

/** @throws StorageError with a clear message if the database fails. */
export function access<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw explain(error);
  }
}

export function read<T>(schema: z.ZodType<T>, name: string, query: () => unknown): T | undefined {
  let problem: string;
  try {
    const row = access(query);
    if (row === undefined) return undefined;
    const result = schema.safeParse(row);
    if (result.success) return result.data;
    problem = describeIssues(result.error, "row");
  } catch (error) {
    // Node refuses to read an integer that a number can't hold.
    if (errorCode(error) !== "ERR_OUT_OF_RANGE") throw error;
    problem = "it holds a number that is too large";
  }
  console.warn(`Ignoring the stored ${name}: ${problem}`);
  return undefined;
}
