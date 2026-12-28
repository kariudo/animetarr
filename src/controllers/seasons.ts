import express, { type Router } from "express";
import { z } from "zod";

import { Season } from "../models";
import { getSeason, type ScheduleServices } from "../services/schedule";
import { parseInput, untilClosed } from "./input";

const FIRST_YEAR = 1940;
/** Seasons are announced at most a year or two ahead. */
const YEARS_AHEAD = 2;

const yearSchema = z
  .string()
  .regex(/^\d{4}$/)
  .transform(Number)
  .refine((year) => year >= FIRST_YEAR && year <= new Date().getFullYear() + YEARS_AHEAD);

const seasonSchema = z.string().toUpperCase().pipe(z.enum(Season));

const continuingSchema = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

/** GET /seasons/:year/:season?continuing=true */
export function seasons(services: ScheduleServices): Router {
  const router = express.Router();
  router.get("/:year/:season", async (req, res) => {
    const { year, season } = parseSeason(req.params);
    const withContinuing = parseInput(
      continuingSchema,
      req.query.continuing,
      "continuing must be true or false."
    );
    res.json(await getSeason(services, year, season, { withContinuing }, untilClosed(res)));
  });
  return router;
}

/** @throws HttpError 400 if they are not a year and a season. */
export function parseSeason(params: { year?: unknown; season?: unknown }): { year: number; season: Season } {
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
