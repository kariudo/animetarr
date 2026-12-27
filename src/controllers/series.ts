import express, { type Router } from "express";
import { z } from "zod";

import type { Sonarr } from "../services/sonarr";
import { parseInput } from "./input";

const newSeries = z.object({
  tvdbId: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.int32().positive()),
});

export function series(sonarr: Sonarr): Router {
  const router = express.Router();

  // GET /series/ids
  router.get("/ids", async (_req, res) => {
    res.json(await sonarr.getAllSeriesIds());
  });

  // GET /series
  router.get("/", async (_req, res) => {
    res.json(await sonarr.getAllSeries());
  });

  // POST /series
  router.post("/", async (req, res) => {
    const { tvdbId } = parseInput(newSeries, req.body, "tvdbId must be a positive whole number.");
    res.json(await sonarr.addSeries(tvdbId));
  });

  return router;
}
