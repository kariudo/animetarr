import { HttpErrorResponse } from "@angular/common/http";
import { describe, expect, it } from "vitest";

import { describeError } from "./api-error";

const failed = (status: number, error: unknown) => new HttpErrorResponse({ status, error });

describe("describeError", () => {
  it("passes on what the server says", () => {
    const body = { message: "No season 3.", code: "season-not-listed", seasons: [1, 2], canWait: true };
    expect(describeError(failed(409, body))).toEqual({
      isFromServer: true,
      status: 409,
      message: "No season 3.",
      code: "season-not-listed",
      details: { seasons: [1, 2], canWait: true },
    });
  });

  it("does not show an answer from something else", () => {
    expect(describeError(failed(502, "<html>")).message).toContain("HTTP 502");
    expect(describeError(failed(500, { message: 5 })).message).toContain("HTTP 500");
  });

  it("explains that there was no answer", () => {
    expect(describeError(failed(0, new ProgressEvent("error"))).message).toContain("can't be reached");
    const timeout = new DOMException("", "TimeoutError");
    expect(describeError(failed(0, timeout)).message).toContain("took too long");
    expect(describeError(new Error("", { cause: failed(0, null) })).message).toContain("can't be reached");
  });
});
