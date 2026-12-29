import { computed, DestroyRef, inject, Injectable, signal } from "@angular/core";
import type { AddSeriesRequest, CorrectedShow, LibraryMovie, MovieAdded, SeasonsAdded } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { type ApiError, describeError, isOutcomeUnknown } from "../core/api-error";
import { Connections } from "../core/connections";
import { Notices } from "../core/notices";
import { type AddPlan, nameSeasons, usualPlan } from "./add-plans";
import { nameOf } from "./heading";
import { type InLibrary, missingFrom, seriesOf } from "./show-view";

/** Sonarr often has to update the series first. */
export const SLOW_MS = 10_000;

/** Codes of errors that are over soon. */
const PASSING = new Set(["series-busy", "update-failed"]);

/** Something that was added, and when. */
interface Change {
  /** See `AddShow.now`. */
  at: number;
}

interface ChangedSeries extends Change, Pick<SeasonsAdded, "knownSeasons" | "monitorNewItems"> {
  /** It was deleted in Sonarr. */
  isGone?: boolean;
}

interface ChangedMovie extends Change {
  movie: LibraryMovie;
}

/**
 * Adds shows to Sonarr and Radarr. It outlives the page, since adding takes a
 * while and the user may look at another season meanwhile.
 */
@Injectable({ providedIn: "root" })
export class AddShow {
  private readonly api = inject(Api);
  private readonly connections = inject(Connections);
  private readonly notices = inject(Notices);
  private readonly destroyRef = inject(DestroyRef);

  /** Keys of seasons and movies. Two shows can be seasons of the same series. */
  private readonly adding = signal<ReadonlySet<string>>(new Set());

  // What the libraries have by now, until a season is loaded that says so itself.
  private readonly series = signal<ReadonlyMap<number, ChangedSeries>>(new Map());
  private readonly movies = signal<ReadonlyMap<number, ChangedMovie>>(new Map());
  private time = 0;

  /** How often each series was removed here, which ends what was offered for it. */
  private readonly removals = new Map<number, number>();

  /** Whether any show is being added. */
  readonly isAdding = computed(() => this.adding().size > 0);

  /** Why a show can't be added now, or empty. */
  problemWith({ match }: CorrectedShow): string {
    return match.target?.kind === "movie"
      ? this.connections.radarrProblem()
      : this.connections.sonarrProblem();
  }

  /** `possible` also if the library has the series, but doesn't get this season of it. */
  stateOf(show: CorrectedShow): "impossible" | "possible" | "adding" | "in-library" {
    const { match } = show;
    const { target } = match;
    if (!target || (match.status !== "matched" && match.status !== "needs-review")) return "impossible";
    const key = target.kind === "movie" ? movieKey(target.tmdbId) : seasonKey(target.tvdbId, target.season);
    if (this.adding().has(key)) return "adding";
    const known = this.libraryOf(show);
    if (known.inLibrary && !missingFrom(known)) return "in-library";
    if (target.kind === "series") return "possible";
    // One that isn't monitored can only be changed in Radarr.
    return known.inLibrary || this.connections.isRadarrMissing() ? "impossible" : "possible";
  }

  /** What the library has of a show, also if that was added just now. */
  libraryOf({ match, inLibrary, librarySeason, libraryMovie }: CorrectedShow): InLibrary {
    const { target } = match;
    if (target?.kind === "movie") {
      const changed = this.movies().get(target.tmdbId);
      if (changed) return { match, inLibrary: true, librarySeason: null, libraryMovie: changed.movie };
    }
    const changed = target?.kind === "series" && this.series().get(target.tvdbId);
    if (!changed) return { match, inLibrary, librarySeason, libraryMovie };
    if (changed.isGone) return { match, inLibrary: false, librarySeason: null, libraryMovie: null };
    const { season } = target;
    if (season === null) {
      return { match, inLibrary: true, librarySeason: hasEverySeason(changed) ? "monitored" : null, libraryMovie: null };
    }
    const known = changed.knownSeasons.find((one) => one.season === season);
    // Sonarr never monitors the specials by itself.
    const isAwaited = changed.monitorNewItems === "all" && season !== 0;
    const missing = isAwaited ? "awaited" : "not-listed";
    const state = known ? (known.monitored ? "monitored" : "not-monitored") : missing;
    return { match, inLibrary: true, librarySeason: state, libraryMovie: null };
  }

  /** Whether its series was found to be gone from Sonarr since the season was loaded. */
  isGone({ match }: CorrectedShow): boolean {
    const series = seriesOf(match);
    return series !== undefined && this.series().get(series.tvdbId)?.isGone === true;
  }

  /** Why the series of a show can't be removed from Sonarr now, or empty. */
  removalProblem({ match }: CorrectedShow): string {
    const series = seriesOf(match);
    const isAdding = series !== undefined && [...this.adding()].some((key) => key.startsWith(seriesPrefix(series.tvdbId)));
    return this.connections.sonarrProblem() || (isAdding ? "Something of this series is being added at the moment." : "");
  }

  /** It was removed from Sonarr, so all of its shows can be added again. */
  forgetSeries(tvdbId: number): void {
    this.removals.set(tvdbId, this.removalsOf(tvdbId) + 1);
    this.rememberGone(tvdbId);
  }

  private removalsOf(tvdbId: number): number {
    return this.removals.get(tvdbId) ?? 0;
  }

  /** For `forgetUntil`. It only counts, so nothing happens at the same time. */
  now(): number {
    return ++this.time;
  }

  /** A season was loaded, which knows better what was added before that began. */
  forgetUntil(time: number): void {
    const forget = <K, V extends Change>(all: ReadonlyMap<K, V>) => new Map([...all].filter(([, { at }]) => at > time));
    this.series.update(forget);
    this.movies.update(forget);
  }

  /**
   * Have Sonarr look for a season that it waits for, and search for it if TheTVDB
   * has it now. A series that was deleted in Sonarr meanwhile stays so.
   */
  async lookAgain(show: CorrectedShow): Promise<void> {
    const series = seriesOf(show.match);
    if (!series || series.season === null || this.problemWith(show) || this.stateOf(show) !== "possible") return;
    const { tvdbId, season } = series;
    await this.addSeasons({ tvdbId, season, waitForSeason: true, onlyExisting: true }, nameOf(show), season);
  }

  /**
   * Add a show whose match is certain, or was confirmed by the user.
   *
   * @param plan Which seasons to add. If it is left out, this season and the
   * later ones; nothing happens if it isn't known which season that is.
   * @param isMatchSaved Its match was saved just now, which stays so if the
   * show can't be added.
   */
  async add(show: CorrectedShow, plan?: AddPlan, isMatchSaved = false): Promise<void> {
    const { target, status } = show.match;
    if (!target || status !== "matched") return;
    const title = nameOf(show);
    // The service can have become unavailable while the user was asked.
    const problem = this.problemWith(show);
    if (problem) {
      const saved = isMatchSaved ? "The match was saved, but " : "";
      this.notices.error(`${saved}“${title}” was not added. ${problem}`);
      return;
    }
    const state = this.stateOf(show);
    if (state === "in-library") {
      this.notices.info(`“${title}” is in ${target.kind === "movie" ? "Radarr" : "Sonarr"} already.`);
    }
    if (state !== "possible") return;
    if (target.kind === "movie") {
      await this.addMovie(target.tmdbId, title);
      return;
    }
    const { tvdbId, season } = target;
    const request = (plan ?? usualPlan(season))?.request;
    if (request) await this.addSeasons({ ...request, tvdbId }, title, season);
  }

  private async addMovie(tmdbId: number, title: string): Promise<void> {
    const key = movieKey(tmdbId);
    let result: MovieAdded;
    try {
      result = await this.during([key], "Radarr", title, () =>
        firstValueFrom(this.api.addMovie({ tmdbId }))
      );
    } catch (error) {
      const problem = describeError(error);
      if (problem.code === "movie-exists") this.rememberMovie(tmdbId, "monitored");
      if (problem.code === "movie-unmonitored") this.rememberMovie(tmdbId, "not-monitored");
      this.explain(problem, `“${title}”`, "Radarr");
      return;
    }
    this.rememberMovie(tmdbId, "monitored");
    this.notices.info(result.message);
  }

  /** @param season What the show is, which can differ from what is requested. */
  private async addSeasons(request: AddSeriesRequest, title: string, season: number | null): Promise<void> {
    const { tvdbId } = request;
    const key = seasonKey(tvdbId, season);
    const again = (changes: Partial<AddSeriesRequest>) =>
      this.addSeasons({ ...request, ...changes }, title, season);
    const removals = this.removalsOf(tvdbId);
    // Otherwise, an offer from before would add the series again.
    const isCurrent = () => this.removalsOf(tvdbId) === removals;
    const isMissing = () => isCurrent() && !this.has(tvdbId, season);
    let result: SeasonsAdded;
    try {
      result = await this.during([key], "Sonarr", title, () => firstValueFrom(this.api.addSeries(request)));
    } catch (error) {
      const problem = describeError(error);
      const message = `“${title}” was not added. ${problem.message}`;
      if (problem.code === "season-not-listed" && problem.details?.["canWait"] === true) {
        // Sonarr can't wait for just one season.
        const isMore = request.laterSeasons === false;
        const more = " To wait for it, Sonarr has to get every season that TheTVDB lists from now on.";
        const action = isMore ? "Wait, and get later seasons" : "Wait for it";
        if (await this.notices.offer(isMore ? message + more : message, action, isMissing)) {
          await again({ waitForSeason: true, laterSeasons: true });
        }
      } else if (problem.code !== undefined && PASSING.has(problem.code)) {
        if (await this.notices.offer(message, "Try again", isMissing)) await again({});
      } else {
        if (problem.code === "series-not-in-library") this.rememberGone(tvdbId);
        this.explain(problem, `“${title}”`, "Sonarr");
      }
      return;
    }

    this.rememberSeries(tvdbId, result);
    const { message, releasedLaterSeasons: released, offerLaterSeasons } = result;
    if (released && released.length > 0 && request.laterSeasons) {
      const what = released.length > 3 ? `${released.length} more seasons` : nameSeasons(released);
      const isOpen = () => isCurrent() && released.some((one) => !this.has(tvdbId, one));
      if (await this.notices.offer(message, `Add ${what}`, isOpen)) await this.addReleased(tvdbId, released, title);
    } else if (offerLaterSeasons && !request.allSeasons) {
      if (await this.notices.offer(message, "Add later seasons", isCurrent)) await again({ laterSeasons: true });
    } else {
      this.notices.info(message);
    }
  }

  /** One by one, since adding all of them would include the earlier ones. */
  private async addReleased(tvdbId: number, seasons: number[], title: string): Promise<void> {
    let current = seasons[0];
    try {
      await this.during(seasons.map((season) => seasonKey(tvdbId, season)), "Sonarr", title, async () => {
        for (const season of seasons) {
          current = season;
          const result = await firstValueFrom(this.api.addSeries({ tvdbId, season, laterSeasons: true }));
          this.rememberSeries(tvdbId, result);
        }
      });
      this.notices.info(`Sonarr now also has ${nameSeasons(seasons)} of “${title}”.`);
    } catch (error) {
      this.explain(describeError(error), `${nameSeasons([current])} of “${title}”`, "Sonarr");
    }
  }

  /** Show that something is being added for as long as the work takes. */
  private async during<T>(
    keys: string[],
    service: "Sonarr" | "Radarr",
    title: string,
    work: () => Promise<T>
  ): Promise<T> {
    this.adding.update((all) => new Set([...all, ...keys]));
    const timer = setTimeout(() => {
      this.notices.info(`${service} is still working on “${title}”. That can take a minute or more.`);
    }, SLOW_MS);
    const forget = this.destroyRef.onDestroy(() => clearTimeout(timer));
    try {
      return await work();
    } finally {
      clearTimeout(timer);
      forget();
      this.adding.update((all) => new Set([...all].filter((key) => !keys.includes(key))));
    }
  }

  /** @param what What was to be added. */
  private explain(problem: ApiError, what: string, service: "Sonarr" | "Radarr"): void {
    const { status, message } = problem;
    if (isOutcomeUnknown(problem)) {
      // The server's own message says what to do next.
      const advice = problem.isFromServer ? "" : ` Check ${service} before trying again.`;
      this.notices.error(`It is not known whether ${what} was added. ${message}${advice}`);
    } else if (status !== 401) {
      // With 401, the sign-in page has already opened.
      this.notices.error(`${what[0].toUpperCase()}${what.slice(1)} was not added. ${message}`);
    }
    // The service may be the problem, which then concerns the other shows too.
    if (status === 0 || status >= 500) void this.connections.load(true);
  }

  /** Whether Sonarr has got a season since it was offered. */
  private has(tvdbId: number, season: number | null): boolean {
    const changed = this.series().get(tvdbId);
    if (!changed) return false;
    if (season === null) return hasEverySeason(changed);
    return changed.knownSeasons.some((one) => one.season === season && one.monitored);
  }

  private rememberSeries(tvdbId: number, { knownSeasons, monitorNewItems }: SeasonsAdded): void {
    this.series.update((all) => new Map([...all, [tvdbId, { knownSeasons, monitorNewItems, at: this.now() }]]));
  }

  private rememberGone(tvdbId: number): void {
    const gone: ChangedSeries = { isGone: true, knownSeasons: [], monitorNewItems: "none", at: this.now() };
    this.series.update((all) => new Map([...all, [tvdbId, gone]]));
  }

  private rememberMovie(tmdbId: number, movie: LibraryMovie): void {
    this.movies.update((all) => new Map([...all, [tmdbId, { movie, at: this.now() }]]));
  }
}

/** As the server says it of a season that isn't known. */
function hasEverySeason({ knownSeasons, monitorNewItems }: ChangedSeries): boolean {
  const regular = knownSeasons.filter(({ season }) => season > 0);
  return regular.length > 0 && regular.every(({ monitored }) => monitored) && monitorNewItems === "all";
}

const movieKey = (tmdbId: number) => `movie-${tmdbId}`;
const seriesPrefix = (tvdbId: number) => `series-${tvdbId}-`;
const seasonKey = (tvdbId: number, season: number | null) => `${seriesPrefix(tvdbId)}${season ?? "unknown"}`;
