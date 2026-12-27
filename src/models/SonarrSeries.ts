import { z } from "zod";

/** A series in the Sonarr library. Its other fields are passed on unchecked. */
export const sonarrSeriesSchema = z.looseObject({
  tvdbId: z.number(),
});

export type SonarrSeries = z.infer<typeof sonarrSeriesSchema>;

/** A lookup result: the parts that are sent back to Sonarr to add the series. */
export const sonarrLookupSchema = z.object({
  title: z.string(),
  titleSlug: z.string().nullish(),
  seasons: z.array(z.unknown()).nullish(),
  images: z.array(z.unknown()).nullish(),
});

/** One reason why Sonarr refused a request. */
export const sonarrFailureSchema = z.object({
  errorMessage: z.string(),
  errorCode: z.string().nullish(),
});
