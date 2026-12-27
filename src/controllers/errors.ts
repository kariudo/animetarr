import { STATUS_CODES } from "node:http";
import type { ErrorRequestHandler, RequestHandler } from "express";

import { describeUnexpected, HttpError, printable } from "../errors";

export const notFound: RequestHandler = () => {
  throw new HttpError(404, "Not found.");
};

/**
 * Answers every failed request with `{ "message": … }`, and for some errors a
 * `code` and details that the UI can act on.
 *
 * Only messages written for the user are sent or logged. Those of other errors
 * can hold part of the request, e.g. a password in JSON that can't be parsed.
 */
// Express recognises an error handler by its four parameters.
export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  // Work that was stopped because the client has gone.
  if (res.destroyed && error instanceof Error && error.name === "AbortError") return;

  const { status, ...body } = toResponse(error);
  if (status >= 500) {
    const detail = error instanceof HttpError ? printable(error.message) : describeUnexpected(error);
    console.error(`${req.method} ${printable(req.baseUrl + req.path)} failed (${status}): ${detail}`);
  }
  if (res.destroyed) return;
  if (res.headersSent) {
    // Too late for an error status; let Express end the connection.
    next(error);
    return;
  }
  res.status(status).json(body);
};

function toResponse(error: unknown): { status: number; message: string; code?: string } {
  if (error instanceof HttpError) {
    const { status, message, code, details } = error;
    return { ...details, status, message, code };
  }
  // Errors from Express itself, such as a malformed or oversized body.
  if (error instanceof Error && "status" in error) {
    const { status } = error;
    if (typeof status === "number" && status >= 400 && status < 500) {
      const isBadJson = "type" in error && error.type === "entity.parse.failed";
      return {
        status,
        message: isBadJson
          ? "The request body is not valid JSON."
          : `${STATUS_CODES[status] ?? "Bad request"}.`,
      };
    }
  }
  return { status: 500, message: "Something went wrong. See the server log." };
}
