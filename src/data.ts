// `node dist/data.js backup` and `restore`, for use in the container.
import { resolve } from "node:path";

import { readDataConfig } from "./config";
import { loadEnvFile } from "./envFile";
import { describeUnexpected, errorCode } from "./errors";
import { backUp, restore } from "./services/backup";
import { StorageError } from "./services/db";

async function run(command: string | undefined): Promise<string> {
  // The directory may be set only in a mounted .env.
  loadEnvFile(".env", process.env);
  const dir = resolve(readDataConfig(process.env).dir);
  if (command === "backup") return `Saved a backup as ${await backUp(dir)}.`;
  if (command === "restore") {
    const replaced = await restore(dir);
    return `Restored the backup.${replaced ? ` The replaced database is ${replaced}.` : ""}`;
  }
  throw new StorageError('Use "backup" or "restore".');
}

try {
  console.log(await run(process.argv[2]));
} catch (error) {
  const code = errorCode(error);
  if (error instanceof StorageError) console.error(error.message);
  else if (code === "EACCES" || code === "EPERM")
    console.error(`Not permitted (${code}). Run it as the server's user, or as root (--user 0).`);
  else if (code === "ENOSPC" || code === "EDQUOT")
    console.error(
      `The disk is full (${code}). Free some space and try again; a restore needs room for about two more copies of the database.`
    );
  else console.error(describeUnexpected(error));
  process.exitCode = 1;
}
