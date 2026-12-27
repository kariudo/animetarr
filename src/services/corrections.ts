// What the user can do about a match: look at the alternatives, choose one,
// and go back to the automatic match.
import { HttpError, UpstreamError } from "../errors";
import {
  AIRED_ORDER,
  type AnichartMedia,
  type CandidatesResult,
  type CandidateSearch,
  Format,
  type MatchChange,
  type MatchDecision,
  type MatchCandidate,
  type MatchTarget,
  type PickerCandidate,
  type PickerSeries,
  type ShowResult,
  type TVDBSeries,
  type TVDBSeriesDetails,
} from "../models";
import type { AniList } from "./anichart";
import type { Matcher } from "./matcher";
import type { MatchOverrides } from "./repositories";
import { readLibrary, toShowResult } from "./schedule";
import {
  describeShow,
  fromDetails,
  fromSearch,
  scoreSeries,
  type SeriesFacts,
  type ShowFacts,
} from "./scoring";
import type { Sonarr } from "./sonarr";
import type { TVDB } from "./tvdb";
import { parseQuery, type Query, type SeriesReference } from "./tvdbLink";

/** Results of a search that are shown, with their seasons and posters. */
export const MAX_RESULTS = 8;
/** How long what TheTVDB said about a series is used again. */
const SERIES_LIFETIME_MS = 10 * 60 * 1000;
const MAX_CACHED_SERIES = 100;

export interface CorrectionServices {
  anilist: AniList;
  tvdb: TVDB;
  matcher: Matcher;
  overrides: MatchOverrides;
  sonarr: Sonarr;
}

type SeriesTarget = Extract<MatchTarget, { kind: "series" }>;
type Series = { facts: SeriesFacts; picker: Omit<PickerSeries, "inLibrary"> };

export class Corrections {
  /** What TheTVDB said about a series, for the pickers only. */
  private readonly known = new Map<number, { expires: number; series: Promise<Series | undefined> }>();
  private readonly editing = new Map<number, Promise<unknown>>();

  constructor(private readonly services: CorrectionServices) {}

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
    if (query !== undefined && kind === "movie") {
      throw new HttpError(
        501,
        "Searching for a movie is not available yet. It needs Radarr, which is not supported yet."
      );
    }
    const [current] = await this.services.matcher.matchAll([media], signal);
    const { ids } = await readLibrary(this.services.sonarr);
    const show = describeShow(media);

    const stored = current.status === "error" ? [] : current.candidates;
    const candidates = await this.enrich(stored, ids, signal);
    const search =
      query === undefined || !parsed ? null : await this.search(query, parsed, show, ids, signal);
    return { anilistId, kind, current, candidates, search };
  }

  /**
   * Save a decision after checking it, and give the show as it is listed now.
   *
   * @throws HttpError 404 if there is no such show or series, 409 if there is
   * nothing to show again, 422 if the series has no such season, and an
   * UpstreamError if TheTVDB can't say whether the series exists.
   */
  change(anilistId: number, change: MatchChange, signal: AbortSignal): Promise<ShowResult> {
    return this.exclusively(anilistId, async () => {
      const media = await this.getMedia(anilistId, signal);
      const decision = await this.decide(media, change, signal);
      if (decision === "automatic") this.services.overrides.delete(anilistId);
      else this.services.overrides.set(anilistId, decision);
      return this.show(media, signal);
    });
  }

  /** Go back to matching automatically. @returns The show with its new match. */
  reset(anilistId: number, signal: AbortSignal): Promise<ShowResult> {
    return this.exclusively(anilistId, async () => {
      const media = await this.getMedia(anilistId, signal);
      this.services.overrides.delete(anilistId);
      return this.show(media, signal);
    });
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
          return { state: "matched", target: { kind: "movie", tmdbId: change.tmdbId } };
        }
        await this.check(change.tvdbId, change.season, signal);
        return {
          state: "matched",
          target: { kind: "series", tvdbId: change.tvdbId, season: change.season },
        };
      }
      case "not-listed":
        return { state: "not-listed", kind };
      case "hidden":
        // Hiding twice must not forget the match that was kept the first time.
        return current?.state === "hidden"
          ? current
          : {
              state: "hidden",
              kind,
              ...(current?.state === "matched" ? { previous: current.target } : {}),
            };
      case "unhide":
        if (current?.state !== "hidden") throw new HttpError(409, "This show is not hidden.");
        return current.previous
          ? { state: "matched", target: current.previous }
          : "automatic";
    }
  }

  /** Make sure that TheTVDB has the series and the season. */
  private async check(tvdbId: number, season: number | null, signal: AbortSignal): Promise<void> {
    const details = await this.services.tvdb.getSeries(tvdbId, signal);
    if (!details) throw new HttpError(404, `TheTVDB has no series with the id ${tvdbId}.`);
    if (season === null) return;
    const seasons = airedSeasons(details);
    if (!seasons.includes(season)) {
      const has = seasons.length > 0 ? `It has ${describeSeasons(seasons)}.` : "It has no seasons yet.";
      throw new HttpError(
        422,
        `The series ${tvdbId} has no season ${season} on TheTVDB. ${has} If it is not known, leave the season out.`
      );
    }
  }

  private async show(media: AnichartMedia, signal: AbortSignal): Promise<ShowResult> {
    const [match] = await this.services.matcher.matchAll([media], signal);
    const { ids } = await readLibrary(this.services.sonarr);
    return toShowResult({ media, match }, ids);
  }

  private async getMedia(anilistId: number, signal: AbortSignal): Promise<AnichartMedia> {
    const media = await this.services.anilist.getMedia(anilistId, signal);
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
    show: ShowFacts,
    ids: Set<number> | undefined,
    signal: AbortSignal
  ): Promise<CandidateSearch> {
    if (parsed.type === "text") {
      const results = await this.searchByText(parsed.text, show, ids, signal);
      const message = results.length === 0 ? "TheTVDB found no series with this title." : null;
      return { query, type: "text", results, message };
    }
    const { reference, kind } = parsed;
    const tvdbId = await this.resolve(reference, signal);
    const series = tvdbId === undefined ? undefined : await this.lookUp(tvdbId, signal);
    if (!series) {
      return { query, type: kind, results: [], message: "TheTVDB has no such series." };
    }
    let message = reference.note ?? null;
    let season: number | undefined = reference.season;
    if (season !== undefined && !series.picker.seasons?.includes(season)) {
      message = `The series has no season ${season}.`;
      season = undefined;
    }
    const result = toCandidate(series.picker, { ...rate(show, series.facts), pinned: season }, ids);
    return { query, type: kind, results: [result], message };
  }

  private async resolve(reference: SeriesReference, signal: AbortSignal): Promise<number | undefined> {
    return reference.type === "id"
      ? reference.tvdbId
      : this.services.tvdb.getSeriesIdBySlug(reference.slug, signal);
  }

  private async searchByText(
    text: string,
    show: ShowFacts,
    ids: Set<number> | undefined,
    signal: AbortSignal
  ): Promise<PickerCandidate[]> {
    const found = await this.services.tvdb.searchSeries(text, undefined, signal);
    // The order of the results means little, so the best fits are looked at.
    const ranked = found
      .map((series) => ({ series, ...rate(show, fromSearch(series)) }))
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, MAX_RESULTS);
    const looked = await Promise.all(
      ranked.map(async ({ series }) => {
        const details = await this.lookUp(series.tvdb_id, signal, series).catch(
          (error: unknown) => {
            // The search worked, so the result is shown with what it said.
            if (error instanceof UpstreamError && !signal.aborted) return "unavailable" as const;
            throw error;
          }
        );
        return { series, details };
      })
    );
    const rated = looked.flatMap(({ series, details }) => {
      // It has been deleted since the search was indexed.
      if (details === undefined) return [];
      return [
        details === "unavailable"
          ? { ...rate(show, fromSearch(series)), basic: searchSeries(series) }
          : { ...rate(show, details.facts), details },
      ];
    });
    return rated
      .sort((a, b) => b.confidence - a.confidence)
      .map((one) =>
        toCandidate("details" in one ? one.details.picker : one.basic, one, ids)
      );
  }

  /** Add what a person needs to the candidates that are already rated. */
  private async enrich(
    candidates: MatchCandidate[],
    ids: Set<number> | undefined,
    signal: AbortSignal
  ): Promise<PickerCandidate[]> {
    const result = await Promise.all(
      candidates.map(async (candidate) => {
        const { target } = candidate;
        if (target.kind !== "series") return undefined;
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
  private lookUp(tvdbId: number, signal: AbortSignal, found?: TVDBSeries): Promise<Series | undefined> {
    const now = Date.now();
    const cached = this.known.get(tvdbId);
    if (cached && cached.expires > now) return cached.series;
    const series = this.services.tvdb.getSeries(tvdbId, signal).then((details) =>
      details && toSeries(details, found)
    );
    this.known.set(tvdbId, { expires: now + SERIES_LIFETIME_MS, series });
    // A failure is not remembered, nor is a request that was given up on.
    series.catch(() => {
      if (this.known.get(tvdbId)?.series === series) this.known.delete(tvdbId);
    });
    if (this.known.size > MAX_CACHED_SERIES) {
      for (const [key, { expires }] of this.known) if (expires <= now) this.known.delete(key);
      const oldest = this.known.keys().next();
      if (this.known.size > MAX_CACHED_SERIES && !oldest.done) this.known.delete(oldest.value);
    }
    return series;
  }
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

function rate(show: ShowFacts, series: SeriesFacts) {
  const { target, confidence, reasons } = scoreSeries(show, series);
  const season = target.kind === "series" ? target.season : null;
  return { target: { kind: "series" as const, tvdbId: series.tvdbId, season }, confidence, reasons };
}

function toCandidate(
  series: Omit<PickerSeries, "inLibrary">,
  rated: { target: SeriesTarget; confidence: number; reasons: string[]; pinned?: number },
  ids: Set<number> | undefined
): PickerCandidate {
  const season = rated.pinned ?? rated.target.season;
  return {
    ...series,
    inLibrary: ids ? ids.has(series.tvdbId) : null,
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
    tvdbId,
    title: `TheTVDB ${tvdbId}`,
    year: null,
    image: null,
    status: null,
    link: link(tvdbId),
    seasons: null,
  };
}
