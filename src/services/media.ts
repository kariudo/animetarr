// Sorts shows into categories, and turns them into what the API returns.
import { type AnichartMedia, type Category, type Continuity, Format, type Media } from "../models";
import { toPlainText } from "./plainText";
import { relatedAnime } from "./scoring";
import { parseTitle } from "./titles";

/** Shows with shorter episodes, in minutes, are shorts. */
const FULL_LENGTH = 15;

const CATEGORY_BY_FORMAT: Record<string, Category> = {
  [Format.TV]: "series",
  [Format.TV_SHORT]: "short",
  [Format.ONA]: "web-series",
  [Format.OVA]: "ova",
  [Format.MOVIE]: "movie",
  [Format.SPECIAL]: "special",
  [Format.MUSIC]: "music",
};

export function categoryOf({ format, duration }: Pick<AnichartMedia, "format" | "duration">): Category {
  const category = CATEGORY_BY_FORMAT[format ?? ""] ?? "unknown";
  // One that is not known yet may be a movie, however short.
  if (category === "movie" || category === "music" || category === "unknown") return category;
  // Until the length is known, only the format counts. AniList also has 0 for that.
  return duration && duration < FULL_LENGTH ? "short" : category;
}

export function continuityOf(show: AnichartMedia): Continuity {
  if (relatedAnime(show, "PREQUEL").length > 0) return "sequel";
  if (relatedAnime(show, "PARENT").length > 0) return "spin-off";
  const { english, romaji, native } = show.title;
  // A title can also say that it is the first season or part.
  const isLater = [english, romaji, native].some((title) => title && parseTitle(title).isLater);
  return isLater ? "sequel" : "new";
}

/** An id of YouTube on its own, or in the address of a video. */
const YOUTUBE_ID = /(?:^|[/=])([\w-]{11})(?=$|[/?&#])/;

/** AniList has what somebody typed there: also whole addresses, or with a space or slash. */
function trailerOf({ trailer }: AnichartMedia): Media["trailer"] {
  const id = trailer?.id?.trim();
  const site = trailer?.site;
  if (!id || !site) return null;
  if (site !== "youtube") {
    const thumbnail = isWebAddress(trailer.thumbnail) ? trailer.thumbnail : null;
    return /^[\w-]+$/.test(id) ? { id, site, thumbnail } : null;
  }
  const video = YOUTUBE_ID.exec(id)?.[1];
  // The thumbnail of AniList has the same mistake in its address.
  return video ? { id: video, site, thumbnail: `https://i.ytimg.com/vi/${video}/hqdefault.jpg` } : null;
}

/** Only addresses that are safe to link to. */
const isWebAddress = (url: string | null) => url === null || /^https?:\/\//i.test(url);

/** Leaves out what a UI has no use for, such as `rankings`. */
export function toMedia(show: AnichartMedia): Media {
  return {
    id: show.id,
    idMal: show.idMal,
    category: categoryOf(show),
    continuity: continuityOf(show),
    format: show.format,
    title: show.title,
    synonyms: show.synonyms,
    status: show.status,
    season: show.season,
    seasonYear: show.seasonYear,
    startDate: show.startDate,
    endDate: show.endDate,
    nextAiringEpisode: show.nextAiringEpisode,
    episodes: show.episodes,
    duration: show.duration,
    genres: show.genres,
    source: show.source,
    countryOfOrigin: show.countryOfOrigin,
    averageScore: show.averageScore,
    meanScore: show.meanScore,
    popularity: show.popularity,
    favourites: show.favourites,
    trending: show.trending,
    description: toPlainText(show.description) || null,
    studios: show.studios,
    siteUrl: show.siteUrl,
    coverImage: show.coverImage,
    bannerImage: show.bannerImage,
    trailer: trailerOf(show),
    externalLinks: show.externalLinks.filter(({ url }) => isWebAddress(url)),
    relations: { edges: (show.relations?.edges ?? []).filter(({ node }) => node.type === "ANIME") },
  };
}
