// Backs up and restores the database file. Run by data.ts, not by the server.
import {
  chmodSync,
  chownSync,
  closeSync,
  copyFileSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

import { errorCode } from "../errors";
import { checkDatabase, explain, isBusy, NewerDatabaseError, StorageError } from "./db";
import { createPrivateFile, FILE_NAME } from "./storage";

const BACKUP_NAME = "backup.db";
/** Changes that SQLite may keep next to a database until it merges them. */
const LOGS = ["-wal", "-journal"];
const SIDE_FILES = [...LOGS, "-shm"];

/**
 * Write a complete copy of the database, also while the server is using it.
 * An earlier backup is only replaced once the new one is complete.
 *
 * @returns The path of the copy.
 */
export async function backUp(dir: string): Promise<string> {
  const file = join(dir, FILE_NAME);
  const target = join(dir, BACKUP_NAME);
  if (!exists(file)) throw new StorageError(`There is no database at ${file}.`);

  await viaTemporary(target, `The database ${file}`, async (temporary) => {
    const source = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try {
      // In one step, or writes by the server would make it start again.
      await backup(source, temporary, { rate: 1_000_000 });
    } finally {
      source.close();
    }
    finish(temporary, `The database ${file}`);
    renameSync(temporary, target);
  });
  return target;
}

/**
 * Replace the database with the backup, while the server is stopped. The backup
 * is copied and checked first, and every replaced database is kept.
 *
 * @returns The path of the replaced database, if there was one.
 */
export async function restore(dir: string): Promise<string | undefined> {
  const file = join(dir, FILE_NAME);
  const source = join(dir, BACKUP_NAME);
  if (!exists(source)) {
    throw new StorageError(`There is no backup at ${source}. Nothing has been changed.`);
  }

  let replaced: string | undefined;
  await viaTemporary(file, `The database ${file}`, (temporary) => {
    copyPrivately(source, temporary);
    finish(temporary, `The backup ${source}`);

    // This may run as root, but the server has to be able to use the result.
    const { uid, gid } = statSync(exists(file) ? file : dir);
    chownSync(temporary, uid, gid);
    if (exists(file)) {
      replaced = unusedName(dir);
      setAside(file, replaced, uid, gid);
    }
    // A log left by a killed server belongs to the old database only.
    for (const suffix of SIDE_FILES) rmSync(file + suffix, { force: true });
    renameSync(temporary, file);
  });
  return replaced;
}

/** Unlike existsSync, this fails if it can't tell, e.g. without permission. */
function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

/** A name that no earlier restore has used, not even one that was killed. */
function unusedName(dir: string): string {
  const time = new Date().toISOString().replace(/\.\d+|[-:]/g, "");
  for (let count = 1; ; count++) {
    const path = join(dir, `before-restore-${time}${count === 1 ? "" : `-${count}`}.db`);
    if (!["", ".tmp", ...SIDE_FILES].some((suffix) => exists(path + suffix))) return path;
  }
}

/** Copy a file for its owner alone, whatever the mode of the original is. */
function copyPrivately(from: string, to: string): void {
  createPrivateFile(to);
  copyFileSync(from, to);
  // Copying a file also copies its mode.
  chmodSync(to, 0o600);
}

/**
 * Copy the current database to `target`: as a single file if it is sound, and
 * otherwise exactly as it is, with its log next to it.
 */
function setAside(file: string, target: string, uid: number, gid: number): void {
  const temporary = `${target}.tmp`;
  const copy = (suffix: string) => {
    if (!exists(file + suffix)) return;
    copyPrivately(file + suffix, temporary + suffix);
    chownSync(temporary + suffix, uid, gid);
    sync(temporary + suffix);
  };
  try {
    // Before SQLite opens the file, since it deletes a log that it can't read.
    for (const suffix of ["", ...LOGS]) copy(suffix);
    if (mergeLog(file)) {
      for (const suffix of LOGS) rmSync(temporary + suffix, { force: true });
      copy("");
    }
    // The database last, so that it only has its name when all is complete.
    for (const suffix of [...LOGS, ""]) {
      if (exists(temporary + suffix)) renameSync(temporary + suffix, target + suffix);
    }
  } catch (error) {
    for (const suffix of ["", ...LOGS]) rmSync(temporary + suffix, { force: true });
    throw error;
  }
}

/** @returns Whether the database is sound and is now a single file. */
function mergeLog(file: string): boolean {
  try {
    const db = new DatabaseSync(file, { timeout: 1000 });
    try {
      // It fails while another process has the database open.
      db.exec("PRAGMA journal_mode = DELETE");
      checkDatabase(db, file);
      return true;
    } finally {
      db.close();
    }
  } catch (error) {
    if (!isBusy(error)) return false;
    throw new StorageError(
      `The database ${file} is in use. Stop Animetarr first. Nothing has been changed.`
    );
  }
}

/** Give a private temporary file to `work`, and remove it if it is still there. */
async function viaTemporary(
  target: string,
  subject: string,
  work: (temporary: string) => void | Promise<void>
): Promise<void> {
  const temporary = `${target}.tmp`;
  const remove = () => {
    for (const suffix of ["", ...SIDE_FILES]) rmSync(temporary + suffix, { force: true });
  };
  remove();
  try {
    createPrivateFile(temporary);
    await work(temporary);
  } catch (error) {
    throw explain(error, subject);
  } finally {
    remove();
  }
}

/** Make a copied database a single file, check it and write it to the disk. */
function finish(path: string, subject: string): void {
  try {
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA journal_mode = DELETE");
      if (checkDatabase(db, path) === 0) throw new StorageError(`${subject} is empty.`);
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof NewerDatabaseError) {
      throw new StorageError(
        `${subject} was written by a newer version of Animetarr. Use that version for it. Nothing has been changed.`,
        { cause: error }
      );
    }
    const reason = explain(error, subject);
    if (!(reason instanceof StorageError)) throw reason;
    // The copy is only a temporary file, so name the original.
    throw new StorageError(
      `${reason.message.replace(`The database ${path}`, subject).replace(path, subject)} Nothing has been changed.`,
      { cause: error }
    );
  }
  sync(path);
}

function sync(path: string): void {
  const descriptor = openSync(path, "r+");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}
