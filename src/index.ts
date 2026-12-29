// Entry point: check the settings, connect the services and start listening.
import { createServer } from "node:http";

import { createApp } from "./app";
import { type Config, ConfigError, parseConfig } from "./config";
import { findUiPath } from "./controllers";
import { loadEnvFile } from "./envFile";
import { errorCode } from "./errors";
import { AniList } from "./services/anichart";
import { Auth } from "./services/auth";
import { Blocks } from "./services/blocks";
import { BlockStore } from "./services/blockStore";
import { ClientAddresses } from "./services/clientAddress";
import { StorageError } from "./services/db";
import { Families } from "./services/families";
import { IdMap } from "./services/idMap";
import { Corrections } from "./services/corrections";
import { Matcher, MATCHER_VERSION } from "./services/matcher";
import { Passkeys } from "./services/passkeys";
import { KeyValueStore, MatchCache, MatchOverrides } from "./services/repositories";
import { Radarr } from "./services/radarr";
import { SeasonLists } from "./services/seasonLists";
import { Sessions } from "./services/sessions";
import { Sonarr } from "./services/sonarr";
import { RecentCalls, StatusService } from "./services/status";
import { openStorage, type Storage } from "./services/storage";
import { Suggestions } from "./services/suggestions";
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
  // Never log the password, the keys or the addresses.
  console.log(
    `${banner}${line}Animetarr server is listening at http://localhost:${config.port}
  with:
    Sonarr Quality Profile: ${config.sonarr.qualityProfileId ?? "not valid"}
    Sonarr Base Path: ${config.sonarr.rootFolderPath}
    Radarr: ${config.radarr ? `${config.radarr.rootFolderPath} (quality profile ${config.radarr.qualityProfileId ?? "not valid"})` : "not set up"}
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
if (config.radarr && config.radarr.qualityProfileId === undefined) {
  console.warn(
    "RADARR_QUALITY_PROFILE_ID must be a whole number. Movies can't be added until it is corrected."
  );
}
const storage = readStorage(config);
const kv = new KeyValueStore(storage.db);
const idMap = new IdMap(kv);
const sonarr = new Sonarr(config.sonarr);
const radarr = config.radarr && new Radarr(config.radarr);
const tvdbCalls = new RecentCalls("TheTVDB", "TVDB_API_KEY", () => tvdb.keyWarning);
const anilistCalls = new RecentCalls("AniList");
const anilist = new AniList({ onResult: anilistCalls.record });
const tvdb: TVDB = new TVDB(config.tvdb, { onResult: tvdbCalls.record }, kv);
const overrides = new MatchOverrides(storage.db);
const matcher = new Matcher(
  { tvdb, radarr, idMap, overrides, cache: new MatchCache(storage.db, MATCHER_VERSION) },
  config.matchThreshold
);
const lists = new SeasonLists(anilist, kv);
const blocks = new Blocks({
  anilist,
  lists,
  kv,
  store: new BlockStore(storage.db),
  families: new Families(anilist, kv),
  idMap,
  overrides,
});
const suggestions = new Suggestions({ anilist, db: storage.db, kv, idMap, overrides });
const server = createServer(
  createApp({
    auth: new Auth(
      config.password,
      new Sessions(storage.db, config.password),
      new ClientAddresses(config.trustedProxies),
      new Passkeys(storage.db, config.password, {
        publicUrl: config.publicUrl,
        frameAncestors: config.frameAncestors,
        dataLifetime: storage.lifetime,
      })
    ),
    uiPath: findUiPath(),
    frameAncestors: config.frameAncestors,
    lists,
    matcher,
    blocks,
    suggestions,
    sonarr,
    radarr,
    corrections: new Corrections({ anilist, tvdb, matcher, overrides, blocks, sonarr, radarr, kv }),
    kv,
    status: new StatusService({
      sonarr,
      radarr,
      tvdb: tvdbCalls,
      anilist: anilistCalls,
      dataLifetime: storage.lifetime,
    }),
  })
);
server.on("error", (error) => {
  storage.db.close();
  fail(`Unable to listen on port ${config.port} (${errorCode(error) ?? error.name}).`);
});
shutDownOnSignal(server, () => {
  idMap.stop();
  tvdb.stop();
  lists.stop();
  blocks.stop();
  suggestions.stop();
  matcher.stop();
  storage.db.close();
});
server.listen(config.port, () => {
  logStartup(config, storage);
  idMap.start();
  tvdb.start();
});
