import express, { type Router } from "express";

import type { Preferences } from "../models/api";
import { preferencesChangeSchema, type PreferencesStore } from "../services/preferences";
import { parseInput } from "./input";

export function preferences(store: PreferencesStore): Router {
  const router = express.Router();

  // GET /preferences
  router.get("/", (_req, res) => {
    const answer: Preferences = store.get();
    res.json(answer);
  });

  // PATCH /preferences
  router.patch("/", (req, res) => {
    const change = parseInput(
      preferencesChangeSchema,
      req.body,
      "Only tab, sort, countries, hideAdded, hiddenTabs and suggestions can be changed, each to one of its known values."
    );
    const answer: Preferences = store.change(change);
    res.json(answer);
  });

  return router;
}
