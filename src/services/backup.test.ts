import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";

import { backUp, restore } from "./backup";
import { openDatabase } from "./db";
import { KeyValueStore } from "./repositories";

let dir: string;
const path = (name: string) => join(dir, name);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "animetarr-backup-"));
  return () => rmSync(dir, { recursive: true });
});

/** The database as a running server has it. */
function serve() {
  const db = openDatabase(path("animetarr.db"));
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  return { db, kv: new KeyValueStore(db) };
}

function valueIn(name: string): unknown {
  const db = openDatabase(path(name));
  try {
    return new KeyValueStore(db).get("a", z.unknown());
  } finally {
    db.close();
  }
}

function set(value: string) {
  const { db, kv } = serve();
  kv.set("a", value);
  db.close();
}

/** Leave the files as a killed server does, with changes only in the log. */
function setAndKill(value: string) {
  const { db, kv } = serve();
  kv.set("a", value);
  const files = ["animetarr.db", "animetarr.db-wal"].map((name) => [name, readFileSync(path(name))] as const);
  db.close();
  for (const [name, bytes] of files) writeFileSync(path(name), bytes);
}

describe("backUp", () => {
  it("makes a private copy while the server is running", async () => {
    serve().kv.set("a", "saved");
    expect(await backUp(dir)).toBe(path("backup.db"));
    expect(statSync(path("backup.db")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter((name) => name.startsWith("backup"))).toEqual(["backup.db"]);
    expect(valueIn("backup.db")).toBe("saved");
  });

  it("keeps the earlier backup if the database is damaged", async () => {
    writeFileSync(path("backup.db"), "earlier");
    writeFileSync(path("animetarr.db"), "damaged".repeat(1000));
    await expect(backUp(dir)).rejects.toThrow(/animetarr.db is damaged/);
    expect(readFileSync(path("backup.db"), "utf8")).toBe("earlier");
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it("says that there is no database, without creating one", async () => {
    await expect(backUp(dir)).rejects.toThrow("There is no database");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("restore", () => {
  it("replaces the database and keeps the old one, with what was only in its log", async () => {
    set("old");
    await backUp(dir);
    setAndKill("new");
    expect(await restore(dir)).toBe(path("before-restore.db"));
    expect(readdirSync(dir).sort()).toEqual(["animetarr.db", "backup.db", "before-restore.db"]);
    expect(statSync(path("animetarr.db")).mode & 0o777).toBe(0o600);
    expect(valueIn("animetarr.db")).toBe("old");
    expect(valueIn("before-restore.db")).toBe("new");
  });

  it("works without a database and replaces a damaged one", async () => {
    set("old");
    await backUp(dir);
    rmSync(path("animetarr.db"));
    expect(await restore(dir)).toBeUndefined();
    expect(valueIn("animetarr.db")).toBe("old");
    writeFileSync(path("animetarr.db"), "damaged");
    expect(await restore(dir)).toBeDefined();
    expect(valueIn("animetarr.db")).toBe("old");
    expect(readFileSync(path("before-restore.db"), "utf8")).toBe("damaged");
  });

  it.each([
    ["missing", () => undefined, "There is no backup"],
    ["not a database", () => writeFileSync(path("backup.db"), "x".repeat(5000)), "is damaged"],
    ["empty", () => writeFileSync(path("backup.db"), ""), "backup.db is empty"],
    [
      "from another program",
      () => {
        const db = new DatabaseSync(path("backup.db"));
        db.exec("CREATE TABLE a (x)");
        db.close();
      },
      "is not an Animetarr database",
    ],
  ])("changes nothing if the backup is %s", async (_case, prepare, message) => {
    setAndKill("new");
    prepare();
    const before = readdirSync(dir);
    const log = readFileSync(path("animetarr.db-wal"));
    const attempt = restore(dir);
    await expect(attempt).rejects.toThrow(message);
    await expect(attempt).rejects.toThrow("Nothing has been changed.");
    expect(readdirSync(dir)).toEqual(before);
    expect(readFileSync(path("animetarr.db-wal")).equals(log)).toBe(true);
    expect(valueIn("animetarr.db")).toBe("new");
  });

  it("refuses while the server is running", async () => {
    const { kv } = serve();
    kv.set("a", "new");
    await backUp(dir);
    await expect(restore(dir)).rejects.toThrow("Stop Animetarr first");
    expect(existsSync(path("before-restore.db"))).toBe(false);
    expect(kv.get("a", z.unknown())).toBe("new");
  });

  it("restores a copy that was kept elsewhere", async () => {
    set("old");
    await backUp(dir);
    copyFileSync(path("backup.db"), path("elsewhere"));
    rmSync(path("backup.db"));
    set("new");
    copyFileSync(path("elsewhere"), path("backup.db"));
    await restore(dir);
    expect(valueIn("animetarr.db")).toBe("old");
  });
});
