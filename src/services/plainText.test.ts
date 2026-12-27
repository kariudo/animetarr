import { expect, it } from "vitest";

import { toPlainText } from "./plainText";

it.each([
  ["One &amp; two.<br><br>\n<i>Three</i>", "One & two.\n\nThree"],
  ["A&mdash;B &#8217; &#x2019; &unknown; I <3 you", "A—B ’ ’ &unknown; I <3 you"],
  ["&lsquo;Caf&eacute;&rsquo; &ldquo;x&rdquo;", "‘Café’ “x”"],
  ["&constructor; &toString;", "&constructor; &toString;"],
  ["<p>One</p>\n<p class=x>Two</p><pre>Three</pre>", "One\n\nTwo\n\nThree"],
  ["3 < 5 and 7 > 2", "3 < 5 and 7 > 2"],
  // Not even a tag that was hidden, cut off or put together from others.
  ["&lt;img src=x onerror=alert(1)&gt;", "img src=x onerror=alert(1)>"],
  ["&lt;&lt;b>x", "b>x"],
  ["Text <script", "Text script"],
  ["<<b>script>", "script>"],
  ["&#99999999;", "&#99999999;"],
  [null, ""],
])("%s", (html, text) => {
  expect(toPlainText(html)).toBe(text);
});
