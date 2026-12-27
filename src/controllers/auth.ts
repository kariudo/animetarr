import express, { type Router } from "express";
import { z } from "zod";

import type { SessionInfo } from "../models/api";
import { type Auth, requireUi } from "../services/auth";
import { parseInput } from "./input";
import { passkeySignIn } from "./passkeys";

const credentials = z.object({ password: z.string(), remember: z.boolean().default(false) });

export function auth(auth: Auth): Router {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.use("/passkey", passkeySignIn(auth));

  // GET /auth/session
  router.get("/session", (req, res) => {
    const info: SessionInfo = { signedIn: auth.sessions.resume(req, res) };
    res.json(info);
  });

  // POST /auth/session
  router.post("/session", async (req, res) => {
    requireUi(req);
    const { password, remember } = parseInput(credentials, req.body, "A password is required.");
    await auth.checkPassword(req, password);
    auth.sessions.start(req, res, { remember });
    res.status(204).end();
  });

  // DELETE /auth/session
  router.delete("/session", (req, res) => {
    requireUi(req);
    auth.sessions.end(req, res);
    res.status(204).end();
  });

  return router;
}
