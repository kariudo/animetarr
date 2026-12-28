// What a show is called and how it is described, everywhere: on its card, in
// notices and dialogs, and in the names of buttons.
import type { CorrectedShow } from "@api";

import { descriptionOf, type ListedShow, needsReview, seasonName, startOf, titleOf } from "./show-view";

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
  const more = isSeasonUnknown ? main : detail;
  return {
    title,
    season: isSeasonUnknown ? "Season not known" : known,
    isSeasonUnknown,
    detail: more === title ? "" : more,
    isDetailRomaji: false,
  };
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

/** What the card says about a show. */
export function textOf({ media }: Named): string {
  return descriptionOf(media);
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
