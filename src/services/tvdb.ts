import { printable, UpstreamError } from "../errors";
import {
  type TVDBMovie,
  type TVDBSeries,
  type TVDBSeriesDetails,
  tvdbLoginSchema,
  tvdbRemoteIdReplySchema,
  tvdbSearchSchema,
  tvdbSeriesReplySchema,
  tvdbSeriesSchema,
  tvdbSlugReplySchema,
  tvdbTranslationReplySchema,
} from "../models";
import { UpstreamClient, type UpstreamOptions } from "./upstream";

/**
 * Animetarr's public application key, issued by TheTVDB for this project.
 * Other projects should request their own key from TheTVDB. Setting the
 * TVDB_API_KEY environment variable overrides this key.
 */
const DEFAULT_TVDB_API_KEY = "8f406bec-6ddb-45e7-8f4b-e1861e10f1bb";

/** The most results that a search returns. */
export const SEARCH_LIMIT = 50;

const REFUSED = 400;
/** How long to do without the translations after TheTVDB refused them. */
const NO_TRANSLATIONS_MS = 60 * 60 * 1000;

/** TheTVDB can't be used at all, so there is no point in looking up other shows. */
export class TVDBLoginError extends UpstreamError {}

export class TVDB {
  private readonly client: UpstreamClient;
  private readonly customKey?: string;
  private readonly pin?: string;
  private customKeyRejected = false;
  private noTranslationsUntil = 0;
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
   * Search for series, by any of their titles.
   *
   * @returns Up to `SEARCH_LIMIT` results, in an order that means little.
   */
  async searchSeries(query: string, year?: number, signal?: AbortSignal): Promise<TVDBSeries[]> {
    console.debug(`Search: ${printable(JSON.stringify(query))}${year ? ` (${year})` : ""}`);
    const params = new URLSearchParams({ query, type: "series", limit: String(SEARCH_LIMIT) });
    if (year !== undefined) params.set("year", String(year));

    const reply = await this.authorizedGet(`/search?${params.toString()}`, signal);
    const { data } = this.client.parse(tvdbSearchSchema, reply);
    return this.client.parseItems(tvdbSeriesSchema, data ?? [], "search result");
  }

  /** @returns The series with its episodes, or undefined if it does not exist. */
  async getSeries(tvdbId: number, signal?: AbortSignal): Promise<TVDBSeriesDetails | undefined> {
    let reply: unknown;
    try {
      reply = await this.getExtended(tvdbId, signal);
    } catch (error) {
      if (error instanceof UpstreamError && error.upstreamStatus === 404) return undefined;
      throw error;
    }
    return this.client.parse(tvdbSeriesReplySchema, reply).data;
  }

  /** Ask for the episodes, and for the translations as long as that works. */
  private async getExtended(tvdbId: number, signal?: AbortSignal): Promise<unknown> {
    const path = (meta: string) => `/series/${tvdbId}/extended?meta=${meta}&short=true`;
    if (Date.now() < this.noTranslationsUntil) return this.authorizedGet(path("episodes"), signal);
    try {
      // The documentation only has one of them at a time, so this may stop working.
      return await this.authorizedGet(path("episodes,translations"), signal, REFUSED);
    } catch (error) {
      if (!(error instanceof UpstreamError && error.upstreamStatus === REFUSED)) throw error;
    }
    const reply = await this.authorizedGet(path("episodes"), signal);
    // Only now it is clear that the translations were the reason.
    if (Date.now() >= this.noTranslationsUntil) {
      console.warn("TheTVDB does not send translations with a series, so some titles may not be in English.");
    }
    this.noTranslationsUntil = Date.now() + NO_TRANSLATIONS_MS;
    return reply;
  }

  /** @returns The movies that TheTVDB has this TMDB id for. Usually that is one. */
  async getMoviesByTmdbId(tmdbId: number, signal?: AbortSignal): Promise<TVDBMovie[]> {
    let reply: unknown;
    try {
      reply = await this.authorizedGet(`/search/remoteid/${tmdbId}`, signal);
    } catch (error) {
      if (error instanceof UpstreamError && error.upstreamStatus === 404) return [];
      throw error;
    }
    return this.client.parse(tvdbRemoteIdReplySchema, reply).data.map(({ movie }) => movie);
  }

  /**
   * @param movieId Of TheTVDB, not of TMDB.
   * @returns What the movie is called in English, and what it is about, if TheTVDB knows that.
   */
  async getEnglishMovie(
    movieId: number,
    signal?: AbortSignal
  ): Promise<{ name?: string | null; overview?: string | null } | undefined> {
    let reply: unknown;
    try {
      reply = await this.authorizedGet(`/movies/${movieId}/translations/eng`, signal);
    } catch (error) {
      if (error instanceof UpstreamError && error.upstreamStatus === 404) return undefined;
      throw error;
    }
    return this.client.parse(tvdbTranslationReplySchema, reply).data;
  }

  /**
   * @param slug The name in the address of a series' page.
   * @returns Its id, or undefined if there is no such series.
   */
  async getSeriesIdBySlug(slug: string, signal?: AbortSignal): Promise<number | undefined> {
    let reply: unknown;
    try {
      reply = await this.authorizedGet(`/series/slug/${encodeURIComponent(slug)}`, signal);
    } catch (error) {
      if (error instanceof UpstreamError && error.upstreamStatus === 404) return undefined;
      throw error;
    }
    return this.client.parse(tvdbSlugReplySchema, reply).data.id;
  }

  /** Why the user's own key is not in use although it is set, or undefined. */
  get keyWarning(): string | undefined {
    if (!this.customKeyRejected) return undefined;
    const settings = this.pin ? "TVDB_API_KEY or TVDB_PIN" : "TVDB_API_KEY";
    return `TheTVDB rejected ${settings}, so Animetarr uses its built-in key. Correct or remove your own.`;
  }

  /** Send a GET request, logging in again once if the login has expired. */
  private async authorizedGet(
    path: string,
    signal?: AbortSignal,
    expectedStatus?: number
  ): Promise<unknown> {
    const get = (token: string) =>
      this.client.request(path, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
        expectedStatus,
      });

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
