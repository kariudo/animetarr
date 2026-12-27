import { UpstreamError } from "../errors";
import {
  type AnichartMedia,
  Season,
  type SeriesData,
  type TVDBSeries,
  tvdbLoginSchema,
  tvdbSearchSchema,
  tvdbSeriesSchema,
} from "../models";
import { UpstreamClient, type UpstreamOptions } from "./upstream";

/**
 * Animetarr's public application key, issued by TheTVDB for this project.
 * Other projects should request their own key from TheTVDB. Setting the
 * TVDB_API_KEY environment variable overrides this key.
 */
const DEFAULT_TVDB_API_KEY = "8f406bec-6ddb-45e7-8f4b-e1861e10f1bb";

/** TheTVDB can't be used at all, so there is no point in trying other titles. */
export class TVDBLoginError extends UpstreamError {}

export class TVDB {
  private readonly client: UpstreamClient;
  private readonly customKey?: string;
  private readonly pin?: string;
  private customKeyRejected = false;
  private token?: string;
  private loginPromise?: Promise<string>;

  constructor(
    credentials: { apiKey?: string; pin?: string } = {},
    options: Partial<UpstreamOptions> = {}
  ) {
    this.customKey = credentials.apiKey;
    this.pin = credentials.pin;
    this.client = new UpstreamClient({
      service: "TheTVDB",
      baseUrl: "https://api4.thetvdb.com/v4",
      timeoutMs: 10_000,
      maxConcurrent: 8,
      ...options,
    });
  }

  /**
   * Search for a series.
   *
   * @returns The first result, or undefined if there are none.
   */
  async searchSeries(
    query: string,
    year?: number,
    signal?: AbortSignal
  ): Promise<TVDBSeries | undefined> {
    console.debug(`Search: "${query}"${year ? ` (${year})` : ""}`);
    // TODO: Series should be cached
    const params = new URLSearchParams({ query, type: "series" });
    if (year !== undefined) params.set("year", String(year));

    const reply = await this.authorizedGet(`/search?${params.toString()}`, signal);
    const { data } = this.client.parse(tvdbSearchSchema, reply);
    return this.client.parseItems(tvdbSeriesSchema, data ?? [], "search result").at(0);
  }

  /** Send a GET request, logging in again once if the login has expired. */
  private async authorizedGet(path: string, signal?: AbortSignal): Promise<unknown> {
    const get = (token: string) =>
      this.client.request(path, { headers: { Authorization: `Bearer ${token}` }, signal });

    const token = this.token ?? (await this.login());
    try {
      return await get(token);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
    }
    // Another request may have renewed the login in the meantime.
    if (this.token === token) this.token = undefined;
    const renewed = this.token ?? (await this.login());
    try {
      return await get(renewed);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      throw loginError(error, "TheTVDB keeps rejecting the login.");
    }
  }

  /**
   * Get a login token, which is good for one month.
   *
   * Concurrent callers share one login. It is forgotten once it settles, so a
   * failed login can be retried by a later request.
   */
  private login(): Promise<string> {
    this.loginPromise ??= this.requestLogin().finally(() => {
      this.loginPromise = undefined;
    });
    return this.loginPromise;
  }

  private async requestLogin(): Promise<string> {
    if (this.customKey && !this.customKeyRejected) {
      try {
        return await this.requestToken(this.customKey, this.pin);
      } catch (error) {
        if (!isUnauthorized(error)) throw error;
        this.customKeyRejected = true;
        console.warn(
          `TVDB rejected the configured TVDB_API_KEY${
            this.pin ? " (or TVDB_PIN)" : ""
          }; falling back to the built-in key. Set a valid ${
            this.pin ? "TVDB_API_KEY and TVDB_PIN or remove them" : "TVDB_API_KEY or remove it"
          }.`
        );
      }
    }
    return this.requestToken(DEFAULT_TVDB_API_KEY);
  }

  /** @throws TVDBLoginError, with upstreamStatus 401 if the key was rejected. */
  private async requestToken(apikey: string, pin?: string): Promise<string> {
    try {
      const reply = await this.client.request("/login", {
        method: "POST",
        body: { apikey, pin },
        repeatable: true,
      });
      this.token = this.client.parse(tvdbLoginSchema, reply).data.token;
      return this.token;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      throw loginError(
        error,
        error.upstreamStatus === 401
          ? "TheTVDB rejected the API key. Set TVDB_API_KEY to a valid key."
          : `Unable to log in to TheTVDB: ${error.message}`
      );
    }
  }
}

function isUnauthorized(error: unknown): error is UpstreamError {
  return error instanceof UpstreamError && error.upstreamStatus === 401;
}

function loginError(cause: UpstreamError, message: string): TVDBLoginError {
  return new TVDBLoginError(cause.service, cause.kind, message, {
    upstreamStatus: cause.upstreamStatus,
  });
}

/**
 * Look up a TVDB entry based on series title. While there are no results, the
 * search is repeated with a shorter title.
 *
 * @param title Title to search for.
 * @returns The match, or undefined if no version of the title has results.
 * @throws UpstreamError if TheTVDB can't answer; that is never "no results".
 */
export async function matchSeriesTitle(
  tvdb: TVDB,
  title: string,
  year: number,
  season: Season,
  show: AnichartMedia,
  signal?: AbortSignal
): Promise<SeriesData | undefined> {
  let query = title;
  let queryYear: number | undefined = year;
  while (query) {
    const series = await tvdb.searchSeries(query, queryYear, signal);
    if (series) return toSeriesData(series, { title, query, queryYear, season, show });
    query = removeLastWord(query);
    // Do not include year in truncated searches, since it is most likely continuing.
    queryYear = undefined;
  }
  return undefined;
}

function toSeriesData(
  series: TVDBSeries,
  match: {
    title: string;
    query: string;
    queryYear?: number;
    season: Season;
    show: AnichartMedia;
  }
): SeriesData {
  const airdate = parseDate(series.first_air_time);
  const seriesData: SeriesData = {
    tvdbId: series.tvdb_id,
    title: series.translations?.eng ?? series.name ?? match.title,
    queryYear: match.queryYear,
    originalTitle: match.title,
    matchedQuery: match.query,
    status: series.status ?? "",
    season: match.season,
    description:
      series.overviews?.eng ?? "No overview available. [Consider contributing to the TVDB.]",
    imageUrl: series.image_url ?? "",
    airdate,
    posterUrl: series.image_url ?? "",
    aliases: series.aliases,
    tags: match.show.genres,
    data: match.show,
  };
  // Correct the season if it is not from this year or not provided by direct match.
  if (airdate && airdate.getFullYear() !== match.queryYear) {
    seriesData.season = seasonOfMonth(airdate.getMonth());
    // Backfill the year for rendering.
    seriesData.queryYear = airdate.getFullYear();
  }
  console.debug(`Found: ${seriesData.title} (${seriesData.season} ${seriesData.queryYear ?? "?"})`);
  return seriesData;
}

function parseDate(value: string | null | undefined): Date | undefined {
  const date = new Date(value ?? "");
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function seasonOfMonth(month: number): Season {
  switch (month) {
    case 11:
    case 0:
    case 1:
      return Season.winter;
    case 2:
    case 3:
    case 4:
      return Season.spring;
    case 5:
    case 6:
    case 7:
      return Season.summer;
    default:
      return Season.fall;
  }
}

/**
 * Removes the last word from a string.
 *
 * Also removes trailing ':', and the words "season", "cour",  or "part".
 *
 * @returns Shorter string.
 */
function removeLastWord(str: string): string {
  return str
    .substring(0, str.lastIndexOf(" "))
    .trim()
    .replace(/(season|cour|part)\s(\d+)\s*[:].*?\s*$/i, "") // Remove everything that seems to be season specific.
    .replace(/(season|cour|part)\s*(\d+)?\s*[:]?\s*$/i, "") // Remove any other trailing season bits.
    .replace(/[:-]$/, "") // Remove trailing special title characters.
    .trim();
}
