import express, { type Router } from "express";
import { z } from "zod";

import type { BlockEntry, BlockList, BlockPreview } from "../models/api";
import type { Blocks } from "../services/blocks";
import { anilistIdSchema, parseAnilistId, parseInput, untilClosed } from "./input";
import { parseSeason } from "./seasons";

const addRequest = z.strictObject({
  anilistId: anilistIdSchema,
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^\P{Cc}+$/u)
    .optional(),
  replaces: anilistIdSchema.optional(),
});

/** The franchises that the user never wants to see. */
export function blocks(service: Blocks): Router {
  const router = express.Router();

  // GET /blocks
  router.get("/", (_req, res) => {
    const answer: BlockList = service.list();
    res.json(answer);
  });

  // GET /blocks/preview?anilistId=&year=&season=
  router.get("/preview", async (req, res) => {
    const { anilistId, year, season } = req.query;
    const when =
      year === undefined && season === undefined ? undefined : parseSeason({ year, season });
    const answer: BlockPreview = await service.preview(parseAnilistId(anilistId), when, untilClosed(res));
    res.json(answer);
  });

  // POST /blocks
  router.post("/", async (req, res) => {
    const { anilistId, name, replaces } = parseInput(
      addRequest,
      req.body,
      'The body must be {"anilistId":…}, and can have a "name" of 1 to 200 characters and the id of an entry that it "replaces".'
    );
    const { entry, isNew } = await service.add({ anilistId, name, replaces }, untilClosed(res));
    const answer: BlockEntry = entry;
    res.status(isNew ? 201 : 200).json(answer);
  });

  // DELETE /blocks/:id
  router.delete("/:id", (req, res) => {
    service.remove(parseAnilistId(req.params.id));
    res.status(204).end();
  });

  // DELETE /blocks/:id/wider
  router.delete("/:id/wider", (req, res) => {
    const answer: BlockEntry = service.declineWider(parseAnilistId(req.params.id));
    res.json(answer);
  });

  // PUT /blocks/:id/exceptions/:anilistId
  router.put("/:id/exceptions/:anilistId", async (req, res) => {
    const { id, anilistId } = req.params;
    const answer: BlockEntry = await service.addException(
      parseAnilistId(id),
      parseAnilistId(anilistId),
      untilClosed(res)
    );
    res.json(answer);
  });

  // DELETE /blocks/:id/exceptions/:anilistId
  router.delete("/:id/exceptions/:anilistId", (req, res) => {
    const { id, anilistId } = req.params;
    const answer: BlockEntry = service.removeException(parseAnilistId(id), parseAnilistId(anilistId));
    res.json(answer);
  });

  return router;
}
