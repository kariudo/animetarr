// Backs up and restores the database file. Run by data.ts, not by the server.
import {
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
import { checkDatabase, explain, isBusy, StorageError } from "./db";
import { createPrivateFile, FILE_NAME } from "./storage";

const BACKUP_NAME = "backup.db";
const REPLACED_NAME = "before-restore.db";
/** What SQLite may keep next to a database. */
const SIDE_FILES = ["-wal", "-shm", "-journal"];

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
 * is copied and checked first, and the replaced database is kept.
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
    copyFileSync(source, temporary);
    finish(temporary, `The backup ${source}`);

    // This may run as root, but the server has to be able to use the result.
    const { uid, gid } = statSync(exists(file) ? file : dir);
    chownSync(temporary, uid, gid);
    if (exists(file)) {
      replaced = join(dir, REPLACED_NAME);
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

/** Copy the current database, with its log if that can't be merged into it. */
function setAside(file: string, target: string, uid: number, gid: number): void {
  try {
    const db = new DatabaseSync(file, { timeout: 1000 });
    try {
      // Merges the log. It fails while another process has the database open.
      db.exec("PRAGMA journal_mode = DELETE");
    } finally {
      db.close();
    }
  } catch (error) {
    if (isBusy(error)) {
      throw new StorageError(
        `The database ${file} is in use. Stop Animetarr first. Nothing has been changed.`
      );
    }
    // It is damaged, which may be why a backup is being restored.
  }
  for (const suffix of ["", ...SIDE_FILES]) {
    rmSync(target + suffix, { force: true });
    if (suffix === "-shm" || !exists(file + suffix)) continue;
    createPrivateFile(target + suffix);
    copyFileSync(file + suffix, target + suffix);
    chownSync(target + suffix, uid, gid);
    sync(target + suffix);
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
