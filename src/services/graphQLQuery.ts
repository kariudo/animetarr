/** The most that AniList puts on a page. */
export const PER_PAGE = 50;

/** How a show is related to others. */
export const relations = `relations {
    edges {
      relationType(version: 2)
      node {
        id
        title {
          romaji
          native
          english
        }
        siteUrl
        type
        format
      }
    }
  }`;

/**
 * The fields of a show, for every query that asks for shows: they are what
 * anichartMediaSchema needs.
 */
export const mediaFields = `{
  id
  idMal
  title {
    romaji
    native
    english
  }
  startDate {
    year
    month
    day
  }
  endDate {
    year
    month
    day
  }
  status
  season
  seasonYear
  format
  genres
  synonyms
  duration
  popularity
  episodes
  source(version: 2)
  countryOfOrigin
  averageScore
  meanScore
  favourites
  trending
  siteUrl
  description
  bannerImage
  isAdult
  coverImage {
    extraLarge
    color
  }
  trailer {
    id
    site
    thumbnail
  }
  externalLinks {
    site
    url
  }
  studios(isMain: true) {
    nodes {
      id
      name
      siteUrl
    }
  }
  ${relations}
  nextAiringEpisode {
    episode
    airingAt
  }
}`;

/**
 * Ask for one list of shows, a page at a time. AniList counts every `Page` of a
 * query as a request of its own towards its limit, so never put two of them in
 * one query: UpstreamClient counts what it sends.
 */
const listOf = (variables: string, filter: string) => `query (${variables}, $page: Int) {
  Page(page: $page, perPage: ${PER_PAGE}) {
    pageInfo {
      hasNextPage
    }
    media(${filter}, isAdult: false, type: ANIME, sort: [TITLE_ROMAJI, ID]) ${mediaFields}
  }
}`;

/** Every format of a season at once. */
export const seasonQuery = listOf(
  "$season: MediaSeason, $year: Int",
  "season: $season, seasonYear: $year"
);

const STARTED = "startDate_greater: $after, startDate_lesser: $before";

/**
 * AniList puts almost no music in a season, so that is found by its date: from
 * `after` to `before`, without those days.
 */
export const musicQuery = listOf(
  "$after: FuzzyDateInt, $before: FuzzyDateInt",
  `format: MUSIC, ${STARTED}`
);

/** What started between `after` and `before`, and still goes on. */
export const runningQuery = listOf(
  "$after: FuzzyDateInt, $before: FuzzyDateInt",
  `status: RELEASING, ${STARTED}`
);

/** What started between `after` and `before`, and went on until `until`. */
export const endedLaterQuery = listOf(
  "$after: FuzzyDateInt, $before: FuzzyDateInt, $until: FuzzyDateInt",
  `endDate_greater: $until, ${STARTED}`
);
