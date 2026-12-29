// What the user can do about a match: look at the alternatives, choose one,
// and go back to the automatic match.
import { HttpError, UpstreamError } from "../errors";
import {
  type AnichartMedia,
  type BlockedBy,
  type CandidatesResult,
  type CandidateSearch,
  type CorrectedShow,
  Format,
  type MatchChange,
  type MatchDecision,
  type MatchOverride,
  type MatchCandidate,
  type MatchTarget,
  type PickerCandidate,
  type PickerMovie,
  type PickerSeries,
  type RestoredChoice,
  type SeriesCandidate,
  type PreviousDecision,
  type ShowMatch,
  type TVDBSeries,
  type TVDBSeriesDetails,
} from "../models";
import { airedSeasons } from "./airDates";
import type { AniList } from "./anichart";
import type { Blocks } from "./blocks";
import type { Matcher } from "./matcher";
import type { KeyValueStore, MatchOverrides } from "./repositories";
import { MoviePicker, Patience } from "./moviePicker";
import { type Radarr, radarrNotConfigured } from "./radarr";
import { descriptionOf, toDescription } from "./descriptions";
import { Recent } from "./recent";
import { type LibraryIds, readMovies, readSeries, toShowResult } from "./schedule";
import { SharedWork } from "./sharedWork";
import { ShowLookup } from "./showLookup";
import {
  fromDetails,
  fromSearch,
  scoreSeries,
  type SeriesFacts,
  type ShowFacts,
} from "./scoring";
import type { Sonarr } from "./sonarr";
import type { TVDB } from "./tvdb";
import { compareTitles } from "./titles";
import { parseQuery, type Query, type SeriesReference } from "./tvdbLink";

/** Results of a search that are shown, with their seasons and posters. */
export const MAX_RESULTS = 8;
/** How long what TheTVDB said about a series is used again. */
const SERIES_LIFETIME_MS = 10 * 60 * 1000;
const MAX_CACHED_SERIES = 100;
/**
 * If Radarr hangs, what comes after that still gets a short time, in case it is
 * back.
 */
const PATIENCE = { total: 20_000, least: 3_000 };
/** The library is only a detail, so a slow Sonarr or Radarr is not waited for for long. */
const LIBRARY_WAIT_MS = 1500;

export interface CorrectionServices {
  anilist: AniList;
  tvdb: TVDB;
  matcher: Matcher;
  overrides: MatchOverrides;
  blocks: Blocks;
  sonarr: Sonarr;
  /** Undefined if it is not set up. */
  radarr?: Radarr;
  /** Where the stored seasons are, which have the shows. */
  kv: KeyValueStore;
  /** How long to wait for the library. */
  libraryWaitMs?: number;
  /** How long one request may wait for Radarr, and at least for each lookup. */
  patienceMs?: { total: number; least: number };
}

type SeriesTarget = Extract<MatchTarget, { kind: "series" }>;
type Series = { facts: SeriesFacts; picker: Omit<PickerSeries, "inLibrary"> };

export class Corrections {
  /** What TheTVDB said about a series, for the pickers only. */
  private readonly known = new Recent<TVDBSeriesDetails | undefined>(
    SERIES_LIFETIME_MS,
    MAX_CACHED_SERIES
  );
  private readonly looking = new SharedWork<TVDBSeriesDetails | undefined>();
  private readonly editing = new Map<number, Promise<unknown>>();
  private readonly shows: ShowLookup;
  private readonly movies: MoviePicker;

  constructor(private readonly services: CorrectionServices) {
    this.shows = new ShowLookup(services.anilist, services.kv);
    this.movies = new MoviePicker(services.radarr);
  }

  /**
   * The current match, the alternatives that the matcher found, and what a
   * search finds.
   *
   * @param query A title, an id, or the address of a page of TheTVDB or TMDB.
   * @throws HttpError 404 if AniList has no such show, 501 for a search for a
   * movie without Radarr, and an UpstreamError if a search can't be done.
   */
  async getCandidates(
    anilistId: number,
    query: string | undefined,
    signal: AbortSignal
  ): Promise<CandidatesResult> {
    // Before anything is looked up.
    const parsed = query === undefined ? undefined : parseQuery(query);
    if (query !== undefined && !parsed) {
      throw new HttpError(400, "Only addresses of series on thetvdb.com and of movies on themoviedb.org can be used.");
    }
    const media = await this.getMedia(anilistId, signal);
    this.services.tvdb.allowLogin();
    const patience = this.patience(signal);
    const kind = kindOf(media);
    // A movie can still be given a series by its id or address, like PUT allows.
    const needsRadarr =
      (kind === "movie" && parsed?.type === "text") ||
      (parsed?.type === "reference" && parsed.reference.type === "movie");
    if (needsRadarr && !this.services.radarr) {
      throw radarrNotConfigured("Movies can't be searched for");
    }
    const [current, library] = await Promise.all([
      this.services.matcher.matchAll([media], signal),
      this.library(),
    ]).then(([matches, known]) => [matches[0], known] as const);

    // What the user chose says nothing about what else the show may be.
    const isChosen = current.status !== "error" && current.method === "override";
    const automatic = isChosen ? await this.services.matcher.automatic(media, signal) : current;
    const stored = automatic.status === "error" ? [] : automatic.candidates;
    const [candidates, { series, movie }, restores] = await Promise.all([
      this.enrich(stored, library, patience),
      this.describeTarget(current.target, stored, library, patience),
      current.status === "hidden"
        ? this.restoredChoice(current.restores, stored, library, patience)
        : null,
    ]);
    const title = (series ?? movie)?.title;
    const search =
      query === undefined || !parsed
        ? null
        : await this.search(query, parsed, media, library, patience);
    return {
      anilistId,
      kind,
      current:
        title !== undefined && "title" in current && current.title === null
          ? { ...current, title }
          : current,
      currentSeries: series,
      currentMovie: movie,
      restores,
      candidates,
      search,
    };
  }

  private patience(signal: AbortSignal): Patience {
    const { total, least } = this.services.patienceMs ?? PATIENCE;
    return new Patience(signal, total, least);
  }

  private async pickerOf(
    target: MatchTarget | null,
    library: LibraryIds,
    signal: AbortSignal
  ): Promise<PickerSeries | null> {
    if (target?.kind !== "series") return null;
    try {
      const series = await this.lookUp(target.tvdbId, signal);
      return series ? withLibrary(series.picker, library) : null;
    } catch (error) {
      // The rest is still useful without the details.
      if (!(error instanceof UpstreamError) || signal.aborted) throw error;
      return null;
    }
  }

  /** @param candidates May have the target, if it can't be looked up. */
  private async describeTarget(
    target: MatchTarget | null,
    candidates: MatchCandidate[],
    library: LibraryIds,
    patience: Patience
  ): Promise<{ series: PickerSeries | null; movie: PickerMovie | null }> {
    if (target?.kind !== "movie") {
      return { series: await this.pickerOf(target, library, patience.signal), movie: null };
    }
    const { tmdbId } = target;
    const known = candidates.find((one) => one.target.kind === "movie" && one.target.tmdbId === tmdbId);
    return { series: null, movie: await this.movies.describe(tmdbId, known, library, patience) };
  }

  private async restoredChoice(
    previous: PreviousDecision | null,
    candidates: MatchCandidate[],
    library: LibraryIds,
    patience: Patience
  ): Promise<RestoredChoice | null> {
    if (!previous) return null;
    if (previous.state === "not-listed") return previous;
    return { ...previous, ...(await this.describeTarget(previous.target, candidates, library, patience)) };
  }

  /**
   * Save a decision after checking it, and give the show as it is listed now.
   *
   * @throws HttpError 404 if there is no such show or series, 409 if there is
   * nothing to show again, 422 if the series has no such season, and an
   * UpstreamError if TheTVDB or Radarr can't say whether the target exists.
   */
  async change(
    anilistId: number,
    change: MatchChange,
    signal: AbortSignal,
    { unlessDecided = false } = {}
  ): Promise<CorrectedShow> {
    const shown = await this.exclusively(anilistId, async () => {
      const media = await this.getMedia(anilistId, signal);
      // Someone has decided it since the page was loaded, so that stays.
      const current = this.services.overrides.get(anilistId);
      if (unlessDecided && current && !isSeasonFor(current, change)) return this.show(media, signal);
      const decision = await this.decide(media, change, signal, unlessDecided);
      if (decision === "automatic") this.services.overrides.delete(anilistId);
      else this.services.overrides.set(anilistId, decision);
      return this.show(media, signal);
    });
    // Another edit does not wait for the library.
    return toShowResult(shown, await this.library());
  }

  /** Go back to matching automatically. @returns The show with its new match. */
  async reset(anilistId: number, signal: AbortSignal): Promise<CorrectedShow> {
    const shown = await this.exclusively(anilistId, async () => {
      const media = await this.getMedia(anilistId, signal);
      this.services.overrides.delete(anilistId);
      return this.show(media, signal);
    });
    return toShowResult(shown, await this.library());
  }

  private async decide(
    media: AnichartMedia,
    change: MatchChange,
    signal: AbortSignal,
    isAccepted: boolean
  ): Promise<MatchDecision | "automatic"> {
    const { overrides } = this.services;
    const kind = kindOf(media);
    const current = overrides.get(media.id);
    switch (change.state) {
      case "matched": {
        const known = (await this.services.matcher.found(media)).find(({ target }) => isMatchedTo(target, change));
        if (known) {
          // It was checked when it was found, so this doesn't need TheTVDB or Radarr.
          // The description may be missing, and is looked up later.
          const { target, title } = known;
          if (!overrides.texts.get(target)) overrides.texts.save(target, { title }, 0);
          if (target.kind === "series") {
            if (!isAccepted) await this.decline(media, target);
            if (target.season === null) this.services.matcher.postponeSeason(media, target);
          }
          return { state: "matched", target };
        }
        this.services.tvdb.allowLogin();
        if (change.kind === "movie") {
          const target = { kind: "movie" as const, tmdbId: change.tmdbId };
          const movie = await this.movies.check(change.tmdbId, this.patience(signal));
          const title = movie?.title ?? (await this.movieTitle(media, change.tmdbId, signal));
          const description = movie
            ? toDescription(movie.overview)
            : overrides.texts.get(target)?.description;
          if (title !== undefined) overrides.texts.save(target, { title, description });
          return { state: "matched", target };
        }
        const details = await this.check(change.tvdbId, change.season, signal);
        const target = { kind: "series" as const, tvdbId: change.tvdbId, season: change.season };
        const { title } = toSeries(details).facts;
        // Without the translations it may not be the English one, so it doesn't
        // replace the title from before, and is looked up again soon.
        if (details.translations) {
          overrides.texts.save(target, { title, description: descriptionOf(details) });
        } else if (!overrides.texts.get(target)) overrides.texts.save(target, { title }, 0);
        if (!isAccepted) await this.decline(media, target, details);
        return { state: "matched", target };
      }
      case "undo":
        if (!current) return "automatic";
        if (current.state !== "matched" || !isMatchedTo(current.target, change)) return current;
        return change.kind === "series" && change.keepSeries
          ? { state: "matched", target: { kind: "series", tvdbId: change.tvdbId, season: null } }
          : "automatic";
      case "not-listed":
        return { state: "not-listed", kind };
      case "hidden":
        // Hiding twice must not forget what was kept the first time.
        return current?.state === "hidden"
          ? current
          : { state: "hidden", kind, ...previousOf(current) };
      case "unhide":
        if (current?.state !== "hidden") throw new HttpError(409, "This show is not hidden.");
        if (current.previous?.state === "matched") {
          return { state: "matched", target: current.previous.target };
        }
        return current.previous ? { state: "not-listed", kind } : "automatic";
    }
  }

  /**
   * Remember which seasons of a series the show is not: those that it had, or
   * that were suggested, when the user chose that its season is not known. One
   * that is chosen after all is taken off again.
   */
  private async decline(media: AnichartMedia, { tvdbId, season }: SeriesTarget, details?: TVDBSeriesDetails): Promise<void> {
    const { matcher, overrides } = this.services;
    const before = overrides.getDeclined(media.id, tvdbId);
    if (season !== null) {
      if (before.includes(season)) overrides.setDeclined(media.id, tvdbId, before.filter((one) => one !== season));
      return;
    }
    const found = await matcher.found(media);
    const shown = [matcher.recall(media)?.target, ...found.map(({ target }) => target)].filter(
      (target) => target?.kind === "series" && target.tvdbId === tvdbId
    );
    // A search result, which the dialog has with a season too.
    if (shown.length === 0 && details) shown.push(rate(matcher.describe(media), toSeries(details).facts).target);
    const seasons = shown.flatMap((target) => (target?.kind === "series" ? (target.season ?? []) : []));
    if (seasons.length > 0) overrides.setDeclined(media.id, tvdbId, [...before, ...seasons]);
  }

  /** What the matcher calls the movie, if it is one that it found. */
  private async movieTitle(
    media: AnichartMedia,
    tmdbId: number,
    signal: AbortSignal
  ): Promise<string | undefined> {
    const match = await this.services.matcher.automatic(media, signal);
    if (match.status === "error") return undefined;
    return match.candidates.find(({ target }) => target.kind === "movie" && target.tmdbId === tmdbId)?.title;
  }

  /** Make sure that TheTVDB has the series and the season. */
  private async check(
    tvdbId: number,
    season: number | null,
    signal: AbortSignal
  ): Promise<TVDBSeriesDetails> {
    const details = await this.services.tvdb.getSeries(tvdbId, signal);
    if (!details) throw new HttpError(404, `TheTVDB has no series with the id ${tvdbId}.`);
    if (season === null) return details;
    const seasons = airedSeasons(details);
    if (!seasons.includes(season)) {
      const has = seasons.length > 0 ? `It has ${describeSeasons(seasons)}.` : "It has no seasons yet.";
      throw new HttpError(
        422,
        `The series ${tvdbId} has no season ${season} on TheTVDB. ${has} If the season is not known, send null as the season.`
      );
    }
    return details;
  }

  private async show(
    media: AnichartMedia,
    signal: AbortSignal
  ): Promise<{ media: AnichartMedia; match: ShowMatch; blockedBy: BlockedBy | null }> {
    const [match] = await this.services.matcher.matchAll([media], signal);
    // The new match may be a series that is blocked.
    const blockedBy = (await this.services.blocks.check([media], new Map([[media.id, match]]))).get(media.id) ?? null;
    return { media, match, blockedBy };
  }

  /** What the libraries have, as far as it is known soon enough. */
  private async library(): Promise<LibraryIds> {
    const { sonarr, radarr } = this.services;
    const [series, movies] = await Promise.all([
      this.soonEnough(readSeries(sonarr)),
      radarr && this.soonEnough(readMovies(radarr)),
    ]);
    return { series, movies };
  }

  private async soonEnough<T>(content: Promise<T>): Promise<T | undefined> {
    const { libraryWaitMs = LIBRARY_WAIT_MS } = this.services;
    const read = content.then(
      (all) => all,
      () => undefined
    );
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), libraryWaitMs);
    });
    try {
      return await Promise.race([read, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async getMedia(anilistId: number, signal: AbortSignal): Promise<AnichartMedia> {
    const media = await this.shows.get(anilistId, signal);
    if (!media) throw new HttpError(404, `AniList has no show with the id ${anilistId}.`);
    return media;
  }

  /** Edits of one show happen one after another, so the last one is what is saved. */
  private async exclusively<T>(anilistId: number, work: () => Promise<T>): Promise<T> {
    const before = this.editing.get(anilistId) ?? Promise.resolve();
    const done = before.catch(() => undefined).then(work);
    const tail = done.catch(() => undefined);
    this.editing.set(anilistId, tail);
    try {
      return await done;
    } finally {
      if (this.editing.get(anilistId) === tail) this.editing.delete(anilistId);
    }
  }

  private async search(
    query: string,
    parsed: Query,
    media: AnichartMedia,
    library: LibraryIds,
    patience: Patience
  ): Promise<CandidateSearch> {
    const show = this.services.matcher.describe(media);
    const isMovie = kindOf(media) === "movie";
    switch (parsed.type) {
      case "text": {
        if (isMovie) {
          const results = await this.movies.search(parsed.text, media, library, patience);
          const message = results.length === 0 ? "TMDB found no movie with this title." : null;
          return { query, type: "text", results: results.slice(0, MAX_RESULTS), message };
        }
        const results = await this.searchByText(parsed.text, show, library, patience.signal);
        const message = results.length === 0 ? "TheTVDB found no series with this title." : null;
        return { query, type: "text", results, message };
      }
      case "number": {
        // "86" is the id of a series and also the title of another.
        const idReference: SeriesReference = { type: "id", tvdbId: parsed.id };
        const searchMovies = isMovie && this.services.radarr;
        const [movie, series, byTitle] = await Promise.all([
          searchMovies ? this.movies.byId(parsed.id, media, library, patience) : [],
          this.byReference(idReference, show, library, patience.signal),
          isMovie
            ? searchMovies
              ? this.movies.search(parsed.text, media, library, patience)
              : []
            : this.searchByText(parsed.text, show, library, patience.signal),
        ]);
        const byId: PickerCandidate[] = [...movie, ...series.results];
        const results = [
          ...byId,
          ...byTitle.filter((one) => !byId.some((other) => isSameTarget(one.target, other.target))),
        ].slice(0, MAX_RESULTS);
        const message = results.length === 0 ? "Nothing was found with this id or title." : null;
        return { query, type: "number", results, message };
      }
      case "reference": {
        if (parsed.reference.type === "movie") {
          const results = await this.movies.byId(parsed.reference.tmdbId, media, library, patience);
          const message = results.length === 0 ? "TMDB has no such movie." : null;
          return { query, type: parsed.kind, results, message };
        }
        const { results, message } = await this.byReference(parsed.reference, show, library, patience.signal);
        return { query, type: parsed.kind, results, message };
      }
    }
  }

  private async byReference(
    reference: SeriesReference,
    show: ShowFacts,
    library: LibraryIds,
    signal: AbortSignal
  ): Promise<{ results: SeriesCandidate[]; message: string | null }> {
    const tvdbId = await this.resolve(reference, signal);
    const series = tvdbId === undefined ? undefined : await this.lookUp(tvdbId, signal);
    if (!series) return { results: [], message: "TheTVDB has no such series." };
    let message = reference.note ?? null;
    let season: number | undefined = reference.season;
    if (season !== undefined && !series.picker.seasons?.includes(season)) {
      message = `The series has no season ${season}.`;
      season = undefined;
    }
    const result = toCandidate(series.picker, { ...rate(show, series.facts), pinned: season }, library);
    return { results: [result], message };
  }

  private async resolve(reference: SeriesReference, signal: AbortSignal): Promise<number | undefined> {
    if (reference.type === "id") return reference.tvdbId;
    const found = await this.services.tvdb.getSeriesIdBySlug(reference.slug, signal);
    return found ?? reference.orId;
  }

  private async searchByText(
    text: string,
    show: ShowFacts,
    library: LibraryIds,
    signal: AbortSignal
  ): Promise<SeriesCandidate[]> {
    const found = await this.services.tvdb.searchSeries(text, undefined, signal);
    // The order of the results means little, so the best fits are looked at. But
    // the user may know better than the scores what the show is called.
    const ranked = found
      .map((series) => {
        const facts = fromSearch(series);
        return { series, isNamed: facts.names.some((name) => isNamedBy(text, name)), ...rate(show, facts) };
      })
      .sort((a, b) => Number(b.isNamed) - Number(a.isNamed) || b.confidence - a.confidence)
      .slice(0, MAX_RESULTS);
    const looked = await Promise.all(
      ranked.map(async ({ series, isNamed }) => {
        const details = await this.lookUp(series.tvdb_id, signal, series).catch(
          (error: unknown) => {
            // The search worked, so the result is shown with what it said.
            if (error instanceof UpstreamError && !signal.aborted) return "unavailable" as const;
            throw error;
          }
        );
        return { series, isNamed, details };
      })
    );
    const rated = looked.flatMap(({ series, isNamed, details }) => {
      // It has been deleted since the search was indexed.
      if (details === undefined) return [];
      return [
        details === "unavailable"
          ? { ...rate(show, fromSearch(series)), isNamed, basic: searchSeries(series) }
          : { ...rate(show, details.facts), isNamed, details },
      ];
    });
    return rated
      .sort((a, b) => Number(b.isNamed) - Number(a.isNamed) || b.confidence - a.confidence)
      .map((one) =>
        toCandidate("details" in one ? one.details.picker : one.basic, one, library)
      );
  }

  /** Add what a person needs to the candidates that are already rated. */
  private async enrich(
    candidates: MatchCandidate[],
    library: LibraryIds,
    patience: Patience
  ): Promise<PickerCandidate[]> {
    const result = await Promise.all(
      candidates.map(async (candidate) => {
        const { target } = candidate;
        if (target.kind === "movie") {
          return this.movies.enrich(candidate, target, library, patience);
        }
        let series: Series | undefined;
        try {
          series = await this.lookUp(target.tvdbId, patience.signal);
        } catch (error) {
          // Still worth showing: the matcher knew its name.
          if (!(error instanceof UpstreamError) || patience.signal.aborted) throw error;
          const known = { ...unknownSeries(target.tvdbId), title: candidate.title, year: candidate.year };
          return toCandidate(known, { ...candidate, target }, library);
        }
        return series && toCandidate(series.picker, { ...candidate, target }, library);
      })
    );
    return result.flatMap((one) => (one ? [one] : []));
  }

  /** @returns Undefined if TheTVDB has no such series. */
  private async lookUp(
    tvdbId: number,
    signal: AbortSignal,
    found?: TVDBSeries
  ): Promise<Series | undefined> {
    const details = await this.detailsOf(tvdbId, signal);
    return details && toSeries(details, found);
  }

  /**
   * Requests for the same series share one request, which goes on as long as
   * somebody waits for it. Only answers are kept, never failures.
   */
  private async detailsOf(tvdbId: number, signal: AbortSignal): Promise<TVDBSeriesDetails | undefined> {
    const cached = this.known.get(tvdbId);
    if (cached) return cached.value;
    const details = await this.looking.run(
      String(tvdbId),
      (shared) => this.services.tvdb.getSeries(tvdbId, shared),
      signal
    );
    this.known.set(tvdbId, details);
    return details;
  }
}

function isMatchedTo(
  target: MatchTarget,
  change: Extract<MatchChange, { state: "undo" | "matched" }>
): boolean {
  return change.kind === "movie"
    ? target.kind === "movie" && target.tmdbId === change.tmdbId
    : target.kind === "series" && target.tvdbId === change.tvdbId && target.season === change.season;
}

/** Whether a change only adds the season to a series that the user chose without one. */
function isSeasonFor(current: MatchOverride, change: MatchChange): boolean {
  if (current.state !== "matched" || current.target.kind !== "series" || current.target.season !== null) return false;
  return change.state === "matched" && change.kind === "series" && change.tvdbId === current.target.tvdbId;
}

function isSameTarget(a: MatchTarget, b: MatchTarget): boolean {
  return a.kind === "series"
    ? b.kind === "series" && a.tvdbId === b.tvdbId
    : b.kind === "movie" && a.tmdbId === b.tmdbId;
}

/** What to keep of the decision that is replaced by hiding. */
function previousOf(current: MatchOverride | undefined): { previous?: PreviousDecision } {
  if (current?.state === "matched") {
    return { previous: { state: "matched", target: current.target } };
  }
  return current?.state === "not-listed" ? { previous: { state: "not-listed" } } : {};
}

function withLibrary(series: Omit<PickerSeries, "inLibrary">, library: LibraryIds): PickerSeries {
  return { ...series, inLibrary: library.series?.has(series.tvdbId) ?? null };
}

export function kindOf(media: Pick<AnichartMedia, "format">): "series" | "movie" {
  return media.format === Format.MOVIE ? "movie" : "series";
}

function describeSeasons(seasons: number[]): string {
  const regular = seasons.filter((number) => number > 0);
  const specials = seasons.includes(0) ? " and specials" : "";
  if (regular.length === 0) return "only specials";
  return `season${regular.length > 1 ? "s" : ""} ${regular.join(", ")}${specials}`;
}

/** Whether a text is a title, or how it begins. */
function isNamedBy(text: string, title: string): boolean {
  const { score, prefix } = compareTitles(text, title);
  return score === 1 || prefix === "ours";
}

function rate(show: ShowFacts, series: SeriesFacts) {
  const { target, confidence, reasons } = scoreSeries(show, series);
  const season = target.kind === "series" ? target.season : null;
  return { target: { kind: "series" as const, tvdbId: series.tvdbId, season }, confidence, reasons };
}

function toCandidate(
  series: Omit<PickerSeries, "inLibrary">,
  rated: { target: SeriesTarget; confidence: number; reasons: string[]; pinned?: number },
  library: LibraryIds
): SeriesCandidate {
  const season = rated.pinned ?? rated.target.season;
  return {
    ...withLibrary(series, library),
    target: { kind: "series", tvdbId: series.tvdbId, season },
    confidence: rated.confidence,
    reasons: rated.pinned === undefined ? rated.reasons : [`You named season ${rated.pinned}.`, ...rated.reasons],
  };
}

function link(tvdbId: number): string {
  return `https://thetvdb.com/dereferrer/series/${tvdbId}`;
}

/** Only addresses that are safe to show as a picture. */
function imageOf(address: string | null | undefined): string | null {
  return address?.startsWith("https://") ? address : null;
}

function toYear(year: string | null | undefined, fallback?: number): number | null {
  const number = Number(year);
  return Number.isInteger(number) && number > 0 ? number : (fallback ?? null);
}

function toSeries(details: TVDBSeriesDetails, found?: TVDBSeries): Series {
  const facts = fromDetails(details, found && fromSearch(found));
  return {
    facts,
    picker: {
      kind: "series",
      tvdbId: details.id,
      title: facts.title,
      year: toYear(details.year, facts.year),
      image: imageOf(details.image ?? found?.image_url),
      status: details.status?.name ?? found?.status ?? null,
      link: link(details.id),
      seasons: airedSeasons(details),
    },
  };
}

function searchSeries(series: TVDBSeries): Omit<PickerSeries, "inLibrary"> {
  const facts = fromSearch(series);
  return {
    kind: "series",
    tvdbId: series.tvdb_id,
    title: facts.title,
    year: facts.year ?? null,
    image: imageOf(series.image_url),
    status: series.status ?? null,
    link: link(series.tvdb_id),
    seasons: null,
  };
}

function unknownSeries(tvdbId: number): Omit<PickerSeries, "inLibrary"> {
  return {
    kind: "series",
    tvdbId,
    title: `TheTVDB ${tvdbId}`,
    year: null,
    image: null,
    status: null,
    link: link(tvdbId),
    seasons: null,
  };
}
