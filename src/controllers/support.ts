import express, { type RequestHandler, type Router } from "express";
import { z } from "zod";

import type { SupportPromptAnswer } from "../models/api";
import type { SupportPrompt } from "../services/support";
import { parseInput } from "./input";

const visit = z.object({ day: z.iso.date() });

export function support(prompt: SupportPrompt): Router {
  const router = express.Router();
  const answer = (show: boolean): SupportPromptAnswer => ({ show });

  // POST /support/visits
  router.post("/visits", (req, res) => {
    const { day } = parseInput(visit, req.body, "day must be a date, such as 2026-12-27.");
    res.json(answer(prompt.visit(day)));
  });

  // POST /support/prompt
  router.post("/prompt", (_req, res) => {
    res.json(answer(prompt.claim()));
  });

  return router;
}

/** Notices when a title was added, without the routes having to know. */
export function recordAdded(prompt: SupportPrompt): RequestHandler {
  return (req, res, next) => {
    if (req.method === "POST") {
      res.on("finish", () => {
        if (res.statusCode < 300) prompt.recordAdded();
      });
    }
    next();
  };
}
