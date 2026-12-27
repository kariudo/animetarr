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

/** One reason why Sonarr refused a request, in most of the forms it uses. */
export const sonarrFailureSchema = z.union([
  z.object({ errorMessage: z.string(), errorCode: z.string().nullish() }),
  z.object({ message: z.string() }).transform(({ message }) => ({
    errorMessage: message,
    errorCode: undefined,
  })),
  z.string().transform((message) => ({ errorMessage: message, errorCode: undefined })),
]);

/**
 * ASP.NET's own reply to a request that it can't read, which lists the reasons
 * by field. The title is only a general remark.
 */
export const aspNetFailureSchema = z.object({
  title: z.string().nullish(),
  errors: z.record(z.string(), z.array(z.string())).nullish(),
});

export type SonarrFailure = z.infer<typeof sonarrFailureSchema>;
