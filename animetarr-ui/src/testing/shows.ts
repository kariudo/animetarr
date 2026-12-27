import type { AnichartMedia, SeasonResult, ShowMatch, ShowResult } from "@api";

export function media(id: number, english: string, overrides: Partial<AnichartMedia> = {}): AnichartMedia {
  return {
    id,
    idMal: null,
    title: { english, romaji: null, native: null },
    startDate: { year: 2026, month: 10, day: 4 },
    endDate: null,
    status: "NOT_YET_RELEASED",
    season: "FALL",
    format: "TV",
    genres: ["Fantasy"],
    synonyms: [],
    duration: 24,
    popularity: 12,
    episodes: 12,
    source: null,
    countryOfOrigin: "JP",
    hashtag: null,
    averageScore: null,
    siteUrl: null,
    description: "About <i>it</i>.",
    bannerImage: null,
    isAdult: false,
    coverImage: { extraLarge: `https://s4.anilist.co/${id}.jpg`, color: "#aa5500" },
    trailer: null,
    externalLinks: [],
    rankings: [],
    studios: null,
    relations: null,
    airingSchedule: null,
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
  return { media: media(id, title), match, inLibrary };
}

export function season(shows: ShowResult[], overrides: Partial<SeasonResult> = {}) {
  // The names of an enum can't be used without its code, which is the server's.
  return {
    year: 2026,
    season: "FALL",
    matchThreshold: 85,
    library: { status: "ok" },
    shows,
    ...overrides,
  };
}
