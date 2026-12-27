// The cookies of the sessions and of the passkey challenges.
import type { CookieOptions, Request, Response } from "express";

/**
 * Over HTTPS a name has this prefix, for which browsers insist that the cookie
 * is Secure and was set by this very host. They refuse such cookies over plain
 * HTTP, where the name goes without it.
 */
const SECURE_PREFIX = "__Host-";

/** @param maxAge In milliseconds. Without it, closing the browser ends it. */
export function setCookie(req: Request, res: Response, name: string, value: string, maxAge?: number): void {
  const fullName = isHttps(req) ? SECURE_PREFIX + name : name;
  res.cookie(fullName, value, { ...optionsOf(fullName), maxAge });
}

/**
 * The cookies of this name that a request brings, with their full names. They
 * may be out of date or made up.
 */
export function readCookies(req: Request, name: string): { fullName: string; value: string }[] {
  const cookies = (req.headers.cookie ?? "").split(";").map((cookie) => cookie.trim());
  return [SECURE_PREFIX + name, name].flatMap((fullName) => {
    const cookie = cookies.find((text) => text.startsWith(`${fullName}=`));
    return cookie ? [{ fullName, value: cookie.slice(fullName.length + 1) }] : [];
  });
}

/** Set a cookie that the browser sent again, to let it last longer. */
export function renewCookie(res: Response, fullName: string, value: string, maxAge: number): void {
  res.cookie(fullName, value, { ...optionsOf(fullName), maxAge });
}

export function clearCookie(res: Response, fullName: string): void {
  res.clearCookie(fullName, optionsOf(fullName));
}

function optionsOf(fullName: string): CookieOptions {
  // Strict also withholds it when a link on another site is followed, which is
  // no problem: that only loads the UI, whose own requests do send it.
  return { httpOnly: true, sameSite: "strict", path: "/", secure: fullName.startsWith(SECURE_PREFIX) };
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
