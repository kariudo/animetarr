// What a show is called and how it is described, everywhere: on its card, in
// notices and dialogs, and in the names of buttons.
import type { CorrectedShow } from "@api";

import { descriptionOf, type ListedShow, needsReview, openSeasonName, seasonName, startOf, titleOf } from "./show-view";

/** `isReported` and `detail` are only known for a show in the list. */
export type Named = Pick<CorrectedShow, "media" | "match"> & Partial<Pick<ListedShow, "isReported" | "detail">>;

export interface Heading {
  title: string;
  /** Such as "Season 2". Empty if there is nothing to say about it. */
  season: string;
  /** Whether that only says that the season isn't known. */
  isSeasonUnknown: boolean;
  /** Another title, below it. */
  detail: string;
  /** Whether the detail is Japanese in Latin letters. */
  isDetailRomaji: boolean;
}

/** Whether what the show is matched to can be used as if it were the show. */
export function isCertain({ match, isReported = false }: Named): boolean {
  return match.status === "matched" && !needsReview({ match, isReported });
}

/**
 * Whether most letters are Latin. TheTVDB and TMDB don't have an English title
 * for everything, and a single English word in a Japanese one doesn't help.
 */
export function isLegible(title: string): boolean {
  const letters = title.match(/\p{L}/gu) ?? [];
  const latin = title.match(/\p{Script=Latin}/gu) ?? [];
  return latin.length * 2 >= letters.length;
}

/** The title that TheTVDB or TMDB has once the match is certain, and that of AniList until then. */
export function headingOf(show: Named): Heading {
  const { media, match, detail = "" } = show;
  const { main, original = "" } = titleOf(media);
  if (match.status !== "matched" || !isCertain(show)) {
    return { title: main, season: "", isSeasonUnknown: false, detail: original, isDetailRomaji: true };
  }
  const title = match.title && isLegible(match.title) ? match.title : main;
  const number = match.target.kind === "series" ? match.target.season : undefined;
  const isSeasonUnknown = number === null;
  // The title of AniList can say it already.
  const known = typeof number === "number" && !saysSeason(title, number) ? seasonName(number) : "";
  // Which season AniList means is only in its title.
  const more = isSeasonUnknown ? main : detail || countedOtherwise(show, number);
  return {
    title,
    season: isSeasonUnknown ? openSeasonName(match) : known,
    isSeasonUnknown,
    detail: more === title ? "" : more,
    isDetailRomaji: more !== "" && more === original,
  };
}

/**
 * The title of AniList if it counts differently from TheTVDB, so that a wrong
 * season is noticed. Empty if there is nothing to notice.
 */
function countedOtherwise({ media, match }: Named, season: number | undefined): string {
  if (season === undefined) return "";
  const { main, original = "" } = titleOf(media);
  // The specials hold everything that is not a season.
  if (season === 0) return main;
  const known = numbersIn(match.status === "matched" ? (match.title ?? "") : "");
  const isOther = (title: string) =>
    PART.test(title) || numbersIn(title).some((number) => number !== season && !known.includes(number));
  return [main, original].find(isOther) ?? "";
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth"];
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const NTH = `(?:\\d+(?:st|nd|rd|th)|${ORDINALS.join("|")})`;
/** Such as "Part 2", "Cour 2" and "1st STAGE". */
const PART = new RegExp(`\\b(?:part|cour|stage) (?:\\d+|[IVX]+)\\b|\\b${NTH} (?:part|cour|stage|half)\\b`, "i");
/** Such as "Season 2", "2nd Season", and "Frieren 2" or "Frieren II" at the end. */
const NUMBER = new RegExp(`\\bseason (\\d+)\\b|\\b(${NTH}) season\\b| (\\d{1,2}|I{2,3}|IV|VI{1,3}|IX)$`, "gi");

/** The seasons that a title may name. */
function numbersIn(title: string): number[] {
  return [...title.matchAll(NUMBER)].map(([, season, nth, end]) => {
    const text = season || nth || end;
    const word = ORDINALS.indexOf(text.toLowerCase()) + 1 || ROMAN.indexOf(text.toUpperCase()) + 1;
    return word || Number.parseInt(text, 10);
  });
}

function saysSeason(title: string, season: number): boolean {
  if (season === 0) return /\bspecials?\b/i.test(title);
  return new RegExp(`\\bseason ${season}\\b|\\b${season}(st|nd|rd|th) season\\b`, "i").test(title);
}

/** For a sentence or the name of a button, such as "Frieren, season 2". A first season goes without saying. */
export function nameOf(show: Named): string {
  const { title, season, isSeasonUnknown, detail } = headingOf(show);
  const isSaid = season !== "" && season !== "Season 1" && !isSeasonUnknown;
  const more = isCertain(show) && detail ? ` (${detail})` : "";
  return `${title}${isSaid ? `, ${season.toLowerCase()}` : ""}${more}`;
}

export interface ShowText {
  /** Plain. Empty if there is none. */
  text: string;
  source: "AniList" | "TheTVDB" | "TMDB";
  /** Whether it is about something that the show only may be. */
  isSuggestion: boolean;
}

/**
 * What a show is about. For a season, that is the text of the whole series:
 * AniList's often gives away what happened before, or only says which season it
 * is. For a match that isn't certain, it helps to tell whether it is right.
 */
export function textOf(show: Named): ShowText {
  const { media, match, isReported } = show;
  const isMatched = match.status === "matched" || match.status === "needs-review";
  // The user has already said that it is something else.
  if (!isMatched || isReported || !match.description) {
    return { text: descriptionOf(media), source: "AniList", isSuggestion: false };
  }
  const own = descriptionOf(media);
  if (isCertain(show) && isFirstSeason(show) && isTooShort(match.description, own)) {
    return { text: own, source: "AniList", isSuggestion: false };
  }
  const source = match.target.kind === "movie" ? "TMDB" : "TheTVDB";
  return { text: match.description, source, isSuggestion: !isCertain(show) };
}

/** Of a new show, whose text on AniList can't give away what happened before. */
function isFirstSeason({ media, match }: Named): boolean {
  return media.continuity === "new" && match.target?.kind === "series" && match.target.season === 1;
}

/** Such as "Upcoming 24th entry in the Pretty Cure series." Those from 100 characters on do tell something. */
function isTooShort(text: string, other: string): boolean {
  return text.length < 100 && withoutSource(other).length >= text.length * 1.5;
}

/** AniList often ends with who wrote it. */
function withoutSource(text: string): string {
  return text.replace(/\(source:[^)]*\)/gi, "").trim();
}

/** A text that only says which season it is, such as "The second season of Frieren." */
const NO_NEWS = /^((the )?([\w-]+ ){1,3}(seasons?|part|cour|half) of|sequel (series )?to|continuation of) .{1,120}$/i;
/** The end of a sentence with another one after it, but not "Dr. STONE". */
const NEXT_SENTENCE = /(?<!\b(dr|mr|mrs|ms|st|vs|no|vol))[.!?…]["”’)]*\s+\S/i;

export interface SeasonText {
  label: string;
  text: string;
  /** Whether it may give away what happened before. */
  isSpoiler: boolean;
  /** Whether it is about the same as the text of the match, in other words. */
  isRetelling: boolean;
}

/**
 * What AniList says about the season itself, if `textOf` is about something
 * else and this adds anything to it.
 */
export function seasonTextOf(show: Named): SeasonText | undefined {
  const { media, match } = show;
  const { text: shown, source, isSuggestion } = textOf(show);
  const text = descriptionOf(media);
  const bare = withoutSource(text);
  if (source === "AniList" || !bare || isRepeated(bare, shown)) return undefined;
  if (NO_NEWS.test(bare) && !NEXT_SENTENCE.test(bare)) return undefined;
  const season = match.target?.kind === "series" ? match.target.season : undefined;
  const isMovie = match.target?.kind === "movie";
  // Both are about how a story begins. A second half can also be the first
  // season on TheTVDB.
  if (!isSuggestion && (isFirstSeason(show) || (isMovie && media.continuity === "new"))) {
    return { label: "AniList's description", text, isSpoiler: false, isRetelling: true };
  }
  const kind = isMovie ? "movie" : season === 0 ? "special" : "season";
  const label = isSuggestion ? `About “${titleOf(media).main}”` : `About this ${kind}`;
  return { label, text, isSpoiler: !isSuggestion || media.continuity !== "new", isRetelling: false };
}

/** Whether nearly every word is in the other text too. */
function isRepeated(text: string, other: string): boolean {
  const wordsOf = (from: string) => new Set(from.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const words = [...wordsOf(text)];
  const known = wordsOf(other);
  return words.filter((word) => known.has(word)).length >= words.length * 0.85;
}

/**
 * Tell those apart that would be called the same, such as the two halves of a
 * season, by their titles on AniList or else by when they start.
 */
export function distinguish(shows: readonly ListedShow[]): ListedShow[] {
  const namesakes = new Map<string, ListedShow[]>();
  for (const show of shows) {
    if (!isCertain(show)) continue;
    const { title, season } = headingOf(show);
    const key = `${title}\n${season}`.toLowerCase();
    namesakes.set(key, [...(namesakes.get(key) ?? []), show]);
  }
  const details = new Map<ListedShow, string>();
  for (const same of namesakes.values()) {
    if (same.length < 2) continue;
    const titles = same.map(({ media }) => titleOf(media).main);
    const areDifferent = new Set(titles).size === titles.length;
    same.forEach((show, index) => details.set(show, areDifferent ? titles[index] : startOf(show.media)));
  }
  return shows.map((show) => (details.has(show) ? { ...show, detail: details.get(show) } : show));
}
