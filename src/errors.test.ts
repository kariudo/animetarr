import { describe, expect, it } from "vitest";

import { printable } from "./errors";

describe("printable", () => {
  it("writes control characters out and leaves other text as it is", () => {
    expect(printable("a\nb\u001b[0m\u009b\u2028\u007f")).toBe("a\\u000ab\\u001b[0m\\u009b\\u2028\\u007f");
    expect(printable("葬送のフリーレン ✓ \"quoted\"")).toBe("葬送のフリーレン ✓ \"quoted\"");
  });
});
