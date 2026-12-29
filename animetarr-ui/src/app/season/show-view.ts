// Turns a show from the API into the words that a card shows.
import type { Category, CorrectedShow, MatchTarget, Media, ShowMatch, ShowResult } from "@api";

/** A show as the page lists it. */
export interface ListedShow extends ShowResult {
  /** The user marked it as wrong in the UI from before 3.0. */
  isReported: boolean;
  /** What tells it apart from another show with the same title and season. */
  detail?: string;
}

export interface ShowTitle {
  main: string;
  /** The Japanese (or other original) title in Latin letters, if it differs. */
  original?: string;
}

export function titleOf({ id, title }: Pick<Media, "id" | "title">): ShowTitle {
  const { english, romaji, native } = title;
  const main = english ?? romaji ?? native ?? `AniList ${id}`;
  return romaji && romaji !== main ? { main, original: romaji } : { main };
}

const CATEGORIES: Record<Category, string> = {
  series: "TV",
  "web-series": "Web series",
  ova: "OVA",
  movie: "Movie",
  short: "Short",
  special: "Special",
  music: "Music video",
  unknown: "Format unknown",
};

export const categoryLabel = ({ category }: Media) => CATEGORIES[category];

/** Such as ["12 episodes", "24 min"], or ["1 h 40 min"] for a movie. */
export function factsOf({ category, episodes, duration }: Media): string[] {
  const isSingle = episodes === 1 && (category === "movie" || category === "music");
  return [
    !isSingle && episodes && (episodes === 1 ? "1 episode" : `${episodes} episodes`),
    duration && durationOf(duration),
  ].filter((fact): fact is string => typeof fact === "string");
}

/** For a narrow card, such as "12 eps" or "Web". */
export const shortFact = (fact: string) => fact.replace(/ episode(s?)$/, " ep$1").replace(/^Web series$/, "Web");

function durationOf(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** The first day, as far as it is known, such as "Oct 4, 2026" or "Oct 2026". */
export function startOf({ startDate }: Media, locale?: string): string {
  if (!startDate?.year) return "Date unknown";
  const { year, month, day } = startDate;
  if (!month) return String(year);
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: day ? "numeric" : undefined,
    timeZone: "UTC",
  }).format(Date.UTC(year, month - 1, day ?? 1));
}

/** Plain text, but without what AniList itself hides until it is clicked. */
export function descriptionOf({ description }: Media): string {
  return (description ?? "").replace(/~!.*?!~/gs, "").trim();
}

/** A percentage. AniList has the average, which needs more votes, only later. */
export const scoreOf = ({ averageScore, meanScore }: Media) => averageScore ?? meanScore;

/** Such as "850" or "129K". */
export const shortNumber = (value: number) =>
  new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 0 }).format(value);

/** The id of its trailer on YouTube. Checked here too, since it becomes part of an address. */
export function trailerIdOf({ trailer }: Media): string | undefined {
  return trailer?.site === "youtube" && trailer.id && /^[\w-]{11}$/.test(trailer.id) ? trailer.id : undefined;
}

export const youtubeLink = (id: string) => `https://www.youtube.com/watch?v=${id}`;

/** For a show without a trailer on AniList. */
export const trailerSearch = (media: Media) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(`${titleOf(media).main} pv`)}`;

export type SeriesTarget = Extract<MatchTarget, { kind: "series" }>;

/** The series that would be added, if the match has one. */
export function seriesOf(match: ShowMatch): SeriesTarget | undefined {
  return match.target?.kind === "series" ? match.target : undefined;
}

/** Why a show can't be added whatever its match is, if so. */
export function unsupportedReason(
  { media, match }: CorrectedShow,
  isRadarrMissing: boolean
): string | undefined {
  if (seriesOf(match)) return undefined;
  if (media.category === "music") return "Music videos can't be added";
  const isMovie = media.category === "movie" || match.target?.kind === "movie";
  return isMovie && isRadarrMissing ? "Adding movies needs Radarr" : undefined;
}

export const tvdbLink = (tvdbId: number) => `https://www.thetvdb.com/dereferrer/series/${tvdbId}`;
export const tmdbLink = (tmdbId: number) => `https://www.themoviedb.org/movie/${tmdbId}`;

export const seasonName = (season: number) => (season === 0 ? "Specials" : `Season ${season}`);

/** For a series without a season. Once the user has chosen it, Animetarr keeps looking for that. */
export const openSeasonName = (match: ShowMatch) =>
  match.status === "matched" && match.method === "override" ? "Season not listed yet" : "Season not known";

/** Whether the user has to look at the match before anything is added. */
export function needsReview({ match, isReported }: Pick<ListedShow, "match" | "isReported">): boolean {
  return match.status === "needs-review" || (isReported && match.status === "matched");
}

/** Whether it has no match although it should. Music videos are never looked for. */
export function isMissing({ media, match, blockedBy }: Pick<ListedShow, "media" | "match" | "blockedBy">): boolean {
  if (blockedBy || media.category === "music") return false;
  return match.status === "unmatched" || match.status === "not-listed" || match.status === "error";
}

export interface MatchLink {
  title: string;
  url: string;
  site: "TheTVDB" | "TMDB";
  /** Such as "season 2" or "season not known". Empty for a movie. */
  season: string;
}

/** What the show is matched to. */
export function matchLinkOf(match: ShowMatch): MatchLink | undefined {
  const { target } = match;
  if (!target) return undefined;
  const title = "title" in match ? match.title : null;
  if (target.kind === "movie") {
    const { tmdbId } = target;
    return { title: title ?? `TMDB ${tmdbId}`, url: tmdbLink(tmdbId), site: "TMDB", season: "" };
  }
  const { tvdbId, season } = target;
  return {
    title: title ?? `TheTVDB ${tvdbId}`,
    url: tvdbLink(tvdbId),
    site: "TheTVDB",
    season: (season === null ? openSeasonName(match) : seasonName(season)).toLowerCase(),
  };
}

export interface MatchNote {
  /** Nothing if the match is certain. */
  icon?: string;
  tone: "warn" | "quiet" | "error";
  /** Followed by the link, if there is one. */
  label: string;
  link?: MatchLink;
  /** From 0 to 100, where it matters. */
  confidence?: number;
  reasons: string[];
}

export const REPORTED = "You marked it as a mismatch in an earlier version of Animetarr.";

/** What to say about the match of a show. */
export function noteOn({ media, match, isReported }: Pick<ListedShow, "media" | "match" | "isReported">): MatchNote {
  const link = matchLinkOf(match);
  const site = media.category === "movie" ? "TMDB" : "TheTVDB";
  if (isReported && needsReview({ match, isReported }) && match.status !== "error") {
    return { icon: "help", tone: "warn", label: "Maybe not", link, reasons: [REPORTED, ...match.reasons] };
  }
  switch (match.status) {
    case "matched":
      return { tone: "quiet", label: "Matched to", link, reasons: [] };
    case "needs-review":
      return {
        icon: "help",
        tone: "warn",
        label: "Maybe",
        link,
        confidence: Math.round(match.confidence),
        reasons: match.reasons,
      };
    case "unmatched":
      return {
        icon: "search-off",
        tone: "quiet",
        label: media.category === "music" ? "Not looked up" : `Not found on ${site}`,
        reasons: match.reasons,
      };
    case "not-listed":
      return { icon: "search-off", tone: "quiet", label: `Not on ${site} yet`, reasons: match.reasons };
    case "hidden":
      return { icon: "visibility-off", tone: "quiet", label: "Hidden", reasons: [] };
    case "error":
      return { icon: "cloud-off", tone: "error", label: "Could not be looked up", reasons: [match.message] };
  }
}

/** What the libraries have of a show. */
export type InLibrary = Pick<CorrectedShow, "match" | "inLibrary" | "librarySeason" | "libraryMovie">;

/** What to say if a library has something of a show, but doesn't get it now. Otherwise empty. */
export function missingFrom({ match, inLibrary, librarySeason, libraryMovie }: InLibrary): string {
  if (!inLibrary) return "";
  const target = seriesOf(match);
  if (!target) return libraryMovie === "not-monitored" ? "In Radarr, but not monitored there" : "";
  if (target.season === null) {
    return librarySeason === "monitored" ? "" : "Sonarr has the series, but maybe not this season";
  }
  const name = seasonName(target.season).toLowerCase();
  switch (librarySeason) {
    case "awaited":
      return `Sonarr is waiting for ${name}`;
    case "not-listed":
      return `In Sonarr without ${name}`;
    case "not-monitored":
      return `In Sonarr, but ${name} not monitored`;
    default:
      return "";
  }
}

/** How well a show fits the library. In words, since the score is no probability. */
export interface FitLevel {
  /** From 1 to 3. */
  level: number;
  label: string;
}

/**
 * Nothing if the library doesn't speak for the show. 50 is one that is neither
 * closer to the library than most nor further from it.
 */
export function fitOf({ suggestion }: Pick<ListedShow, "suggestion">): FitLevel | undefined {
  if (!suggestion || suggestion.isDismissed || suggestion.score <= 50 || suggestion.reasons.length === 0) return undefined;
  if (suggestion.score >= 75) return { level: 3, label: "Fits your library very well" };
  if (suggestion.score >= 60) return { level: 2, label: "Fits your library well" };
  return { level: 1, label: "Fits your library a bit" };
}
