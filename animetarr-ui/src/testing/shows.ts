import type { Media, SeasonResult, ShowMatch, ShowResult } from "@api";

export function media(id: number, english: string, overrides: Partial<Media> = {}): Media {
  return {
    id,
    idMal: null,
    title: { english, romaji: null, native: null },
    startDate: { year: 2026, month: 10, day: 4 },
    endDate: null,
    status: "NOT_YET_RELEASED",
    season: "FALL",
    seasonYear: 2026,
    category: "series",
    continuity: "new",
    format: "TV",
    genres: ["Fantasy"],
    synonyms: [],
    duration: 24,
    popularity: 12,
    episodes: 12,
    source: null,
    countryOfOrigin: "JP",
    averageScore: null,
    meanScore: null,
    favourites: null,
    trending: null,
    nextAiringEpisode: null,
    siteUrl: null,
    description: "About it.",
    bannerImage: null,
    coverImage: { extraLarge: `https://s4.anilist.co/${id}.jpg`, color: "#aa5500" },
    trailer: null,
    externalLinks: [],
    studios: null,
    relations: { edges: [] },
    ...overrides,
  };
}

const details = { confidence: 95, method: "mapping", reasons: ["A reason."], candidates: [] } as const;

export function matched(tvdbId: number, title = "On TheTVDB"): ShowMatch {
  const target = { kind: "series", tvdbId, season: 1 } as const;
  return { ...details, reasons: [], candidates: [], status: "matched", target, title };
}

export function doubtful(tvdbId: number, title: string | null = "Perhaps This"): ShowMatch {
  const target = { kind: "series", tvdbId, season: null } as const;
  return {
    status: "needs-review",
    target,
    title,
    confidence: 61.7,
    method: "search",
    reasons: ["The titles differ.", "The year is unknown."],
    candidates: [],
  };
}

export const unmatched: ShowMatch = {
  status: "unmatched",
  target: null,
  confidence: 0,
  method: "search",
  reasons: ["Nothing was found."],
  candidates: [],
};

export function show(
  id: number,
  title: string,
  match: ShowMatch = matched(id),
  inLibrary: boolean | null = false
): ShowResult {
  return { media: media(id, title), match, inLibrary, isContinuing: false };
}

/** What is not looked for: music, and movies that the mapping doesn't have. */
const notSearched: ShowMatch = {
  status: "unmatched",
  target: null,
  confidence: 0,
  method: "none",
  reasons: ["It is not looked up."],
  candidates: [],
};

export function matchedMovie(status: "matched" | "needs-review"): ShowMatch {
  const target = { kind: "movie", tmdbId: 5 } as const;
  return { ...details, reasons: ["A reason."], candidates: [], status, target, title: "On TMDB" };
}

/** A movie as most of them are now: the mapping doesn't have it yet. */
export function movie(id: number, title: string, match: ShowMatch = notSearched): ShowResult {
  return { ...show(id, title, match, null), media: media(id, title, { category: "movie", format: "MOVIE" }) };
}

export function music(id: number, title: string): ShowResult {
  return { ...show(id, title, notSearched, null), media: media(id, title, { category: "music", format: "MUSIC" }) };
}

export function season(shows: ShowResult[], overrides: Partial<SeasonResult> = {}) {
  // The names of an enum can't be used without its code, which is the server's.
  return {
    year: 2026,
    season: "FALL",
    matchThreshold: 85,
    library: { status: "ok" },
    music: { status: "ok" },
    continuing: { status: "not-requested" },
    shows,
    ...overrides,
  };
}
