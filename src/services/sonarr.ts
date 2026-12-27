import { isIPv4, isIPv6 } from "node:net";

import type { Config } from "../config";
import { HttpError, UpstreamError } from "../errors";
import {
  aspNetFailureSchema,
  type SonarrFailure,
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
    if (this.config.qualityProfileId === undefined) {
      throw new HttpError(
        500,
        "Series can't be added because SONARR_QUALITY_PROFILE_ID is not a whole number. Correct it and restart Animetarr."
      );
    }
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
      .catch((error: unknown) => this.explainFailedAdd(error));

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

  private explainFailedAdd(error: unknown): never {
    if (error instanceof UpstreamError && error.upstreamStatus === 400) {
      const failures = failuresIn(error.body);
      if (
        failures.some(
          (failure) =>
            failure.errorCode === "SeriesExistsValidator" ||
            /already been added/i.test(failure.errorMessage)
        )
      ) {
        throw alreadyAdded();
      }
      const reasons = failures
        .map((failure) => presentable(failure.errorMessage, this.config))
        .filter((reason) => reason !== undefined);
      throw new HttpError(
        422,
        reasons.length > 0
          ? `Sonarr refused the series: ${reasons.join(" ")}`
          : "Sonarr refused the series."
      );
    }
    // Something else added it at the same moment.
    if (error instanceof UpstreamError && error.upstreamStatus === 409) throw alreadyAdded();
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
}

/** Sonarr's own words, if they are short and plain, without addresses or the key. */
export function presentable(
  message: string,
  { apiKey, baseUrl }: Pick<Config["sonarr"], "apiKey" | "baseUrl">
): string | undefined {
  // Far too long to show, so not worth searching.
  if (message.length > 1000) return undefined;
  // The configured address too: it may be a plain name, such as sonarr:8989.
  const { hostname, port, protocol } = new URL(baseUrl);
  const host = `${hostname}:${port || (protocol === "https:" ? 443 : 80)}`;
  const ownAddress = new RegExp(
    `(?<![\\w.-])${host.replace(/[^\w:-]/g, "\\$&")}(?!\\d)`,
    "gi"
  );
  const text = hideAddresses(
    message
      .trim()
      .replaceAll(apiKey, "[API key]")
      .replace(ownAddress, "[address]")
  );
  return text && text.length <= 200 && !/[\p{Cc}<>]/u.test(text) ? text : undefined;
}

/**
 * Hide web addresses, IP addresses, and host names with a port if they have a
 * dot. Other text stays, such as "tvdbId:12345", "12:30:45" or "a::b".
 *
 * Every expression can only start at the beginning of a word and is bounded
 * after that, so that the time it takes grows with the length of the text.
 */
function hideAddresses(text: string): string {
  const hideIf = (isAddress: (host: string) => boolean) => (match: string, host: string) =>
    isAddress(host) ? "[address]" : match;
  return text
    .replace(/(?<!\w)\w+:\/\/\S+/g, "[address]")
    .replace(
      /(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?!\w|\.\d)(?::\d+)?(?:\/\S*)?/g,
      hideIf((host) => isIPv4(host))
    )
    .replace(/\[([\da-f:]{2,39})\](?::\d+)?(?:\/\S*)?/gi, hideIf((host) => isIPv6(host)))
    .replace(/(?<![\w:.])[\da-f:]{2,40}(?!\w)/gi, (word) => {
      // Perhaps with the colon that ends a clause.
      const host = /[^:]:$/.test(word) ? word.slice(0, -1) : word;
      const isAddress = isIPv6(host) && /\d/.test(host);
      return isAddress ? `[address]${word.slice(host.length)}` : word;
    })
    .replace(
      /(?<![\w.-])(?:localhost|(?:[\w-]{1,63}\.){1,10}[a-z][\w-]{0,62}):\d{1,5}(?!\d)(?:\/\S*)?/gi,
      "[address]"
    );
}

function alreadyAdded(): HttpError {
  return new HttpError(409, "This series is already in Sonarr.");
}

/**
 * Sonarr sends a list of validation errors, or an object with one message.
 * ASP.NET, which it runs on, has a format of its own.
 */
function failuresIn(body: unknown): SonarrFailure[] {
  const { data: aspNet } = aspNetFailureSchema.safeParse(body);
  if (aspNet?.errors || aspNet?.title) {
    const reasons = Object.values(aspNet.errors ?? {}).flat();
    if (reasons.length === 0 && aspNet.title) reasons.push(aspNet.title);
    return reasons.map((errorMessage) => ({ errorMessage, errorCode: undefined }));
  }
  const items: unknown[] = Array.isArray(body) ? body : [body];
  return items.flatMap((item) => {
    const result = sonarrFailureSchema.safeParse(item);
    return result.success ? [result.data] : [];
  });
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
  if (error.upstreamStatus && error.upstreamStatus >= 300 && error.upstreamStatus < 400) {
    throw new UpstreamError(
      "Sonarr",
      "status",
      "Sonarr's address redirects to a different one, which is not followed. Set SONARR_API_BASE_URL to the final address.",
      { upstreamStatus: error.upstreamStatus }
    );
  }
  if (error.upstreamStatus === 404 || error.kind === "invalid-response") throw unexpectedReply();
  throw error;
}
