import type { Response } from "express";
import type { z } from "zod";

import { HttpError } from "../errors";

/** Check part of a request, answering 400 with `message` if it is not valid. */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown, message: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new HttpError(400, message);
  return result.data;
}

/** Stops looking things up when nobody is waiting for the answer any more. */
export function untilClosed(res: Response): AbortSignal {
  const closed = new AbortController();
  res.on("close", () => closed.abort());
  return closed.signal;
}
