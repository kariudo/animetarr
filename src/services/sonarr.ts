import type { Config } from "../config";
import { HttpError, UpstreamError } from "../errors";
import {
  sonarrFailureSchema,
  sonarrLookupSchema,
  type SonarrSeries,
  sonarrSeriesSchema,
} from "../models";
import { UpstreamClient, type UpstreamOptions } from "./upstream";

/** Adding is slower than reading: Sonarr first fetches the series' details. */
const ADD_TIMEOUT_MS = 60_000;

export class Sonarr {
  private readonly client: UpstreamClient;

  constructor(
    private readonly config: Config["sonarr"],
    options: Partial<UpstreamOptions> = {}
  ) {
    this.client = new UpstreamClient({
      service: "Sonarr",
      baseUrl: config.baseUrl,
      headers: { "X-API-Key": config.apiKey },
      timeoutMs: 30_000,
      ...options,
    });
  }

  /**
   * Get all TVDB IDs for currently tracked series in Sonarr.
   *
   * @returns A list of series TVDB IDs.
   */
  async getAllSeriesIds(): Promise<number[]> {
    return (await this.getAllSeries()).map((series) => series.tvdbId);
  }

  /**
   * Get all currently tracked series in Sonarr.
   *
   * @returns A list of series.
   */
  async getAllSeries(): Promise<SonarrSeries[]> {
    const reply = await this.client.request("/series").catch(explain);
    if (!Array.isArray(reply)) throw unexpectedReply();
    return this.client.parseItems(sonarrSeriesSchema, reply, "series");
  }

  /**
   * Add a series to Sonarr.
   *
   * @param tvdbId The TVDB ID of the series to add.
   * @returns Added series.
   */
  async addSeries(tvdbId: number): Promise<SonarrSeries> {
    // Use Sonarr to lookup the series for TVDB, since we need its properties.
    const found = firstOf(
      await this.client.request(`/series/lookup?term=tvdb:${tvdbId}`).catch(explain)
    );
    if (found === undefined) {
      throw new HttpError(404, `Sonarr found no series with TVDB ID ${tvdbId}.`);
    }
    const series = this.client.parse(sonarrLookupSchema, found);

    const reply = await this.client
      .request("/series", {
        method: "POST",
        timeoutMs: ADD_TIMEOUT_MS,
        body: {
          tvdbId,
          title: series.title,
          qualityProfileId: this.config.qualityProfileId,
          titleSlug: series.titleSlug,
          seasons: series.seasons,
          images: series.images,
          rootFolderPath: this.config.rootFolderPath,
          seasonFolder: true,
          monitored: true,
          seriesType: "anime",
          addOptions: {
            searchForMissingEpisodes: true,
          },
        },
      })
      .catch(explainFailedAdd);

    // Only report success if Sonarr returned the series that was added. For
    // example, a redirect can turn the request into a plain list of the library.
    const added = sonarrSeriesSchema.safeParse(firstOf(reply));
    if (!added.success || added.data.tvdbId !== tvdbId) {
      throw new UpstreamError(
        "Sonarr",
        "invalid-response",
        "Sonarr did not confirm that the series was added. Check Sonarr before trying again."
      );
    }
    return added.data;
  }
}

/** Sonarr 4 returns lists where earlier versions returned a single item. */
function firstOf(reply: unknown): unknown {
  return Array.isArray(reply) ? reply.at(0) : reply;
}

function unexpectedReply(): UpstreamError {
  return new UpstreamError(
    "Sonarr",
    "invalid-response",
    "Sonarr sent an unexpected reply. Check SONARR_API_BASE_URL."
  );
}

/** Say which setting to check, where the error shows it. */
function explain(error: unknown): never {
  if (!(error instanceof UpstreamError)) throw error;
  if (error.upstreamStatus === 401 || error.upstreamStatus === 403) {
    throw new UpstreamError(
      "Sonarr",
      "status",
      "Sonarr rejected the API key. Check SONARR_API_KEY.",
      { upstreamStatus: error.upstreamStatus }
    );
  }
  if (error.upstreamStatus === 404 || error.kind === "invalid-response") throw unexpectedReply();
  throw error;
}

function explainFailedAdd(error: unknown): never {
  if (error instanceof UpstreamError && error.upstreamStatus === 400) {
    const body: unknown[] = Array.isArray(error.body) ? error.body : [error.body];
    const failures = body.flatMap((item) => {
      const result = sonarrFailureSchema.safeParse(item);
      return result.success ? [result.data] : [];
    });
    if (
      failures.some(
        (failure) =>
          failure.errorCode === "SeriesExistsValidator" ||
          /already been added/i.test(failure.errorMessage)
      )
    ) {
      throw new HttpError(409, "This series is already in Sonarr.");
    }
    const reasons = failures
      .map((failure) => failure.errorMessage)
      .join(" ")
      .replace(/https?:\/\/\S+/gi, "[address]");
    throw new HttpError(
      422,
      reasons ? `Sonarr refused the series: ${reasons}` : "Sonarr refused the series."
    );
  }
  // The request may have arrived even though its answer did not.
  if (error instanceof UpstreamError && error.kind !== "status") {
    throw new UpstreamError(
      "Sonarr",
      error.kind,
      `${error.message} The series may still have been added, so check Sonarr before trying again.`
    );
  }
  return explain(error);
}
