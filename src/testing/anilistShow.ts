/** A show as AniList returns it before much is known: most fields are null. */
export function anilistShow(id: number, english: string | null, overrides: object = {}) {
  return {
    id,
    idMal: null,
    title: { romaji: null, native: null, english },
    startDate: { year: null, month: null, day: null },
    endDate: { year: null, month: null, day: null },
    status: "NOT_YET_RELEASED",
    season: "FALL",
    seasonYear: 2026,
    format: "TV",
    genres: ["Fantasy"],
    synonyms: [],
    duration: null,
    popularity: 12,
    episodes: null,
    source: null,
    countryOfOrigin: "JP",
    hashtag: null,
    averageScore: null,
    meanScore: null,
    favourites: 0,
    trending: 0,
    siteUrl: `https://anilist.co/anime/${id}`,
    description: null,
    bannerImage: null,
    isAdult: false,
    coverImage: { extraLarge: null, color: null },
    trailer: null,
    externalLinks: [],
    rankings: [],
    studios: { nodes: [] },
    relations: { edges: [] },
    nextAiringEpisode: null,
    airingSchedule: { nodes: [] },
    ...overrides,
  };
}

/** @param more The other list that the queries for seasons ask for. */
export function anilistPage(media: unknown[], hasNextPage = false, more: unknown[] = []) {
  return {
    data: {
      Page: { pageInfo: { hasNextPage }, media },
      more: { pageInfo: { hasNextPage: false }, media: more },
    },
  };
}
