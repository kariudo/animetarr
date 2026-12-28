import express, { type Router } from "express";
import { z } from "zod";

import { matchChangeSchema } from "../models";
import type { Corrections } from "../services/corrections";
import { MAX_QUERY_LENGTH } from "../services/tvdbLink";
import { parseAnilistId, parseInput, untilClosed } from "./input";

const querySchema = z.string().max(MAX_QUERY_LENGTH);

/** Looking at and changing what a show is matched to. */
export function matches(corrections: Corrections): Router {
  const router = express.Router();

  // GET /matches/:anilistId/candidates?q=
  router.get("/:anilistId/candidates", async (req, res) => {
    const anilistId = parseAnilistId(req.params.anilistId);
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

  // PUT /matches/:anilistId
  router.put("/:anilistId", async (req, res) => {
    const anilistId = parseAnilistId(req.params.anilistId);
    const change = parseInput(
      matchChangeSchema,
      req.body,
      'The body must be {"state":"matched","kind":"series","tvdbId":…,"season":… or null}, ' +
        '{"state":"matched","kind":"movie","tmdbId":…}, {"state":"not-listed"}, {"state":"hidden"} or {"state":"unhide"}.'
    );
    res.json(await corrections.change(anilistId, change, untilClosed(res)));
  });

  // DELETE /matches/:anilistId
  router.delete("/:anilistId", async (req, res) => {
    res.json(await corrections.reset(parseAnilistId(req.params.anilistId), untilClosed(res)));
  });

  return router;
}
