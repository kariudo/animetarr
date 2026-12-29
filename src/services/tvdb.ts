import { createHash } from "node:crypto";
import { z } from "zod";

import { describeUnexpected, printable, UpstreamError } from "../errors";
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
import { StorageError } from "./db";
import type { KeyValueStore } from "./repositories";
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

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** TheTVDB's logins are good for a month. */
const LOGIN_LIFETIME_MS = 28 * DAY_MS;
/** Early enough that TheTVDB can fail to log anyone in for days without harm. */
const RENEW_LOGIN_MS = 20 * DAY_MS;
/** How long to fail at once after a login failed, instead of waiting for the next one to. */
const LOGIN_PAUSE_MS = 60 * 1000;

const LOGIN_KEY = "tvdb-login";

const storedLoginSchema = z.object({
  token: z.string().min(1),
  /** In milliseconds since 1970. */
  receivedAt: z.int(),
  /** Identifies the key that it was made with, without giving it away. */
  key: z.string(),
  /** The same for the user's own key, if TheTVDB rejected that one. */
  rejectedKey: z.string().optional(),
});

interface Login extends z.infer<typeof storedLoginSchema> {
  isStored: boolean;
  /** To be renewed whatever its age. */
  isDue: boolean;
}

/** TheTVDB can't be used at all, so there is no point in looking up other shows. */
export class TVDBLoginError extends UpstreamError {}

export class TVDB {
  private readonly client: UpstreamClient;
  private readonly customKey?: string;
  private readonly pin?: string;
  private customKeyRejected = false;
  private noTranslationsUntil = 0;
  private hasWarned = false;
  private current?: Login;
  private hasLoaded = false;
  private loginPromise?: Promise<string>;
  /** `until` is by a clock that nobody can set. */
  private failedLogin?: { error: Error; until: number };
  private timer?: NodeJS.Timeout;

  /** @param kv Where the login is kept, so that a restart doesn't need a new one. */
  constructor(
    credentials: { apiKey?: string; pin?: string } = {},
    options: Partial<UpstreamOptions> = {},
    private readonly kv?: KeyValueStore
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

  /** Renew the login in the background from time to time, once there is one. */
  start(): void {
    void this.keepLogin();
    this.timer = setInterval(() => void this.keepLogin(), HOUR_MS).unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /**
   * Try to log in again although it has just failed. For what the user does, who
   * can wait for it, and may know that TheTVDB works again.
   */
  allowLogin(): void {
    this.failedLogin = undefined;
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

    const token = this.knownToken() ?? (await this.login());
    try {
      return await get(token);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
    }
    // Another request may have renewed the login in the meantime.
    if (this.current?.token === token) this.current = undefined;
    const renewed = this.knownToken() ?? (await this.login());
    try {
      return await get(renewed);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      throw loginError(error, "TheTVDB keeps rejecting the login.");
    }
  }

  private knownToken(): string | undefined {
    this.loadLogin();
    return this.current && ageOf(this.current) < LOGIN_LIFETIME_MS ? this.current.token : undefined;
  }

  /** Only once, so that a stored login that was refused is not used again. */
  private loadLogin(): void {
    if (this.hasLoaded) return;
    this.hasLoaded = true;
    let stored: z.infer<typeof storedLoginSchema> | undefined;
    try {
      stored = this.kv?.get(LOGIN_KEY, storedLoginSchema);
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      console.warn(`Logging in to TheTVDB again. ${error.message}`);
    }
    if (!stored) return;
    const own = this.customKey && identify(this.customKey, this.pin);
    const isFallback = own !== undefined && stored.rejectedKey === own;
    if (stored.key !== (own && !isFallback ? own : identify(DEFAULT_TVDB_API_KEY))) return;
    this.customKeyRejected = isFallback;
    // The user's own key may work by now.
    this.current = { ...stored, isStored: true, isDue: isFallback };
  }

  /** Never rejects, because nobody waits for it. */
  private async keepLogin(): Promise<void> {
    this.loadLogin();
    const login = this.current;
    if (!login) return;
    if (!login.isStored) this.storeLogin(login);
    if (!login.isDue && ageOf(login) < RENEW_LOGIN_MS) return;
    try {
      await this.login(true);
    } catch (error) {
      // The old one still works, and the next try is in an hour.
      if (!(error instanceof UpstreamError)) {
        console.error(`Renewing the login to TheTVDB failed: ${describeUnexpected(error)}`);
      }
    }
  }

  private storeLogin(login: Login): void {
    const { token, receivedAt, key, rejectedKey } = login;
    const value = { token, receivedAt, key, rejectedKey };
    login.isStored = this.kv?.setIfPossible(LOGIN_KEY, value, LOGIN_LIFETIME_MS) ?? true;
  }

  /**
   * Get a login token, which is good for one month.
   *
   * Concurrent callers share one login. After it failed, later ones fail at once
   * for a while, since each would only wait for the same.
   */
  private login(isRenewal = false): Promise<string> {
    if (this.loginPromise) return this.loginPromise;
    const { failedLogin } = this;
    if (failedLogin && performance.now() < failedLogin.until) {
      return Promise.reject(failedLogin.error);
    }
    this.loginPromise = this.requestLogin(isRenewal)
      .then((login) => {
        this.failedLogin = undefined;
        this.current = login;
        this.storeLogin(login);
        return login.token;
      })
      .catch((error: unknown) => {
        if (error instanceof Error) this.failedLogin = { error, until: performance.now() + LOGIN_PAUSE_MS };
        throw error;
      })
      .finally(() => {
        this.loginPromise = undefined;
      });
    return this.loginPromise;
  }

  /** @param isRenewal In the background, which also tries a rejected key again. */
  private async requestLogin(isRenewal: boolean): Promise<Login> {
    const request = async (apikey: string, pin?: string) => ({
      token: await this.requestToken(apikey, pin, isRenewal),
      receivedAt: Date.now(),
      key: identify(apikey, pin),
      isStored: false,
      isDue: false,
    });
    if (this.customKey && (isRenewal || !this.customKeyRejected)) {
      try {
        const login = await request(this.customKey, this.pin);
        this.customKeyRejected = false;
        return login;
      } catch (error) {
        if (!isUnauthorized(error)) throw error;
        this.customKeyRejected = true;
        this.warnAboutKey();
      }
    }
    const rejectedKey = this.customKey && identify(this.customKey, this.pin);
    return { ...(await request(DEFAULT_TVDB_API_KEY)), rejectedKey };
  }

  private warnAboutKey(): void {
    if (this.hasWarned) return;
    this.hasWarned = true;
    console.warn(
      `TVDB rejected the configured TVDB_API_KEY${
        this.pin ? " (or TVDB_PIN)" : ""
      }; falling back to the built-in key. Set a valid ${
        this.pin ? "TVDB_API_KEY and TVDB_PIN or remove them" : "TVDB_API_KEY or remove it"
      }.`
    );
  }

  /** @throws TVDBLoginError, with upstreamStatus 401 if the key was rejected. */
  private async requestToken(apikey: string, pin: string | undefined, isUnreported: boolean): Promise<string> {
    try {
      const reply = await this.client.request("/login", {
        method: "POST",
        body: { apikey, pin },
        repeatable: true,
        isUnreported,
      });
      return this.client.parse(tvdbLoginSchema, reply).data.token;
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

/** The clock may have been set back since. */
const ageOf = ({ receivedAt }: Login) => Math.abs(Date.now() - receivedAt);

/** Tells keys apart without storing them. */
const identify = (apiKey: string, pin?: string) =>
  createHash("sha256").update(JSON.stringify([apiKey, pin ?? null])).digest("base64url");

function isUnauthorized(error: unknown): error is UpstreamError {
  return error instanceof UpstreamError && error.upstreamStatus === 401;
}

function loginError(cause: UpstreamError, message: string): TVDBLoginError {
  return new TVDBLoginError(cause.service, cause.kind, message, {
    upstreamStatus: cause.upstreamStatus,
  });
}
