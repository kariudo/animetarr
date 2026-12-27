// Kept apart from config.ts so that the health check, which runs every 30
// seconds, stays small.
import { readFileSync } from "node:fs";

import { errorCode } from "./errors";

export type Env = Record<string, string | undefined>;

export const DEFAULT_PORT = 3000;

/**
 * Parse the contents of a .env file exactly as earlier versions did (they used
 * dotenv 8). Node's own parser is not used because it cuts an unquoted value at
 * a "#" and lets a stray quote swallow the following lines, so an existing
 * password such as abc#123 would silently change.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r\n|\n|\r/)) {
    const match = /^\s*([\w.-]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const [, name, raw] = match;
    if (raw.length > 1 && raw.startsWith('"') && raw.endsWith('"')) {
      values[name] = raw.slice(1, -1).replaceAll("\\n", "\n");
    } else if (raw.length > 1 && raw.startsWith("'") && raw.endsWith("'")) {
      values[name] = raw.slice(1, -1);
    } else {
      values[name] = raw.trim();
    }
  }
  return values;
}

/**
 * Add the settings in a .env file to `env`. Variables that are already set win,
 * even when they are empty. They are added to the environment, rather than only
 * returned, so that variables read by Node itself (such as TZ or
 * NODE_TLS_REJECT_UNAUTHORIZED) can be set in the file too.
 */
export function loadEnvFile(path: string, env: Env): void {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = errorCode(error);
    if (code !== "ENOENT") {
      console.warn(`Ignoring ${path}: it could not be read (${code ?? "unknown error"}).`);
    }
    return;
  }
  for (const [name, value] of Object.entries(parseEnvFile(text))) {
    env[name] ??= value;
  }
}
