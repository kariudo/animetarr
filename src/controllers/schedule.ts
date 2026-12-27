import express, { type Router } from "express";
import { z } from "zod";

import { Season } from "../models";
import type { AniList } from "../services/anichart";
import { getSchedule } from "../services/schedule";
import type { TVDB } from "../services/tvdb";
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

export function schedule(services: { anilist: AniList; tvdb: TVDB }): Router {
  const router = express.Router();

  // GET /schedule/:year/:season
  router.get("/:year/:season", async (req, res) => {
    const year = parseInput(
      yearSchema,
      req.params.year,
      `The year must be from ${FIRST_YEAR} to ${new Date().getFullYear() + YEARS_AHEAD}.`
    );
    const season = parseInput(
      seasonSchema,
      req.params.season,
      "The season must be winter, spring, summer or fall."
    );

    // Stop looking things up when nobody is waiting for the answer any more.
    const closed = new AbortController();
    res.on("close", () => closed.abort());

    res.json(await getSchedule(services, year, season, closed.signal));
  });

  return router;
}
