// Decides which requests are let through: those of the UI, which has a session,
// and those of scripts, which send the password with every request.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";

import { HttpError } from "../errors";
import type { ClientAddresses } from "./clientAddress";
import { LoginLimiter } from "./loginLimiter";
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
  private readonly passwordHash: Buffer;
  private readonly encodedHashes: Buffer[];

  constructor(
    password: string,
    readonly sessions: Sessions,
    private readonly clients: ClientAddresses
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
    isRight: () => boolean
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
    console.log(`${new Date().toLocaleString()}: ${name} failed, from ${client || "unknown"}.`);
    throw new HttpError(401, message);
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

/** Of equal length, as a comparison in constant time needs. */
function hash(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}
