import type { TVDBSeriesDetails } from "../models";
import { toPlainText } from "./plainText";

const MAX_LENGTH = 1_000;
/** Far more than any description has, so that nothing larger is worked on. */
const MAX_INPUT = 20_000;

/** What separates words or lines, other than a space and "\n". */
const SEPARATORS = /[\t\v\f\r\u0085\u2028\u2029]/g;
/** Everything that is not shown, or that changes the direction of the text. */
const INVISIBLE = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * Turn a description that somebody wrote on TheTVDB or TMDB into plain text of a
 * sensible length. @returns Null if there is none, or if it can't be English.
 */
export function toDescription(text: string | null | undefined): string | null {
  const plain = toPlainText((text ?? "").slice(0, MAX_INPUT).replace(/\r\n?/g, "\n"))
    .replace(SEPARATORS, " ")
    .replace(INVISIBLE, (character) => (character === "\n" ? "\n" : ""))
    .trim();
  return isLatin(plain) ? shorten(plain) : null;
}

/** What TheTVDB says about a series in English. Its `overview` is in the original language. */
export function descriptionOf({ translations }: TVDBSeriesDetails): string | null {
  const english = translations?.overviewTranslations.find(({ language }) => language === "eng");
  return toDescription(english?.overview);
}

/** Some entries for English hold a text in another language. */
function isLatin(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return letters > 0 && latin * 2 >= letters;
}

function shorten(text: string): string {
  if (text.length <= MAX_LENGTH) return text;
  // At the end of a word, and never within a character.
  return `${text.slice(0, MAX_LENGTH).replace(/\s+\S*$|[\ud800-\udbff]$/, "")}…`;
}
