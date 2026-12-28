import type { Response } from "express";
import { z } from "zod";

import { HttpError } from "../errors";

/** Check part of a request, answering 400 with `message` if it is not valid. */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown, message: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new HttpError(400, message);
  return result.data;
}

/** A TheTVDB id in an address. */
export function parseTvdbId(input: unknown): number {
  return parseInput(idParameterSchema, input, "The TheTVDB id must be a positive whole number.");
}

/** An AniList id in a body. */
export const anilistIdSchema = z.int().min(1).max(2 ** 31 - 1);

const idParameterSchema = z
  .string()
  .regex(/^\d{1,10}$/)
  .transform(Number)
  .pipe(anilistIdSchema);

/** An AniList id in an address. */
export function parseAnilistId(input: unknown): number {
  return parseInput(idParameterSchema, input, "The AniList id must be a positive whole number.");
}

/** Stops looking things up when nobody is waiting for the answer any more. */
export function untilClosed(res: Response): AbortSignal {
  const closed = new AbortController();
  res.on("close", () => closed.abort());
  return closed.signal;
}
