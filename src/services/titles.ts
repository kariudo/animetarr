// Compares titles that were written down by different people: in other scripts,
// romanised in other ways, and with or without the number of the season.

/**
 * The words of a title, in lower case and without accents and punctuation.
 * Marks that change a Japanese or Korean letter are part of it and are kept.
 */
export function normalizeTitle(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/['’‘`´]/g, "")
    .replace(/&/g, " and ")
    .replace(/×/g, " x ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The form in which titles are compared. Long vowels are written in several
 * ways (Koukou, Kōkō, Koko) and words are divided in several ways.
 */
function fold(title: string): string {
  return normalizeTitle(title)
    .replace(/\bwo\b/g, "o")
    .replace(/ /g, "")
    .replace(/o[ou]+/g, "o")
    .replace(/uu+/g, "u");
}

const KANJI_DIGITS = "〇一二三四五六七八九十";
const ROMAN: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9 };
const WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9,
  one: 1, two: 2, three: 3, four: 4, five: 5,
};

const ORDINAL = "(\\d{1,2})(?:st|nd|rd|th)|(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)";
const NUMBER = "(\\d{1,2}|[一二三四五六七八九十]{1,3}|ii|iii|iv|v|vi|vii|viii|ix|one|two|three|four|five)";

function toNumber(text: string): number | undefined {
  if (/^\d+$/.test(text)) return Number(text);
  if (text in ROMAN) return ROMAN[text];
  if (text in WORDS) return WORDS[text];
  // 十 is 10, 十二 is 12 and 二十 is 20.
  const [tens, units] = text.includes("十") ? text.split("十") : ["", text];
  const digit = (char: string) => KANJI_DIGITS.indexOf(char);
  if (![...tens, ...units].every((char) => digit(char) >= 0) || tens.length + units.length > 2) {
    return undefined;
  }
  return (text.includes("十") ? (tens ? digit(tens) : 1) * 10 : 0) + (units ? digit(units) : 0);
}

/** Ways to say which season it is, in a normalized title. */
const SEASON_MARKERS = [
  new RegExp(`\\b(?:${ORDINAL}) ?(?:season|series|シーズン)`, "u"),
  new RegExp(`\\b(?:season|saison|temporada|staffel) ?${NUMBER}(?![\\p{L}\\p{N}])`, "u"),
  /\bs(\d{1,2})\b/u,
  /第 ?(\d{1,2}|[一二三四五六七八九十]{1,3}) ?(?:期|季|シーズン|シリーズ|部)/u,
  /(\d{1,2}) ?(?:期|季)(?!\p{L})/u,
  /シーズン ?(\d{1,2})/u,
];

/** Ways to say which part of a season it is. */
const PART_MARKERS = [
  new RegExp(`\\b(?:${ORDINAL}) (?:cour|part|half)\\b`, "u"),
  new RegExp(`\\b(?:part|cour) ${NUMBER}(?![\\p{L}\\p{N}])`, "u"),
  /第 ?(\d{1,2}|[一二三四五六七八九十]{1,3}) ?(?:クール|幕)/u,
  /\b(\d) ?クール/u,
  /其の([一二三四五六七八九十])/u,
];

/**
 * Markers that say it continues something, but not as which season. The number
 * of a 年番, a Chinese series that goes on all year, only counts those.
 */
const OTHER_MARKER =
  /(?:(?:年番|\bnian fan) ?\d{0,2}|\b(?:the )?final(?: season)?|最终季|最終季|最終シーズン|完結編)$/u;

/** A number at the end, which may also belong to the name ("Mob Psycho 100"). */
const BARE_NUMBER = /(?<!\bno )(?:(?<=\p{L}) ?| )(\d{1,2}|ii|iii|iv|v|vi|vii|viii|ix|[伍])$/u;

export interface ParsedTitle {
  /** The normalized title without its season and part. */
  base: string;
  season?: number;
  part?: number;
  /** It names a season, part or "final", so it continues something. */
  isNumbered: boolean;
  /** It names a later season or part than the first, or the final one. */
  isLater: boolean;
}

/**
 * Split a title into its name and which season it is.
 *
 * @param isSequel Whether it is known to continue another show. Only then is a
 * bare number at the end taken for a season.
 */
export function parseTitle(title: string, isSequel = false): ParsedTitle {
  const normalized = normalizeTitle(title);
  let base = normalized;
  let isNumbered = false;

  const take = (markers: RegExp[]): number | undefined => {
    let found: number | undefined;
    for (const marker of markers) {
      const match = marker.exec(base);
      // A title that is nothing but its marker keeps it.
      if (!match) continue;
      const rest = base.replace(marker, " ").replace(/ +/g, " ").trim();
      if (rest === "") continue;
      const digits = match.slice(1).find((group) => group !== undefined);
      base = rest;
      isNumbered = true;
      found ??= digits === undefined ? undefined : toNumber(digits);
    }
    return found;
  };

  let season = take(SEASON_MARKERS);
  const part = take(PART_MARKERS);
  const unmarked = base;
  if (season === undefined) take([OTHER_MARKER]);
  const isFinal = base !== unmarked;
  if (isSequel && season === undefined) {
    const match = BARE_NUMBER.exec(base);
    const number = match && (match[1] === "伍" ? 5 : toNumber(match[1]));
    if (match && number && number >= 2 && number <= 20 && match.index > 0) {
      base = base.slice(0, match.index).trim();
      season = number;
      isNumbered = true;
    }
  }
  const isLater = isFinal || (season ?? 1) > 1 || (part ?? 1) > 1;
  return { base, season, part, isNumbered, isLater };
}

/** The part of a title before its subtitle, if it has one. */
export function mainTitle(title: string): string | undefined {
  const main = title.normalize("NFKC").split(/: | [-–—~〜] |[~〜―]|\/\//)[0].trim();
  return main !== "" && main.length < title.trim().length ? main : undefined;
}

/**
 * What two titles have in common at their beginning, in whole words. The parts
 * of a show often only differ in their subtitles.
 */
export function commonBeginning(a: string, b: string): string | undefined {
  const [first, second] = [normalizeTitle(a), normalizeTitle(b)];
  let length = 0;
  while (length < first.length && first[length] === second[length]) length++;
  // Titles in Latin letters are cut between words, others anywhere.
  const isWord = /[\p{Script=Latin}\p{N}]/u;
  const splitsWord = (text: string) => isWord.test(text[length] ?? " ") && isWord.test(text[length - 1] ?? " ");
  while (length > 0 && (splitsWord(first) || splitsWord(second))) length--;
  const common = first.slice(0, length).trim();
  return common === "" || isTooShort(common) ? undefined : common;
}

/** Whether a title says too little to recognise a show by, like "SBR". */
export function isTooShort(title: string): boolean {
  const text = fold(title);
  return /^[\p{Script=Latin}\p{N}]*$/u.test(text) ? text.length < 4 : text.length < 2;
}

export interface Similarity {
  /** From 0, nothing in common, to 1, the same title. */
  score: number;
  /** One title is the beginning of the other: ours or the other one. */
  prefix?: "ours" | "theirs";
}

/**
 * What is added to tell apart shows with the same title: the year or the kind
 * of show. Dates do that better.
 */
const withoutSuffix = (title: string) =>
  title.normalize("NFKC").replace(/ ?\((?:(?:19|20)\d\d|TV|ONA|OVA)\)$/i, "");

/** "X (OVA)" belongs to "X", but isn't the same: that is the show it was made after. */
const isOva = (title: string) => /\(OVA\)$/i.test(title.normalize("NFKC").trim());

/**
 * What TheTVDB's search trips over: full-width letters and digits, brackets,
 * symbols such as ♪ and ★, and other rare punctuation.
 */
const HARD_TO_FIND = /[０-９Ａ-Ｚａ-ｚ]|[^\p{L}\p{M}\p{N}\s:!?,.'"’&~\-–：！？、。・＆～〜「」]/u;

/** Another way to search for a title, if it may not be found as it is. */
export const plainTitle = (title: string) =>
  HARD_TO_FIND.test(title) ? normalizeTitle(withoutSuffix(title)) : undefined;

/** How much a title of ours looks like one of another service. */
export function compareTitles(ourTitle: string, theirTitle: string): Similarity {
  const [ours, theirs] = [withoutSuffix(ourTitle), withoutSuffix(theirTitle)];
  const [a, b] = [fold(ours), fold(theirs)];
  if (a === "" || b === "") return { score: 0 };
  if (a === b) {
    if (isOva(ourTitle) === isOva(theirTitle)) return { score: 1 };
    return { score: 0, prefix: isOva(ourTitle) ? "theirs" : "ours" };
  }
  const score = diceCoefficient(a, b);
  const [ourWords, theirWords] = [normalizeTitle(ours), normalizeTitle(theirs)];
  // Only whole words, but Japanese and Chinese titles have no spaces.
  const starts = (long: string, short: string) =>
    !isTooShort(short) &&
    (long.startsWith(`${short} `) || (/[^\p{Script=Latin}\p{N} ]$/u.test(short) && long.startsWith(short)));
  if (starts(theirWords, ourWords)) return { score, prefix: "ours" };
  if (starts(ourWords, theirWords)) return { score, prefix: "theirs" };
  return { score };
}

/** The share of pairs of neighbouring letters that two texts have in common. */
function diceCoefficient(a: string, b: string): number {
  const pairs = (text: string) => {
    const letters = [...text];
    return letters.slice(1).map((letter, index) => letters[index] + letter);
  };
  const [ofA, ofB] = [pairs(a), pairs(b)];
  if (ofA.length === 0 || ofB.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const pair of ofA) counts.set(pair, (counts.get(pair) ?? 0) + 1);
  let common = 0;
  for (const pair of ofB) {
    const left = counts.get(pair) ?? 0;
    if (left > 0) {
      common++;
      counts.set(pair, left - 1);
    }
  }
  return (2 * common) / (ofA.length + ofB.length);
}
