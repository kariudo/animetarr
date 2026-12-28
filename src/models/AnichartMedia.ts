import { z } from "zod";

import { lenientList } from "./list";

// AniList can return null for every field except the id, so the types say so.
const title = z.object({
  romaji: z.string().nullable(),
  native: z.string().nullable(),
  english: z.string().nullable(),
});

const fuzzyDate = z.object({
  year: z.number().nullable(),
  month: z.number().nullable(),
  day: z.number().nullable(),
});

const externalLink = z.object({ site: z.string(), url: z.string().nullable() });

const studio = z.object({
  id: z.number(),
  name: z.string(),
  siteUrl: z.string().nullable(),
});

const relation = z.object({
  relationType: z.string().nullable(),
  node: z.object({
    id: z.number(),
    title: title.nullable(),
    siteUrl: z.string().nullable(),
    /** ANIME or MANGA. A novel is also a MANGA, with its own format. */
    type: z.string().nullable(),
    format: z.string().nullable(),
  }),
});

const airing = z.object({ episode: z.number(), airingAt: z.number() });

export const anichartMediaSchema = z.object({
  id: z.number(),
  idMal: z.number().nullable(),
  title,
  startDate: fuzzyDate.nullable(),
  endDate: fuzzyDate.nullable(),
  status: z.string().nullable(),
  season: z.string().nullable(),
  seasonYear: z.number().nullable(),
  format: z.string().nullable(),
  genres: lenientList(z.string()),
  synonyms: lenientList(z.string()),
  /** Minutes per episode. */
  duration: z.number().nullable(),
  popularity: z.number().nullable(),
  episodes: z.number().nullable(),
  source: z.string().nullable(),
  countryOfOrigin: z.string().nullable(),
  /** Percentage. */
  averageScore: z.number().nullable(),
  /** Percentage. Often there before the average score, which needs more votes. */
  meanScore: z.number().nullable(),
  favourites: z.number().nullable(),
  /** How much was done with it on AniList in the last days. */
  trending: z.number().nullable(),
  siteUrl: z.string().nullable(),
  description: z.string().nullable(),
  bannerImage: z.string().nullable(),
  isAdult: z.boolean().nullable(),
  coverImage: z
    .object({ extraLarge: z.string().nullable(), color: z.string().nullable() })
    .nullable(),
  trailer: z
    .object({
      id: z.string().nullable(),
      site: z.string().nullable(),
      thumbnail: z.string().nullable(),
    })
    .nullable(),
  externalLinks: lenientList(externalLink),
  studios: z.object({ nodes: lenientList(studio) }).nullable(),
  relations: z.object({ edges: lenientList(relation) }).nullable(),
  /** `airingAt` is in seconds since 1970. */
  nextAiringEpisode: airing.nullable(),
});

export type AnichartMedia = z.infer<typeof anichartMediaSchema>;

/** The media are checked one by one. */
export const anichartPageSchema = z.object({
  data: z.object({
    Page: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean().nullable() }),
      media: z.array(z.unknown()),
    }),
  }),
});

/**
 * The same for a list that is loaded page by page. AniList can answer with a part
 * of it and an error, and a list must not be taken for complete then.
 */
export const anichartListPageSchema = anichartPageSchema.extend({
  errors: z.array(z.unknown()).max(0).nullish(),
  data: z.object({
    Page: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean() }),
      media: z.array(z.unknown()),
    }),
  }),
});

/**
 * Get the first available title of a Anichart Media item.
 *
 * @param media AnichartMedia entry.
 * @returns A title, or undefined if it has none.
 */
export function GetTitle(media: Pick<AnichartMedia, "title">): string | undefined {
  return media.title.english ?? media.title.romaji ?? media.title.native ?? undefined;
}
