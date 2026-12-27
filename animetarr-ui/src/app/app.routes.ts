import type { EnvironmentProviders } from "@angular/core";
import {
  provideRouter,
  type RouterFeatures,
  type Routes,
  withComponentInputBinding,
  withNavigationErrorHandler,
  withRouterConfig,
} from "@angular/router";

import { onNavigationError, part } from "./core/page-parts";
import { currentSeason, seasonPath } from "./core/season";
import { needsSignIn, skipIfSignedIn } from "./core/session-guards";
import { needsValidSeason } from "./season/season-guard";

// The server returns the UI for these paths; see src/controllers/root.ts there.
const routes: Routes = [
  {
    path: "login",
    title: "Sign in · Animetarr",
    canActivate: [skipIfSignedIn],
    loadComponent: () => part(() => import("./login/login")).then((m) => m.Login),
  },
  {
    path: "dashboard/:year/:season",
    canActivate: [needsValidSeason, needsSignIn],
    loadComponent: () => part(() => import("./season/season-page")).then((m) => m.SeasonPage),
  },
  {
    path: "settings",
    title: "Settings · Animetarr",
    canActivate: [needsSignIn],
    loadComponent: () => part(() => import("./settings/settings-page")).then((m) => m.SettingsPage),
  },
  { path: "**", redirectTo: () => seasonPath(currentSeason()).join("/") },
];

export function provideAppRouter(...extra: RouterFeatures[]): EnvironmentProviders {
  return provideRouter(
    routes,
    withComponentInputBinding(),
    withNavigationErrorHandler(onNavigationError),
    // The handler has dealt with them, so whoever navigates needn't.
    withRouterConfig({ resolveNavigationPromiseOnError: true }),
    ...extra
  );
}
