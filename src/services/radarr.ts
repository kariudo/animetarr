import type { RadarrConfig } from "../config";
import { HttpError, UpstreamError } from "../errors";
import {
  type MovieAdded,
  type RadarrLibraryMovie,
  radarrLibraryMovieSchema,
  type RadarrMovie,
  radarrMovieSchema,
  type ServiceStatus,
  type SettingCheck,
  type SonarrFailure,
  sonarrProfilesSchema,
  sonarrRootFoldersSchema,
  sonarrSystemSchema,
} from "../models";
import { type ArrService, comparablePath, describeFailure, explainFailure, failuresIn, unexpectedReply } from "./arr";
import { presentable } from "./sonarr";
import { UpstreamClient, type UpstreamOptions } from "./upstream";

const RADARR: ArrService = { name: "Radarr", prefix: "RADARR" };

/** Adding is slower than reading: Radarr first fetches the movie's details. */
const ADD_TIMEOUT_MS = 60_000;
/** Longer than the 5 seconds that Radarr itself waits for a root folder. */
const CHECK_TIMEOUT_MS = 7_000;
/**
 * Radarr passes a lookup on to a server on the internet. That takes less than a
 * second, or minutes if the server can't be reached.
 */
const LOOKUP_TIMEOUT_MS = 20_000;
/** Lookups at once. That server is shared by everybody who uses Radarr. */
const MAX_LOOKUPS = 3;

export class Radarr {
  private readonly client: UpstreamClient;
  private readonly lookups: UpstreamClient;
  /** The last attempt to add each movie, by TMDB id, that has not finished. */
  private readonly adding = new Map<number, Promise<unknown>>();

  constructor(
    private readonly config: RadarrConfig,
    options: Partial<UpstreamOptions> = {}
  ) {
    const common = {
      service: RADARR.name,
      baseUrl: config.baseUrl,
      headers: { "X-API-Key": config.apiKey },
    };
    this.client = new UpstreamClient({ ...common, timeoutMs: 30_000, ...options });
    // Apart from the rest, so that a season full of lookups holds up nothing else.
    this.lookups = new UpstreamClient({
      ...common,
      timeoutMs: LOOKUP_TIMEOUT_MS,
      maxConcurrent: MAX_LOOKUPS,
      ...options,
    });
  }

  /** Get the TMDB ids of the movies in Radarr. */
  async getAllMovieIds(): Promise<number[]> {
    const reply = await this.request("/movie");
    return this.readLibrary(reply).map(({ tmdbId }) => tmdbId);
  }

  /** @returns Undefined if there is no movie with this TMDB id. */
  async getMovie(tmdbId: number, signal?: AbortSignal): Promise<RadarrMovie | undefined> {
    // /movie/lookup/tmdb also answers with an error if there is no such movie.
    const movies = await this.lookUp(`tmdb:${tmdbId}`, signal);
    return movies.find((movie) => movie.tmdbId === tmdbId);
  }

  /** Search for movies by title. Radarr returns 20 at most, the best ones first. */
  async searchMovies(title: string, signal?: AbortSignal): Promise<RadarrMovie[]> {
    // "tmdb:1" would be an id for Radarr, and "Title: 1" is not.
    const term = title.replace(/^\s*(tmdb(?:id)?|imdb(?:id)?):/i, "$1 ").trim();
    return term === "" ? [] : this.lookUp(term, signal);
  }

  private async lookUp(term: string, signal?: AbortSignal): Promise<RadarrMovie[]> {
    const reply = await this.lookups
      .request(`/movie/lookup?term=${encodeURIComponent(term)}`, { signal })
      .catch((error: unknown) => {
        if (error instanceof UpstreamError && error.upstreamStatus === 503) {
          throw new UpstreamError(
            RADARR.name,
            "status",
            "Radarr could not look up the movie, because its own source did not answer.",
            { upstreamStatus: 503 }
          );
        }
        return explainFailure(RADARR, error);
      });
    if (!Array.isArray(reply)) throw unexpectedReply(RADARR);
    return this.lookups.parseItems(radarrMovieSchema, reply, "movie");
  }

  /**
   * Add a movie, monitored, and have Radarr search for it. If it is in Radarr
   * already, nothing is changed.
   */
  addMovie(tmdbId: number): Promise<MovieAdded> {
    // One at a time, so that a second click finds what the first one added.
    const add = async () => {
      const existing = await this.findMovie(tmdbId);
      return existing ? describeExisting(existing) : this.addNewMovie(tmdbId);
    };
    const turn = (this.adding.get(tmdbId) ?? Promise.resolve()).then(add, add);
    this.adding.set(tmdbId, turn);
    return turn.finally(() => {
      if (this.adding.get(tmdbId) === turn) this.adding.delete(tmdbId);
    });
  }

  private async findMovie(tmdbId: number): Promise<RadarrLibraryMovie | undefined> {
    const reply = await this.request(`/movie?tmdbId=${tmdbId}`);
    return this.readLibrary(reply).find((movie) => movie.tmdbId === tmdbId);
  }

  private async addNewMovie(tmdbId: number): Promise<MovieAdded> {
    const { qualityProfileId, rootFolderPath, minimumAvailability } = this.config;
    if (qualityProfileId === undefined) {
      throw new HttpError(
        500,
        "Movies can't be added because RADARR_QUALITY_PROFILE_ID is not a whole number. Correct it and restart Animetarr."
      );
    }
    const movie = await this.getMovie(tmdbId);
    if (!movie) {
      await this.refuseOthers();
      throw new HttpError(404, `Radarr found no movie with the TMDB id ${tmdbId}.`, {
        code: "movie-not-found",
      });
    }

    let reply: unknown;
    try {
      reply = await this.client.request("/movie", {
        method: "POST",
        timeoutMs: ADD_TIMEOUT_MS,
        body: {
          tmdbId,
          title: movie.title,
          year: movie.year ?? 0,
          titleSlug: movie.titleSlug,
          images: movie.images ?? [],
          qualityProfileId: Number(qualityProfileId),
          rootFolderPath,
          minimumAvailability,
          monitored: true,
          addOptions: { searchForMovie: true },
        },
      });
    } catch (error) {
      return this.explainFailedAdd(tmdbId, error);
    }
    // Only report success if Radarr returned the movie that was added. For
    // example, a redirect can turn the request into a plain list of the library.
    const added = radarrLibraryMovieSchema.safeParse(reply).data;
    if (added?.tmdbId !== tmdbId) throw notConfirmed("Radarr did not confirm that the movie was added.");
    return describeAdded(added);
  }

  private async explainFailedAdd(tmdbId: number, error: unknown): Promise<MovieAdded> {
    if (!(error instanceof UpstreamError)) throw error;
    if (error.upstreamStatus === 400 || error.upstreamStatus === 409) {
      const failures = failuresIn(error.body);
      const isThere =
        error.upstreamStatus === 409 ||
        failures.some(
          ({ errorCode, errorMessage }) =>
            errorCode === "MovieExistsValidator" || /already been added/i.test(errorMessage)
        );
      if (!isThere) throw this.refused(failures);
      // Something else added it at the same moment.
      const existing = await this.findMovie(tmdbId);
      if (existing) return describeExisting(existing);
      throw new HttpError(409, "This movie is already in Radarr.", { code: "movie-exists" });
    }
    if (error.kind === "status") return explainFailure(RADARR, error);
    // The request may have arrived even though its answer did not, so look.
    const added = await this.findMovie(tmdbId).catch(() => undefined);
    if (added) return describeAdded(added);
    throw notConfirmed(error.message, error.kind);
  }

  private refused(failures: SonarrFailure[]): HttpError {
    const reasons = failures.flatMap(({ errorMessage }) => presentable(errorMessage, this.config) ?? []);
    const why = reasons.length > 0 ? `: ${reasons.join(" ")}` : ".";
    return new HttpError(422, `Radarr refused the movie${why}`, { code: "movie-refused" });
  }

  /**
   * Check that Radarr can be reached, accepts the key and has the quality
   * profile and the root folder that movies are added with.
   */
  async check(): Promise<Omit<ServiceStatus, "lastChecked">> {
    // Only once, so that the answer comes soon.
    const once = { repeatable: false, timeoutMs: CHECK_TIMEOUT_MS };
    let version: string | undefined;
    try {
      const found = await this.identify(once);
      if (found.problem) return { state: "misconfigured", reason: found.problem.message };
      version = found.version;
    } catch (error) {
      return describeFailure(RADARR, error);
    }

    const checks = await Promise.all([
      this.checkSetting("quality-profile", async () => {
        const id = this.config.qualityProfileId;
        if (id === undefined) return "RADARR_QUALITY_PROFILE_ID is not a whole number.";
        const reply = await this.client.request("/qualityprofile", once);
        return this.client.parse(sonarrProfilesSchema, reply).some((one) => one.id === Number(id))
          ? null
          : "Radarr has no quality profile with the ID in RADARR_QUALITY_PROFILE_ID.";
      }),
      this.checkSetting("root-folder", async () => {
        const reply = await this.client.request("/rootfolder", once);
        const wanted = comparablePath(this.config.rootFolderPath);
        const folder = this.client
          .parse(sonarrRootFoldersSchema, reply)
          .find(({ path }) => comparablePath(path) === wanted);
        if (!folder) return "RADARR_BASE_PATH is not one of the root folders in Radarr.";
        return folder.accessible === false
          ? "Radarr can't access the root folder in RADARR_BASE_PATH."
          : null;
      }),
    ]);
    return {
      state: checks.some(({ ok }) => ok === false) ? "misconfigured" : "connected",
      reason: checks.flatMap(({ reason }) => reason ?? []).join(" ") || null,
      version,
      checks,
    };
  }

  /** Its address is easily mixed up with that of Sonarr, which has the same paths. */
  private async identify(
    options: { repeatable?: boolean; timeoutMs?: number } = {}
  ): Promise<{ version?: string; problem?: UpstreamError }> {
    const reply = await this.client.request("/system/status", options);
    const { appName, version } = this.client.parse(sonarrSystemSchema, reply);
    if (appName === "Radarr") return { version: version ?? undefined };
    if (!appName) return { problem: unexpectedReply(RADARR) };
    const problem = `RADARR_API_BASE_URL is the address of ${appName === "Sonarr" ? "Sonarr" : "another service"}, not of Radarr.`;
    return { problem: new UpstreamError(RADARR.name, "invalid-response", problem) };
  }

  /** @throws UpstreamError if it is certain that something else answers. */
  private async refuseOthers(): Promise<void> {
    const found = await this.identify().catch(() => undefined);
    if (found?.problem) throw found.problem;
  }

  /** @param findProblem Returns what is wrong, or null. */
  private async checkSetting(
    setting: SettingCheck["setting"],
    findProblem: () => Promise<string | null>
  ): Promise<SettingCheck> {
    try {
      const reason = await findProblem();
      return { setting, ok: reason === null, reason };
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      const name = setting === "quality-profile" ? "quality profile" : "root folder";
      return { setting, ok: null, reason: `The ${name} could not be checked: ${error.message}` };
    }
  }

  private request(path: string): Promise<unknown> {
    return this.client.request(path).catch(async (error: unknown) => {
      if (error instanceof UpstreamError && error.upstreamStatus === 404) {
        await this.refuseOthers();
      }
      return explainFailure(RADARR, error);
    });
  }

  private readLibrary(reply: unknown): RadarrLibraryMovie[] {
    if (!Array.isArray(reply)) throw unexpectedReply(RADARR);
    return this.client.parseItems(radarrLibraryMovieSchema, reply, "movie");
  }
}

/** @param problem What can't be done, such as "Movies can't be added". */
export function radarrNotConfigured(problem: string): HttpError {
  return new HttpError(
    501,
    `${problem}, because Radarr is not set up. Set the RADARR_ settings and restart Animetarr.`,
    { code: "radarr-not-configured" }
  );
}

function describeAdded({ tmdbId, title, isAvailable }: RadarrLibraryMovie): MovieAdded {
  const isWaiting = isAvailable === false;
  return {
    outcome: isWaiting ? "waiting" : "added",
    tmdbId,
    title,
    searching: !isWaiting,
    message: isWaiting
      ? `Added ${title} to Radarr, which looks for it once it is available.`
      : `Added ${title} to Radarr.`,
  };
}

function describeExisting({ tmdbId, title, monitored, hasFile }: RadarrLibraryMovie): MovieAdded {
  if (!monitored && !hasFile) {
    throw new HttpError(
      409,
      `${title} is in Radarr but not monitored, so Radarr does not download it. Monitor it in Radarr.`,
      { code: "movie-unmonitored" }
    );
  }
  return {
    outcome: "unchanged",
    tmdbId,
    title,
    searching: false,
    message: `${title} is already in Radarr${hasFile ? ", which has downloaded it" : ""}.`,
  };
}

function notConfirmed(problem: string, kind: UpstreamError["kind"] = "invalid-response"): UpstreamError {
  return new UpstreamError(
    RADARR.name,
    kind,
    `${problem} The movie may still have been added, so check Radarr before trying again.`
  );
}
