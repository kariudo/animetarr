// Entry point: check the settings, connect the services and start listening.
import { createServer } from "node:http";

import { createApp } from "./app";
import { type Config, ConfigError, parseConfig } from "./config";
import { findUiPath } from "./controllers";
import { loadEnvFile } from "./envFile";
import { errorCode } from "./errors";
import { AniList } from "./services/anichart";
import { StorageError } from "./services/db";
import { Sonarr } from "./services/sonarr";
import { openStorage, type Storage } from "./services/storage";
import { TVDB } from "./services/tvdb";
import { shutDownOnSignal } from "./shutdown";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readConfig(): Config {
  loadEnvFile(".env", process.env);
  try {
    return parseConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
}

function readStorage(config: Config): Storage {
  try {
    return openStorage(config.data);
  } catch (error) {
    if (error instanceof StorageError) fail(error.message);
    throw error;
  }
}

function logStartup(config: Config, storage: Storage): void {
  const lineLength = process.stdout.columns || 40;
  const banner =
    "              _____     __  __" +
    "\n /\\ |\\ |||\\/||_  |  /\\ |__)|__)" +
    "\n/--\\| \\|||  ||__ | /--\\| \\ | \\  ";
  const line = "\n" + "-".repeat(lineLength) + "\n";
  // Never log the password, the keys or the address of Sonarr.
  console.log(
    `${banner}${line}Animetarr server is listening at http://localhost:${config.port}
  with:
    Sonarr Quality Profile: ${config.sonarr.qualityProfileId ?? "not valid"}
    Sonarr Base Path: ${config.sonarr.rootFolderPath}
    TVDB API Key: ${config.tvdb.apiKey ? "custom (configured)" : "built-in"}
    Data: ${storage.file ?? "in memory only"}${line}`
  );
}

const config = readConfig();
if (config.sonarr.qualityProfileId === undefined) {
  console.warn(
    "SONARR_QUALITY_PROFILE_ID must be a whole number. Series can't be added until it is corrected."
  );
}
const storage = readStorage(config);
const server = createServer(
  createApp({
    password: config.password,
    uiPath: findUiPath(),
    anilist: new AniList(),
    tvdb: new TVDB(config.tvdb),
    sonarr: new Sonarr(config.sonarr),
  })
);
server.on("error", (error) => {
  storage.db.close();
  fail(`Unable to listen on port ${config.port} (${errorCode(error) ?? error.name}).`);
});
shutDownOnSignal(server, () => storage.db.close());
server.listen(config.port, () => logStartup(config, storage));
