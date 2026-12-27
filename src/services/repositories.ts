// Typed access to the tables. Rows are checked like replies from other services:
// one that is not valid is logged and treated as missing, but never deleted.
import { z } from "zod";

import { describeIssues } from "../errors";
import {
  type CachedMatch,
  cachedMatchSchema,
  type MatchDecision,
  type MatchOverride,
  matchTargetSchema,
} from "../models";
import type { Database } from "./db";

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
    updated_at: time,
  })
  .transform((row, context): MatchOverride => {
    const common = { anilistId: row.anilist_id, updatedAt: row.updated_at };
    if (row.state !== "matched") return { ...common, state: row.state, kind: row.kind };
    const target = matchTargetSchema.safeParse(
      row.kind === "series"
        ? { kind: row.kind, tvdbId: row.tvdb_id, season: row.tvdb_season }
        : { kind: row.kind, tmdbId: row.tmdb_id }
    );
    if (target.success) return { ...common, state: row.state, target: target.data };
    context.addIssue({ code: "custom", message: `Not a valid ${row.kind} match` });
    return z.NEVER;
  });

/** The user's own decisions, which take precedence over any found match. */
export class MatchOverrides {
  constructor(private readonly db: Database) {}

  get(anilistId: number): MatchOverride | undefined {
    const row = this.db.prepare("SELECT * FROM match_override WHERE anilist_id = ?").get(anilistId);
    return check(overrideRow, row, `match_override ${anilistId}`);
  }

  /** Save a decision, replacing the earlier one for this AniList entry. */
  set(anilistId: number, decision: MatchDecision): void {
    const target = decision.state === "matched" ? decision.target : undefined;
    const row = {
      anilist_id: anilistId,
      kind: decision.state === "matched" ? decision.target.kind : decision.kind,
      state: decision.state,
      tvdb_id: target?.kind === "series" ? target.tvdbId : null,
      tvdb_season: target?.kind === "series" ? target.season : null,
      tmdb_id: target?.kind === "movie" ? target.tmdbId : null,
      updated_at: Date.now(),
    };
    // Never store what could not be read back.
    overrideRow.parse(row);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO match_override
           (anilist_id, kind, state, tvdb_id, tvdb_season, tmdb_id, updated_at)
         VALUES
           (:anilist_id, :kind, :state, :tvdb_id, :tvdb_season, :tmdb_id, :updated_at)`
      )
      .run(row);
  }

  delete(anilistId: number): void {
    this.db.prepare("DELETE FROM match_override WHERE anilist_id = ?").run(anilistId);
  }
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
    candidates: json.pipe(cachedMatchSchema.shape.candidates),
    resolved_at: time,
  })
  .transform(({ resolved_at, ...match }) => ({ ...match, resolvedAt: resolved_at }));

/** Matches that were found automatically, to be looked up again later. */
export class MatchCache {
  /**
   * @param matcher Identifies the rules that produce the matches. Entries made
   * under another name are ignored, so change it whenever the rules or the shape
   * of a match change.
   */
  constructor(
    private readonly db: Database,
    private readonly matcher: string
  ) {}

  get(anilistId: number): (CachedMatch & { resolvedAt: number }) | undefined {
    const row = this.db
      .prepare("SELECT * FROM match_cache WHERE anilist_id = ? AND matcher = ? AND expires_at > ?")
      .get(anilistId, this.matcher, Date.now());
    return check(cacheRow, row, `match_cache ${anilistId}`);
  }

  set(anilistId: number, match: CachedMatch, lifetimeMs: number): void {
    const { result, method, confidence, candidates } = cachedMatchSchema.parse(match);
    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO match_cache
           (anilist_id, matcher, result, method, confidence, candidates, resolved_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id.parse(anilistId),
        this.matcher,
        JSON.stringify(result),
        method,
        confidence,
        JSON.stringify(candidates),
        now,
        now + lifetimeMs
      );
  }

  delete(anilistId: number): void {
    this.db.prepare("DELETE FROM match_cache WHERE anilist_id = ?").run(anilistId);
  }
}

/** Single values, stored as JSON under a name. */
export class KeyValueStore {
  constructor(private readonly db: Database) {}

  get<T>(key: string, schema: z.ZodType<T>): T | undefined {
    const row = this.db
      .prepare("SELECT value FROM kv WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)")
      .get(key, Date.now());
    return check(z.object({ value: json.pipe(schema) }), row, `kv "${key}"`)?.value;
  }

  /** @param lifetimeMs Forget the value after this time. By default it is kept. */
  set(key: string, value: unknown, lifetimeMs?: number): void {
    const now = Date.now();
    this.db
      .prepare("INSERT OR REPLACE INTO kv (key, value, updated_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(key, JSON.stringify(value), now, lifetimeMs === undefined ? null : now + lifetimeMs);
  }

  delete(key: string): void {
    this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
  }
}

function check<T>(schema: z.ZodType<T>, row: unknown, name: string): T | undefined {
  if (row === undefined) return undefined;
  const result = schema.safeParse(row);
  if (result.success) return result.data;
  console.warn(`Ignoring the stored ${name}: ${describeIssues(result.error, "row")}`);
  return undefined;
}
