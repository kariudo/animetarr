import express, { type Router } from "express";
import { z } from "zod";

import type { StatusService } from "../services/status";
import { parseInput } from "./input";

const query = z.object({ refresh: z.enum(["true", "false"]).default("false") });

export function status(service: StatusService): Router {
  const router = express.Router();

  // GET /status, or /status?refresh=true to check again
  router.get("/", async (req, res) => {
    const { refresh } = parseInput(query, req.query, "refresh must be true or false.");
    res.json(await service.get(refresh === "true"));
  });

  return router;
}
