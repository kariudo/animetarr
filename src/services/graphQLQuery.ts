/** The most that AniList puts on a page. */
const PER_PAGE = 50;

/**
 * The fields of a show, for every query that asks for shows: they are what
 * anichartMediaSchema needs. The old /schedule route passes them all on, so
 * `hashtag`, `rankings` and `airingSchedule` can go when it does.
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
  hashtag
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
  rankings {
    rank
    type
    season
    allTime
  }
  studios(isMain: true) {
    nodes {
      id
      name
      siteUrl
    }
  }
  relations {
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
  }
  nextAiringEpisode {
    episode
    airingAt
  }
  airingSchedule(
    notYetAired: true
    perPage: 2
  ) {
    nodes {
      episode
      airingAt
    }
  }
}`;

const page = (filter: string) => `Page(page: $page, perPage: ${PER_PAGE}) {
    pageInfo {
      hasNextPage
    }
    media(${filter}, isAdult: false, type: ANIME, sort: [TITLE_ROMAJI, ID]) ${mediaFields}
  }`;

/**
 * Every format of a season at once. AniList puts almost no music in a season,
 * so that is found by its date: from `after` to `before`, without those days.
 */
export const anichartQuery = `query (
  $season: MediaSeason,
  $year: Int,
  $after: FuzzyDateInt,
  $before: FuzzyDateInt,
  $page: Int,
) {
  ${page("season: $season, seasonYear: $year")}
  more: ${page("format: MUSIC, startDate_greater: $after, startDate_lesser: $before")}
}`;

/**
 * What started between `after` and `before` and went on until `until`, or
 * still goes on.
 */
export const continuingQuery = `query (
  $after: FuzzyDateInt,
  $before: FuzzyDateInt,
  $until: FuzzyDateInt,
  $page: Int,
) {
  ${page("status: RELEASING, startDate_greater: $after, startDate_lesser: $before")}
  more: ${page("endDate_greater: $until, startDate_greater: $after, startDate_lesser: $before")}
}`;
