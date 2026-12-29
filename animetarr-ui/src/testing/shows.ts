import type { CandidatesResult, LibrarySeason, Media, PickerMovie, PickerSeries, SeasonResult, SeasonsAdded, ShowMatch, ShowResult, Status } from "@api";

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

export function matched(tvdbId: number, title: string | null = "On TheTVDB", season: number | null = 1): ShowMatch {
  const target = { kind: "series", tvdbId, season } as const;
  return { ...details, reasons: [], candidates: [], status: "matched", target, title, description: null };
}

/** A match that the user chose. */
export function chosen(tvdbId: number, title = "On TheTVDB", season: number | null = 1): ShowMatch {
  const target = { kind: "series", tvdbId, season } as const;
  return { status: "matched", target, title, description: null, confidence: 100, method: "override", reasons: [], candidates: [] };
}

export function doubtful(
  tvdbId: number,
  title: string | null = "Perhaps This",
  season: number | null = null
): ShowMatch {
  const target = { kind: "series", tvdbId, season } as const;
  return {
    status: "needs-review",
    target,
    title,
    description: null,
    confidence: 61.7,
    method: "search",
    reasons: ["The titles differ.", "The year is unknown."],
    candidates: [],
  };
}

const nothing = {
  target: null,
  confidence: 0,
  method: "search",
  reasons: ["Nothing was found."],
  candidates: [],
} as const;

export const unmatched: ShowMatch = { ...nothing, reasons: [...nothing.reasons], candidates: [], status: "unmatched" };

/** The user said so. */
export const notListed: ShowMatch = { ...nothing, method: "override", reasons: [], candidates: [], status: "not-listed" };

export const hidden: ShowMatch = {
  ...nothing,
  method: "override",
  reasons: ["You chose to hide it."],
  candidates: [],
  status: "hidden",
  restores: null,
};

export function show(
  id: number,
  title: string,
  match: ShowMatch = matched(id, title),
  inLibrary: boolean | null = false,
  librarySeason: LibrarySeason | null = null
): ShowResult {
  return { media: media(id, title), match, inLibrary, librarySeason, libraryMovie: null, isContinuing: false };
}

/** With what TheTVDB or TMDB says about it. */
export function described(match: ShowMatch, description: string): ShowMatch {
  return match.status === "matched" || match.status === "needs-review" ? { ...match, description } : match;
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

export function matchedMovie(status: "matched" | "needs-review", title = "On TMDB"): ShowMatch {
  const target = { kind: "movie", tmdbId: 5 } as const;
  return { ...details, reasons: ["A reason."], candidates: [], status, target, title, description: null };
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
    movieLibrary: { status: "not-configured" },
    music: { status: "ok" },
    continuing: { status: "not-requested" },
    shows,
    ...overrides,
  };
}

export function pickerSeries(tvdbId: number, title: string, overrides: Partial<PickerSeries> = {}): PickerSeries {
  return {
    kind: "series",
    tvdbId,
    title,
    year: 2023,
    image: null,
    status: "Continuing",
    link: `https://thetvdb.com/dereferrer/series/${tvdbId}`,
    seasons: [0, 1, 2],
    inLibrary: false,
    ...overrides,
  };
}

export function pickerMovie(tmdbId: number, title: string): PickerMovie {
  const link = `https://www.themoviedb.org/movie/${tmdbId}`;
  return { kind: "movie", tmdbId, title, year: 2023, image: null, status: "Released", link, inLibrary: false };
}

/** What the server says after adding season 1. */
export function seasonsAdded(tvdbId: number, overrides: Partial<SeasonsAdded> = {}): SeasonsAdded {
  const { seasons = [1] } = overrides;
  return {
    knownSeasons: seasons.map((one) => ({ season: one, monitored: true })),
    outcome: "added",
    tvdbId,
    title: "On TheTVDB",
    seasons: [1],
    searching: true,
    monitorNewItems: "all",
    releasedLaterSeasons: [],
    offerLaterSeasons: false,
    message: "Added On TheTVDB to Sonarr with season 1.",
    ...overrides,
  };
}

/** A series that a show may be, with a season that is suggested. */
export function candidate(tvdbId: number, title: string, season: number | null, overrides: Partial<PickerSeries> = {}) {
  const target = { kind: "series", tvdbId, season } as const;
  return { ...pickerSeries(tvdbId, title, overrides), target, confidence: 61.7, reasons: ["The titles differ."] };
}

export function candidates(current: ShowMatch, overrides: Partial<CandidatesResult> = {}): CandidatesResult {
  return {
    anilistId: 1,
    kind: "series",
    current,
    currentSeries: null,
    currentMovie: null,
    restores: null,
    candidates: [],
    search: null,
    ...overrides,
  };
}

const fine = { state: "connected", reason: null, lastChecked: "2026-12-27T12:00:00.000Z" } as const;

export function connections(overrides: Partial<Status> = {}): Status {
  const radarr = { state: "not-configured", reason: "Radarr is not set up.", lastChecked: null } as const;
  const services = { sonarr: { ...fine, version: "4.0.1" }, radarr, tvdb: fine, anilist: fine };
  return { dataLifetime: "lasting", ...services, ...overrides };
}
