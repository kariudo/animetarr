// Turns a show from the API into the words that a card shows.
import type { AnichartMedia, MatchTarget, ShowMatch, ShowResult } from "@api";

export interface ShowTitle {
  main: string;
  /** The Japanese (or other original) title in Latin letters, if it differs. */
  original?: string;
}

export function titleOf({ id, title }: Pick<AnichartMedia, "id" | "title">): ShowTitle {
  const { english, romaji, native } = title;
  const main = english ?? romaji ?? native ?? `AniList ${id}`;
  return romaji && romaji !== main ? { main, original: romaji } : { main };
}

const FORMATS: Record<string, string> = {
  TV: "TV",
  TV_SHORT: "TV short",
  ONA: "Web",
  OVA: "OVA",
  MOVIE: "Movie",
  SPECIAL: "Special",
  MUSIC: "Music",
};

/** Such as ["TV", "12 episodes", "24 min"]. */
export function factsOf({ format, episodes, duration }: AnichartMedia): string[] {
  return [
    format && (FORMATS[format] ?? format),
    episodes && (episodes === 1 ? "1 episode" : `${episodes} episodes`),
    duration && `${duration} min`,
  ].filter((fact): fact is string => typeof fact === "string");
}

/** The first day, as far as it is known, such as "Oct 4, 2026" or "Oct 2026". */
export function startOf({ startDate }: AnichartMedia, locale?: string): string {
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

/** AniList's descriptions have some HTML, which is shown as plain text. */
export function descriptionOf({ description }: AnichartMedia): string {
  const html = (description ?? "")
    .replace(/<br\s*\/?>\s*/gi, "\n")
    // Hidden on AniList until it is clicked.
    .replace(/~!.*?!~/gs, "");
  // Such a document runs no scripts and loads nothing.
  const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function trailerLinkOf(media: AnichartMedia): string {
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

/** For the line above the shows, such as "48 matched, 9 uncertain". */
export function countMatches(shows: readonly ShowResult[]): string {
  const count = (...statuses: ShowMatch["status"][]) =>
    shows.filter(({ match }) => statuses.includes(match.status)).length;
  const parts: [number, string][] = [
    [count("matched"), "matched"],
    [count("needs-review"), "uncertain"],
    [count("unmatched", "not-listed"), "not found"],
    [count("error"), "not looked up"],
    [count("hidden"), "hidden"],
  ];
  return parts.flatMap(([number, name]) => (number > 0 ? [`${number} ${name}`] : [])).join(", ");
}
