// Decides where data is kept, and what happens when it can't be kept there.
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { Config } from "../config";
import { errorCode } from "../errors";
import type { DataLifetime } from "../models/api";
import { type Database, openDatabase, StorageError } from "./db";

export const FILE_NAME = "animetarr.db";

export interface Storage {
  db: Database;
  /** The database file, or undefined if the data is only kept in memory. */
  file?: string;
  lifetime: DataLifetime;
}

/**
 * Open the database in the data directory.
 *
 * Installs from before there was a data directory have to keep starting. So if
 * nobody asked for the data to be kept, by setting DATA_DIR or by mounting
 * something, a directory that can't be used only causes a warning.
 *
 * @throws StorageError if the data was meant to be kept, or if there is data
 * already, which must not seem to have disappeared.
 */
export function openStorage(config: Config["data"], mounts = readMounts()): Storage {
  const dir = resolve(config.dir);
  const file = join(dir, FILE_NAME);
  const mount = config.inImage ? findMount(realPath(dir), mounts) : undefined;
  const isMounted = mount !== undefined && mount.point !== "/";

  let db: Database;
  try {
    prepareDirectory(dir, file, config.inImage);
    db = openDatabase(file);
  } catch (error) {
    const isWanted = !config.isDefault || isMounted || hasData(file);
    if (isWanted || !(error instanceof StorageError)) throw error;
    console.warn(
      `WARNING: ${error.message}\n` +
        "Until then, saved data is only kept in memory and is LOST whenever the server stops."
    );
    return { db: openDatabase(":memory:"), lifetime: "process" };
  }

  const endsWithContainer = mount !== undefined && (!isMounted || mount.isTemporary);
  if (endsWithContainer) {
    console.warn(
      `WARNING: ${dir} is not on a volume, so saved data is LOST when this container is recreated, for example by an update. ` +
        `To keep it, mount a volume at ${dir}. See "Keeping your data" in the README.`
    );
  }
  return { db, file, lifetime: endsWithContainer ? "container" : "lasting" };
}

function prepareDirectory(dir: string, file: string, inImage: boolean): void {
  try {
    mkdirSync(dir, { recursive: true });
    // SQLite also creates and deletes files next to the database.
    accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch (error) {
    throw unusable(dir, error, inImage);
  }
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      accessSync(path, constants.R_OK | constants.W_OK);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw unusable(path, error, inImage);
    }
  }
  try {
    createPrivateFile(file);
  } catch (error) {
    throw unusable(file, error, inImage);
  }
  for (const path of [file, `${file}-wal`, `${file}-shm`]) makePrivate(path);
}

/**
 * Create an empty file that only its owner can read, unless it exists. SQLite
 * gives the files it creates next to a database the same mode.
 */
export function createPrivateFile(path: string): void {
  closeSync(openSync(path, "a", 0o600));
}

function makePrivate(path: string): void {
  try {
    const { uid, mode } = statSync(path);
    if (uid === process.getuid?.() && mode & 0o077) chmodSync(path, 0o600);
  } catch {
    // It doesn't exist, or its file system has no modes.
  }
}

function unusable(path: string, error: unknown, inImage: boolean): StorageError {
  const code = errorCode(error) ?? "unknown error";
  let advice = inImage ? "Mount a writable volume there." : "Set DATA_DIR to another directory.";
  if (code === "EROFS" && inImage) {
    advice = 'Mount a writable volume there, or remove ":ro" if one is mounted.';
  } else if (code === "EACCES" || code === "EPERM") {
    const [uid, gid] = [process.getuid?.(), process.getgid?.()];
    const user = `${uid}:${gid}`;
    advice =
      `Animetarr runs as uid ${uid}, gid ${gid}, which must own the directory or be able to write to it. ` +
      (inImage
        ? `For a mounted directory, run "sudo chown -R ${user} <directory>" on the host, ` +
          `or with rootless Podman "podman unshare chown -R ${user} <directory>". ` +
          `If the host uses SELinux, also add ":Z" to the mount.`
        : `Run "sudo chown -R ${user} <directory>", or set DATA_DIR to another directory.`);
  }
  return new StorageError(`Animetarr can't write to ${path} (${code}). ${advice}`, {
    cause: error,
  });
}

/** Whether there may be data. An empty file is left when creating it failed. */
function hasData(file: string): boolean {
  try {
    return statSync(file).size > 0;
  } catch (error) {
    return !["ENOENT", "ENOTDIR"].includes(errorCode(error) ?? "");
  }
}

/** The path without symbolic links, as far as it exists. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

function readMounts(): string {
  try {
    return readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return "";
  }
}

interface Mount {
  point: string;
  /** Made for this container and only in memory, such as `--tmpfs /data`. */
  isTemporary: boolean;
}

/**
 * Find what is mounted at a path or the nearest directory above it, given the
 * contents of /proc/self/mountinfo. In a container "/" is the container's own
 * file system, which is deleted with the container.
 */
export function findMount(path: string, mountinfo: string): Mount | undefined {
  let found: Mount | undefined;
  for (const line of mountinfo.split("\n")) {
    // 36 35 98:0 /root /mount/point rw,noatime master:1 - ext4 /dev/sda1 rw
    const [before, after] = line.split(" - ");
    if (after === undefined) continue;
    const [, , , root, rawPoint] = before.split(" ");
    const point = rawPoint
      .replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
    const contains = path === point || path.startsWith(point === "/" ? "/" : `${point}/`);
    // Later mounts cover earlier ones at the same place.
    if (contains && point.length >= (found?.point.length ?? 0)) {
      // A host directory that happens to be on a tmpfs has another root, and
      // outlives the container.
      found = { point, isTemporary: after.startsWith("tmpfs ") && root === "/" };
    }
  }
  return found;
}
