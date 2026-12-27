// Turns a show from the API into the words that a card shows.
import type { Category, MatchTarget, Media, ShowMatch, ShowResult } from "@api";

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

export function trailerLinkOf(media: Media): string {
  const { trailer } = media;
  if (trailer?.id && trailer.site === "youtube") {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(trailer.id)}`;
  }
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${titleOf(media).main} pv`)}`;
}

export type SeriesTarget = Extract<MatchTarget, { kind: "series" }>;

/** The series that would be added, if the match has one. */
export function seriesOf(match: ShowMatch): SeriesTarget | undefined {
  return match.target?.kind === "series" ? match.target : undefined;
}

/**
 * Why a show can't be added whatever its match is, if so. Then its match isn't
 * worth a note either, since there is nothing to do about it yet.
 */
export function unsupportedReason({ media, match }: ShowResult): string | undefined {
  if (seriesOf(match)) return undefined;
  if (media.category === "music") return "Music videos can't be added";
  // Until Radarr is supported.
  if (media.category === "movie" || match.target?.kind === "movie") return "Movies can't be added yet";
  return undefined;
}

export const tvdbLink = ({ tvdbId }: SeriesTarget) =>
  `https://www.thetvdb.com/dereferrer/series/${tvdbId}`;

/** What the match is called there, if it is known. */
export function matchTitleOf(match: ShowMatch): string {
  const series = seriesOf(match);
  if (!series) return "";
  return ("title" in match && match.title) || `TheTVDB ${series.tvdbId}`;
}

export interface MatchNote {
  icon: string;
  tone: "warn" | "quiet" | "error";
  label: string;
  /** From 0 to 100, where it matters. */
  confidence?: number;
  reasons: string[];
}

/** What to say about the match. Nothing if it is certain. */
export function noteOn(match: ShowMatch): MatchNote | undefined {
  switch (match.status) {
    case "matched":
      return undefined;
    case "needs-review":
      return {
        icon: "help",
        tone: "warn",
        label: "Uncertain match",
        confidence: Math.round(match.confidence),
        reasons: match.reasons,
      };
    case "unmatched":
      return { icon: "search-off", tone: "quiet", label: "Not found on TheTVDB", reasons: match.reasons };
    case "not-listed":
      return { icon: "search-off", tone: "quiet", label: "Not listed on TheTVDB yet", reasons: match.reasons };
    case "hidden":
      return { icon: "visibility-off", tone: "quiet", label: "Hidden", reasons: match.reasons };
    case "error":
      return { icon: "cloud-off", tone: "error", label: "Could not be looked up", reasons: [match.message] };
  }
}

/** For the line above the shows, such as "48 matched, 9 uncertain, 6 movies". */
export function countMatches(shows: readonly ShowResult[]): string {
  const supported = shows.filter((show) => !unsupportedReason(show));
  const count = (...statuses: ShowMatch["status"][]) =>
    supported.filter(({ match }) => statuses.includes(match.status)).length;
  const isMusic = ({ media }: ShowResult) => media.category === "music";
  const music = shows.filter((show) => unsupportedReason(show) && isMusic(show)).length;
  const movies = shows.length - supported.length - music;
  const parts: [number, string][] = [
    [count("matched"), "matched"],
    [count("needs-review"), "uncertain"],
    [count("unmatched", "not-listed"), "not found"],
    [count("error"), "not looked up"],
    [count("hidden"), "hidden"],
    [movies, movies === 1 ? "movie" : "movies"],
    [music, music === 1 ? "music video" : "music videos"],
  ];
  return parts.flatMap(([number, name]) => (number > 0 ? [`${number} ${name}`] : [])).join(", ");
}
