import express from "express";
import { describe, expect, it } from "vitest";

import { errorHandler } from "../controllers";
import { listen } from "../testing/stubServer";
import { isAuthorized } from "./auth";

async function authorize(authorization?: string): Promise<number> {
  const app = express();
  app.use(isAuthorized("correct horse"), (_req, res) => void res.sendStatus(204));
  app.use(errorHandler);
  const response = await fetch(await listen(app), {
    headers: authorization ? { authorization } : {},
  });
  return response.status;
}

const encode = (value: string) => Buffer.from(value, "binary").toString("base64");

describe("isAuthorized", () => {
  it("continues when the encoded password matches", async () => {
    await expect(authorize(`Basic ${encode("correct horse")}`)).resolves.toBe(204);
  });

  it.each([
    ["a wrong password", `Basic ${encode("wrong")}`],
    ["an unencoded password", "Basic correct horse"],
    ["a header without credentials", "Basic"],
    ["no header", undefined],
  ])("responds 401 for %s", async (_case, header) => {
    await expect(authorize(header)).resolves.toBe(401);
  });
});
