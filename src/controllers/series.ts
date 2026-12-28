import express, { type Router } from "express";
import { z } from "zod";

import { HttpError } from "../errors";
import type { SeasonChoice } from "../models";
import type { Sonarr } from "../services/sonarr";
import { parseInput, parseTvdbId } from "./input";

/**
 * Strict, because a request without a choice adds every season. A misspelled
 * field, or a season that is null because it is unknown, must not end up there.
 */
const newSeries = z.strictObject({
  tvdbId: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.int32().positive()),
  /** 0 holds the specials. */
  season: z.int32().min(0).optional(),
  allSeasons: z.boolean().optional(),
  confirmSpecials: z.boolean().optional(),
  waitForSeason: z.boolean().optional(),
  laterSeasons: z.boolean().optional(),
  searchAgain: z.boolean().optional(),
  onlyExisting: z.boolean().optional(),
});

/** Strict, so that nothing is guessed about which files to delete. */
const removal = z.strictObject({ deleteFiles: z.enum(["true", "false"]).optional() });

type NewSeries = z.infer<typeof newSeries>;

export function series(sonarr: Sonarr): Router {
  const router = express.Router();

  // GET /series/ids
  router.get("/ids", async (_req, res) => {
    res.json(await sonarr.getAllSeriesIds());
  });

  // GET /series/library
  router.get("/library", async (_req, res) => {
    res.json(await sonarr.getLibrary());
  });

  // GET /series
  router.get("/", async (_req, res) => {
    res.json(await sonarr.getAllSeries());
  });

  // POST /series
  router.post("/", async (req, res) => {
    const input = parseInput(
      newSeries,
      req.body,
      "tvdbId must be a positive whole number. The season is optional and must be a whole number, " +
        "or set allSeasons to true. Other fields are only confirmSpecials, waitForSeason, laterSeasons, searchAgain and onlyExisting, which are true or false."
    );
    const choice = readChoice(input);
    // The UI from before 3.0 makes no choice, and expects Sonarr's series.
    res.json(
      choice
        ? await sonarr.addSeasons(input.tvdbId, choice)
        : await sonarr.addSeries(input.tvdbId)
    );
  });

  // GET /series/:tvdbId
  router.get("/:tvdbId", async (req, res) => {
    res.json(await sonarr.getSeries(parseTvdbId(req.params.tvdbId)));
  });

  // DELETE /series/:tvdbId
  router.delete("/:tvdbId", async (req, res) => {
    const tvdbId = parseTvdbId(req.params.tvdbId);
    const { deleteFiles } = parseInput(
      removal,
      req.query,
      "The only parameter is deleteFiles, which must be true or false. Without it, the files are kept."
    );
    res.json(await sonarr.removeSeries(tvdbId, deleteFiles === "true"));
  });

  return router;
}

function readChoice(input: NewSeries): SeasonChoice | undefined {
  const { season, allSeasons, confirmSpecials, waitForSeason, laterSeasons, searchAgain, onlyExisting } = input;
  const options = { laterSeasons, searchAgain, onlyExisting };
  if (season === undefined) {
    if (allSeasons) return { all: true, ...options };
    if (Object.keys(input).length > 1) {
      throw new HttpError(400, "Choose a season, or set allSeasons to true.");
    }
    return undefined;
  }
  if (allSeasons) throw new HttpError(400, "Choose either a season or all seasons, not both.");
  if (season === 0 && !confirmSpecials) {
    throw new HttpError(
      409,
      "Season 0 holds every special of the series, also those that have nothing to do with this show. " +
        "Confirm that you want all of them.",
      { code: "confirm-specials" }
    );
  }
  if (waitForSeason && laterSeasons === false) {
    throw new HttpError(
      400,
      "Sonarr can only wait for a season by monitoring every new one, so laterSeasons can't be false."
    );
  }
  return { all: false, season, waitForSeason: waitForSeason ?? false, ...options };
}
