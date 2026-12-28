// Who is signed in. A browser gets a random token in a cookie; only a hash of
// it is stored, so the database, or a backup of it, can't be used to sign in.
import { createHmac, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";

import { clearCookie, readCookies, renewCookie, setCookie } from "./cookies";
import { cacheWritesOf } from "./cacheWrites";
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

const COOKIE = "animetarr";

const row = z.object({
  created_at: z.int(),
  used_at: z.int(),
  expires_at: z.int(),
  remembered: z.literal([0, 1]),
  passkey_id: z.string().nullable(),
});

interface NewSession {
  remember: boolean;
  /** The passkey that was used. Removing it ends the session. */
  passkeyId?: string;
}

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
  start(req: Request, res: Response, { remember, passkeyId }: NewSession): void {
    this.end(req, res);
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    const { idleMs } = remember ? LIFETIMES.remembered : LIFETIMES.brief;
    access(() => {
      this.db.prepare("DELETE FROM session WHERE expires_at <= ?").run(now);
      this.db
        .prepare(
          `INSERT INTO session (token_hash, created_at, used_at, expires_at, remembered, passkey_id)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(this.hash(token), now, now, now + idleMs, remember ? 1 : 0, passkeyId ?? null);
    });
    setCookie(req, res, COOKIE, token, remember ? idleMs : undefined);
  }

  /** Whether the request belongs to a session, which then lasts longer. */
  resume(req: Request, res: Response): boolean {
    return readCookies(req, COOKIE).some(({ fullName, value: token }) => {
      const hash = this.hash(token);
      const session = this.find(hash);
      if (!session) return false;
      const now = Date.now();
      if (now - session.used_at >= RENEW_AFTER_MS) {
        const { idleMs, totalMs } = session.remembered ? LIFETIMES.remembered : LIFETIMES.brief;
        const expiresAt = Math.min(now + idleMs, session.created_at + totalMs);
        // This can hold up every request, so it doesn't wait for the database. If
        // it fails, the session is still valid for a while.
        const result = cacheWritesOf(this.db).run(() =>
          this.db
            .prepare("UPDATE session SET used_at = ?, expires_at = ? WHERE token_hash = ?")
            .run(now, expiresAt, hash)
        );
        if (result === "stored" && session.remembered) renewCookie(res, fullName, token, expiresAt - now);
      }
      return true;
    });
  }

  /** The session that a request belongs to, by the hash of its token. */
  current(req: Request): { id: string; passkeyId: string | null } | undefined {
    for (const { value } of readCookies(req, COOKIE)) {
      const id = this.hash(value);
      const session = this.find(id);
      if (session) return { id, passkeyId: session.passkey_id };
    }
    return undefined;
  }

  /** Sign this browser out. */
  end(req: Request, res: Response): void {
    for (const { fullName, value } of readCookies(req, COOKIE)) {
      access(() =>
        this.db.prepare("DELETE FROM session WHERE token_hash = ?").run(this.hash(value))
      );
      clearCookie(res, fullName);
    }
  }

  private find(hash: string): z.infer<typeof row> | undefined {
    const found = access(() =>
      this.db.prepare("SELECT * FROM session WHERE token_hash = ?").get(hash)
    );
    const { data: session } = row.safeParse(found);
    return session && session.expires_at > Date.now() ? session : undefined;
  }

  /** A fast hash is enough, because nobody can guess 32 random bytes. */
  private hash(token: string): string {
    return createHmac("sha256", this.password).update(token).digest("base64url");
  }
}

/** @throws StorageError with a clear message if the database fails. */
function access<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw explain(error);
  }
}
