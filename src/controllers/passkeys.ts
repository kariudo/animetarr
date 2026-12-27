import express, { type Router } from "express";
import { z } from "zod";

import type { PasskeyOptions, PasskeySettings, PasskeySignInInfo } from "../models/api";
import { type Auth, requireUi } from "../services/auth";
import type { Purpose } from "../services/challenges";
import { parseInput } from "./input";

const base64url = z.string().max(20_000).regex(/^[\w-]+$/);
/** At most 1,023 bytes, according to the specification. */
const id = base64url.max(1_364);
const credential = { id, rawId: id, type: z.literal("public-key") };
// Extensions are not used, so whatever is sent about them is left out.
const clientExtensionResults = z.unknown().transform(() => ({}));

const signInRequest = z.object({
  remember: z.boolean().default(false),
  response: z.object({
    ...credential,
    clientExtensionResults,
    response: z.object({
      clientDataJSON: base64url,
      authenticatorData: base64url,
      signature: base64url,
      userHandle: base64url.optional(),
    }),
  }),
});

const name = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^\P{Cc}+$/u);

const addRequest = z.object({
  name,
  response: z.object({
    ...credential,
    clientExtensionResults,
    response: z.object({
      clientDataJSON: base64url,
      attestationObject: base64url,
      transports: z.array(z.string().max(32)).max(16).optional(),
    }),
  }),
});

const NAME_MESSAGE = "A name of 1 to 60 characters is required.";

/** For the sign-in page, so without a session. It is part of /auth. */
export function passkeySignIn(auth: Auth): Router {
  const { passkeys } = auth;
  const router = express.Router();

  // GET /auth/passkey
  router.get("/", (_req, res) => {
    const info: PasskeySignInInfo = { origin: passkeys.signInOrigin() };
    res.json(info);
  });

  // POST /auth/passkey/options
  router.post("/options", async (req, res) => {
    requireUi(req);
    const options = await passkeys.signInOptions(passkeys.challenges.issue(req, res, "sign-in"));
    res.json(options);
  });

  // POST /auth/passkey
  router.post("/", async (req, res) => {
    requireUi(req);
    const request = parseInput(signInRequest, req.body, "This is not the answer of a passkey.");
    await auth.signInWithPasskey(req, res, request);
    res.status(204).end();
  });

  return router;
}

/** For the settings page, so only with a session. */
export function passkeys(auth: Auth): Router {
  const { passkeys, sessions } = auth;
  const router = express.Router();
  /** Bound to the session, so that the password was confirmed in this one. */
  const purposeOf = (req: express.Request): Purpose => `add ${sessions.current(req)?.id ?? ""}`;

  // GET /passkeys
  router.get("/", (req, res) => {
    const settings: PasskeySettings = passkeys.settings(sessions.current(req)?.passkeyId ?? null);
    res.json(settings);
  });

  // POST /passkeys/options
  router.post("/options", async (req, res) => {
    const { password } = parseInput(
      z.object({ password: z.string() }),
      req.body,
      "The password is required."
    );
    await auth.confirmPassword(req, password);
    const options: PasskeyOptions = await passkeys.addOptions(
      passkeys.challenges.issue(req, res, purposeOf(req))
    );
    res.json(options);
  });

  // POST /passkeys
  router.post("/", async (req, res) => {
    parseInput(z.looseObject({ name }), req.body, NAME_MESSAGE);
    const { name: chosen, response } = parseInput(addRequest, req.body, "This is not the answer of a passkey.");
    const challenge = passkeys.challenges.take(req, res, purposeOf(req));
    res.status(201).json(await passkeys.add(chosen, response, challenge));
  });

  // PATCH /passkeys/:id
  router.patch("/:id", (req, res) => {
    passkeys.rename(req.params.id, parseInput(z.object({ name }), req.body, NAME_MESSAGE).name);
    res.status(204).end();
  });

  // DELETE /passkeys/:id
  router.delete("/:id", (req, res) => {
    passkeys.remove(req.params.id);
    res.status(204).end();
  });

  return router;
}
