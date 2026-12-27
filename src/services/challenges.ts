// The random challenges that passkeys sign, so that an answer can't be used again.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";

import { HttpError } from "../errors";
import { clearCookie, readCookies, setCookie } from "./cookies";

const COOKIE = "animetarr-challenge";

/** What a challenge was given out for. For "add", also by which session. */
export type Purpose = "sign-in" | `add ${string}`;

/**
 * A challenge is kept by the browser that asked for it, in a signed cookie that
 * its scripts can't read. So nothing is stored here for the many that strangers
 * can ask for, and they can't push out those of others. Only those that were
 * used are remembered until they expire, which takes a passkey or a session.
 */
export class Challenges {
  /** Lost at a restart, which makes all earlier challenges invalid. */
  private readonly key = randomBytes(32);
  /** The used ones, with when they expire. */
  private readonly used = new Map<string, number>();

  constructor(readonly lifetimeMs: number) {}

  /** Make a new one, which replaces an earlier one of this browser. */
  issue(req: Request, res: Response, purpose: Purpose): string {
    const challenge = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + this.lifetimeMs;
    const signature = this.sign(challenge, expiresAt, purpose).toString("base64url");
    setCookie(req, res, COOKIE, `${challenge}.${expiresAt}.${signature}`, this.lifetimeMs);
    return challenge;
  }

  /**
   * Take the challenge of this browser out of its cookie, for one attempt.
   *
   * @throws HttpError if there is none, or if it has expired or was used.
   */
  take(req: Request, res: Response, purpose: Purpose): Challenge {
    for (const { fullName, value } of readCookies(req, COOKIE)) {
      clearCookie(res, fullName);
      const [challenge, expiry, signature = ""] = value.split(".");
      const expiresAt = Number(expiry);
      const given = Buffer.from(signature, "base64url");
      const expected = this.sign(challenge, expiresAt, purpose);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) continue;
      if (expiresAt <= Date.now() || this.used.has(challenge)) continue;
      return { value: challenge, use: () => this.use(challenge, expiresAt) };
    }
    throw expired();
  }

  private use(challenge: string, expiresAt: number): void {
    const now = Date.now();
    if (expiresAt <= now || this.used.has(challenge)) throw expired();
    for (const [other, until] of this.used) if (until <= now) this.used.delete(other);
    this.used.set(challenge, expiresAt);
  }

  private sign(challenge: string, expiresAt: number, purpose: Purpose): Buffer {
    return createHmac("sha256", this.key).update(`${challenge}.${expiresAt}.${purpose}`).digest();
  }
}

export interface Challenge {
  value: string;
  /**
   * Call this once the signature has been found valid, and don't wait for
   * anything between this and acting on it.
   *
   * @throws HttpError if it was used in the meantime.
   */
  use(): void;
}

const expired = () =>
  new HttpError(400, "That took too long, or was started again elsewhere. Try again.", {
    code: "challenge-expired",
  });
