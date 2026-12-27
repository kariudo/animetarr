import express, { type Request, type Response, type Router } from "express";
import { z } from "zod";

import { Season } from "../models";
import { toSeriesData } from "../services/legacySchedule";
import { getMatchedShows, getSeason, type ScheduleServices } from "../services/schedule";
import { parseInput } from "./input";

const FIRST_YEAR = 1940;
/** Seasons are announced at most a year or two ahead. */
const YEARS_AHEAD = 2;

const yearSchema = z
  .string()
  .regex(/^\d{4}$/)
  .transform(Number)
  .refine((year) => year >= FIRST_YEAR && year <= new Date().getFullYear() + YEARS_AHEAD);

const seasonSchema = z.string().toUpperCase().pipe(z.enum(Season));

/** GET /seasons/:year/:season */
export function seasons(services: ScheduleServices): Router {
  const router = express.Router();
  router.get("/:year/:season", async (req, res) => {
    const { year, season } = parseSeason(req.params);
    res.json(await getSeason(services, year, season, untilClosed(res)));
  });
  return router;
}

/** GET /schedule/:year/:season, for the UI from before 3.0. */
export function schedule(services: ScheduleServices): Router {
  const router = express.Router();
  router.get("/:year/:season", async (req, res) => {
    const { year, season } = parseSeason(req.params);
    const shows = await getMatchedShows(services, year, season, untilClosed(res));
    res.json(shows.map((show) => toSeriesData(show, year, season)));
  });
  return router;
}

function parseSeason(params: Request["params"]): { year: number; season: Season } {
  return {
    year: parseInput(
      yearSchema,
      params.year,
      `The year must be from ${FIRST_YEAR} to ${new Date().getFullYear() + YEARS_AHEAD}.`
    ),
    season: parseInput(
      seasonSchema,
      params.season,
      "The season must be winter, spring, summer or fall."
    ),
  };
}

/** Stops looking things up when nobody is waiting for the answer any more. */
function untilClosed(res: Response): AbortSignal {
  const closed = new AbortController();
  res.on("close", () => closed.abort());
  return closed.signal;
}
