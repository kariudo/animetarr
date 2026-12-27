import type { Routes } from "@angular/router";

import { currentSeason, seasonPath } from "./core/season";
import { needsSignIn, skipIfSignedIn } from "./core/session-guards";
import { needsValidSeason } from "./season/season-guard";

// The server returns the UI for these paths; see src/controllers/root.ts there.
export const routes: Routes = [
  {
    path: "login",
    title: "Sign in · Animetarr",
    canActivate: [skipIfSignedIn],
    loadComponent: () => import("./login/login").then((m) => m.Login),
  },
  {
    path: "dashboard/:year/:season",
    canActivate: [needsValidSeason, needsSignIn],
    loadComponent: () => import("./season/season-page").then((m) => m.SeasonPage),
  },
  { path: "**", redirectTo: () => seasonPath(currentSeason()).join("/") },
];
