import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import type { CachedMatch } from "../models";
import { listen } from "../testing/stubServer";
import { cacheWritesOf, PAUSE_MS } from "./cacheWrites";
import { openDatabase } from "./db";
import { KeyValueStore, MatchCache, MatchOverrides } from "./repositories";
import { Sessions } from "./sessions";
import { SupportPrompt } from "./support";

const NOW = Date.UTC(2026, 11, 27, 12);
const HOUR_MS = 60 * 60_000;
const match: CachedMatch = {
  result: { kind: "series", tvdbId: 9, season: 1 },
  method: "search",
  confidence: 90,
  reasons: [],
  candidates: [],
};

let warn: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW });
  warn = vi.spyOn(console, "warn").mockReturnValue();
  log = vi.spyOn(console, "log").mockReturnValue();
  return () => void vi.useRealTimers();
});

function start() {
  const directory = mkdtempSync(join(tmpdir(), "animetarr-writes-"));
  const path = join(directory, "test.db");
  const db = openDatabase(path);
  const other = new DatabaseSync(path);
  onTestFinished(() => {
    other.close();
    if (db.isOpen) db.close();
    rmSync(directory, { recursive: true });
  });
  return {
    db,
    count: () => other.prepare("SELECT count(*) AS n FROM match_cache").get()?.n,
    lock: () => other.exec("BEGIN IMMEDIATE"),
    unlock: () => other.exec("ROLLBACK"),
  };
}

/** Waiting for the lock even once would take 5 seconds. */
async function quickly<T>(work: () => T | Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await work();
  expect(performance.now() - started).toBeLessThan(2_500);
  return result;
}

describe("the match cache", () => {
  it("writes the matches of a season together, and has them before that", () => {
    const { db, count } = start();
    const exec = vi.spyOn(db, "exec");
    const cache = new MatchCache(db, "1");
    for (let id = 1; id <= 100; id++) cache.set(id, "in", match, HOUR_MS);
    expect(cache.get(100, "in")).toEqual({ ...match, resolvedAt: NOW });
    expect(cache.get(100, "other")).toBeUndefined();
    expect(count()).toBe(0);
    vi.advanceTimersByTime(1_000);
    expect(count()).toBe(100);
    expect(exec.mock.calls.filter(([sql]) => sql === "COMMIT")).toHaveLength(1);
    expect(new MatchCache(db, "1").get(100, "in")).toEqual({ ...match, resolvedAt: NOW });
  });

  it("does not use an unwritten match that is too old or was removed", () => {
    const { db } = start();
    const cache = new MatchCache(db, "1");
    cache.set(1, "in", match, 500);
    cache.set(2, "in", match, HOUR_MS);
    cache.delete(2);
    vi.setSystemTime(NOW + 600);
    expect(cache.get(1, "in")).toBeUndefined();
    expect(cache.get(2, "in")).toBeUndefined();
  });

  it("keeps the matches while the database is locked, and writes them later", async () => {
    const { db, count, lock, unlock } = start();
    const cache = new MatchCache(db, "1");
    lock();
    await quickly(() => {
      for (let id = 1; id <= 100; id++) {
        cache.set(id, "in", match, HOUR_MS);
        vi.advanceTimersByTime(1_000);
      }
    });
    expect(cache.get(100, "in")).toMatchObject(match);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("in use by another process"));
    unlock();
    vi.advanceTimersByTime(PAUSE_MS);
    expect(count()).toBe(100);
    expect(log).toHaveBeenCalledExactlyOnceWith("The database can be written again.");
  });

  it("writes what is left when it is stopped, and nothing after the database is closed", () => {
    const { db, count } = start();
    const cache = new MatchCache(db, "1");
    cache.set(1, "in", match, HOUR_MS);
    cache.stop();
    expect(count()).toBe(1);
    cache.set(2, "in", match, HOUR_MS);
    db.close();
    vi.advanceTimersByTime(PAUSE_MS);
    expect(count()).toBe(1);
  });
});

describe("a locked database", () => {
  it("is not waited for by anything that can be done without", async () => {
    const { db, lock } = start();
    const kv = new KeyValueStore(db);
    const overrides = new MatchOverrides(db);
    const target = { kind: "series" as const, tvdbId: 9, season: 1 };
    overrides.setTitle(target, "Old");
    const old = overrides.titleOf(target);
    lock();
    await quickly(() => {
      expect(kv.setIfPossible("a", 1)).toBe(false);
      expect(old && overrides.renewTitle(target, "New", old)).toBe(false);
      new SupportPrompt(kv).recordAdded();
      expect(new SupportPrompt(kv).visit("2026-12-27")).toBe(false);
    });
    expect(warn).toHaveBeenCalledOnce();
    // What the user saves still waits, and says so if it fails.
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5_000 });
    db.exec("PRAGMA busy_timeout = 1");
    expect(() => kv.set("a", 1)).toThrow("in use by another process");
    expect(() => overrides.set(1, { state: "matched", target })).toThrow("in use by another process");
  });

  it("is not tried again for a minute, and nothing is half written", () => {
    const { db, lock, unlock } = start();
    const kv = new KeyValueStore(db);
    lock();
    expect(kv.setIfPossible("a", 1)).toBe(false);
    unlock();
    expect(kv.setIfPossible("a", 1)).toBe(false);
    vi.setSystemTime(NOW + PAUSE_MS);
    expect(kv.setIfPossible("a", 1)).toBe(true);
    expect(() =>
      cacheWritesOf(db).run(() => {
        kv.set("b", 1);
        throw new TypeError("a bug");
      })
    ).toThrow(TypeError);
    expect(kv.get("a", z.number())).toBe(1);
    expect(kv.get("b", z.number())).toBeUndefined();
  });

  it("neither signs anyone out nor holds up their requests", async () => {
    const { db, lock, unlock } = start();
    const sessions = new Sessions(db, "password");
    const app = express();
    app.post("/", (req, res) => {
      sessions.start(req, res, { remember: true });
      res.end();
    });
    app.get("/", (req, res) => void res.json(sessions.resume(req, res)));
    const baseUrl = await listen(app);
    const cookie = (await fetch(baseUrl, { method: "POST" })).headers.getSetCookie()[0].split(";")[0];
    const get = async () => {
      const reply = await fetch(baseUrl, { headers: { cookie } });
      return { isSignedIn: await reply.json(), renewed: reply.headers.getSetCookie().length };
    };
    vi.setSystemTime(NOW + HOUR_MS);
    lock();
    for (let i = 0; i < 3; i++) {
      expect(await quickly(get)).toEqual({ isSignedIn: true, renewed: 0 });
    }
    unlock();
    vi.setSystemTime(NOW + HOUR_MS + PAUSE_MS);
    expect(await get()).toEqual({ isSignedIn: true, renewed: 1 });
  });
});

it.each([
  ["read-only", "PRAGMA query_only = 1", "readonly"],
  ["full", "PRAGMA max_page_count = 1", "the disk is full"],
])("logs once that the database is %s", (_case, sql, message) => {
  const { db } = start();
  const kv = new KeyValueStore(db);
  db.exec(sql);
  for (let i = 0; i < 5; i++) {
    expect(kv.setIfPossible("a", "x".repeat(100_000))).toBe(false);
    vi.setSystemTime(Date.now() + PAUSE_MS);
  }
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(message));
});
