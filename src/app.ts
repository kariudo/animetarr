import express, { type Express } from "express";

import { auth, errorHandler, notFound, root, schedule, series, version } from "./controllers";
import type { AniList } from "./services/anichart";
import { isAuthorized } from "./services/auth";
import type { Sonarr } from "./services/sonarr";
import type { TVDB } from "./services/tvdb";

export interface AppOptions {
  password: string;
  /** Directory of the built UI. */
  uiPath: string;
  anilist: AniList;
  tvdb: TVDB;
  sonarr: Sonarr;
}

export function createApp({ password, uiPath, anilist, tvdb, sonarr }: AppOptions): Express {
  const app = express();
  const authorized = isAuthorized(password);

  app.use(express.json());
  app.set("json spaces", 2);
  app.use(express.urlencoded({ extended: true }));

  // Routes
  app.use("/", root(uiPath));
  app.use("/auth", auth(password));
  app.use("/version", version);
  app.use("/series", authorized, series(sonarr));
  app.use("/schedule", authorized, schedule({ anilist, tvdb }));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
