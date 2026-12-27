import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import { backUp, restore } from "./backup";
import { openDatabase } from "./db";
import { KeyValueStore } from "./repositories";

// So that a test can make it fail.
vi.mock(import("node:fs"), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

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
    const replaced = await restore(dir);
    expect(replaced).toMatch(/\/before-restore-\d{8}T\d{6}Z\.db$/);
    expect(readdirSync(dir).sort()).toEqual(["animetarr.db", "backup.db", basename(replaced ?? "")]);
    expect(statSync(path("animetarr.db")).mode & 0o777).toBe(0o600);
    expect(valueIn("animetarr.db")).toBe("old");
    expect(valueIn(basename(replaced ?? ""))).toBe("new");
  });

  it("works without a database and replaces a damaged one", async () => {
    set("old");
    await backUp(dir);
    rmSync(path("animetarr.db"));
    expect(await restore(dir)).toBeUndefined();
    expect(valueIn("animetarr.db")).toBe("old");
    writeFileSync(path("animetarr.db"), "damaged");
    writeFileSync(path("animetarr.db-wal"), "its log");
    const replaced = (await restore(dir)) ?? "";
    expect(valueIn("animetarr.db")).toBe("old");
    expect(readFileSync(replaced, "utf8")).toBe("damaged");
    expect(readFileSync(`${replaced}-wal`, "utf8")).toBe("its log");
  });

  it("keeps every replaced database, also within one second", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 0, 2, 3, 4, 5) });
    onTestFinished(() => void vi.useRealTimers());
    set("stale");
    await backUp(dir);
    set("newest");
    const names: string[] = [];
    // The third is what running it again after a kill at the very end does.
    for (let i = 0; i < 3; i++) names.push(basename((await restore(dir)) ?? ""));
    expect(names).toEqual([
      "before-restore-20260102T030405Z.db",
      "before-restore-20260102T030405Z-2.db",
      "before-restore-20260102T030405Z-3.db",
    ]);
    expect(names.map(valueIn)).toEqual(["newest", "stale", "stale"]);
  });

  it("leaves what an interrupted restore left behind", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 0, 2, 3, 4, 5) });
    onTestFinished(() => void vi.useRealTimers());
    set("old");
    await backUp(dir);
    const orphan = path("before-restore-20260102T030405Z.db-wal");
    writeFileSync(orphan, "log");
    expect(await restore(dir)).toBe(path("before-restore-20260102T030405Z-2.db"));
    expect(readFileSync(orphan, "utf8")).toBe("log");
  });

  it("keeps the only complete copy of a damaged database if it can't be renamed", async () => {
    set("old");
    await backUp(dir);
    writeFileSync(path("animetarr.db"), "damaged");
    writeFileSync(path("animetarr.db-wal"), "its log");
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    });
    await expect(restore(dir)).rejects.toThrow(/could not be set aside \(ENOSPC\).*kept: .*\.db\.tmp and /);
    const [copy, log] = readdirSync(dir).filter((name) => name.startsWith("before-restore")).sort();
    expect(readFileSync(path(copy), "utf8")).toBe("damaged");
    expect(readFileSync(path(log), "utf8")).toBe("its log");
    // Another attempt does not touch it.
    await restore(dir);
    expect(readFileSync(path(copy), "utf8")).toBe("damaged");
    expect(valueIn("animetarr.db")).toBe("old");
  });

  it("writes to no file that a link at a temporary name leads to", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 0, 2, 3, 4, 5) });
    onTestFinished(() => void vi.useRealTimers());
    set("old");
    await backUp(dir);
    const outside = path("outside");
    symlinkSync(outside, path("before-restore-20260102T030405Z.db.tmp"));
    symlinkSync(outside, path("animetarr.db.tmp"));
    expect(await restore(dir)).toBe(path("before-restore-20260102T030405Z-2.db"));
    expect(readdirSync(dir)).not.toContain("outside");
  });

  it.each([0o400, 0o644])("makes the result private and writable from a %o backup", async (mode) => {
    set("old");
    await backUp(dir);
    chmodSync(path("backup.db"), mode);
    chmodSync(path("animetarr.db"), 0o644);
    const replaced = (await restore(dir)) ?? "";
    for (const file of [path("animetarr.db"), replaced]) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    set("written");
    expect(valueIn("animetarr.db")).toBe("written");
  });

  it("says which version to use for a backup that is too new", async () => {
    set("old");
    await backUp(dir);
    const db = new DatabaseSync(path("backup.db"));
    db.exec("PRAGMA user_version = 99");
    db.close();
    await expect(restore(dir)).rejects.toThrow(
      `The backup ${path("backup.db")} was written by a newer version of Animetarr. Use that version for it.`
    );
    expect(valueIn("animetarr.db")).toBe("old");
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
    expect(readdirSync(dir).some((name) => name.startsWith("before-restore"))).toBe(false);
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
