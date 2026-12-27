import { SeriesData } from "../models/SeriesData";
import type { TVDBSeries } from "../models/TVDBSeries";
import { Season } from "../models/Season.enum";
import fetch from "node-fetch";

/**
 * Animetarr's public application key, issued by TheTVDB for this project.
 * Other projects should request their own key from TheTVDB. Setting the
 * TVDB_API_KEY environment variable overrides this key.
 */
const DEFAULT_TVDB_API_KEY = "8f406bec-6ddb-45e7-8f4b-e1861e10f1bb";

class KeyRejectedError extends Error {}

const LOGIN_TIMEOUT_MS = 10_000;

type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;
type FetchSignal = NonNullable<FetchInit["signal"]>;

/**
 * Run `run` with an abort signal, rejecting (and aborting) if it has not
 * settled within `ms`. The timer is always cleared.
 */
async function withTimeout<T>(
  ms: number,
  run: (signal: FetchSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let rejectTimeout: (error: Error) => void = () => undefined;
  const timeout = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => {
    controller.abort();
    rejectTimeout(new Error(`TVDB login timed out after ${ms / 1000} seconds.`));
  }, ms);
  // node-fetch's signal type is narrower than some @types/node versions' own.
  const pending = run(controller.signal as FetchSignal);
  // Avoid an unhandled rejection if the request fails after the timeout.
  pending.catch(() => undefined);
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

class TVDB {
  private apiKey: string;
  private token = "";
  private loginPromise?: Promise<void>;
  private customKeyRejected = false;

  constructor(apiKey?: string) {
    this.apiKey = apiKey?.trim() ?? "";
  }

  /** True when a custom TVDB_API_KEY is in use (otherwise the built-in key). */
  get usesCustomKey(): boolean {
    return this.apiKey.length > 0;
  }

  private get isLoggedIn(): boolean {
    return this.token.length > 0;
  }

  /**
   * Get login token.
   *
   * Token is good for one month.
   */
  login(): Promise<void> {
    // Share one in-flight login between concurrent callers; cleared when it
    // settles so a failed login can be retried by a later request.
    if (!this.loginPromise) {
      this.loginPromise = this.doLogin().finally(() => {
        this.loginPromise = undefined;
      });
    }
    return this.loginPromise;
  }

  private async doLogin(): Promise<void> {
    if (this.usesCustomKey && !this.customKeyRejected) {
      const pin = process.env.TVDB_PIN?.trim() || undefined;
      try {
        await this.requestToken(this.apiKey, pin);
        return;
      } catch (e) {
        if (!(e instanceof KeyRejectedError)) throw e;
        this.customKeyRejected = true;
        console.warn(
          `TVDB rejected the configured TVDB_API_KEY${
            pin ? " (or TVDB_PIN)" : ""
          }; falling back to the built-in key. Set a valid ${
            pin ? "TVDB_API_KEY and TVDB_PIN or remove them" : "TVDB_API_KEY or remove it"
          }.`
        );
      }
    }
    try {
      await this.requestToken(DEFAULT_TVDB_API_KEY);
    } catch (e) {
      if (e instanceof KeyRejectedError) {
        const err = new Error(
          "TVDB rejected the API key. Set TVDB_API_KEY to a valid key."
        );
        console.error(err.message);
        throw err;
      }
      throw e;
    }
  }

  /**
   * Log in with the given key (and optional PIN). Throws KeyRejectedError on a 401.
   */
  private async requestToken(apikey: string, pin?: string) {
    // The timeout covers the whole request, including reading the body.
    const json: unknown = await withTimeout(LOGIN_TIMEOUT_MS, async (signal) => {
      const res = await fetch("https://api4.thetvdb.com/v4/login", {
        method: "POST",
        headers: {
          accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ apikey, ...(pin ? { pin } : {}) }),
        signal,
      });
      if (res.status === 401) {
        throw new KeyRejectedError("Invalid API Key");
      }
      return res.json();
    });
    const { status, data } = (json ?? {}) as {
      status?: unknown;
      data?: { token?: unknown };
    };
    if (status !== "success" || typeof data?.token !== "string") {
      throw new Error(String(status ?? "Unexpected TVDB login response."));
    }
    this.token = data.token;
  }

  // async getSeriesById(id: number): Promise<TVDBSeries> {
  //   if (!this.isLoggedIn) {
  //     await this.login();
  //   }
  //   const res = await fetch(`https://api4.thetvdb.com/v4/series/${id}`, {
  //     headers: {
  //       accept: "application/json",
  //       Authorization: `Bearer ${this.token}`,
  //     },
  //   });
  //   if (res.status !== 200) {
  //     throw new Error("Search failed.");
  //   }
  //   const json: any = await res.json();
  //   if (json.status !== "success") {
  //     throw new Error(`Search failed with status '${json.status}'.`);
  //   }
  //   return json.data;
  // }

  async searchSeries(query: string, year?: number): Promise<TVDBSeries> {
    // eslint-disable-next-line prefer-rest-params
    console.debug(`Search: "${query}"${year ? " (" + year + ")" : ""}`);
    // TODO: Series should be cached
    if (!this.isLoggedIn) {
      await this.login();
    }
    let url = `https://api4.thetvdb.com/v4/search?query=${encodeURIComponent(
      query
    )}&type=series`;
    if (typeof year === "number") {
      url += `&year=${year}`;
    }
    const res = await fetch(url, {
      headers: {
        accept: "application/json",
        Authorization: `Bearer ${this.token}`,
      },
    });
    if (res.status !== 200) {
      throw new Error("Search failed.");
    }
    const json: any = await res.json();
    if (json.status !== "success") {
      throw new Error(`Search failed with status '${json.status}'.`);
    }
    if (json.data.length === 0) {
      throw new Error("No results for TVDB search.");
    }
    const d = json.data[0];
    return {
      aliases: d.aliases,
      banner: d.image_url,
      firstAired: d.first_air_time,
      id: +d.tvdb_id,
      image: d.image_url,
      network: d.network,
      overview:
        d.overviews?.["eng"] ??
        "No overview available. [Consider contributing to the TVDB.]",
      poster: d.image_url,
      seriesName: d.translations["eng"],
      slug: d.slug,
      status: d.status,
    };
  }
}

export const tvdb = new TVDB(process.env.TVDB_API_KEY);

/**
 * Look up an TVDB entry based on series title.
 *
 * @param title Title to search for.
 * @param originalTitle Optional original title (used when retrying).
 *
 * @returns Promise of SeriesData or an Error.
 */
export async function matchSeriesTitle(
  title: string,
  originalTitle?: string,
  year?: number,
  season?: Season,
  data: object = {}
): Promise<SeriesData> {
  try {
    const series = await tvdb.searchSeries(title, year);
    const seriesData: SeriesData = new SeriesData({
      tvdbId: series.id,
      title: series.seriesName,
      queryYear: year,
      airdate: new Date(series.firstAired),
      description: series.overview,
      imageUrl: series.image,
      posterUrl: series.poster, // these seem to be the same...
      aliases: series.aliases ?? [],
      season: season,
      matchedQuery: title,
      originalTitle: originalTitle ?? title,
      status: series.status,
      data: data,
    });
    // Correct sesason if not from this year or not provided by direct match.
    const airMonth = seriesData.airdate?.getMonth();
    const airYear = seriesData.airdate?.getFullYear();
    if (seriesData.queryYear !== airYear && typeof airYear === "number") {
      switch (airMonth) {
        case 11:
        case 0:
        case 1:
          seriesData.season = Season.winter;
          break;
        case 2:
        case 3:
        case 4:
          seriesData.season = Season.spring;
          break;
        case 5:
        case 6:
        case 7:
          seriesData.season = Season.summer;
          break;
        default:
          seriesData.season = Season.fall;
          break;
      }
      // Backfill the year for rendering.
      seriesData.queryYear = airYear;
    }

    console.debug(
      `Found: ${seriesData.title} (${seriesData.season} ${seriesData.queryYear})`
    );
    return seriesData;
  } catch (err) {
    try {
      return retryWithShorterName(title, originalTitle, year, season, data);
    } catch (retryErr) {
      // eslint-disable-next-line prefer-rest-params
      console.debug("Error when searching for:", arguments);
      throw new Error("Exhausted shorter name retry attempts with no result.");
    }
  }
}

/**
 * Retry query with a shorter version of the title.
 *
 * @param title Title
 * @param originalTitle Original title
 * @returns Promise of SeriesData or Error.
 */
async function retryWithShorterName(
  title: string,
  originalTitle?: string,
  year?: number,
  season?: Season,
  data?: object
): Promise<SeriesData> {
  const shortenedTitle =
    typeof year === undefined ? title : removeLastWord(title);
  if (shortenedTitle) {
    return matchSeriesTitle(
      shortenedTitle,
      originalTitle ?? title,
      undefined, // Do not include year in truncated searches, since it is most likely continuing.
      season,
      data
    );
  } else {
    throw new Error("Name cannot be shortened");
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
