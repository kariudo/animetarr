import type { RequestHandler } from "express";

import { HttpError } from "../errors";

/** Let a request through only if it carries the password. */
export function isAuthorized(password: string): RequestHandler {
  const encodedPassword = Buffer.from(password, "binary").toString("base64");
  return (req, _res, next) => {
    const passwordFromHeader = req.headers.authorization?.split(" ")[1];
    if (encodedPassword !== passwordFromHeader) {
      throw new HttpError(401, "Unauthorized");
    }
    next();
  };
}
