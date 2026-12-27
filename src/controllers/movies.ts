import express, { type Router } from "express";
import { z } from "zod";

import { type Radarr, radarrNotConfigured } from "../services/radarr";
import { parseInput } from "./input";

const newMovie = z.strictObject({ tmdbId: z.int32().positive() });

/** @param radarr Undefined if it is not set up. */
export function movies(radarr: Radarr | undefined): Router {
  const router = express.Router();

  // POST /movies
  router.post("/", async (req, res) => {
    const { tmdbId } = parseInput(
      newMovie,
      req.body,
      "tmdbId must be a positive whole number, and there are no other fields."
    );
    if (!radarr) throw radarrNotConfigured("Movies can't be added");
    res.json(await radarr.addMovie(tmdbId));
  });

  return router;
}
