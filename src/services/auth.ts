// Decides which requests are let through: those of the UI, which has a session,
// and those of scripts, which send the password with every request.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";

import { HttpError } from "../errors";
import type { PasskeySignInRequest } from "../models/api";
import type { ClientAddresses } from "./clientAddress";
import { LoginLimiter } from "./loginLimiter";
import { PasskeyError, type Passkeys } from "./passkeys";
import type { Sessions } from "./sessions";

/**
 * The UI sends this header with every request. Other sites can't: a browser
 * first asks the server whether they may, and it never agrees.
 */
export const UI_HEADER = "x-requested-with";
export const UI_NAME = "animetarr";

const isFromUi = (req: Request) => req.get(UI_HEADER) === UI_NAME;
const isReadOnly = (req: Request) => ["GET", "HEAD", "OPTIONS"].includes(req.method);

export class Auth {
  // Apart, so that a script with an old password doesn't lock out the UI.
  private readonly signIns = new LoginLimiter();
  private readonly scripts = new LoginLimiter();
  private readonly confirmations = new LoginLimiter();
  private readonly unknownPasskeys = new LoginLimiter();
  private readonly passwordHash: Buffer;
  private readonly encodedHashes: Buffer[];

  constructor(
    password: string,
    readonly sessions: Sessions,
    private readonly clients: ClientAddresses,
    readonly passkeys: Passkeys
  ) {
    this.passwordHash = hash(password);
    this.encodedHashes = [hash(Buffer.from(password, "utf8").toString("base64"))];
    // How the UI from before 3.0 encoded letters such as "é", and scripts may.
    // It loses other characters, so then this would not be the password.
    if (/^[\0-\xff]*$/.test(password)) {
      this.encodedHashes.push(hash(Buffer.from(password, "latin1").toString("base64")));
    }
  }

  /** @throws HttpError if the password is wrong or was guessed too often. */
  async checkPassword(req: Request, password: string): Promise<void> {
    await this.attempt(req, this.signIns, "Sign-in", "That password is not right.", () =>
      timingSafeEqual(hash(password), this.passwordHash)
    );
  }

  /**
   * Check the password of someone who is signed in already. Counted apart, so
   * that others, who can't get here, can't use up the attempts.
   *
   * @throws HttpError if it is wrong. Not with 401, which ends a session in the UI.
   */
  async confirmPassword(req: Request, password: string): Promise<void> {
    await this.attempt(
      req,
      this.confirmations,
      "Confirming the password",
      "That password is not right.",
      () => timingSafeEqual(hash(password), this.passwordHash),
      403
    );
  }

  /**
   * Start a session with a passkey.
   *
   * Only passkeys that aren't registered are limited. Nobody can guess the
   * signature of a passkey, nor its id. So whoever sends the id of a registered
   * one is never made to wait because of what others at the same address did.
   *
   * @throws HttpError if the passkey is refused.
   */
  async signInWithPasskey(
    req: Request,
    res: Response,
    { response, remember }: PasskeySignInRequest
  ): Promise<void> {
    const challenge = this.passkeys.challenges.take(req, res, "sign-in");
    const name = "Sign-in with a passkey";
    if (!this.passkeys.isKnown(response.id)) {
      const message = "Animetarr doesn't know this passkey. It may have been removed. Use the password instead.";
      await this.attempt(req, this.unknownPasskeys, name, message, () => false);
    }
    try {
      await this.passkeys.verifySignIn(response, challenge);
    } catch (error) {
      if (error instanceof PasskeyError) logFailure(name, await this.clients.of(req), error.reason);
      throw error;
    }
    this.sessions.start(req, res, { remember, passkeyId: response.id });
  }

  /** Lets a request through only if it has a session. For what scripts can't do. */
  readonly sessionRequired: RequestHandler = (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!this.sessions.resume(req, res)) throw new HttpError(401, "Sign in first.");
    if (!isReadOnly(req)) requireUi(req);
    next();
  };

  /** Lets a request through if it has a session or the password. */
  readonly required: RequestHandler = async (req, res, next) => {
    // Neither a proxy nor the browser's disk should keep the answers.
    res.set("Cache-Control", "no-store");
    if (this.sessions.resume(req, res)) {
      if (!isReadOnly(req)) requireUi(req);
    } else {
      await this.checkHeader(req);
    }
    next();
  };

  /** `Authorization: Basic <the password in base64>` */
  private async checkHeader(req: Request): Promise<void> {
    const encoded = req.headers.authorization?.split(" ")[1];
    // The UI never sends it. If a proxy asks for a password of its own, the
    // browser adds that one, which must not count as a wrong guess.
    if (encoded === undefined || isFromUi(req)) throw new HttpError(401, "Sign in first.");
    await this.attempt(req, this.scripts, "Access with a password", "Unauthorized", () => {
      const given = hash(encoded);
      // All of them, so that the time says nothing.
      return this.encodedHashes.map((known) => timingSafeEqual(given, known)).includes(true);
    });
  }

  private async attempt(
    req: Request,
    limiter: LoginLimiter,
    name: string,
    message: string,
    isRight: () => boolean,
    status = 401
  ): Promise<void> {
    const client = await this.clients.of(req);
    // From here on nothing waits, so attempts at the same time can't slip by.
    const seconds = Math.ceil(limiter.waitMs(client) / 1000);
    if (seconds > 0) {
      req.res?.set("Retry-After", String(seconds));
      const minutes = Math.ceil(seconds / 60);
      throw new HttpError(
        429,
        `Too many failed attempts. Try again in ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`
      );
    }
    const succeeded = isRight();
    limiter.record(client, succeeded);
    if (succeeded) return;
    logFailure(name, client);
    throw new HttpError(status, message);
  }
}

/**
 * Refuse changes that another site makes the browser send, before the request
 * is even read. Only for browsers that say where a request comes from, which
 * they do over HTTPS; `requireUi` works everywhere.
 */
export const refuseOtherSites: RequestHandler = (req, _res, next) => {
  const site = req.get("sec-fetch-site");
  if (!isReadOnly(req) && site !== undefined && site !== "same-origin" && site !== "none") {
    throw new HttpError(403, "Requests from other sites are not allowed.");
  }
  next();
};

/** @throws HttpError if another site could have sent the request. */
export function requireUi(req: Request): void {
  if (!isFromUi(req)) {
    throw new HttpError(403, `The header "X-Requested-With: ${UI_NAME}" is missing.`);
  }
}

function logFailure(name: string, client: string, reason?: string): void {
  const why = reason ? `: ${reason}` : "";
  console.log(`${new Date().toLocaleString()}: ${name} failed, from ${client || "unknown"}${why}.`);
}

/** Of equal length, as a comparison in constant time needs. */
function hash(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}
