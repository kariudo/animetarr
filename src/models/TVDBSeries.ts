import { z } from "zod";

import { lenientList } from "./list";

/** Text by language code. */
const translations = z.record(z.string(), z.string().nullable()).nullish().catch(undefined);

/** One result of a TheTVDB series search, limited to the fields used here. */
export const tvdbSeriesSchema = z.object({
  tvdb_id: z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.int().positive()),
  name: z.string().nullish(),
  aliases: lenientList(z.string()),
  /** Such as "jpn". */
  country: z.string().nullish(),
  first_air_time: z.string().nullish(),
  year: z.string().nullish(),
  translations,
  image_url: z.string().nullish().catch(undefined),
  /** Such as "Continuing". */
  status: z.string().nullish().catch(undefined),
  slug: z.string().nullish().catch(undefined),
});

export type TVDBSeries = z.infer<typeof tvdbSeriesSchema>;

export const tvdbSearchSchema = z.object({
  status: z.literal("success"),
  data: z.array(z.unknown()).nullable(),
});

/** The order in which episodes were broadcast, which is what Sonarr uses. */
export const AIRED_ORDER = 1;

/** A series with its episodes, limited to the fields used here. */
export const tvdbSeriesDetailsSchema = z.object({
  id: z.int().positive(),
  name: z.string().nullish(),
  aliases: lenientList(z.object({ language: z.string(), name: z.string() })),
  translations: z
    .object({
      nameTranslations: lenientList(
        z.object({
          language: z.string(),
          name: z.string(),
          /** Some of them repeat the aliases. */
          isAlias: z.boolean().nullish(),
        })
      ),
      overviewTranslations: lenientList(z.object({ language: z.string(), overview: z.string() })),
    })
    .nullish()
    .catch(undefined),
  firstAired: z.string().nullish(),
  year: z.string().nullish().catch(undefined),
  slug: z.string().nullish().catch(undefined),
  image: z.string().nullish().catch(undefined),
  status: z
    .object({ name: z.string().nullish() })
    .nullish()
    .catch(undefined),
  originalCountry: z.string().nullish(),
  genres: lenientList(z.object({ slug: z.string() })),
  /** The order that the episodes are numbered in. */
  defaultSeasonType: z.number().nullish(),
  /** One for every season in every order. */
  seasons: lenientList(z.object({ number: z.int().min(0), type: z.object({ id: z.number() }) })),
  episodes: lenientList(z.object({ seasonNumber: z.int().min(0), aired: z.string().nullish() })),
});

export type TVDBSeriesDetails = z.infer<typeof tvdbSeriesDetailsSchema>;

export const tvdbSeriesReplySchema = z.object({
  status: z.literal("success"),
  data: tvdbSeriesDetailsSchema,
});

export const tvdbLoginSchema = z.object({
  status: z.literal("success"),
  data: z.object({ token: z.string().trim().min(1) }),
});

/** The series that has a slug, which is the name in the address of its page. */
export const tvdbSlugReplySchema = z.object({
  status: z.literal("success"),
  data: z.object({ id: z.int().positive() }),
});
