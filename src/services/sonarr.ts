import { isIPv4, isIPv6 } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import type { Config } from "../config";
import { HttpError, UpstreamError } from "../errors";
import {
  aspNetFailureSchema,
  type LibrarySeries,
  librarySeriesSchema,
  type SeasonChoice,
  type SeasonsAdded,
  type ServiceStatus,
  type SettingCheck,
  sonarrCommandSchema,
  type SonarrEditableSeries,
  sonarrEditableSeriesSchema,
  type SonarrFailure,
  sonarrFailureSchema,
  type SonarrLookup,
  sonarrLookupSchema,
  sonarrProfilesSchema,
  sonarrRootFoldersSchema,
  type SonarrSeason,
  sonarrSeasonSchema,
  type SonarrSeries,
  sonarrSeriesSchema,
  sonarrSystemSchema,
} from "../models";
import { UpstreamClient, type UpstreamOptions } from "./upstream";

/** Adding is slower than reading: Sonarr first fetches the series' details. */
const ADD_TIMEOUT_MS = 60_000;
/**
 * For errors after which a change may have been made or not, so that the UI
 * doesn't claim either.
 */
const OUTCOME_UNKNOWN = { code: "outcome-unknown" };
/** Longer than the 5 seconds that Sonarr itself waits for a root folder. */
const CHECK_TIMEOUT_MS = 7_000;
/** How often to look whether Sonarr has finished something. */
const POLL_MS = 1000;
const MAX_POLLS = 30;

export class Sonarr {
  private readonly client: UpstreamClient;
  /** The last change to each series, by TVDB ID, that has not finished. */
  private readonly changes = new Map<number, Promise<unknown>>();

  constructor(
    private readonly config: Config["sonarr"],
    options: Partial<UpstreamOptions> = {},
    private readonly pollMs = POLL_MS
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
    return this.client.parseItems(sonarrSeriesSchema, await this.requestLibrary(), "series");
  }

  /** Get which seasons of which series are in Sonarr, and which it monitors. */
  async getLibrary(): Promise<LibrarySeries[]> {
    return this.client.parseItems(librarySeriesSchema, await this.requestLibrary(), "series");
  }

  private async requestLibrary(): Promise<unknown[]> {
    const reply: unknown = await this.client.request("/series").catch(explain);
    if (!Array.isArray(reply)) throw unexpectedReply();
    const items: unknown[] = reply;
    return items;
  }

  /**
   * Monitor one season, or all of them except the specials, and search for it.
   * The series is added if it isn't in Sonarr yet. Nothing that is monitored
   * already, and no other setting, is ever changed.
   */
  addSeasons(tvdbId: number, choice: SeasonChoice): Promise<SeasonsAdded> {
    // One at a time: a series is read, changed and written as a whole, so two
    // changes at once would undo each other.
    const change = async () => {
      const existing = await this.findSeries(tvdbId);
      if (!existing) return this.addSeriesWithSeasons(tvdbId, choice);
      requireChangeable(existing);
      return choice.all || hasSeason(existing.seasons, choice.season)
        ? this.monitorSeasons(existing, choice)
        : this.monitorUnlistedSeason(existing, choice);
    };
    const turn = (this.changes.get(tvdbId) ?? Promise.resolve()).then(change, change);
    this.changes.set(tvdbId, turn);
    return turn.finally(() => {
      if (this.changes.get(tvdbId) === turn) this.changes.delete(tvdbId);
    });
  }

  private async findSeries(tvdbId: number): Promise<SonarrEditableSeries | undefined> {
    const reply: unknown = await this.client.request(`/series?tvdbId=${tvdbId}`).catch(explain);
    if (!Array.isArray(reply)) throw unexpectedReply();
    const found: unknown = reply.find(
      (item) => sonarrSeriesSchema.safeParse(item).data?.tvdbId === tvdbId
    );
    return found === undefined ? undefined : this.client.parse(sonarrEditableSeriesSchema, found);
  }

  private async addSeriesWithSeasons(
    tvdbId: number,
    choice: SeasonChoice
  ): Promise<SeasonsAdded> {
    this.requireProfile();
    const series = await this.lookUp(tvdbId);
    const known = this.client.parse(sonarrSeasonSchema.array(), series.seasons ?? []);
    const isListed = choice.all || hasSeason(known, choice.season);
    if (!isListed && !(choice.waitForSeason && canAppear(choice))) {
      throw seasonNotListed(series.title, known, choice, canAppear(choice));
    }

    // Every season that Sonarr knows is sent, because it decides by itself
    // about the ones that are left out.
    const seasons = known.map((season) => ({
      ...season,
      monitored: isChosen(season, choice),
    }));
    await this.postSeries(tvdbId, series, {
      seasons,
      // Whether to monitor seasons that appear later. This includes the chosen
      // one if it isn't there yet; Sonarr would forget it if it was sent.
      monitorNewItems: choice.all || !isListed ? "all" : "none",
    });

    const added = seasons.filter((season) => season.monitored).map(toNumber);
    return {
      outcome: isListed ? "added" : "waiting",
      tvdbId,
      title: series.title,
      seasons: added,
      searching: added.length > 0,
      message: isListed
        ? `Added ${series.title} to Sonarr${choice.all ? "" : ` with ${nameSeasons(added)}`}.`
        : `Added ${series.title} to Sonarr, which monitors ${nameSeasons([choice.season])} and later ones once TheTVDB lists them.`,
    };
  }

  /**
   * Monitor a season that Sonarr's copy of the series doesn't have. Sonarr
   * updates a series that has ended only once in 30 days, so TheTVDB may well
   * have it. A lookup doesn't tell, since it returns that same copy; so let
   * Sonarr update the series.
   */
  private async monitorUnlistedSeason(
    series: SonarrEditableSeries,
    choice: SeasonChoice & { all: false }
  ): Promise<SeasonsAdded> {
    const { tvdbId, title } = series;
    await this.refresh(series);
    const updated = (await this.findSeries(tvdbId)) ?? series;
    if (hasSeason(updated.seasons, choice.season)) {
      return this.monitorSeasons(updated, choice, true);
    }

    // Sonarr 3 always monitors new seasons, and doesn't have the setting. It is
    // the user's to change, since it applies to every later season.
    const monitorsNew = (updated.monitorNewItems ?? "all") === "all";
    const willMonitor = monitorsNew && canAppear(choice);
    if (!choice.waitForSeason || !willMonitor) {
      throw seasonNotListed(title, updated.seasons, choice, willMonitor);
    }
    return {
      outcome: "waiting",
      tvdbId,
      title,
      seasons: [],
      searching: false,
      message: `Sonarr monitors ${nameSeasons([choice.season])} of ${title} once TheTVDB lists it.`,
    };
  }

  /** Have Sonarr update one series from TheTVDB, and wait until it has. */
  private async refresh({ id, title }: SonarrEditableSeries): Promise<void> {
    const start: unknown = await this.client
      .request("/command", {
        method: "POST",
        // Versions differ in which one they read. Without the one that it
        // knows, Sonarr would update the whole library.
        body: { name: "RefreshSeries", seriesId: id, seriesIds: [id] },
      })
      .catch(explain);
    let command = this.client.parse(sonarrCommandSchema, start);
    for (let polls = 0; ["queued", "started"].includes(command.status); polls++) {
      if (polls === MAX_POLLS) throw busy(`Sonarr is still updating ${title}.`);
      await sleep(this.pollMs);
      const reply: unknown = await this.client.request(`/command/${command.id}`).catch(explain);
      command = this.client.parse(sonarrCommandSchema, reply);
    }
  }

  /**
   * Monitor seasons of a series that is in Sonarr already.
   *
   * @param isNewlyListed Sonarr has just learned of the season. It may already
   * be monitored then, but nobody has searched for it.
   */
  private async monitorSeasons(
    series: SonarrEditableSeries,
    choice: SeasonChoice,
    isNewlyListed = false
  ): Promise<SeasonsAdded> {
    const { tvdbId, title } = series;
    const added = series.seasons
      .filter((season) => isChosen(season, choice) && (!season.monitored || isNewlyListed))
      .map(toNumber);
    if (added.length === 0) {
      return {
        outcome: "unchanged",
        tvdbId,
        title,
        seasons: [],
        searching: false,
        message: choice.all
          ? `Sonarr already monitors every season of ${title}.`
          : `Sonarr already monitors ${nameSeasons([choice.season])} of ${title}.`,
      };
    }

    if (series.seasons.some((season) => isChosen(season, choice) && !season.monitored)) {
      await this.saveMonitored(series, added);
    }
    const searching = await this.searchSeasons(series.id, added);
    return {
      outcome: "seasons-added",
      tvdbId,
      title,
      seasons: added,
      searching,
      message:
        `Sonarr now also monitors ${nameSeasons(added)} of ${title}` +
        (searching ? "." : ", but could not be asked to search for everything. Start the search in Sonarr."),
    };
  }

  private async saveMonitored(series: SonarrEditableSeries, numbers: number[]): Promise<void> {
    // The whole series, exactly as it was read, except for these seasons.
    // Anything that is missing would be reset.
    const reply: unknown = await this.client
      .request(`/series/${series.id}`, {
        method: "PUT",
        body: {
          ...series,
          seasons: series.seasons.map((season) =>
            numbers.includes(season.seasonNumber) ? { ...season, monitored: true } : season
          ),
        },
      })
      .catch((error: unknown) => this.explainFailedChange(error));
    const saved = sonarrEditableSeriesSchema.safeParse(reply).data;
    const isSaved = (number: number) =>
      saved?.seasons.some((season) => season.seasonNumber === number && season.monitored);
    if (saved?.id !== series.id || !numbers.every(isSaved)) {
      throw new UpstreamError(
        "Sonarr",
        "invalid-response",
        "Sonarr did not confirm the change. Check Sonarr before trying again.",
        OUTCOME_UNKNOWN
      );
    }
  }

  /**
   * Search for these seasons only. Searching the series would also search its
   * other monitored seasons.
   *
   * @returns Whether every search was started.
   */
  private async searchSeasons(seriesId: number, seasons: number[]): Promise<boolean> {
    try {
      for (const seasonNumber of seasons) {
        await this.client.request("/command", {
          method: "POST",
          body: { name: "SeasonSearch", seriesId, seasonNumber },
        });
      }
      return true;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      // The seasons are monitored, so adding them did not fail.
      console.warn(`Sonarr did not start a search: ${error.message}`);
      return false;
    }
  }

  /**
   * Check that Sonarr can be reached, accepts the key and has the quality
   * profile and the root folder that series are added with.
   */
  async check(): Promise<Omit<ServiceStatus, "lastChecked">> {
    // Only once, so that the answer comes soon.
    const once = { repeatable: false, timeoutMs: CHECK_TIMEOUT_MS };
    let version: string | undefined;
    try {
      const reply = await this.client.request("/system/status", once);
      const system = this.client.parse(sonarrSystemSchema, reply);
      if (system.appName !== "Sonarr") throw unexpectedReply();
      version = system.version ?? undefined;
    } catch (error) {
      return describeFailure(error);
    }

    const checks = await Promise.all([
      this.checkSetting("quality-profile", async () => {
        const id = this.config.qualityProfileId;
        if (id === undefined) return "SONARR_QUALITY_PROFILE_ID is not a whole number.";
        const profiles = this.client.parse(
          sonarrProfilesSchema,
          await this.client.request("/qualityprofile", once)
        );
        return profiles.some((profile) => profile.id === Number(id))
          ? null
          : "Sonarr has no quality profile with the ID in SONARR_QUALITY_PROFILE_ID.";
      }),
      this.checkSetting("root-folder", async () => {
        const folders = this.client.parse(
          sonarrRootFoldersSchema,
          await this.client.request("/rootfolder", once)
        );
        const wanted = comparablePath(this.config.rootFolderPath);
        const folder = folders.find(({ path }) => comparablePath(path) === wanted);
        if (!folder) return "SONARR_BASE_PATH is not one of the root folders in Sonarr.";
        return folder.accessible === false
          ? "Sonarr can't access the root folder in SONARR_BASE_PATH."
          : null;
      }),
    ]);
    const isWrong = checks.some((check) => check.ok === false);
    const reasons = checks.flatMap((check) => check.reason ?? []);
    return {
      state: isWrong ? "misconfigured" : "connected",
      reason: reasons.join(" ") || null,
      version,
      checks,
    };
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

  /**
   * Add a series to Sonarr with all of its seasons.
   *
   * @param tvdbId The TVDB ID of the series to add.
   * @returns Added series.
   */
  async addSeries(tvdbId: number): Promise<SonarrSeries> {
    this.requireProfile();
    const series = await this.lookUp(tvdbId);
    return this.postSeries(tvdbId, series, { seasons: series.seasons });
  }

  private requireProfile(): void {
    if (this.config.qualityProfileId === undefined) {
      throw new HttpError(
        500,
        "Series can't be added because SONARR_QUALITY_PROFILE_ID is not a whole number. Correct it and restart Animetarr."
      );
    }
  }

  /** Use Sonarr to lookup the series for TVDB, since we need its properties. */
  private async lookUp(tvdbId: number): Promise<SonarrLookup> {
    const found = firstOf(
      await this.client.request(`/series/lookup?term=tvdb:${tvdbId}`).catch(explain)
    );
    if (found === undefined) {
      throw new HttpError(404, `Sonarr found no series with TVDB ID ${tvdbId}.`);
    }
    return this.client.parse(sonarrLookupSchema, found);
  }

  private async postSeries(
    tvdbId: number,
    series: SonarrLookup,
    choices: { seasons: unknown; monitorNewItems?: "all" | "none" }
  ): Promise<SonarrSeries> {
    const reply = await this.client
      .request("/series", {
        method: "POST",
        timeoutMs: ADD_TIMEOUT_MS,
        body: {
          tvdbId,
          title: series.title,
          qualityProfileId: this.config.qualityProfileId,
          titleSlug: series.titleSlug,
          ...choices,
          images: series.images,
          rootFolderPath: this.config.rootFolderPath,
          seasonFolder: true,
          monitored: true,
          seriesType: "anime",
          addOptions: {
            // Only searches for monitored episodes. Without the option
            // "monitor", those are the episodes of the monitored seasons. (Its
            // value "skip" is the same, but older versions refuse it.)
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
        "Sonarr did not confirm that the series was added. Check Sonarr before trying again.",
        OUTCOME_UNKNOWN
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
      throw this.refused("the series", failures);
    }
    // Something else added it at the same moment.
    if (error instanceof UpstreamError && error.upstreamStatus === 409) throw alreadyAdded();
    // The request may have arrived even though its answer did not.
    if (error instanceof UpstreamError && mayHaveArrived(error)) {
      throw new UpstreamError(
        "Sonarr",
        error.kind,
        `${error.message} The series may still have been added, so check Sonarr before trying again.`,
        OUTCOME_UNKNOWN
      );
    }
    return explain(error);
  }

  private explainFailedChange(error: unknown): never {
    if (error instanceof UpstreamError && error.upstreamStatus === 400) {
      throw this.refused("the change", failuresIn(error.body));
    }
    if (error instanceof UpstreamError && mayHaveArrived(error)) {
      throw new UpstreamError(
        "Sonarr",
        error.kind,
        `${error.message} The season may still be monitored now, so check Sonarr before trying again.`,
        OUTCOME_UNKNOWN
      );
    }
    return explain(error);
  }

  private refused(what: string, failures: SonarrFailure[]): HttpError {
    const reasons = failures
      .map((failure) => presentable(failure.errorMessage, this.config))
      .filter((reason) => reason !== undefined);
    return new HttpError(
      422,
      reasons.length > 0
        ? `Sonarr refused ${what}: ${reasons.join(" ")}`
        : `Sonarr refused ${what}.`
    );
  }
}

/** Unless Sonarr itself refused it. A proxy in front of it sends 502 and 504. */
function mayHaveArrived({ kind, upstreamStatus }: UpstreamError): boolean {
  return kind !== "status" || upstreamStatus === 502 || upstreamStatus === 504;
}

function isChosen({ seasonNumber }: SonarrSeason, choice: SeasonChoice): boolean {
  return choice.all ? seasonNumber > 0 : seasonNumber === choice.season;
}

function hasSeason(seasons: SonarrSeason[], number: number): boolean {
  return seasons.some((season) => season.seasonNumber === number);
}

/** Sonarr never monitors the specials by itself when they appear. */
function canAppear(choice: SeasonChoice & { all: false }): boolean {
  return choice.season > 0;
}

function requireChangeable(series: SonarrEditableSeries): void {
  // Sonarr overwrites any change when it is done with adding.
  if (series.addOptions) throw busy(`Sonarr is still adding ${series.title}.`);
  if (!series.monitored) {
    throw new HttpError(
      409,
      `${series.title} is in Sonarr but not monitored, so Sonarr downloads nothing for it. ` +
        "Monitor the series in Sonarr first. That applies to all of its monitored seasons, so check them too.",
      { code: "series-unmonitored" }
    );
  }
}

function busy(problem: string): HttpError {
  return new HttpError(503, `${problem} Try again in a moment.`, { code: "series-busy" });
}

const toNumber = ({ seasonNumber }: SonarrSeason) => seasonNumber;

/** Such as "season 2", "seasons 1, 2 and 3" or "the specials". */
function nameSeasons(numbers: number[]): string {
  if (numbers.length === 0) return "no seasons yet";
  if (numbers.length === 1) return numbers[0] === 0 ? "the specials" : `season ${numbers[0]}`;
  return `seasons ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

/** @param canWait Whether the request would succeed with `waitForSeason`. */
function seasonNotListed(
  title: string,
  known: SonarrSeason[],
  { season, waitForSeason }: SeasonChoice & { all: false },
  canWait: boolean
): HttpError {
  const problem = `Sonarr doesn't have ${nameSeasons([season])} of ${title} yet`;
  return new HttpError(
    409,
    waitForSeason && !canWait && season > 0
      ? `${problem}, and is set not to monitor new seasons of it. You can change that in Sonarr.`
      : `${problem}.`,
    { code: "season-not-listed", details: { seasons: known.map(toNumber), canWait } }
  );
}

/** Without the differences that Sonarr ignores as well. */
function comparablePath(path: string): string {
  const isWindows = /^([a-z]:|\\\\)/i.test(path);
  const text = path.trim().replace(isWindows ? /[\\/]+$/ : /\/+$/, "");
  return isWindows ? text.toLowerCase() : text;
}

/** Whether Sonarr is down, or a setting is wrong. */
function describeFailure(error: unknown): Pick<ServiceStatus, "state" | "reason"> {
  try {
    explain(error);
  } catch (explained) {
    if (!(explained instanceof UpstreamError)) throw explained;
    const { upstreamStatus: status, kind, message: reason } = explained;
    if (status === 401 || status === 403) return { state: "wrong-api-key", reason };
    const isRedirect = status !== undefined && status >= 300 && status < 400;
    const isWrong = isRedirect || kind === "invalid-response";
    return { state: isWrong ? "misconfigured" : "unreachable", reason };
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
