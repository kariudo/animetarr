import express, { type Router } from "express";

import type { Suggestions } from "../services/suggestions";
import { parseAnilistId } from "./input";

/** The shows that the user said "not for me" to. */
export function suggestions(service: Suggestions): Router {
  const router = express.Router();

  // PUT /suggestions/dismissed/:anilistId
  router.put("/dismissed/:anilistId", (req, res) => {
    service.dismiss(parseAnilistId(req.params.anilistId));
    res.status(204).end();
  });

  // DELETE /suggestions/dismissed/:anilistId
  router.delete("/dismissed/:anilistId", (req, res) => {
    service.restore(parseAnilistId(req.params.anilistId));
    res.status(204).end();
  });

  return router;
}
