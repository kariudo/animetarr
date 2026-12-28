import { describe, expect, it } from "vitest";

import { toDescription } from "./descriptions";

describe("toDescription", () => {
  it.each([
    [undefined, null],
    ["  \n ", null],
    ["123 …", null],
    ["Tom &amp; Co. <i>fight</i>.\r\n\r\nAgain.", "Tom & Co. fight.\n\nAgain."],
    ["<script>alert(1)</script>Hi", "alert(1)Hi"],
    ["&lt;img src=x onerror=alert(1)&gt; Hi", "img src=x onerror=alert(1)> Hi"],
    ["a\u202eb\u0000c\u0007", "abc"],
    ["The Legend of Luo Xiaohei (罗小黑战记) is an animation.", "The Legend of Luo Xiaohei (罗小黑战记) is an animation."],
    ["b\tc\u2028d\u2029e\u0085f&#9;g&#13;h", "b c d e f g h"],
    ["これは英語ではない (not English)。このアニメは面白いです。", null],
    ["Это не по-английски.", null],
  ])("turns %j into %j", (text, expected) => {
    expect(toDescription(text)).toBe(expected);
  });

  it("shortens a long text at the end of a word", () => {
    const long = toDescription("word ".repeat(1_000_000));
    expect(long).toMatch(/^(word )+word…$/);
    expect(long?.length).toBeLessThanOrEqual(1_001);
    expect(toDescription("x".repeat(999) + "😀".repeat(9))).toBe(`${"x".repeat(999)}…`);
    expect(toDescription("x".repeat(1_000))).toHaveLength(1_000);
  });
});
