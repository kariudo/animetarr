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
  /** See `readMonitorNewItems`. */
  monitorNewItems: z.string().nullish(),
  /** Such as "continuing" or "ended". "deleted" if it is gone from TheTVDB. */
  status: z.string().nullish(),
  /** Only there until Sonarr has finished adding the series. */
  addOptions: z.unknown().optional(),
});

export type SonarrEditableSeries = z.infer<typeof sonarrEditableSeriesSchema>;

/** Sonarr 3 doesn't have the setting, and always monitors new seasons. */
export function readMonitorNewItems(value: string | null | undefined): MonitorNewItems {
  return value === "none" ? "none" : "all";
}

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
    monitorNewItems: z.string().nullish().catch(null),
    status: z.string().nullish().catch(null),
    seasons: z.array(seasonInLibrarySchema).nullish().catch(null),
  })
  .transform(({ tvdbId, monitored, monitorNewItems, status, seasons }) => ({
    tvdbId,
    /** Null if it is unknown. If false, Sonarr downloads nothing for the series. */
    monitored: monitored ?? null,
    /** Whether Sonarr monitors seasons that it learns of later. */
    monitorNewItems: readMonitorNewItems(monitorNewItems),
    /** Such as "continuing" or "ended". "deleted" if it is gone from TheTVDB. */
    status: status ?? null,
    /** The seasons that Sonarr knows, monitored or not. Null if they can't be read. */
    seasons: seasons ?? null,
  }));

export type LibrarySeries = z.infer<typeof librarySeriesSchema>;

const countSchema = z.int().min(0).nullish().catch(null);

/** The reply to asking for one series before it is removed. None, or exactly one. */
export const sonarrRemovableSeriesSchema = z
  .array(
    z.object({
      id: z.int().positive(),
      tvdbId: z.int().positive(),
      title: z.string().min(1),
      seasons: z.array(z.object({ seasonNumber: z.int().min(0) })).nullish().catch(null),
      statistics: z
        .object({ episodeFileCount: countSchema, sizeOnDisk: countSchema })
        .nullish()
        .catch(null),
    })
  )
  .max(1);

export type SonarrRemovableSeries = z.infer<typeof sonarrRemovableSeriesSchema>[number];

/** GET /series/:tvdbId, which is what to know before a series is removed. */
export interface SeriesInSonarr {
  tvdbId: number;
  /** As Sonarr calls it. */
  title: string;
  /** Without the specials. Null if it is unknown, like the next ones. */
  seasonCount: number | null;
  /** How many episode files it has. */
  fileCount: number | null;
  /** Their size in bytes. */
  sizeOnDisk: number | null;
}

/** DELETE /series/:tvdbId */
export interface SeriesRemoved {
  /** `already-gone`: it was not in Sonarr any more. An earlier attempt may have removed it. */
  outcome: "removed" | "already-gone";
  tvdbId: number;
  /** Null if it was gone before. */
  title: string | null;
  /**
   * - `kept`: Animetarr has not had them deleted.
   * - `deleting`: Sonarr was told to delete them, which it does by itself. It
   *   does not say whether that worked.
   * - `unknown`: they were to be deleted, but Sonarr's answer was lost, or the
   *   series was gone already, perhaps with its files.
   */
  files: "kept" | "deleting" | "unknown";
  /** What happened, for the user. */
  message: string;
}

/** Which seasons to add. */
export type SeasonChoice = {
  /**
   * Whether to monitor the seasons after it as well: those that have not aired
   * yet, and any that Sonarr learns of later. If this is left out, a new series
   * does so, unless only its specials are added. A series that is in Sonarr
   * already keeps its setting, and its later seasons are only reported.
   */
  laterSeasons?: boolean;
  /** Search even if the season is monitored already. */
  searchAgain?: boolean;
  /** Don't add the series if it is not in Sonarr, or no longer. */
  onlyExisting?: boolean;
} & (
  | { all: true }
  | {
      all: false;
      season: number;
      /** If Sonarr doesn't have the season yet, monitor it once it appears. */
      waitForSeason: boolean;
    }
);

/** Whether Sonarr monitors seasons that it learns of later. */
export type MonitorNewItems = "all" | "none";

export interface KnownSeason {
  season: number;
  monitored: boolean;
}

/** What adding seasons has changed in Sonarr. */
export interface SeasonsAdded {
  /**
   * - `added`: the series is new in Sonarr.
   * - `seasons-added`: it was there already, and has more monitored seasons now.
   * - `later-seasons-added`: the season was monitored already, and now the
   *   later ones are too.
   * - `unchanged`: it was there already, with everything that was asked for.
   * - `waiting`: Sonarr doesn't have the season yet, and monitors it once it does.
   */
  outcome: "added" | "seasons-added" | "later-seasons-added" | "unchanged" | "waiting";
  tvdbId: number;
  title: string;
  /**
   * The seasons that are monitored now and were not before, including later
   * ones that have not aired yet.
   */
  seasons: number[];
  /** Every season that Sonarr has now, and whether it monitors them. */
  knownSeasons: KnownSeason[];
  /** Whether Sonarr was asked to search for the chosen seasons. */
  searching: boolean;
  /** For seasons that appear from now on, all of them. */
  monitorNewItems: MonitorNewItems;
  /**
   * Seasons after the chosen one that have aired and are not monitored. They
   * are never added without asking, since that could download a lot. Null if
   * later seasons are not followed, or could not be looked at.
   */
  releasedLaterSeasons: number[] | null;
  /**
   * Whether to offer the same request with `laterSeasons: true`. It would
   * finish looking at a new series, if that failed, or monitor seasons that
   * have not aired and are unmonitored although the series is followed.
   */
  offerLaterSeasons: boolean;
  /** What happened, for the user. */
  message: string;
}

export const sonarrEpisodeSchema = z.object({
  seasonNumber: z.int().min(0),
  airDateUtc: z.string().nullish().transform((date) => date ?? null),
  hasFile: z.boolean().nullish().transform((hasFile) => hasFile ?? false),
});

export type SonarrEpisode = z.infer<typeof sonarrEpisodeSchema>;

/** Work that Sonarr does in the background. */
export const sonarrCommandSchema = z.object({
  id: z.number(),
  name: z.string().nullish(),
  /** Such as "queued", "started", "completed" or "failed". */
  status: z.string(),
  /** What it works on. Sonarr 3 has only one id. Without any, it is every series. */
  body: z
    .object({ seriesIds: z.array(z.number()).nullish(), seriesId: z.number().nullish() })
    .nullish(),
});

export type SonarrCommand = z.infer<typeof sonarrCommandSchema>;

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
