import express, { type Express } from "express";

import {
  auth,
  errorHandler,
  matches,
  movies,
  notFound,
  root,
  schedule,
  seasons,
  series,
  status,
  version,
} from "./controllers";
import { isAuthorized } from "./services/auth";
import type { Corrections } from "./services/corrections";
import type { ScheduleServices } from "./services/schedule";
import type { StatusService } from "./services/status";

export interface AppOptions extends ScheduleServices {
  password: string;
  corrections: Corrections;
  /** Directory of the built UI. */
  uiPath: string;
  status: StatusService;
}

export function createApp({
  password,
  uiPath,
  corrections,
  status: statusService,
  ...services
}: AppOptions): Express {
  const app = express();
  const authorized = isAuthorized(password);

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Routes
  app.use("/", root(uiPath));
  app.use("/auth", auth(password));
  app.use("/version", version);
  app.use("/series", authorized, series(services.sonarr));
  app.use("/movies", authorized, movies(services.radarr));
  app.use("/seasons", authorized, seasons(services));
  app.use("/matches", authorized, matches(corrections));
  app.use("/status", authorized, status(statusService));
  app.use("/schedule", authorized, schedule(services));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
