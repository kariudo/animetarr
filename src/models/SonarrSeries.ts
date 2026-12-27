import { z } from "zod";

/** A series in the Sonarr library. Its other fields are passed on unchecked. */
export const sonarrSeriesSchema = z.looseObject({
  tvdbId: z.number(),
});

export type SonarrSeries = z.infer<typeof sonarrSeriesSchema>;

/**
 * A season as Sonarr sends it. Everything else in it is kept, since it is sent
 * back when the series is changed.
 */
export const sonarrSeasonSchema = z.looseObject({
  /** 0 holds the specials. */
  seasonNumber: z.int().min(0),
  monitored: z.boolean(),
});

export type SonarrSeason = z.infer<typeof sonarrSeasonSchema>;

/**
 * A series in the library that is going to be changed. Sonarr replaces the
 * series with what it is sent, so a season that can't be read must not be left
 * out: then the series can't be changed at all.
 */
export const sonarrEditableSeriesSchema = z.looseObject({
  id: z.int().positive(),
  tvdbId: z.number(),
  title: z.string(),
  monitored: z.boolean(),
  seasons: z.array(sonarrSeasonSchema),
  /** Whether seasons that appear later are monitored. Not in Sonarr 3, which does that. */
  monitorNewItems: z.string().nullish(),
  /** Only there until Sonarr has finished adding the series. */
  addOptions: z.unknown().optional(),
});

export type SonarrEditableSeries = z.infer<typeof sonarrEditableSeriesSchema>;

const seasonInLibrarySchema = sonarrSeasonSchema
  .extend({
    statistics: z
      .object({ episodeFileCount: z.number().catch(0), totalEpisodeCount: z.number().catch(0) })
      .nullish()
      .catch(null),
  })
  .transform(({ seasonNumber, monitored, statistics }) => ({
    season: seasonNumber,
    monitored,
    episodeCount: statistics?.totalEpisodeCount ?? 0,
    fileCount: statistics?.episodeFileCount ?? 0,
  }));

/** What the UI needs to know about a series in the library. */
export const librarySeriesSchema = z
  .object({
    tvdbId: z.number(),
    monitored: z.boolean().nullish().catch(null),
    seasons: z.array(seasonInLibrarySchema).nullish().catch(null),
  })
  .transform(({ tvdbId, monitored, seasons }) => ({
    tvdbId,
    /** Null if it is unknown. If false, Sonarr downloads nothing for the series. */
    monitored: monitored ?? null,
    /** The seasons that Sonarr knows, monitored or not. Null if they can't be read. */
    seasons: seasons ?? null,
  }));

export type LibrarySeries = z.infer<typeof librarySeriesSchema>;

/** Which seasons to add. */
export type SeasonChoice =
  | { all: true }
  | {
      all: false;
      season: number;
      /** If Sonarr doesn't have the season yet, monitor it once it appears. */
      waitForSeason: boolean;
    };

/** What adding seasons has changed in Sonarr. */
export interface SeasonsAdded {
  /**
   * - `added`: the series is new in Sonarr.
   * - `seasons-added`: it was there already, and has more monitored seasons now.
   * - `unchanged`: it was there already, with everything that was asked for.
   * - `waiting`: Sonarr doesn't have the season yet, and monitors it once it does.
   */
  outcome: "added" | "seasons-added" | "unchanged" | "waiting";
  tvdbId: number;
  title: string;
  /** The seasons that are monitored now and were not before. */
  seasons: number[];
  /** Whether Sonarr was asked to search for them. */
  searching: boolean;
  /** What happened, for the user. */
  message: string;
}

/** Work that Sonarr does in the background. */
export const sonarrCommandSchema = z.object({
  id: z.number(),
  /** Such as "queued", "started", "completed" or "failed". */
  status: z.string(),
});

/** The parts of Sonarr's replies that the status needs. */
export const sonarrSystemSchema = z.object({
  appName: z.string().nullish(),
  version: z.string().nullish(),
});
export const sonarrProfilesSchema = z.array(z.object({ id: z.number() }));
export const sonarrRootFoldersSchema = z.array(
  z.object({ path: z.string(), accessible: z.boolean().nullish() })
);

/** A lookup result: the parts that are sent back to Sonarr to add the series. */
export const sonarrLookupSchema = z.object({
  title: z.string(),
  titleSlug: z.string().nullish(),
  seasons: z.array(z.unknown()).nullish(),
  images: z.array(z.unknown()).nullish(),
});

export type SonarrLookup = z.infer<typeof sonarrLookupSchema>;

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
