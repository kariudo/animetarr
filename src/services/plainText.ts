const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["mdash", "—"],
  ["ndash", "–"],
  ["hellip", "…"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["eacute", "é"],
]);

function decode(entity: string, name: string): string {
  if (!name.startsWith("#")) return ENTITIES.get(name) ?? entity;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
}

/**
 * Turn a description of AniList, which has some HTML, into text. Whatever is
 * in it, no tag is left, not even one that was written with entities.
 */
export function toPlainText(html: string | null): string {
  return (html ?? "")
    .replace(/<br\s*\/?>\s*/gi, "\n")
    .replace(/<\/?p(?:\s[^>]*)?>\s*/gi, "\n\n")
    // Anything else after a "<" is text, as in "3 < 5".
    .replace(/<[a-z/!?][^>]*>/gi, "")
    .replace(/&(\w+|#\d+|#x[\da-f]+);/gi, decode)
    .replace(/<+(?=[a-z/!?])/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
