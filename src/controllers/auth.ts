import express, { type Router } from "express";
import { z } from "zod";

import { parseInput } from "./input";

const credentials = z.object({ password: z.string() });

export function auth(password: string): Router {
  const router = express.Router();

  // POST /auth
  router.post("/", (req, res) => {
    const input = parseInput(credentials, req.body, "A password is required.");
    const valid = input.password === password;
    console.log(
      `${new Date().toLocaleString()}: Authentication ${valid ? "success. " : "failed."}`
    );
    res.json(valid);
  });

  return router;
}
