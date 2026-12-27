// Who is signed in. A browser gets a random token in a cookie; only a hash of
// it is stored, so the database, or a backup of it, can't be used to sign in.
import { createHmac, randomBytes } from "node:crypto";
import type { CookieOptions, Request, Response } from "express";
import { z } from "zod";

import { type Database, explain } from "./db";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How long a session lasts: without being used, and at most. */
const LIFETIMES = {
  /** For "stay signed in". */
  remembered: { idleMs: 30 * DAY_MS, totalMs: 365 * DAY_MS },
  /** Otherwise the browser also forgets the cookie when it is closed. */
  brief: { idleMs: 12 * HOUR_MS, totalMs: 7 * DAY_MS },
};

/** Not every request has to write to the database. */
const RENEW_AFTER_MS = 10 * MINUTE_MS;

/**
 * Over HTTPS the name has the prefix __Host-, for which browsers insist that
 * the cookie is Secure and was set by this very host.
 */
const SECURE_COOKIE = "__Host-animetarr";
/** Over plain HTTP, where browsers refuse Secure cookies. */
const PLAIN_COOKIE = "animetarr";

const row = z.object({
  created_at: z.int(),
  used_at: z.int(),
  expires_at: z.int(),
  remembered: z.literal([0, 1]),
});

export class Sessions {
  /**
   * @param password Part of every hash. So changing the password ends all
   * sessions, without storing anything from which it could be guessed.
   */
  constructor(
    private readonly db: Database,
    private readonly password: string
  ) {}

  /**
   * Sign this browser in. Every way of signing in ends here, once it has checked
   * who it is.
   */
  start(req: Request, res: Response, { remember }: { remember: boolean }): void {
    this.end(req, res);
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    const { idleMs } = remember ? LIFETIMES.remembered : LIFETIMES.brief;
    access(() => {
      this.db.prepare("DELETE FROM session WHERE expires_at <= ?").run(now);
      this.db
        .prepare(
          `INSERT INTO session (token_hash, created_at, used_at, expires_at, remembered)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(this.hash(token), now, now, now + idleMs, remember ? 1 : 0);
    });
    setCookie(res, isHttps(req) ? SECURE_COOKIE : PLAIN_COOKIE, token, remember ? idleMs : undefined);
  }

  /** Whether the request belongs to a session, which then lasts longer. */
  resume(req: Request, res: Response): boolean {
    return tokensIn(req).some(({ name, token }) => {
      const hash = this.hash(token);
      const found = access(() =>
        this.db.prepare("SELECT * FROM session WHERE token_hash = ?").get(hash)
      );
      const { data: session } = row.safeParse(found);
      const now = Date.now();
      if (!session || session.expires_at <= now) return false;
      if (now - session.used_at >= RENEW_AFTER_MS) {
        const { idleMs, totalMs } = session.remembered ? LIFETIMES.remembered : LIFETIMES.brief;
        const expiresAt = Math.min(now + idleMs, session.created_at + totalMs);
        try {
          access(() =>
            this.db
              .prepare("UPDATE session SET used_at = ?, expires_at = ? WHERE token_hash = ?")
              .run(now, expiresAt, hash)
          );
          if (session.remembered) setCookie(res, name, token, expiresAt - now);
        } catch (error) {
          // E.g. a full disk. The session is still valid for a while.
          console.warn("Unable to extend a session.", error instanceof Error ? error.message : "");
        }
      }
      return true;
    });
  }

  /** Sign this browser out. */
  end(req: Request, res: Response): void {
    for (const { name, token } of tokensIn(req)) {
      access(() =>
        this.db.prepare("DELETE FROM session WHERE token_hash = ?").run(this.hash(token))
      );
      res.clearCookie(name, cookieOptions(name));
    }
  }

  /** A fast hash is enough, because nobody can guess 32 random bytes. */
  private hash(token: string): string {
    return createHmac("sha256", this.password).update(token).digest("base64url");
  }
}

/**
 * Whether the browser uses HTTPS, perhaps to a proxy that forwards plain HTTP.
 *
 * This needs no trusted proxy: whoever lies only gets a cookie that their own
 * browser refuses, or one without Secure.
 */
function isHttps(req: Request): boolean {
  // What the browser itself says, which it does for every POST.
  const { origin } = req.headers;
  if (origin !== undefined && /^https?:/.test(origin)) return origin.startsWith("https:");
  return req.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase() === "https";
}

function cookieOptions(name: string): CookieOptions {
  // Strict also withholds it when a link on another site is followed, which is
  // no problem: that only loads the UI, whose own requests do send it.
  return { httpOnly: true, sameSite: "strict", path: "/", secure: name === SECURE_COOKIE };
}

function setCookie(res: Response, name: string, token: string, maxAge?: number): void {
  res.cookie(name, token, { ...cookieOptions(name), maxAge });
}

/** The tokens that a request brings, which may be out of date or made up. */
function tokensIn(req: Request): { name: string; token: string }[] {
  const cookies = (req.headers.cookie ?? "").split(";").map((cookie) => cookie.trim());
  return [SECURE_COOKIE, PLAIN_COOKIE].flatMap((name) => {
    const cookie = cookies.find((text) => text.startsWith(`${name}=`));
    return cookie ? [{ name, token: cookie.slice(name.length + 1) }] : [];
  });
}

/** @throws StorageError with a clear message if the database fails. */
function access<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw explain(error);
  }
}
