import { expect, it } from "vitest";

import { toPlainText } from "./plainText";

it.each([
  ["One &amp; two.<br><br>\n<i>Three</i>", "One & two.\n\nThree"],
  ["A&mdash;B &#8217; &#x2019; &unknown; I <3 you", "A—B ’ ’ &unknown; I <3 you"],
  // Not even a tag that was hidden, cut off or put together from others.
  ["&lt;img src=x onerror=alert(1)&gt;", "img src=x onerror=alert(1)>"],
  ["Text <script", "Text script"],
  ["<<b>script>", "script>"],
  ["&#99999999;", "&#99999999;"],
  [null, ""],
])("%s", (html, text) => {
  expect(toPlainText(html)).toBe(text);
});
