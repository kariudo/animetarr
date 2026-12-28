import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";

import { type Database, openDatabase, StorageError, isRefusal } from "./db";
import { APPLICATION_ID, MIGRATIONS } from "./migrations";
import { BlockStore } from "./blockStore";

function newFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "animetarr-db-"));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  return join(dir, "animetarr.db");
}

function open(path: string, migrations?: readonly string[]): Database {
  const db = openDatabase(path, migrations);
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

const pragma = (db: Database, name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {});
const tables = (db: Database) =>
  db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map((row) => row.name);

const id = `PRAGMA application_id = ${APPLICATION_ID};`;
const v1 = [`${id} CREATE TABLE a (x INTEGER) STRICT; INSERT INTO a VALUES (1)`];
const v3 = [...v1, "ALTER TABLE a ADD COLUMN y TEXT", "UPDATE a SET y = 'new'"];

describe("openDatabase", () => {
  it("creates the tables in a new file, with its settings", () => {
    const db = open(newFile());
    expect(tables(db)).toEqual(["block_entry", "block_exception", "kv", "match_cache", "match_override", "passkey", "session", "show_traits", "suggestion_dismissal"]);
    expect(pragma(db, "user_version")).toEqual([MIGRATIONS.length]);
    expect(pragma(db, "journal_mode")).toEqual(["wal"]);
    expect(pragma(db, "foreign_keys")).toEqual([1]);
    expect(pragma(db, "busy_timeout")).toEqual([5000]);
  });

  it("upgrades a database of the first version, keeping the user's decisions", () => {
    const path = newFile();
    const first = open(path, MIGRATIONS.slice(0, 1));
    first.exec(`
      INSERT INTO match_override (anilist_id, kind, state, tvdb_id, tvdb_season, tmdb_id, updated_at) VALUES (1, 'series', 'matched', 9, 2, NULL, 0);
      INSERT INTO match_cache VALUES (1, '1', 'null', 'search', 0, '[]', 0, 9e15);
    `);
    first.close();
    const db = open(path);
    expect(db.prepare("SELECT tvdb_id FROM match_override").all()).toHaveLength(1);
    expect(db.prepare("SELECT reasons, inputs FROM match_cache").all()).toEqual([]);
  });

  it("keeps the names of older block entries, which the user may have chosen", () => {
    const path = newFile();
    const old = open(path, MIGRATIONS.slice(0, 6));
    old.exec("INSERT INTO block_entry (anilist_id, name, created_at) VALUES (21, 'Pirates', 1)");
    old.close();
    expect(new BlockStore(open(path)).getAll()).toEqual([
      { id: 21, name: "Pirates", createdAt: 1, hasOwnName: true, hasDeclinedWider: false, exceptions: [] },
    ]);
  });

  it("runs only the missing migrations and keeps the data", () => {
    const file = newFile();
    open(file, v1).close();
    const db = open(file, v3);
    expect(db.prepare("SELECT * FROM a").all()).toEqual([{ x: 1, y: "new" }]);
    db.close();
    const again = open(file, v3);
    expect(again.prepare("SELECT * FROM a").all()).toHaveLength(1);
    expect(pragma(again, "user_version")).toEqual([3]);
  });

  it("undoes every step when one fails", () => {
    const file = newFile();
    open(file, v1).close();
    expect(() => openDatabase(file, [...v1, "CREATE TABLE b (x)", "DROP TABLE missing"])).toThrow(
      StorageError
    );
    const db = open(file, v1);
    expect(tables(db)).toEqual(["a"]);
    expect(pragma(db, "user_version")).toEqual([1]);
  });

  it("refuses a database from a newer version and leaves it as it is", () => {
    const file = newFile();
    open(file, v3).close();
    const before = readFileSync(file);
    expect(() => openDatabase(file, v1)).toThrow(/newer version of Animetarr \(database version 3;.*up to 1\)/);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(join(file, ".."))).toEqual(["animetarr.db"]);
  });

  it("refuses a file that is not a database", () => {
    const file = newFile();
    writeFileSync(file, "not a database, but long enough to look at".repeat(50));
    expect(() => openDatabase(file)).toThrow(/is damaged or is not a database/);
  });

  it.each([
    ["another program's", "CREATE TABLE a (x)"],
    ["another program's, with an id", "PRAGMA application_id = 5"],
    ["one with a version but no id", "PRAGMA user_version = 1; CREATE TABLE a (x)"],
    ["one with a negative version", `${id} PRAGMA user_version = -1`],
  ])("refuses %s database and leaves it as it is", (_case, sql) => {
    const file = newFile();
    const other = new DatabaseSync(file);
    other.exec(sql);
    other.close();
    const before = readFileSync(file);
    expect(() => openDatabase(file)).toThrow(/is not an Animetarr database/);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("finds damage inside a table", () => {
    const file = newFile();
    open(file, [`${id} CREATE TABLE a (x TEXT); INSERT INTO a VALUES (hex(zeroblob(20000)))`]).close();
    const bytes = readFileSync(file);
    bytes.fill(0xff, 4096, 8192);
    writeFileSync(file, bytes);
    expect(() => openDatabase(file, v1)).toThrow(/is damaged or is not a database/);
  });

  it("waits for a process that is creating the same database", async () => {
    // A lock on a file that is not in WAL mode yet, held for a short time.
    const file = newFile();
    const script = `
      const db = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(file)});
      db.exec("BEGIN IMMEDIATE");
      console.log("locked");
      setTimeout(() => { db.exec("ROLLBACK"); db.close(); }, 300);`;
    const child = spawn(process.execPath, ["-e", script]);
    await once(child.stdout, "data");
    expect(pragma(open(file), "journal_mode")).toEqual(["wal"]);
  });

  it("keeps everything that was written before the process was killed", () => {
    const file = newFile();
    const db = open(file, v1);
    db.exec("INSERT INTO a VALUES (2)");
    // What a killed process leaves behind: the file and its log, not merged.
    const copy = newFile();
    for (const suffix of ["", "-wal"]) writeFileSync(copy + suffix, readFileSync(file + suffix));
    expect(open(copy, v1).prepare("SELECT x FROM a").all()).toEqual([{ x: 1 }, { x: 2 }]);
  });

  it("lets another connection read while one writes", () => {
    const file = newFile();
    const db = open(file, v1);
    db.exec("BEGIN IMMEDIATE; INSERT INTO a VALUES (2)");
    const other = new DatabaseSync(file, { readOnly: true });
    expect(other.prepare("SELECT * FROM a").all()).toHaveLength(1);
    other.close();
    db.exec("COMMIT");
  });
});

it("tells what is wrong with the database from what it refuses", () => {
  const isRefused = (errcode: number) => isRefusal(Object.assign(new Error(), { errcode, errstr: "x" }));
  // In use, locked, out of memory, read-only, unreadable, damaged, full, can't
  // be opened, locking protocol and not a database. The last one is a detailed code.
  expect([5, 6, 7, 8, 10, 11, 13, 14, 15, 26, 5 + 256].filter(isRefused)).toEqual([]);
  // An error in the statement, a value that is too big, and a constraint.
  expect([1, 18, 19, 19 + 256].filter(isRefused)).toHaveLength(4);
  expect(isRefusal(new TypeError("a bug"))).toBe(false);
});
