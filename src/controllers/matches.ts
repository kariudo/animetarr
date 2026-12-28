import express, { type Router } from "express";
import { z } from "zod";

import { matchChangeSchema } from "../models";
import type { Corrections } from "../services/corrections";
import { MAX_QUERY_LENGTH } from "../services/tvdbLink";
import { parseInput, untilClosed } from "./input";

const anilistIdSchema = z
  .string()
  .regex(/^\d{1,10}$/)
  .transform(Number)
  .pipe(z.int().min(1).max(2 ** 31 - 1));

const querySchema = z.string().max(MAX_QUERY_LENGTH);

const unlessDecidedSchema = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

/** Looking at and changing what a show is matched to. */
export function matches(corrections: Corrections): Router {
  const router = express.Router();
  const idOf = (param: string | undefined) =>
    parseInput(anilistIdSchema, param, "The AniList id must be a positive whole number.");

  // GET /matches/:anilistId/candidates?q=
  router.get("/:anilistId/candidates", async (req, res) => {
    const anilistId = idOf(req.params.anilistId);
    const { q } = req.query;
    const query =
      q === undefined
        ? undefined
        : parseInput(
            querySchema,
            q,
            `q must be text of at most ${MAX_QUERY_LENGTH} characters, given once.`
          ).trim();
    res.json(await corrections.getCandidates(anilistId, query || undefined, untilClosed(res)));
  });

  // PUT /matches/:anilistId?unless-decided=
  router.put("/:anilistId", async (req, res) => {
    const anilistId = idOf(req.params.anilistId);
    const change = parseInput(
      matchChangeSchema,
      req.body,
      'The body must be {"state":"matched","kind":"series","tvdbId":…,"season":… or null}, ' +
        '{"state":"matched","kind":"movie","tmdbId":…}, {"state":"not-listed"}, {"state":"hidden"} or {"state":"unhide"}.'
    );
    const unlessDecided = parseInput(
      unlessDecidedSchema,
      req.query["unless-decided"],
      "unless-decided must be true or false."
    );
    res.json(await corrections.change(anilistId, change, untilClosed(res), { unlessDecided }));
  });

  // DELETE /matches/:anilistId
  router.delete("/:anilistId", async (req, res) => {
    res.json(await corrections.reset(idOf(req.params.anilistId), untilClosed(res)));
  });

  return router;
}

