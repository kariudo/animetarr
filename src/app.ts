import express, { type Express } from "express";

import {
  auth,
  blocks,
  errorHandler,
  matches,
  movies,
  notFound,
  passkeys,
  preferences,
  recordAdded,
  root,
  seasons,
  securityHeaders,
  series,
  status,
  suggestions,
  support,
  version,
} from "./controllers";
import { type Auth, refuseOtherSites } from "./services/auth";
import type { Corrections } from "./services/corrections";
import { PreferencesStore } from "./services/preferences";
import type { ScheduleServices } from "./services/schedule";
import type { StatusService } from "./services/status";
import { SupportPrompt } from "./services/support";

export interface AppOptions extends ScheduleServices {
  auth: Auth;
  corrections: Corrections;
  /** Directory of the built UI. */
  uiPath: string;
  /** Origins that may show the UI in a frame. */
  frameAncestors?: readonly string[];
  status: StatusService;
}

export function createApp({
  auth: access,
  uiPath,
  frameAncestors,
  corrections,
  status: statusService,
  ...services
}: AppOptions): Express {
  const app = express();
  const authorized = access.required;
  const prompt = new SupportPrompt(services.kv);

  app.disable("x-powered-by");
  app.use(securityHeaders(frameAncestors));
  app.use(refuseOtherSites);
  // Far more than the few choices need.
  app.use("/preferences", express.json({ limit: "2kb" }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Routes
  app.use("/", root(uiPath));
  app.use("/auth", auth(access));
  app.use("/passkeys", access.sessionRequired, passkeys(access));
  app.use("/version", version);
  app.use("/series", authorized, recordAdded(prompt), series(services.sonarr));
  app.use("/movies", authorized, recordAdded(prompt), movies(services.radarr));
  app.use("/seasons", authorized, seasons(services));
  app.use("/matches", authorized, matches(corrections));
  app.use("/blocks", authorized, blocks(services.blocks));
  app.use("/suggestions", authorized, suggestions(services.suggestions));
  app.use("/status", authorized, status(statusService));
  app.use("/preferences", authorized, preferences(new PreferencesStore(services.kv)));
  app.use("/support", authorized, support(prompt));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
