// What the user can do about a match: look at the alternatives, choose one,
// and go back to the automatic match.
import { HttpError, UpstreamError } from "../errors";
import {
  AIRED_ORDER,
  type AnichartMedia,
  type CandidatesResult,
  type CandidateSearch,
  type CorrectedShow,
  Format,
  type MatchChange,
  type MatchDecision,
  type MatchOverride,
  type MatchCandidate,
  type MatchTarget,
  type MovieCandidate,
  type PickerCandidate,
  type PickerSeries,
  type RestoredChoice,
  type SeriesCandidate,
  type PreviousDecision,
  type ShowMatch,
  type TVDBSeries,
  type TVDBSeriesDetails,
} from "../models";
import type { AniList } from "./anichart";
import type { Matcher } from "./matcher";
import type { KeyValueStore, MatchOverrides } from "./repositories";
import { readLibrary, type SeriesLibrary, toShowResult } from "./schedule";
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
/** The library is only a detail, so a slow Sonarr is not waited for for long. */
const LIBRARY_WAIT_MS = 1500;

export interface CorrectionServices {
  anilist: AniList;
  tvdb: TVDB;
  matcher: Matcher;
  overrides: MatchOverrides;
  sonarr: Sonarr;
  /** Where the stored seasons are, which have the shows. */
  kv: KeyValueStore;
  /** How long to wait for the library. */
  libraryWaitMs?: number;
}

type SeriesTarget = Extract<MatchTarget, { kind: "series" }>;
type Series = { facts: SeriesFacts; picker: Omit<PickerSeries, "inLibrary"> };

export class Corrections {
  /** What TheTVDB said about a series, for the pickers only. */
  private readonly known = new Map<number, { expires: number; details: TVDBSeriesDetails | undefined }>();
  private readonly looking = new SharedWork<TVDBSeriesDetails | undefined>();
  private readonly editing = new Map<number, Promise<unknown>>();
  private readonly shows: ShowLookup;

  constructor(private readonly services: CorrectionServices) {
    this.shows = new ShowLookup(services.anilist, services.kv);
  }

  /**
   * The current match, the alternatives that the matcher found, and what a
   * search finds.
   *
   * @param query A title, an id of TheTVDB or the address of one of its pages.
   * @throws HttpError 404 if AniList has no such show, 501 for a search for a
   * movie, and an UpstreamError if a search can't be done.
   */
  async getCandidates(
    anilistId: number,
    query: string | undefined,
    signal: AbortSignal
  ): Promise<CandidatesResult> {
    // Before anything is looked up.
    const parsed = query === undefined ? undefined : parseQuery(query);
    if (query !== undefined && !parsed) {
      throw new HttpError(400, "Only addresses of series on thetvdb.com can be used.");
    }
    const media = await this.getMedia(anilistId, signal);
    const kind = kindOf(media);
    // A movie can be given a series by its id or address, like PUT allows.
    if (kind === "movie" && parsed?.type === "text") {
      throw new HttpError(
        501,
        "Searching for a movie by its title is not available yet. It needs Radarr, which is not supported yet. An id or an address of TheTVDB can be used."
      );
    }
    const [current, ids] = await Promise.all([
      this.services.matcher.matchAll([media], signal),
      this.library(),
    ]).then(([matches, library]) => [matches[0], library] as const);
    const show = this.services.matcher.describe(media);

    // What the user chose says nothing about what else the show may be.
    const isChosen = current.status !== "error" && current.method === "override";
    const automatic = isChosen ? await this.services.matcher.automatic(media, signal) : current;
    const stored = automatic.status === "error" ? [] : automatic.candidates;
    const [candidates, currentSeries, restores] = await Promise.all([
      this.enrich(stored, ids, signal),
      this.pickerOf(current.target, ids, signal),
      current.status === "hidden" ? this.restoredChoice(current.restores, ids, signal) : null,
    ]);
    const { target } = current;
    const title =
      target?.kind === "movie"
        ? stored.find((one) => one.target.kind === "movie" && one.target.tmdbId === target.tmdbId)?.title
        : currentSeries?.title;
    const search =
      query === undefined || !parsed
        ? null
        : await this.search(query, parsed, kind, show, ids, signal);
    return {
      anilistId,
      kind,
      current:
        title !== undefined && "title" in current && current.title === null
          ? { ...current, title }
          : current,
      currentSeries,
      restores,
      candidates,
      search,
    };
  }

  private async pickerOf(
    target: MatchTarget | null,
    ids: SeriesLibrary | undefined,
    signal: AbortSignal
  ): Promise<PickerSeries | null> {
    if (target?.kind !== "series") return null;
    try {
      const series = await this.lookUp(target.tvdbId, signal);
      return series ? withLibrary(series.picker, ids) : null;
    } catch (error) {
      // The rest is still useful without the details.
      if (!(error instanceof UpstreamError) || signal.aborted) throw error;
      return null;
    }
  }

  private async restoredChoice(
    previous: PreviousDecision | null,
    ids: SeriesLibrary | undefined,
    signal: AbortSignal
  ): Promise<RestoredChoice | null> {
    if (!previous) return null;
    if (previous.state === "not-listed") return previous;
    return { ...previous, series: await this.pickerOf(previous.target, ids, signal) };
  }

  /**
   * Save a decision after checking it, and give the show as it is listed now.
   *
   * @throws HttpError 404 if there is no such show or series, 409 if there is
   * nothing to show again, 422 if the series has no such season, and an
   * UpstreamError if TheTVDB can't say whether the series exists.
   */
  async change(anilistId: number, change: MatchChange, signal: AbortSignal): Promise<CorrectedShow> {
    const shown = await this.exclusively(anilistId, async () => {
      const media = await this.getMedia(anilistId, signal);
      const decision = await this.decide(media, change, signal);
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
    signal: AbortSignal
  ): Promise<MatchDecision | "automatic"> {
    const { overrides } = this.services;
    const kind = kindOf(media);
    const current = overrides.get(media.id);
    switch (change.state) {
      case "matched": {
        if (change.kind === "movie") {
          // TMDB can't be asked yet, so the id is stored as it is.
          const target = { kind: "movie" as const, tmdbId: change.tmdbId };
          const title = await this.movieTitle(media, change.tmdbId, signal);
          if (title !== undefined) overrides.setTitle(target, title);
          return { state: "matched", target };
        }
        const details = await this.check(change.tvdbId, change.season, signal);
        const target = { kind: "series" as const, tvdbId: change.tvdbId, season: change.season };
        overrides.setTitle(target, toSeries(details).facts.title);
        return { state: "matched", target };
      }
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
  ): Promise<{ media: AnichartMedia; match: ShowMatch }> {
    const [match] = await this.services.matcher.matchAll([media], signal);
    return { media, match };
  }

  /** What the library has, or undefined if it is not known (soon enough). */
  private async library(): Promise<SeriesLibrary | undefined> {
    const { sonarr, libraryWaitMs = LIBRARY_WAIT_MS } = this.services;
    const read = readLibrary(sonarr).then(
      ({ series }) => series,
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
    kind: "series" | "movie",
    show: ShowFacts,
    ids: SeriesLibrary | undefined,
    signal: AbortSignal
  ): Promise<CandidateSearch> {
    switch (parsed.type) {
      case "text": {
        const results = await this.searchByText(parsed.text, show, ids, signal);
        const message = results.length === 0 ? "TheTVDB found no series with this title." : null;
        return { query, type: "text", results, message };
      }
      case "number": {
        // "86" is the id of a series and also the title of another.
        const idReference: SeriesReference = { type: "id", tvdbId: parsed.tvdbId };
        const [byId, byTitle] = await Promise.all([
          this.byReference(idReference, show, ids, signal),
          // A movie can't be searched for by title yet, but an id is accepted.
          kind === "movie" ? [] : this.searchByText(parsed.text, show, ids, signal),
        ]);
        const results = [
          ...byId.results,
          ...byTitle.filter(({ tvdbId }) => !byId.results.some((one) => one.tvdbId === tvdbId)),
        ];
        const message = results.length === 0 ? "TheTVDB found no series with this id or title." : null;
        return { query, type: "number", results, message };
      }
      case "reference": {
        const { results, message } = await this.byReference(parsed.reference, show, ids, signal);
        return { query, type: parsed.kind, results, message };
      }
    }
  }

  private async byReference(
    reference: SeriesReference,
    show: ShowFacts,
    ids: SeriesLibrary | undefined,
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
    const result = toCandidate(series.picker, { ...rate(show, series.facts), pinned: season }, ids);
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
    ids: SeriesLibrary | undefined,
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
        toCandidate("details" in one ? one.details.picker : one.basic, one, ids)
      );
  }

  /** Add what a person needs to the candidates that are already rated. */
  private async enrich(
    candidates: MatchCandidate[],
    ids: SeriesLibrary | undefined,
    signal: AbortSignal
  ): Promise<PickerCandidate[]> {
    const result = await Promise.all(
      candidates.map(async (candidate) => {
        const { target } = candidate;
        if (target.kind === "movie") return toMovieCandidate({ ...candidate, target });
        let series: Series | undefined;
        try {
          series = await this.lookUp(target.tvdbId, signal);
        } catch (error) {
          // Still worth showing: the matcher knew its name.
          if (!(error instanceof UpstreamError) || signal.aborted) throw error;
          const known = { ...unknownSeries(target.tvdbId), title: candidate.title, year: candidate.year };
          return toCandidate(known, { ...candidate, target }, ids);
        }
        return series && toCandidate(series.picker, { ...candidate, target }, ids);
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
    if (cached && cached.expires > Date.now()) return cached.details;
    const details = await this.looking.run(
      String(tvdbId),
      (shared) => this.services.tvdb.getSeries(tvdbId, shared),
      signal
    );
    const now = Date.now();
    this.known.set(tvdbId, { expires: now + SERIES_LIFETIME_MS, details });
    if (this.known.size > MAX_CACHED_SERIES) {
      for (const [key, { expires }] of this.known) if (expires <= now) this.known.delete(key);
      const oldest = this.known.keys().next();
      if (this.known.size > MAX_CACHED_SERIES && !oldest.done) this.known.delete(oldest.value);
    }
    return details;
  }
}

/** What to keep of the decision that is replaced by hiding. */
function previousOf(current: MatchOverride | undefined): { previous?: PreviousDecision } {
  if (current?.state === "matched") {
    return { previous: { state: "matched", target: current.target } };
  }
  return current?.state === "not-listed" ? { previous: { state: "not-listed" } } : {};
}

function withLibrary(series: Omit<PickerSeries, "inLibrary">, ids: SeriesLibrary | undefined): PickerSeries {
  return { ...series, inLibrary: ids ? ids.has(series.tvdbId) : null };
}

export function kindOf(media: Pick<AnichartMedia, "format">): "series" | "movie" {
  return media.format === Format.MOVIE ? "movie" : "series";
}

/** The seasons in the order that Sonarr uses, 0 being the specials. */
export function airedSeasons(details: TVDBSeriesDetails): number[] {
  const numbers = new Set(
    details.seasons.filter(({ type }) => type.id === AIRED_ORDER).map(({ number }) => number)
  );
  if ((details.defaultSeasonType ?? AIRED_ORDER) === AIRED_ORDER) {
    for (const { seasonNumber } of details.episodes) numbers.add(seasonNumber);
  }
  return [...numbers].sort((a, b) => a - b);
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
  ids: SeriesLibrary | undefined
): SeriesCandidate {
  const season = rated.pinned ?? rated.target.season;
  return {
    ...withLibrary(series, ids),
    target: { kind: "series", tvdbId: series.tvdbId, season },
    confidence: rated.confidence,
    reasons: rated.pinned === undefined ? rated.reasons : [`You named season ${rated.pinned}.`, ...rated.reasons],
  };
}

function toMovieCandidate({
  target,
  title,
  year,
  confidence,
  reasons,
}: MatchCandidate & { target: MovieCandidate["target"] }): MovieCandidate {
  const { tmdbId } = target;
  return {
    kind: "movie",
    tmdbId,
    title,
    year,
    image: null,
    link: `https://www.themoviedb.org/movie/${tmdbId}`,
    inLibrary: null,
    target,
    confidence,
    reasons,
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
