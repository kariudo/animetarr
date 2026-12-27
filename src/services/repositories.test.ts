import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import type { CachedMatch, MatchDecision } from "../models";
import { type Database, openDatabase, StorageError } from "./db";
import { KeyValueStore, MatchCache, MatchOverrides } from "./repositories";

let db: Database;
let warnings: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
  db = openDatabase(":memory:");
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((message: string) => void warnings.push(message));
});
afterEach(() => {
  db.close();
  vi.useRealTimers();
});

describe("MatchOverrides", () => {
  it.each<MatchDecision>([
    { state: "matched", target: { kind: "series", tvdbId: 9, season: 2 } },
    { state: "matched", target: { kind: "series", tvdbId: 9, season: 0 } },
    { state: "matched", target: { kind: "series", tvdbId: 9, season: null } },
    { state: "matched", target: { kind: "movie", tmdbId: 7 } },
    { state: "not-listed", kind: "series" },
    { state: "not-listed", kind: "movie" },
    { state: "hidden", kind: "series" },
    { state: "hidden", kind: "movie" },
  ])("stores $state, replaces it and deletes it", (decision) => {
    const overrides = new MatchOverrides(db);
    overrides.set(1, { state: "matched", target: { kind: "series", tvdbId: 5, season: 5 } });
    overrides.set(1, decision);
    expect(overrides.get(1)).toEqual({ anilistId: 1, updatedAt: 1_000_000, ...decision });
    expect(overrides.get(2)).toBeUndefined();
    overrides.delete(1);
    expect(overrides.get(1)).toBeUndefined();
  });

  it("does not store what it could not read back", () => {
    const overrides = new MatchOverrides(db);
    expect(() =>
      overrides.set(1, { state: "matched", target: { kind: "movie", tmdbId: -1 } })
    ).toThrow();
    expect(overrides.get(1)).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it.each([
    ["an unknown state", "'series', 'other', 9, 1, NULL"],
    ["an unknown kind", "'other', 'hidden', NULL, NULL, NULL"],
    ["a series without an id", "'series', 'matched', NULL, 1, NULL"],
    ["a movie without an id", "'movie', 'matched', 9, NULL, NULL"],
  ])("logs and ignores a row with %s", (_case, values) => {
    db.exec(`INSERT INTO match_override VALUES (1, ${values}, 0)`);
    expect(new MatchOverrides(db).get(1)).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("Ignoring the stored match_override 1:")]);
  });
});

describe("MatchCache", () => {
  const match: CachedMatch = {
    result: { kind: "series", tvdbId: 9, season: null },
    method: "search",
    confidence: 87.5,
    candidates: [{ target: { kind: "movie", tmdbId: 7 }, title: "葬送のフリーレン", confidence: 40 }],
  };

  it("returns a match until it expires", () => {
    const cache = new MatchCache(db, "1");
    cache.set(1, match, 1000);
    vi.setSystemTime(1_000_999);
    expect(cache.get(1)).toEqual({ ...match, resolvedAt: 1_000_000 });
    vi.setSystemTime(1_001_000);
    expect(cache.get(1)).toBeUndefined();
  });

  it("remembers that nothing was found", () => {
    const cache = new MatchCache(db, "1");
    const none = { ...match, result: null, confidence: 0, candidates: [] };
    cache.set(1, none, 1000);
    expect(cache.get(1)).toMatchObject(none);
  });

  it("ignores matches made by another matcher, and replaces them", () => {
    new MatchCache(db, "1").set(1, match, 1000);
    const cache = new MatchCache(db, "2");
    expect(cache.get(1)).toBeUndefined();
    cache.set(1, match, 1000);
    expect(cache.get(1)).toMatchObject(match);
    cache.delete(1);
    expect(cache.get(1)).toBeUndefined();
  });

  it.each([
    ["broken JSON", "'{', 'search', 90, '[]'"],
    ["another shape", `'{"kind":"series"}', 'search', 90, '[]'`],
    ["an impossible confidence", "'null', 'search', 101, '[]'"],
  ])("logs and ignores a row with %s", (_case, values) => {
    db.exec(`INSERT INTO match_cache VALUES (1, '1', ${values}, 0, 9e15)`);
    expect(new MatchCache(db, "1").get(1)).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("Ignoring the stored match_cache 1:")]);
  });
});

describe("KeyValueStore", () => {
  it("stores, replaces and deletes values", () => {
    const kv = new KeyValueStore(db);
    kv.set("etag", "a");
    kv.set("etag", { b: [1] });
    vi.setSystemTime(9e12);
    expect(kv.get("etag", z.object({ b: z.array(z.number()) }))).toEqual({ b: [1] });
    kv.delete("etag");
    expect(kv.get("etag", z.unknown())).toBeUndefined();
  });

  it("forgets a value after its lifetime", () => {
    const kv = new KeyValueStore(db);
    kv.set("season", [1], 1000);
    expect(kv.get("season", z.unknown())).toEqual([1]);
    vi.setSystemTime(1_001_000);
    expect(kv.get("season", z.unknown())).toBeUndefined();
  });

  it("logs and ignores a value of the wrong type, without quoting it or its key", () => {
    const kv = new KeyValueStore(db);
    kv.set("token", { s3cret: "s3cret" });
    expect(kv.get("token", z.record(z.string(), z.number()))).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toMatch(/s3cret|token/);
  });
});

it("ignores a row with a number that is too large to read", () => {
  db.exec("INSERT INTO match_override VALUES (1, 'series', 'matched', 9007199254740993, 1, NULL, 0)");
  expect(new MatchOverrides(db).get(1)).toBeUndefined();
  expect(warnings).toEqual(["Ignoring the stored match_override 1: it holds a number that is too large"]);
});

describe("a database that is damaged while the server runs", () => {
  /** Overwrite every page but the first, which holds the list of tables. */
  function openDamaged(): Database {
    const dir = mkdtempSync(join(tmpdir(), "animetarr-damaged-"));
    const file = join(dir, "animetarr.db");
    openDatabase(file).close();
    const bytes = readFileSync(file);
    bytes.fill(0xff, 4096);
    writeFileSync(file, bytes);
    const damaged = new DatabaseSync(file);
    onTestFinished(() => {
      damaged.close();
      rmSync(dir, { recursive: true });
    });
    return damaged;
  }

  it("continues without the cache, and says so", () => {
    const cache = new MatchCache(openDamaged(), "1");
    expect(cache.get(1)).toBeUndefined();
    cache.set(1, { result: null, method: "search", confidence: 0, candidates: [] }, 1000);
    const warning = expect.stringMatching(/^Continuing without the match cache\..*damaged/) as unknown;
    expect(warnings).toEqual([warning, warning]);
  });

  it("reports that the user's decisions can't be read", () => {
    const damaged = openDamaged();
    const overrides = new MatchOverrides(damaged);
    expect(() => overrides.get(1)).toThrow(StorageError);
    expect(() => overrides.get(1)).toThrow(/^The database is damaged.*Restore a backup/);
    expect(() => new KeyValueStore(damaged).get("a", z.unknown())).toThrow(StorageError);
  });
});
