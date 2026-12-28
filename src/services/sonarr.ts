import { isIPv4, isIPv6 } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import type { Config } from "../config";
import { HttpError, UpstreamError } from "../errors";
import {
  aspNetFailureSchema,
  type KnownSeason,
  type LibrarySeries,
  librarySeriesSchema,
  type MonitorNewItems,
  readMonitorNewItems,
  type SeasonChoice,
  type SeasonsAdded,
  type SeriesInSonarr,
  type SeriesRemoved,
  type ServiceStatus,
  type SettingCheck,
  type SonarrCommand,
  sonarrCommandSchema,
  type SonarrEditableSeries,
  sonarrEditableSeriesSchema,
  type SonarrEpisode,
  sonarrEpisodeSchema,
  type SonarrFailure,
  sonarrFailureSchema,
  type SonarrLookup,
  sonarrLookupSchema,
  sonarrProfilesSchema,
  type SonarrRemovableSeries,
  sonarrRemovableSeriesSchema,
  sonarrRootFoldersSchema,
  type SonarrSeason,
  sonarrSeasonSchema,
  type SonarrSeries,
  sonarrSeriesSchema,
  sonarrSystemSchema,
} from "../models";
import { sortLaterSeasons } from "./laterSeasons";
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
/** How often to make a change that an update in Sonarr undoes. */
const MAX_ATTEMPTS = 3;
const SEARCH_MISSING =
  "But it could not be asked to search for everything. Search again, or start the search in Sonarr.";

/** What `applyChoice` found and changed. */
interface Changes {
  /** Whether Sonarr has the chosen season. */
  isListed: boolean;
  /** Whether new seasons are monitored now and were not before. */
  isFollowed: boolean;
  /** The chosen seasons that were not monitored, or not there, before. */
  chosen: number[];
  /** Later seasons that have not aired and were not monitored before. */
  later: number[];
  /** Other seasons that Sonarr has just learned of and monitors by its own setting. */
  found: number[];
  /** All chosen seasons, whether or not they were monitored before. */
  monitoredChosen: number[];
  /** Later seasons that have aired and are not monitored. Null if nobody asked. */
  released: number[] | null;
  /** Later seasons that have not aired and stay unmonitored, since nobody asked. */
  skipped: number[];
  /** Every season that Sonarr has now. */
  known: KnownSeason[];
  /** Whether TheTVDB no longer has the series. */
  isGone: boolean;
  monitorNewItems: SonarrEditableSeries["monitorNewItems"];
}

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
   * The series is added if it isn't in Sonarr yet. Only what `choice` asks for
   * is changed, and nothing is ever unmonitored.
   */
  addSeasons(tvdbId: number, choice: SeasonChoice): Promise<SeasonsAdded> {
    return this.inTurn(tvdbId, async () => {
      const existing = await this.findSeries(tvdbId);
      if (existing) return this.addToSeries(existing, choice);
      if (choice.onlyExisting) {
        throw notInLibrary("The series");
      }
      return this.addSeriesWithSeasons(tvdbId, choice);
    });
  }

  /**
   * Make one change to a series at a time: it is read, changed and written as a
   * whole, so two changes at once would undo each other.
   */
  private inTurn<T>(tvdbId: number, change: () => Promise<T>): Promise<T> {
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

  /** Get what the user should know before a series is removed. */
  async getSeries(tvdbId: number): Promise<SeriesInSonarr> {
    const series = await this.findRemovable(tvdbId);
    if (!series) {
      throw new HttpError(404, "The series is not in Sonarr.", { code: "series-not-in-library" });
    }
    const { title, seasons, statistics } = series;
    return {
      tvdbId,
      title,
      seasonCount: seasons?.filter(({ seasonNumber }) => seasonNumber > 0).length ?? null,
      fileCount: statistics?.episodeFileCount ?? null,
      sizeOnDisk: statistics?.sizeOnDisk ?? null,
    };
  }

  /** Remove a whole series from Sonarr, so that it can be added again. */
  removeSeries(tvdbId: number, deleteFiles: boolean): Promise<SeriesRemoved> {
    return this.inTurn(tvdbId, async () => {
      const series = await this.findRemovable(tvdbId);
      if (!series) return alreadyGone(tvdbId);
      const { id, title } = series;
      let failure: UpstreamError | undefined;
      try {
        await this.client.request(
          `/series/${id}?deleteFiles=${deleteFiles}&addImportListExclusion=false`,
          { method: "DELETE", repeatable: false }
        );
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        if (error.upstreamStatus === 400) throw this.refused("to remove the series", failuresIn(error.body));
        if (isRefusal(error)) explain(error);
        failure = error;
      }

      // The library tells more than the answer, which can be lost or empty.
      if (await this.isStillThere(tvdbId, title, failure)) throw notRemoved(title, deleteFiles, failure);
      if (failure?.upstreamStatus === 404) return alreadyGone(tvdbId);
      const isLost = failure !== undefined && failure.kind !== "invalid-response";
      const files = !deleteFiles ? "kept" : isLost ? "unknown" : "deleting";
      return { outcome: "removed", tvdbId, title, files, message: describeRemoval(title, files) };
    });
  }

  private async isStillThere(tvdbId: number, title: string, failure?: UpstreamError): Promise<boolean> {
    try {
      return (await this.findRemovable(tvdbId)) !== undefined;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      const { kind, message } = failure ?? error;
      throw new UpstreamError(
        "Sonarr",
        kind,
        `${message} It could not be checked whether ${title} was removed, so check Sonarr before trying again.`,
        OUTCOME_UNKNOWN
      );
    }
  }

  /**
   * Find the one series that would be removed. Unlike `findSeries`, this never
   * picks one from a longer reply: anything unexpected is an error.
   */
  private async findRemovable(tvdbId: number): Promise<SonarrRemovableSeries | undefined> {
    const reply = await this.client.request(`/series?tvdbId=${tvdbId}`).catch(explain);
    const { data } = sonarrRemovableSeriesSchema.safeParse(reply);
    const series = data?.at(0);
    if (!data || (series && series.tvdbId !== tvdbId)) throw unexpectedReply();
    return series;
  }

  private async addSeriesWithSeasons(
    tvdbId: number,
    choice: SeasonChoice
  ): Promise<SeasonsAdded> {
    this.requireProfile();
    const series = await this.lookUp(tvdbId);
    const { title } = series;
    const known = this.client.parse(sonarrSeasonSchema.array(), series.seasons ?? []);
    const isListed = choice.all || hasSeason(known, choice.season);
    if (!isListed && !(choice.waitForSeason && canAppear(choice))) {
      throw seasonNotListed(title, known, choice);
    }
    // Specials are often a movie or an OVA, which is no reason to follow the series.
    const laterSeasons = choice.laterSeasons ?? (choice.all || choice.season > 0);

    // Every season that Sonarr knows is sent, because it decides by itself
    // about the ones that are left out.
    const seasons = known.map((season) => ({
      ...season,
      monitored: isChosen(season, choice),
    }));
    const unrelated = await this.getLibraryUpdates();
    const posted = await this.postSeries(tvdbId, series, {
      seasons,
      // This includes the chosen season if it isn't there yet; Sonarr would
      // forget it if it was sent.
      monitorNewItems: laterSeasons ? "all" : "none",
    });

    const chosen = seasons.filter((season) => season.monitored).map(toNumber);
    const settled = await this.settleNewSeries(tvdbId, { ...choice, laterSeasons }, unrelated);
    const added = sortNumbers([...chosen, ...(settled?.chosen ?? []), ...(settled?.later ?? [])]);
    const monitorNewItems = readMonitorNewItems(
      settled ? settled.monitorNewItems : sonarrEditableSeriesSchema.safeParse(posted).data?.monitorNewItems
    );
    const released = settled?.released ?? null;
    const hasIt = settled?.isListed ?? isListed;
    return {
      outcome: hasIt ? "added" : "waiting",
      tvdbId,
      title,
      seasons: added,
      knownSeasons:
        settled?.known ?? seasons.map(({ seasonNumber, monitored }) => ({ season: seasonNumber, monitored })),
      searching: [...chosen, ...(settled?.chosen ?? [])].length > 0 && !settled?.isSearchMissing,
      monitorNewItems,
      releasedLaterSeasons: released,
      offerLaterSeasons: !settled && laterSeasons && !choice.all,
      message: sentences(
        choice.all || hasIt
          ? `Added ${title} to Sonarr with ${choice.all ? "all of its seasons" : nameSeasons([choice.season])}.`
          : `Added ${title} to Sonarr. It doesn't have ${nameSeasons([choice.season])} yet.`,
        describeUpcoming(settled?.later ?? []),
        describeLater(monitorNewItems, released),
        settled
          ? settled.isSearchMissing
            ? SEARCH_MISSING
            : undefined
          : "Its seasons could not be checked, so some may not be monitored. To finish that, add it again later" +
              (laterSeasons && !choice.all ? ", together with later seasons." : ".")
      ),
    };
  }

  /**
   * Look at a series once Sonarr has finished adding it. Only then are its
   * episodes known, and which later seasons have aired. It also restores the
   * chosen seasons: Sonarr unmonitors a season that has no episodes yet.
   *
   * @param unrelated Updates that don't include the series.
   * @returns Undefined if that failed. The series is in Sonarr all the same.
   */
  private async settleNewSeries(
    tvdbId: number,
    choice: SeasonChoice,
    unrelated: Set<number>
  ): Promise<(Changes & { isSearchMissing: boolean }) | undefined> {
    try {
      const series = await this.findSeries(tvdbId);
      if (!series) return undefined;
      const known = series.seasons.map(toNumber);
      const changes = await this.applyChoice(series, choice, known, unrelated);
      return { ...changes, isSearchMissing: !(await this.searchSeasons(series.id, changes.chosen)) };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      console.warn(`Could not check a series that was just added: ${error.message}`);
      return undefined;
    }
  }

  /** Add seasons to a series that is in Sonarr already. */
  private async addToSeries(
    series: SonarrEditableSeries,
    choice: SeasonChoice
  ): Promise<SeasonsAdded> {
    const { tvdbId, title } = series;
    requireMonitored(series);
    // Sonarr updates a series that has ended only once in 30 days, so it may
    // lack seasons. A lookup doesn't tell, since it returns the same copy. Also
    // update it before Sonarr is told to monitor new seasons: otherwise it would
    // take old ones that it had missed for new.
    if (choice.all || choice.laterSeasons || !hasSeason(series.seasons, choice.season)) {
      await this.waitUntilIdle(series);
      await this.refresh(series);
    }
    const changes = await this.applyChoice(series, choice, series.seasons.map(toNumber));
    const monitorNewItems = readMonitorNewItems(changes.monitorNewItems);
    const targets = choice.searchAgain ? changes.monitoredChosen : changes.chosen;
    const searching = targets.length > 0 && (await this.searchSeasons(series.id, targets));

    const result = {
      tvdbId,
      title,
      seasons: sortNumbers([...changes.chosen, ...changes.later, ...changes.found]),
      knownSeasons: changes.known,
      searching,
      monitorNewItems,
      releasedLaterSeasons: changes.released,
      offerLaterSeasons: changes.skipped.length > 0,
    };
    const what = choice.all ? "every season" : nameSeasons([choice.season]);
    const details = [
      describeUpcoming(changes.later),
      changes.found.length > 0
        ? `Sonarr has just learned of ${nameSeasons(changes.found)} and monitors ${changes.found.length > 1 ? "them" : "it"} too, as it is set to.`
        : undefined,
      changes.isGone
        ? "TheTVDB no longer has this series, so Sonarr won't learn of new seasons."
        : describeLater(monitorNewItems, changes.released),
      changes.skipped.length > 0
        ? `Not monitored, although not aired yet: ${nameSeasons(changes.skipped)}. To change that, also add later seasons.`
        : undefined,
      targets.length > 0 && !searching ? SEARCH_MISSING : undefined,
    ];
    if (!changes.isListed) {
      return {
        ...result,
        outcome: "waiting",
        message: sentences(`Sonarr doesn't have ${what} of ${title} yet.`, ...details),
      };
    }
    if (changes.chosen.length > 0) {
      return {
        ...result,
        outcome: "seasons-added",
        message: sentences(`Sonarr now also monitors ${nameSeasons(changes.chosen)} of ${title}.`, ...details),
      };
    }
    return {
      ...result,
      outcome: result.seasons.length > 0 || changes.isFollowed ? "later-seasons-added" : "unchanged",
      message: sentences(
        `Sonarr already monitors ${what} of ${title}${searching ? ", and searches for it again" : ""}.`,
        ...details
      ),
    };
  }

  /**
   * Make a series in Sonarr match the choice, and check that it stays that way.
   * An update that Sonarr was doing in the meantime would undo the change.
   *
   * @param before The seasons that Sonarr had before it was updated.
   * @param unrelated Updates that don't include the series.
   */
  private async applyChoice(
    { id, tvdbId, title }: SonarrEditableSeries,
    choice: SeasonChoice,
    before: number[],
    unrelated = new Set<number>()
  ): Promise<Changes> {
    const chosen = new Set<number>();
    const later = new Set<number>();
    let isFollowed = false;
    let updates = await this.waitUntilIdle({ id, title }, unrelated);
    for (let attempt = 1; ; attempt++) {
      const series = await this.findSeries(tvdbId);
      if (series?.id !== id) throw notInLibrary(title);
      // Left behind if Sonarr was restarted before it had finished adding.
      if (series.addOptions) throw busy(`Sonarr is still adding ${title}.`);
      requireMonitored(series);

      const follows = readMonitorNewItems(series.monitorNewItems) === "all";
      const isListed = choice.all || hasSeason(series.seasons, choice.season);
      const isGone = series.status === "deleted";
      if (!isListed) {
        if (isGone) throw seriesGone(title, series.seasons, choice);
        const canWait = canAppear(choice) && (follows || choice.laterSeasons === true);
        if (!choice.waitForSeason || !canWait) throw seasonNotListed(title, series.seasons, choice);
      }
      const { upcoming, released }: { upcoming: number[]; released: number[] | null } =
        !choice.all && (choice.laterSeasons ?? (follows && choice.season > 0))
          ? sortLaterSeasons(
              choice.season,
              series.seasons,
              await this.getEpisodes(id),
              isGone || series.status === "ended"
            )
          : { upcoming: [], released: null };
      // Somebody may have unmonitored them on purpose, so only if that is asked for.
      const wanted = choice.laterSeasons ? upcoming : [];
      const isUnmonitored = (number: number) =>
        series.seasons.some((season) => season.seasonNumber === number && !season.monitored);

      const chosenSeasons = series.seasons.filter((season) => isChosen(season, choice)).map(toNumber);
      const unmonitored = [...chosenSeasons, ...wanted].filter(isUnmonitored);
      for (const number of chosenSeasons) {
        // Sonarr may have monitored a new season by itself, but nobody has searched for it.
        if (isUnmonitored(number) || !before.includes(number)) chosen.add(number);
      }
      for (const number of wanted.filter(isUnmonitored)) later.add(number);
      const found = series.seasons
        .filter((season) => season.monitored && !isChosen(season, choice))
        .map(toNumber)
        .filter((number) => !before.includes(number) && !later.has(number));

      const result = {
        isListed,
        isFollowed,
        chosen: [...chosen],
        later: sortNumbers([...later, ...found.filter((number) => upcoming.includes(number))]),
        found: found.filter((number) => !upcoming.includes(number)),
        monitoredChosen: chosenSeasons,
        released: released?.filter(isUnmonitored) ?? null,
        skipped: choice.laterSeasons ? [] : upcoming.filter(isUnmonitored),
        known: series.seasons.map((season) => ({
          season: season.seasonNumber,
          monitored: season.monitored || unmonitored.includes(season.seasonNumber),
        })),
        isGone,
        monitorNewItems: series.monitorNewItems,
      };
      const follow = choice.laterSeasons === true && !follows;
      if (unmonitored.length === 0 && !follow) return result;
      if (attempt > MAX_ATTEMPTS) {
        throw busy(`Updates in Sonarr keep undoing the change to ${title}, so nothing was searched for.`);
      }

      await this.saveSeries(series, unmonitored, follow);
      if (follow) {
        isFollowed = true;
        result.isFollowed = true;
        result.monitorNewItems = "all";
      }
      if (!(await this.hasNewUpdate(id, updates))) return result;
      updates = await this.waitUntilIdle({ id, title }, unrelated);
    }
  }

  private async getEpisodes(seriesId: number): Promise<SonarrEpisode[]> {
    const reply = await this.client.request(`/episode?seriesId=${seriesId}`).catch(explain);
    return this.client.parse(sonarrEpisodeSchema.array(), reply);
  }

  /** Get the recent updates from TheTVDB of the whole library, and those of a series. */
  private async getUpdates(seriesId?: number): Promise<SonarrCommand[]> {
    const reply = await this.client.request("/command").catch(explain);
    return this.client.parse(sonarrCommandSchema.array(), reply).filter(({ name, body }) => {
      if (name !== "RefreshSeries") return false;
      const ids = seriesIdsOf(body);
      return ids.length === 0 || (seriesId !== undefined && ids.includes(seriesId));
    });
  }

  /**
   * Get the updates of the whole library that are running. Sonarr takes the list
   * of series when one starts, so it does not include a series that is added
   * later. One that is still queued would.
   */
  private async getLibraryUpdates(): Promise<Set<number>> {
    try {
      const updates = await this.getUpdates();
      return new Set(updates.filter(({ status }) => status === "started").map(({ id }) => id));
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      // Only means that they are waited for.
      console.warn(`Could not see what Sonarr is doing: ${error.message}`);
      return new Set();
    }
  }

  /** Whether an update began since `known`. It may have undone what was changed. */
  private async hasNewUpdate(seriesId: number, known: Set<number>): Promise<boolean> {
    try {
      return (await this.getUpdates(seriesId)).some((update) => !known.has(update.id));
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      // Sonarr has confirmed the change, so it did not fail.
      console.warn(`Could not check whether Sonarr kept a change: ${error.message}`);
      return false;
    }
  }

  /**
   * Wait until Sonarr is not updating the series. It would write back the
   * seasons as they were when it started. Adding a series is such an update.
   *
   * @param unrelated Updates that need not be waited for.
   * @returns The ids of the updates that can't undo a change from now on.
   */
  private async waitUntilIdle(
    { id, title }: Pick<SonarrEditableSeries, "id" | "title">,
    unrelated = new Set<number>()
  ): Promise<Set<number>> {
    for (let polls = 0; ; polls++) {
      const updates = await this.getUpdates(id);
      const running = updates.filter((update) => isRunning(update) && !unrelated.has(update.id));
      if (running.length === 0) return new Set(updates.map((update) => update.id));
      if (polls === MAX_POLLS) {
        throw running.some(({ body }) => seriesIdsOf(body).length === 0)
          ? busy(
              "Sonarr is updating its whole library, which can take a while.",
              "Try again when it is done."
            )
          : busy(`Sonarr is still updating ${title}.`);
      }
      await sleep(this.pollMs);
    }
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
    for (let polls = 0; isRunning(command); polls++) {
      if (polls === MAX_POLLS) throw busy(`Sonarr is still updating ${title}.`);
      await sleep(this.pollMs);
      const reply: unknown = await this.client.request(`/command/${command.id}`).catch(explain);
      command = this.client.parse(sonarrCommandSchema, reply);
    }
    if (command.status !== "completed") {
      throw new UpstreamError(
        "Sonarr",
        "status",
        `Sonarr could not update ${title} from TheTVDB, so nothing was added. Try again later, or see Sonarr's log.`,
        { code: "update-failed" }
      );
    }
  }

  /** @param follow Whether to monitor new seasons as well, rather than keep the setting. */
  private async saveSeries(
    series: SonarrEditableSeries,
    numbers: number[],
    follow: boolean
  ): Promise<void> {
    // The whole series, exactly as it was read, except for what is asked for.
    // Anything that is missing would be reset.
    const reply: unknown = await this.client
      .request(`/series/${series.id}`, {
        method: "PUT",
        body: {
          ...series,
          ...(follow ? { monitorNewItems: "all" } : {}),
          seasons: series.seasons.map((season) =>
            numbers.includes(season.seasonNumber) ? { ...season, monitored: true } : season
          ),
        },
      })
      .catch((error: unknown) => this.explainFailedChange(error));
    const saved = sonarrEditableSeriesSchema.safeParse(reply).data;
    const isSaved = (number: number) =>
      saved?.seasons.some((season) => season.seasonNumber === number && season.monitored);
    const follows = readMonitorNewItems(saved?.monitorNewItems) === "all";
    if (saved?.id !== series.id || !numbers.every(isSaved) || (follow && !follows)) {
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
        `${error.message} The season may still be monitored now, but was not searched for. Check Sonarr before trying again.`,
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

/** Whether Sonarr, or something in front of it, has certainly not done what it was asked. */
function isRefusal({ kind, upstreamStatus = 0 }: UpstreamError): boolean {
  const isRedirect = upstreamStatus >= 300 && upstreamStatus < 400;
  return kind === "rate-limited" || upstreamStatus === 401 || upstreamStatus === 403 || isRedirect;
}

function alreadyGone(tvdbId: number): SeriesRemoved {
  return {
    outcome: "already-gone",
    tvdbId,
    title: null,
    files: "unknown",
    message:
      "The series is not in Sonarr any more. An earlier attempt may have removed it, and its files if they were to be deleted.",
  };
}

function describeRemoval(title: string, files: SeriesRemoved["files"]): string {
  switch (files) {
    case "kept":
      return `Removed ${title} from Sonarr. Its files were kept.`;
    case "deleting":
      return `Removed ${title} from Sonarr, which was told to delete its files too.`;
    case "unknown":
      return `${title} is gone from Sonarr, but Sonarr's answer was lost. So it is not known whether its files were deleted.`;
  }
}

/** The series is still in Sonarr after it was to be removed. */
function notRemoved(title: string, deleteFiles: boolean, failure?: UpstreamError): UpstreamError {
  // Sonarr may only have been too slow, and still do it.
  const isPending = failure !== undefined && failure.kind !== "invalid-response" && mayHaveArrived(failure);
  return new UpstreamError(
    "Sonarr",
    failure?.kind ?? "invalid-response",
    sentences(
      failure?.message,
      isPending
        ? `${title} is still in Sonarr, but may yet be removed${deleteFiles ? " and its files deleted" : ""}. Check Sonarr before trying again.`
        : `${title} is still in Sonarr.`
    ),
    isPending ? OUTCOME_UNKNOWN : {}
  );
}

function isChosen({ seasonNumber }: SonarrSeason, choice: SeasonChoice): boolean {
  return choice.all ? seasonNumber > 0 : seasonNumber === choice.season;
}

function hasSeason(seasons: SonarrSeason[], number: number): boolean {
  return seasons.some((season) => season.seasonNumber === number);
}

/** The series that an update is for. None means the whole library. */
const seriesIdsOf = (body: SonarrCommand["body"]) =>
  body?.seriesIds ?? (body?.seriesId ? [body.seriesId] : []);

const isRunning = ({ status }: SonarrCommand) => status === "queued" || status === "started";

const sortNumbers = (numbers: number[]) => [...new Set(numbers)].sort((a, b) => a - b);

const sentences = (...parts: (string | undefined)[]) =>
  parts.filter((part) => part !== undefined).join(" ");

const describeUpcoming = (seasons: number[]) =>
  seasons.length > 0
    ? `It also monitors ${nameSeasons(seasons)}, which ${seasons.length > 1 ? "have" : "has"} not aired yet.`
    : undefined;

/** Whether later seasons are monitored, and which of them the user may still want. */
function describeLater(monitorNewItems: MonitorNewItems, released: number[] | null): string {
  return sentences(
    monitorNewItems === "all"
      ? "Sonarr monitors every season that TheTVDB lists from now on."
      : "Later seasons are not followed: those that TheTVDB lists from now on are not monitored.",
    released && released.length > 0
      ? `Not added, since already released: ${nameSeasons(released)}.`
      : undefined
  );
}

/** Sonarr never monitors the specials by itself when they appear. */
function canAppear(choice: SeasonChoice & { all: false }): boolean {
  return choice.season > 0;
}

function requireMonitored(series: SonarrEditableSeries): void {
  if (series.monitored) return;
  throw new HttpError(
    409,
    `${series.title} is in Sonarr but not monitored, so Sonarr downloads nothing for it. ` +
      "Monitor the series in Sonarr first. That applies to all of its monitored seasons, so check them too.",
    { code: "series-unmonitored" }
  );
}

function busy(problem: string, advice = "Try again in a moment."): HttpError {
  return new HttpError(503, `${problem} ${advice}`, { code: "series-busy" });
}

const toNumber = ({ seasonNumber }: SonarrSeason) => seasonNumber;

/** Such as "season 2", "seasons 1, 2 and 3" or "the specials". */
function nameSeasons(numbers: number[]): string {
  if (numbers.length === 0) return "no seasons yet";
  if (numbers.length === 1) return numbers[0] === 0 ? "the specials" : `season ${numbers[0]}`;
  return `seasons ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

/** With `canWait`: whether it would succeed with `waitForSeason` and `laterSeasons`. */
function seasonNotListed(
  title: string,
  known: SonarrSeason[],
  choice: SeasonChoice & { all: false }
): HttpError {
  const problem = `Sonarr doesn't have ${nameSeasons([choice.season])} of ${title} yet`;
  return new HttpError(
    409,
    choice.waitForSeason && canAppear(choice)
      ? `${problem}, and is set not to monitor new seasons of it. To wait for it, also add later seasons.`
      : `${problem}.`,
    {
      code: "season-not-listed",
      details: { seasons: known.map(toNumber), canWait: canAppear(choice) },
    }
  );
}

function notInLibrary(what: string): HttpError {
  return new HttpError(409, `${what} is no longer in Sonarr.`, { code: "series-not-in-library" });
}

/** Waiting for the season would be in vain. */
function seriesGone(
  title: string,
  known: SonarrSeason[],
  choice: SeasonChoice & { all: false }
): HttpError {
  return new HttpError(
    409,
    `Sonarr doesn't have ${nameSeasons([choice.season])} of ${title}, and won't get it, ` +
      "because TheTVDB no longer has this series. It may be listed there under another ID.",
    { code: "season-not-listed", details: { seasons: known.map(toNumber), canWait: false } }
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
