// Typed access to the tables. Rows are checked like replies from other services:
// one that is not valid is logged and treated as missing, but never deleted.
import { z } from "zod";

import { describeIssues, errorCode } from "../errors";
import {
  type CachedMatch,
  cachedMatchSchema,
  type MatchDecision,
  type MatchOverride,
  type MatchTarget,
  type PreviousDecision,
  matchTargetSchema,
} from "../models";
import { type CacheWrites, cacheWritesOf, LaterWrites } from "./cacheWrites";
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

/** What to call a series or movie, and what it is about, both in English if possible. */
export interface TargetText {
  title: string;
  description: string | null;
}

/** Text alone is a title from before there was a time, and often not in English. */
const storedText = z.union([
  z.object({
    title: z.string(),
    /** Null if there is none. Missing if nobody has looked. */
    description: z.string().nullable().optional(),
    checkedAt: time,
  }),
  z.string().transform((title) => ({ title, description: undefined, checkedAt: 0 })),
]);

export type StoredText = z.infer<typeof storedText>;

/**
 * The texts of the series and movies that shows belong to. They are stored by
 * series, because its seasons share them.
 */
export class TextStore {
  private readonly kv: KeyValueStore;
  private readonly unwritten: LaterWrites<string>;
  private readonly writes: CacheWrites;

  constructor(db: Database) {
    this.kv = new KeyValueStore(db);
    this.writes = cacheWritesOf(db);
    this.unwritten = new LaterWrites(
      db,
      `INSERT OR REPLACE INTO kv (key, value, updated_at, expires_at)
       VALUES (:key, :value, :updated_at, NULL)`
    );
  }

  /**
   * A text that can't be read is one that is not known. A decision of the user
   * is stored elsewhere, so it still holds without the title.
   */
  get(target: MatchTarget): StoredText | undefined {
    const key = targetKey(target);
    const unwritten = this.unwritten.get(key);
    if (unwritten) return json.pipe(storedText).parse(unwritten.value);
    try {
      return this.kv.get(key, storedText);
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      this.writes.reportUnreadable(error);
      return undefined;
    }
  }

  /** Save the text of what the user chose. @throws StorageError if that fails. */
  save(target: MatchTarget, text: Omit<StoredText, "checkedAt">, checkedAt = Date.now()): void {
    const key = targetKey(target);
    this.kv.set(key, { ...text, checkedAt });
    this.unwritten.delete(key);
  }

  /**
   * Replace a text that was looked up again, unless another one was stored
   * meanwhile. It is written a little later, or once the database works again.
   */
  renew(target: MatchTarget, { title, description }: TargetText, old: StoredText | undefined): void {
    if (JSON.stringify(this.get(target)) !== JSON.stringify(old)) return;
    const key = targetKey(target);
    const now = Date.now();
    const value = JSON.stringify({ title, description, checkedAt: now });
    this.unwritten.set(key, { key, value, updated_at: now });
  }

  /** Write what is left. Call this before the database is closed. */
  stop(): void {
    this.unwritten.stop();
  }
}

const declinedKey = (anilistId: number) => `declined-seasons:${anilistId}`;
const declinedSeasons = z.array(z.object({ tvdbId: id, season: z.int().min(0) }));

/** The user's own decisions, which take precedence over any found match. */
export class MatchOverrides {
  /** Of what was chosen, and of what was found. */
  readonly texts: TextStore;
  private readonly kv: KeyValueStore;

  constructor(private readonly db: Database) {
    this.texts = new TextStore(db);
    this.kv = new KeyValueStore(db);
  }

  get(anilistId: number): MatchOverride | undefined {
    return read(overrideRow, `match_override ${anilistId}`, () =>
      this.db.prepare("SELECT * FROM match_override WHERE anilist_id = ?").get(anilistId)
    );
  }

  /** All of them, by AniList id. For many shows this is much faster than one by one. */
  getAll(): Map<number, MatchOverride> {
    // Node reads none of them if one has a number that is too large for it.
    const rows = access(() =>
      this.db
        .prepare(
          `SELECT * FROM match_override
           WHERE max(anilist_id, ifnull(tvdb_id, 0), ifnull(tvdb_season, 0), ifnull(tmdb_id, 0),
                     updated_at) <= ?`
        )
        .all(Number.MAX_SAFE_INTEGER)
    );
    const decisions = rows.flatMap((row) => read(overrideRow, "match_override", () => row) ?? []);
    return new Map(decisions.map((decision) => [decision.anilistId, decision]));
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

  /** Also forgets which seasons the show is not. */
  delete(anilistId: number): void {
    access(() =>
      this.db.prepare("DELETE FROM match_override WHERE anilist_id = ?").run(anilistId)
    );
    this.kv.delete(declinedKey(anilistId));
  }

  /** The seasons of a series that the show is not, as the user said. */
  getDeclined(anilistId: number, tvdbId: number): number[] {
    return this.allDeclined(anilistId).flatMap((one) => (one.tvdbId === tvdbId ? [one.season] : []));
  }

  setDeclined(anilistId: number, tvdbId: number, seasons: number[]): void {
    const others = this.allDeclined(anilistId).filter((one) => one.tvdbId !== tvdbId);
    const own = [...new Set(seasons)].sort((a, b) => a - b).map((season) => ({ tvdbId, season }));
    this.kv.set(declinedKey(anilistId), [...others, ...own]);
  }

  private allDeclined(anilistId: number) {
    return this.kv.get(declinedKey(anilistId), declinedSeasons) ?? [];
  }
}

/** Named when only titles were stored. */
export function targetKey(target: MatchTarget): string {
  return `match-title:${target.kind}:${target.kind === "series" ? target.tvdbId : target.tmdbId}`;
}

export const json = z.string().transform((text, context): unknown => {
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

const seasonKey = (anilistId: number) => `open-season:${anilistId}`;
const foundSeason = z.object({
  matcher: z.string(),
  inputs: z.string(),
  match: cachedMatchSchema.extend({ dueAt: time }),
});

/**
 * Matches that were found automatically, to be looked up again later. Losing
 * them does no harm, so a database that fails is logged instead of thrown.
 */
export class MatchCache {
  /** By AniList id. */
  private readonly unwritten: LaterWrites<number>;
  private readonly writes: CacheWrites;
  /** Has the seasons that were looked for in a series that the user chose. */
  private readonly kv: KeyValueStore;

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
    this.kv = new KeyValueStore(db);
    this.unwritten = new LaterWrites(
      db,
      `INSERT OR REPLACE INTO match_cache
         (anilist_id, matcher, inputs, result, method, confidence, reasons, candidates,
          resolved_at, expires_at)
       VALUES
         (:anilist_id, :matcher, :inputs, :result, :method, :confidence, :reasons, :candidates,
          :resolved_at, :expires_at)`
    );
  }

  /**
   * @param inputs What the match would be made from now. Another one is out of date.
   * @param now An earlier time also gives a match that has expired since.
   */
  get(anilistId: number, inputs: string, now = Date.now()): (CachedMatch & { resolvedAt: number }) | undefined {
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
      this.writes.reportUnreadable(error);
      return undefined;
    }
  }

  /** It is written a little later, or once the database works again. */
  set(anilistId: number, inputs: string, match: CachedMatch, lifetimeMs: number): void {
    const { result, method, confidence, reasons, candidates } = cachedMatchSchema.parse(match);
    const now = Date.now();
    const key = id.parse(anilistId);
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
  }

  /**
   * The season that was found in the series that the user chose, apart from the
   * automatic match, which "Undo" needs. Also given for a while after it is due
   * to be looked for again, for when TheTVDB can't be reached.
   */
  getSeason(anilistId: number, inputs: string): (CachedMatch & { dueAt: number }) | undefined {
    try {
      const known = this.kv.get(seasonKey(anilistId), foundSeason);
      return known?.matcher === this.matcher && known.inputs === inputs ? known.match : undefined;
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      this.writes.reportUnreadable(error);
      return undefined;
    }
  }

  setSeason(anilistId: number, inputs: string, match: CachedMatch, lifetimeMs: number): void {
    const value: z.infer<typeof foundSeason> = {
      matcher: this.matcher,
      inputs,
      match: { ...match, dueAt: Date.now() + lifetimeMs },
    };
    this.kv.cache(seasonKey(anilistId), value, lifetimeMs + SEASON_KEPT_MS);
  }

  /** Unlike the others, this throws if it fails: the old match would come back. */
  delete(anilistId: number): void {
    this.unwritten.delete(anilistId);
    access(() => this.db.prepare("DELETE FROM match_cache WHERE anilist_id = ?").run(anilistId));
  }

  /** Write what is left. Call this before the database is closed. */
  stop(): void {
    this.unwritten.stop();
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SEASON_KEPT_MS = 30 * DAY_MS;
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

  /**
   * Every stored value whose key starts with the prefix, as far as it has the
   * expected form, the newest first.
   *
   * @param part Only those that have this in their JSON. The others are not even
   * parsed, which takes a while for large ones.
   */
  getAll<T>(prefix: string, schema: z.ZodType<T>, part = ""): T[] {
    const rows = access(() =>
      this.db
        .prepare(
          `SELECT key, value FROM kv
           WHERE substr(key, 1, length(?1)) = ?1 AND (expires_at IS NULL OR expires_at > ?2)
             AND instr(value, ?3) > 0
           ORDER BY updated_at DESC`
        )
        .all(prefix, Date.now(), part)
    );
    const texts = new Map(
      rows.map((row) => z.object({ key: z.string(), value: z.string() }).parse(row)).map((row) => [row.key, row.value])
    );
    for (const key of [...this.unwritten.keys()].filter((one) => one.startsWith(prefix))) {
      const known = this.getUnwritten(key);
      if (known?.value.includes(part)) texts.set(key, known.value);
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

  /** Let a value expire later. That is written once a day at most, if it is possible. */
  keep(key: string, lifetimeMs: number): void {
    const expiresAt = Date.now() + lifetimeMs;
    const change = "UPDATE kv SET expires_at = ? WHERE key = ? AND expires_at < ?";
    cacheWritesOf(this.db).run(() => {
      this.db.prepare(change).run(expiresAt, key, expiresAt - DAY_MS);
    });
  }

  /** Delete those with the prefix that expire first, if there are more than `max`. */
  trim(prefix: string, max: number): void {
    cacheWritesOf(this.db).run(() => {
      this.db
        .prepare(
          `DELETE FROM kv WHERE key IN (
             SELECT key FROM kv WHERE substr(key, 1, length(?1)) = ?1
             ORDER BY expires_at DESC LIMIT -1 OFFSET ?2)`
        )
        .run(prefix, max);
    });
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
