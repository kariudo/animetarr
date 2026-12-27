import express, { type Express } from "express";

import {
  auth,
  errorHandler,
  notFound,
  root,
  schedule,
  seasons,
  securityHeaders,
  series,
  version,
} from "./controllers";
import { type Auth, refuseOtherSites } from "./services/auth";
import type { ScheduleServices } from "./services/schedule";

export interface AppOptions extends ScheduleServices {
  auth: Auth;
  /** Directory of the built UI. */
  uiPath: string;
}

export function createApp({ auth: access, uiPath, ...services }: AppOptions): Express {
  const app = express();
  const authorized = access.required;

  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(refuseOtherSites);
  app.use(express.json());
  app.set("json spaces", 2);
  app.use(express.urlencoded({ extended: true }));

  // Routes
  app.use("/", root(uiPath));
  app.use("/auth", auth(access));
  app.use("/version", version);
  app.use("/series", authorized, series(services.sonarr));
  app.use("/seasons", authorized, seasons(services));
  app.use("/schedule", authorized, schedule(services));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
