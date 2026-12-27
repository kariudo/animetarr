import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isAuthorized } from "./auth";

function authorize(authorization?: string) {
  const next = vi.fn();
  const sendStatus = vi.fn();
  isAuthorized(
    { headers: { authorization } } as Request,
    { sendStatus } as unknown as Response,
    next
  );
  return { next, sendStatus };
}

const encode = (value: string) => Buffer.from(value, "binary").toString("base64");

describe("isAuthorized", () => {
  beforeEach(() => {
    vi.stubEnv("PASSWORD", "correct horse");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("continues when the encoded password matches", () => {
    const { next, sendStatus } = authorize(`Basic ${encode("correct horse")}`);
    expect(next).toHaveBeenCalledOnce();
    expect(sendStatus).not.toHaveBeenCalled();
  });

  it.each([
    ["a wrong password", `Basic ${encode("wrong")}`],
    ["an unencoded password", "Basic correct horse"],
    ["a header without credentials", "Basic"],
    ["no header", undefined],
  ])("responds 401 for %s", (_case, header) => {
    const { next, sendStatus } = authorize(header);
    expect(sendStatus).toHaveBeenCalledExactlyOnceWith(401);
    expect(next).not.toHaveBeenCalled();
  });
});
