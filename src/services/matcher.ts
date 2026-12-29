// Finds out what an AniList show is on TheTVDB. In this order: what the user
// decided, the community mapping, the series of a show that it belongs to, and
// a search that is scored.
import { createHash } from "node:crypto";

import { UpstreamError } from "../errors";
import {
  type AnichartMedia,
  type CachedMatch,
  Format,
  type MatchCandidate,
  type MatchOverride,
  type MatchTarget,
  type ShowMatch,
  type TVDBSeriesDetails,
} from "../models";
import { airedSeasons, DAY_MS, daysApart, findSeason, seasonsOf, wholeYear } from "./airDates";
import type { IdMap, MappedIds } from "./idMap";
import type { MatchCache, MatchOverrides } from "./repositories";
import {
  compareWithSeries,
  describeShow,
  fromDetails,
  fromSearch,
  hasMainShow,
  isMainShow,
  MAX_EXTRA,
  MAX_UNCHECKED,
  MAX_UNKNOWN_SEASON,
  PART_OF_MAIN,
  rankCandidates,
  relatedAnime,
  scoreSeries,
  type SeriesFacts,
  type ShowFacts,
  type TitleEvidence,
  UNCONFIRMED_EXTRA,
  UNKNOWN_SEASON,
} from "./scoring";
import { descriptionOf, toDescription } from "./descriptions";
import { matchMovie, type MovieSources, titleOf } from "./movies";
import { targetKey, type TargetText } from "./repositories";
import { SharedWork } from "./sharedWork";
import { TargetTexts } from "./targetTexts";
import { normalizeTitle, plainTitle } from "./titles";
import type { Radarr } from "./radarr";
import { SEARCH_LIMIT, type TVDB, TVDBLoginError } from "./tvdb";

/**
 * Identifies the rules below and in scoring.ts, movies.ts, titles.ts and airDates.ts.
 * Change it with them, so that matches made by the old rules are not used.
 */
export const MATCHER_VERSION = "4";

const CONFIDENCE = {
  override: 100,
  mapping: 95,
  /** The mapping gives another season than the dates on TheTVDB. */
  corrected: 90,
};

/**
 * How a show can belong to another one, whose series is then a candidate. Most
 * sequels are part of the series of their prequel: 66 of 71 in a sample of the
 * mapping. A spin-off hardly ever is, except as one of its specials.
 */
const RELATIONS = [
  { type: "PREQUEL", points: 72, verb: "continues" },
  { type: "PARENT", points: 45, verb: "belongs to" },
];
/** An OVA or special can also come before the show, as a prologue. */
const RELATIONS_OF_EXTRAS = [...RELATIONS, { type: "SEQUEL", points: 45, verb: "leads to" }];

/** How far the dates of a mapped season may be from those of the show. */
const MAX_DAYS_OFF = 31;

/** Failed requests in a row after which a service counts as unavailable. */
const MAX_FAILURES = 3;
/** Searches for one show, which only the hardest ones need. */
const MAX_QUERIES = 5;
/** Only to see whether it has a series of its own, or what else it may be. */
const MAX_QUERIES_WITH_KNOWN = 2;
/** The same titles in a plainer form, for those that TheTVDB may not find. */
const MAX_PLAIN_QUERIES = 2;
/** The candidates of a search whose episodes are looked at. */
const MAX_DETAILS = 2;
/** More of them, one by one, while the best one has not been looked at. */
const MAX_MORE_DETAILS = 3;
const MAX_CANDIDATES = 5;
/** The same title, so other titles won't find anything better. */
const GOOD_ENOUGH = 70;
/** A candidate below this can't become a match, whatever its episodes say. */
const MIN_FOR_DETAILS = 35;
/** For a show in a series that the user chose: as sure as that of its prequel. */
const CHOSEN_POINTS = 72;
/** A season that is less likely than this is not worth asking about. */
const MIN_FOR_SEASON = 70;
/** An unmatched search result this far below the best one can't win. */
const WITHIN_REACH = 15;

export interface MatcherServices {
  tvdb: TVDB;
  /** Undefined if it is not set up. Then only movies in the mapping are matched. */
  radarr?: Radarr;
  idMap: IdMap;
  overrides: MatchOverrides;
  cache: MatchCache;
}

export class Matcher {
  private readonly matching = new SharedWork<ShowMatch>();
  private readonly texts: TargetTexts;

  /** @param threshold Matches with a lower confidence need to be reviewed. */
  constructor(
    private readonly services: MatcherServices,
    readonly threshold: number
  ) {
    this.texts = new TargetTexts(services.overrides.texts, () => {
      const outages = newOutages();
      return (show, target, signal) => this.lookUpText(show, target, new Asking(outages, signal));
    });
  }

  /** End what runs in the background. Call this before the database is closed. */
  stop(): void {
    this.texts.stop();
    this.services.cache.stop();
  }

  /**
   * Match every show of a season. A show that can't be looked up gets an error
   * of its own, and the others are not affected.
   *
   * @throws If the signal is aborted, or if the user's decisions can't be read.
   */
  async matchAll(shows: AnichartMedia[], signal?: AbortSignal, retries = 2): Promise<ShowMatch[]> {
    await this.services.idMap.ready();
    const { overrides } = this.services;
    const decisions = shows.map(({ id }) => overrides.get(id));
    const outages = newOutages();
    const found = await Promise.all(
      shows.map(async (show, index) => {
        const decision = decisions[index];
        if (!decision) return this.matchUndecided(show, outages, signal);
        const series = openSeries(show, decision);
        if (series) return this.matchWithin(show, series, outages, signal);
        if (decision.state === "matched") this.texts.refresh(show, decision.target);
        return undefined;
      })
    );
    // A decision may have been saved or removed while the others were found.
    const isCurrent = shows.every(
      ({ id }, index) => JSON.stringify(overrides.get(id)) === JSON.stringify(decisions[index])
    );
    if (!isCurrent && retries > 0) return this.matchAll(shows, signal, retries - 1);
    return shows.map((show, index) => {
      const match = found[index];
      if (match) return match;
      const decision = decisions[index];
      if (!decision) throw new Error(`AniList ${show.id} was not matched.`);
      return this.fromOverride(decision);
    });
  }

  private fromOverride(override: MatchOverride): ShowMatch {
    const match = fromOverride(override);
    return match.status === "matched" ? { ...match, ...this.texts.get(match.target) } : match;
  }

  private async lookUpText(
    show: AnichartMedia,
    target: MatchTarget,
    asking: Asking
  ): Promise<{ isKnown: boolean; text?: TargetText }> {
    if (target.kind === "series") {
      const series = await new LookUp(this.services.tvdb, asking).series(target.tvdbId);
      const text = series && textOf(series);
      return { isKnown: !series || !!text, text };
    }
    const { radarr, find, nameInEnglish } = this.movieSources(asking);
    const { tmdbId } = target;
    const title = radarr
      ? (await radarr.get(tmdbId))?.title
      : await titleOf(show, tmdbId, await find(tmdbId), nameInEnglish);
    const description = asking.descriptions.get(targetKey(target)) ?? this.texts.get(target).description;
    return { isKnown: true, text: title === undefined ? undefined : { title, description } };
  }

  private movieSources(asking: Asking): MovieSources {
    const { tvdb, radarr } = this.services;
    const learn = (tmdbId: number, text: string | null | undefined) => {
      const description = toDescription(text);
      if (description) asking.descriptions.set(targetKey({ kind: "movie", tmdbId }), description);
    };
    return {
      find: (tmdbId) => asking.guard((signal) => tvdb.getMoviesByTmdbId(tmdbId, signal)),
      nameInEnglish: async (id, tmdbId) => {
        const movie = await asking.guard((signal) => tvdb.getEnglishMovie(id, signal));
        learn(tmdbId, movie?.overview);
        return movie?.name || undefined;
      },
      radarr: radarr && {
        get: async (tmdbId) => {
          const movie = await asking.guard((signal) => radarr.getMovie(tmdbId, signal), "radarr");
          learn(tmdbId, movie?.overview);
          return movie;
        },
        search: async (title) => {
          const movies = await asking.guard((signal) => radarr.searchMovies(title, signal), "radarr");
          for (const { tmdbId, overview } of movies) learn(tmdbId, overview);
          return movies;
        },
      },
    };
  }

  /** What the scores are based on, for scoring other series in the same way. */
  describe(show: AnichartMedia): ShowFacts {
    return describeShow(show, (id) => this.services.idMap.get(id));
  }

  /**
   * What the matcher finds on its own, whatever the user has decided.
   *
   * @throws If the signal is aborted.
   */
  async automatic(show: AnichartMedia, signal?: AbortSignal): Promise<ShowMatch> {
    await this.services.idMap.ready();
    return this.matchUndecided(show, newOutages(), signal);
  }

  /**
   * The series and movies that the matcher has found for a show, as far as it has
   * looked them up. Also those that have just expired, since the user can still
   * look at them. The guesses from an outage are not among them.
   */
  async found(show: AnichartMedia): Promise<Pick<MatchCandidate, "target" | "title">[]> {
    await this.services.idMap.ready();
    const { overrides, cache } = this.services;
    const since = Date.now() - DAY_MS;
    const series = openSeries(show, overrides.get(show.id));
    const season = series && cache.getSeason(show.id, this.inputsWithin(show, series));
    return [
      ...(season && season.dueAt > since ? season.candidates : []),
      ...(cache.get(show.id, this.inputsOf(show), since)?.candidates ?? []),
    ];
  }

  /**
   * The user has just said that the season of a match is not known, so it is
   * only looked for later. The answer then doesn't have to wait for TheTVDB.
   */
  postponeSeason(show: AnichartMedia, series: SeriesTarget): void {
    const inputs = this.inputsWithin(show, series);
    if (this.services.cache.getSeason(show.id, inputs)) return;
    this.services.cache.setSeason(show.id, inputs, NO_SEASON, this.lifetimeOf(show, NO_SEASON));
  }

  /**
   * What a show is matched to, as far as that is known without asking TheTVDB or
   * Radarr. Call this once the mapping is ready.
   */
  recall(show: AnichartMedia): ShowMatch | undefined {
    const { overrides, cache, idMap } = this.services;
    const decision = overrides.get(show.id);
    const series = openSeries(show, decision);
    if (series) return this.withSeason(series, cache.getSeason(show.id, this.inputsWithin(show, series)));
    if (decision) return this.fromOverride(decision);
    if (show.format === Format.MUSIC) return undefined;
    const known = cache.get(show.id, this.inputsOf(show));
    if (known) return this.toShowMatch(known);
    const target = mappedTarget(show, idMap.get(show.id));
    return target && this.toShowMatch({
      result: target,
      method: "mapping",
      confidence: MAX_UNCHECKED,
      reasons: [MAPPED],
      candidates: [],
    });
  }

  private matchUndecided(show: AnichartMedia, outages: Outages, signal?: AbortSignal): Promise<ShowMatch> {
    // Each show is shared with every load that lists it, whatever else that
    // lists: another route, or the season that it continues from.
    return this.matching.run(
      `${show.id}:${this.inputsOf(show)}`,
      (shared) => this.findOne(show, new Asking(outages, shared)),
      signal
    );
  }

  /** The user chose the series, but not the season, so that is looked for now and then. */
  private matchWithin(
    show: AnichartMedia,
    series: SeriesTarget,
    outages: Outages,
    signal?: AbortSignal
  ): Promise<ShowMatch> {
    const inputs = this.inputsWithin(show, series);
    return this.matching.run(
      `${show.id}:${inputs}`,
      (shared) => this.findWithin(show, series, inputs, new Asking(outages, shared)),
      signal
    );
  }

  private async findWithin(
    show: AnichartMedia,
    series: SeriesTarget,
    inputs: string,
    asking: Asking
  ): Promise<ShowMatch> {
    const { cache, tvdb } = this.services;
    const known = cache.getSeason(show.id, inputs);
    let found: CachedMatch | undefined = known;
    if (!known || known.dueAt <= Date.now()) {
      try {
        const details = await new LookUp(tvdb, asking).series(series.tvdbId);
        found = details ? this.findSeasonIn(show, details) : NO_SEASON;
        cache.setSeason(show.id, inputs, found, this.lifetimeOf(show, found));
        this.learnFrom({ ...found, result: series }, asking);
      } catch (error) {
        // The series stays what the user chose, with the season from before, if any.
        if (!(error instanceof UpstreamError)) throw error;
      }
    }
    this.texts.refresh(show, series);
    return this.withSeason(series, found);
  }

  private async findOne(show: AnichartMedia, asking: Asking): Promise<ShowMatch> {
    try {
      const match = await this.findOrRecall(show, asking);
      if (match.result?.kind === "series") this.texts.refresh(show, match.result);
      return this.toShowMatch(match);
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      return { status: "error", target: null, message: error.message };
    }
  }

  private toShowMatch(match: CachedMatch): ShowMatch {
    const { result, confidence, method, reasons, candidates } = match;
    const details = { confidence, method, reasons, candidates };
    if (!result) return { ...details, status: "unmatched", target: null };
    return {
      ...details,
      status: confidence >= this.threshold ? "matched" : "needs-review",
      target: result,
      title: candidates.at(0)?.title ?? null,
      description: this.texts.get(result).description,
    };
  }

  /** What to list for a series that the user chose. @param known The season, if one was found. */
  private withSeason(series: SeriesTarget, known: CachedMatch | undefined): ShowMatch {
    const text = this.texts.get(series);
    const { result, confidence, reasons, candidates } = known ?? NO_SEASON;
    if (result?.kind !== "series" || result.season === null) {
      const reasons = [CHOSEN_SERIES, "Animetarr keeps looking for its season."];
      return { ...chosen, status: "matched", target: series, ...text, reasons };
    }
    // One episode of several among the specials, so that always stays a question.
    const isCertain = confidence >= this.threshold && result.season !== 0;
    const status = isCertain ? "matched" : "needs-review";
    return { method: "override", status, target: result, ...text, confidence, reasons, candidates };
  }

  private async findOrRecall(
    show: AnichartMedia,
    asking: Asking
  ): Promise<CachedMatch> {
    const { cache } = this.services;
    if (show.format === Format.MUSIC) return NOT_FOR_MUSIC;
    const inputs = this.inputsOf(show);
    const known = cache.get(show.id, inputs);
    if (known) return known;
    const { match, isChecked } = await this.find(show, asking);
    if (isChecked) cache.set(show.id, inputs, match, this.lifetimeOf(show, match));
    this.learnFrom(match, asking);
    return match;
  }

  /** Keep the description that came with the lookups for a match. */
  private learnFrom({ result, candidates }: CachedMatch, asking: Asking): void {
    if (!result) return;
    const key = targetKey(result);
    if (result.kind === "series") {
      const text = asking.series.get(key);
      if (text) this.texts.learn(result, text);
      else if (asking.series.has(key)) this.texts.postpone(result);
      return;
    }
    const title = candidates.at(0)?.title;
    const description = asking.descriptions.get(key);
    if (title !== undefined && description !== undefined) this.texts.learn(result, { title, description });
  }

  /** A short text that changes whenever the match might. */
  private inputsOf(show: AnichartMedia): string {
    const { idMap } = this.services;
    // The others also depend on the shows that they may belong to.
    const related = isMainShow(show)
      ? RELATIONS.flatMap(({ type }) => relatedAnime(show, type))
      : (show.relations?.edges ?? []).map(({ node }) => node);
    const inputs: unknown[] = [
      [show.title, show.synonyms, show.startDate, show.format, show.countryOfOrigin],
      idMap.get(show.id),
      related.map(({ id, title }) => [id, title, idMap.get(id)]),
    ];
    // So that nothing found without Radarr is kept once it is set up. Change the
    // number with the rules for that. Without Radarr, the old matches still hold.
    if (show.format === Format.MOVIE && this.services.radarr) inputs.push(["radarr", 1]);
    return createHash("sha256").update(JSON.stringify(inputs)).digest("base64url").slice(0, 22);
  }

  private inputsWithin(show: AnichartMedia, { tvdbId }: SeriesTarget): string {
    const declined = this.services.overrides.getDeclined(show.id, tvdbId);
    return `${tvdbId}:${declined.join()}:${this.inputsOf(show)}`;
  }

  private lifetimeOf(show: AnichartMedia, { result, confidence }: CachedMatch): number {
    const { from } = describeShow(show).start ?? {};
    const age = from === undefined ? 0 : (Date.now() - from) / DAY_MS;
    const isConfident = confidence >= this.threshold;
    if (isConfident && age > 14 && result?.kind === "series" && result.season !== null) {
      return 30 * DAY_MS;
    }
    // Little is still added to TheTVDB for a show that is over a year old.
    return isConfident || age > 365 ? 7 * DAY_MS : DAY_MS;
  }

  /** @returns The match, and whether TheTVDB has been asked about it. */
  private async find(
    show: AnichartMedia,
    asking: Asking
  ): Promise<{ match: CachedMatch; isChecked: boolean }> {
    const { tvdb, idMap } = this.services;
    const ids = idMap.get(show.id);
    if (show.format === Format.MOVIE) {
      return matchMovie(show, ids?.tmdbMovieIds ?? [], this.movieSources(asking));
    }
    const lookUp = new LookUp(tvdb, asking);
    const facts = this.describe(show);
    const notes: string[] = [];

    if (ids?.tvdbId !== undefined) {
      let series: TVDBSeriesDetails | undefined;
      try {
        series = await lookUp.series(ids.tvdbId);
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        return { match: uncheckedMapping(ids.tvdbId, ids.season, error), isChecked: false };
      }
      if (series) return this.withOthers(fromMapping(facts, ids, series), facts, lookUp);
      notes.push("The community mapping has a series that no longer exists on TheTVDB.");
    }

    const related = await this.findByRelation(show, facts, lookUp);
    // Confirmed by the date of the season, which a search can't improve on.
    const isConfirmed = related !== undefined && related.confidence > MAX_UNKNOWN_SEASON;
    const found = isConfirmed
      ? []
      : await search(facts, lookUp, related ? MAX_QUERIES_WITH_KNOWN : MAX_QUERIES);
    const ranked = rankCandidates([
      ...(related ? [related] : []),
      ...found.filter(({ target }) => !isSameSeries(target, related?.target)),
    ]).slice(0, MAX_CANDIDATES);

    const best = ranked.at(0);
    const isInherited = best !== undefined && isSameSeries(best.target, related?.target);
    return {
      match: {
        result: best?.target ?? null,
        method: isInherited ? "relation" : "search",
        confidence: best?.confidence ?? 0,
        reasons: [...(best?.reasons ?? ["Nothing similar was found on TheTVDB."]), ...notes],
        candidates: ranked,
      },
      isChecked: true,
    };
  }

  /** If the mapping is doubtful, also search for what else the show may be. */
  private async withOthers(
    match: CachedMatch,
    facts: ShowFacts,
    lookUp: LookUp
  ): Promise<{ match: CachedMatch; isChecked: boolean }> {
    if (match.confidence > MAX_UNKNOWN_SEASON) return { match, isChecked: true };
    try {
      const others = rankCandidates(await search(facts, lookUp, MAX_QUERIES_WITH_KNOWN))
        .filter(({ target }) => !isSameSeries(target, match.result ?? undefined))
        // Two sources that disagree are no reason to be certain.
        .map((other) => ({ ...other, confidence: Math.min(other.confidence, match.confidence) }));
      const candidates = [...match.candidates, ...others].slice(0, MAX_CANDIDATES);
      return { match: { ...match, candidates }, isChecked: true };
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      return { match, isChecked: false };
    }
  }

  /** See whether it is part of the series of a show that it belongs to. */
  private async findByRelation(
    show: AnichartMedia,
    facts: ShowFacts,
    lookUp: LookUp
  ): Promise<MatchCandidate | undefined> {
    for (const { tvdbId, evidence } of this.relationsOf(show, facts)) {
      const series = await lookUp.series(tvdbId);
      if (series) return scoreSeries(facts, fromDetails(series), { evidence });
    }
    return undefined;
  }

  /** The series of the shows that it belongs to, the most telling ones first. */
  private relationsOf(show: AnichartMedia, facts: ShowFacts): { tvdbId: number; evidence: TitleEvidence }[] {
    const { idMap } = this.services;
    return (facts.isExtra ? RELATIONS_OF_EXTRAS : RELATIONS).flatMap(({ type, points, verb }) => {
      const others = relatedAnime(show, type);
      return others.flatMap(({ id, title }) => {
        const { tvdbId } = idMap.get(id) ?? {};
        if (tvdbId === undefined) return [];
        const name = title?.english ?? title?.romaji ?? title?.native;
        const reason = `It ${verb} ${name ? `"${name}"` : "a show"}, which is part of this series.`;
        // What continues a special is a special too, not the season that starts
        // with it, unless it also continues a season. A TV show is a season.
        const isSpecial =
          show.format !== Format.TV &&
          others.every((other) => {
            const known = idMap.get(other.id);
            return known?.tvdbId !== tvdbId || known?.season === 0;
          });
        const isSpinOff = type !== "PREQUEL" || isSpecial;
        return [{ tvdbId, evidence: { points, reason, isPartial: false, isSpinOff } }];
      });
    });
  }

  /** Look for the season of a show in a series that the user chose. */
  private findSeasonIn(show: AnichartMedia, details: TVDBSeriesDetails): CachedMatch {
    const facts = this.describe(show);
    const mapped = this.services.idMap.get(show.id);
    const isMapped = mapped?.tvdbId === details.id;
    const declined = this.services.overrides.getDeclined(show.id, details.id);
    // Without their dates nothing speaks for them, but the series still has them.
    const left = {
      ...details,
      episodes: details.episodes.map((one) => (declined.includes(one.seasonNumber) ? { ...one, aired: null } : one)),
    };
    const listed = airedSeasons(details);
    const related = this.relationsOf(show, facts).find(({ tvdbId }) => tvdbId === details.id);
    const titles = compareWithSeries(facts, fromDetails(details));
    const candidates = [
      ...(isMapped ? fromMapping(facts, mapped, left).candidates : []),
      scoreInChosen(facts, fromDetails(left), related ? related.evidence.isSpinOff === true : titles.isSpinOff),
    ];
    const found = candidates.find(
      ({ target, confidence }) =>
        target.kind === "series" &&
        target.season !== null &&
        listed.includes(target.season) &&
        !declined.includes(target.season) &&
        confidence >= MIN_FOR_SEASON
    );
    if (found?.target.kind !== "series") return NO_SEASON;
    const { season } = found.target;
    // That the user chose the series doesn't tell why, so something else has to
    // link the show to it, and its date or number to the season.
    const isLinked = isMapped || related !== undefined || titles.fits;
    const byDate = facts.start && findSeason(seasonsOf(left) ?? [], facts.start);
    const isConfirmed = byDate?.season === season || (facts.season === season && facts.part === undefined);
    const reasons = found.reasons.includes(CHOSEN_SERIES) ? found.reasons : [CHOSEN_SERIES, ...found.reasons];
    if (isLinked && isConfirmed) return foundIn({ ...found, reasons });
    const doubt = isLinked
      ? "Neither its date nor the number in the title confirms the season."
      : "But its title is different, and nothing else links the show to the series.";
    const confidence = Math.min(found.confidence, MAX_UNKNOWN_SEASON);
    return foundIn({ ...found, confidence, reasons: [...reasons, doubt] });
  }
}

/** Score the seasons of a series that the user chose, whatever its title, country and genres are. */
function scoreInChosen(show: ShowFacts, series: SeriesFacts, isSpinOff: boolean): MatchCandidate {
  return scoreSeries(
    show,
    { ...series, country: show.country, genres: ["anime"] },
    { evidence: { points: CHOSEN_POINTS, reason: CHOSEN_SERIES, isPartial: false, isSpinOff } }
  );
}

/** Notices that a service doesn't answer, from the requests of one load. */
class Outage {
  private failures = 0;
  private readonly over = new AbortController();
  /** Aborted with the error once it is clear. */
  readonly signal = this.over.signal;

  succeeded(): void {
    this.failures = 0;
  }

  failed(error: UpstreamError): void {
    this.failures++;
    if (error instanceof TVDBLoginError || this.failures >= MAX_FAILURES) this.over.abort(error);
  }
}

type Outages = Record<"tvdb" | "radarr", Outage>;

const newOutages = (): Outages => ({ tvdb: new Outage(), radarr: new Outage() });

/**
 * Asks about one show, as long as somebody waits for it and the service has no
 * outage. That also stops the requests that still wait for their turn.
 */
class Asking {
  /**
   * What the answers said about series, by their key. Undefined for one that came
   * without the translations.
   */
  readonly series = new Map<string, TargetText | undefined>();
  /** The descriptions of movies that came with the answers, by their key. */
  readonly descriptions = new Map<string, string>();

  constructor(
    private readonly outages: Outages,
    private readonly closed: AbortSignal
  ) {}

  async guard<T>(
    work: (signal: AbortSignal) => Promise<T>,
    service: keyof Outages = "tvdb"
  ): Promise<T> {
    const outage = this.outages[service];
    outage.signal.throwIfAborted();
    try {
      const result = await work(AbortSignal.any([this.closed, outage.signal]));
      outage.succeeded();
      return result;
    } catch (error) {
      this.closed.throwIfAborted();
      outage.signal.throwIfAborted();
      if (error instanceof UpstreamError) outage.failed(error);
      throw error;
    }
  }
}

/** The requests to TheTVDB for one show. */
class LookUp {
  constructor(
    private readonly tvdb: TVDB,
    private readonly asking: Asking
  ) {}

  async series(tvdbId: number): Promise<TVDBSeriesDetails | undefined> {
    const series = await this.asking.guard((signal) => this.tvdb.getSeries(tvdbId, signal));
    if (series) {
      this.asking.series.set(targetKey({ kind: "series", tvdbId, season: null }), textOf(series));
    }
    return series;
  }

  async search(query: string, year?: number): Promise<SeriesFacts[]> {
    const results = await this.asking.guard((signal) =>
      this.tvdb.searchSeries(query, year, signal)
    );
    return results.map(fromSearch);
  }
}

/** Undefined without the translations, because then nothing says what is in English. */
function textOf(series: TVDBSeriesDetails): TargetText | undefined {
  if (!series.translations) return undefined;
  return { title: fromDetails(series).title, description: descriptionOf(series) };
}

function isSameSeries(a: MatchCandidate["target"], b?: MatchCandidate["target"]): boolean {
  return a.kind === "series" && b?.kind === "series" && a.tvdbId === b.tvdbId;
}

type SeriesTarget = Extract<MatchTarget, { kind: "series" }>;

/** The series that the user chose for a show without saying which season it is. */
function openSeries({ format }: AnichartMedia, decision: MatchOverride | undefined): SeriesTarget | undefined {
  if (decision?.state !== "matched" || format === Format.MUSIC) return undefined;
  const { target } = decision;
  return target.kind === "series" && target.season === null ? target : undefined;
}

const CHOSEN_SERIES = "You chose this series.";
const NO_SEASON: CachedMatch = { result: null, method: "override", confidence: 0, reasons: [], candidates: [] };

const foundIn = (candidate: MatchCandidate): CachedMatch => ({
  result: candidate.target,
  method: "override",
  confidence: candidate.confidence,
  reasons: candidate.reasons,
  candidates: [candidate],
});

const chosen = { confidence: CONFIDENCE.override, method: "override" as const, candidates: [] };

function fromOverride(override: MatchOverride): ShowMatch {
  const details = chosen;
  switch (override.state) {
    case "matched":
      return {
        ...details,
        status: "matched",
        target: override.target,
        title: null,
        description: null,
        reasons: ["You chose this match."],
      };
    case "not-listed":
      return { ...details, status: "not-listed", target: null, reasons: ["You marked it as not listed."] };
    case "hidden":
      return {
        ...details,
        status: "hidden",
        target: null,
        reasons: ["You hid this show."],
        restores: override.previous ?? null,
      };
  }
}

/** TheTVDB has no music videos, so it isn't asked. */
const NOT_FOR_MUSIC: CachedMatch = {
  result: null,
  method: "none",
  confidence: 0,
  reasons: ["Music videos are not on TheTVDB."],
  candidates: [],
};

/** @returns Undefined if the mapping has nothing, or several movies. */
function mappedTarget(show: AnichartMedia, ids: MappedIds | undefined): MatchTarget | undefined {
  if (show.format === Format.MOVIE) {
    const [tmdbId, ...others] = ids?.tmdbMovieIds ?? [];
    return tmdbId === undefined || others.length > 0 ? undefined : { kind: "movie", tmdbId };
  }
  if (ids?.tvdbId === undefined) return undefined;
  return { kind: "series", tvdbId: ids.tvdbId, season: ids.season ?? null };
}

const MAPPED = "The community mapping links this show to the series.";

/** The mapping has ids that TheTVDB has deleted, so this has to be confirmed. */
function uncheckedMapping(tvdbId: number, season: number | undefined, error: UpstreamError): CachedMatch {
  return {
    result: { kind: "series", tvdbId, season: season ?? null },
    method: "mapping",
    confidence: MAX_UNCHECKED,
    reasons: [MAPPED, `It could not be checked: ${error.message}`],
    candidates: [],
  };
}

/** Compare what the mapping says with the seasons that TheTVDB has. */
export function fromMapping(
  show: ShowFacts,
  ids: Pick<MappedIds, "season">,
  details: TVDBSeriesDetails
): CachedMatch {
  const series = fromDetails(details);
  // Its seasons are those of the main show, whatever starts on the same date.
  const isPartOfMain = hasMainShow(show, series);
  const isSpecial = ids.season === 0 && (show.isExtra || show.mainShows.length > 0);
  const seasons = seasonsOf(details)?.filter(
    ({ number }) => number === 0 || number === ids.season || !(isPartOfMain || isSpecial)
  );
  const start = show.start;
  const period = start ?? (show.year === undefined ? undefined : wholeYear(show.year));
  const byDate = start && seasons ? findSeason(seasons, start) : undefined;
  const listed = seasons?.find(({ number }) => number === ids.season);

  const reasons = [MAPPED];
  let confidence = CONFIDENCE.mapping;
  let season = ids.season ?? null;
  if (byDate && byDate.season > 0 && byDate.season !== ids.season) {
    season = byDate.season;
    if (ids.season === undefined) {
      reasons.push(`Season ${season} starts on the same date.`);
    } else {
      // TheTVDB numbers the seasons, and has changed them or added others since.
      confidence = CONFIDENCE.corrected;
      reasons.push(`It says season ${ids.season}, but season ${season} starts on the same date.`);
    }
  } else if (byDate && byDate.season === ids.season) {
    reasons.push("The dates on TheTVDB confirm the season.");
  } else if (ids.season !== undefined && seasons && !listed) {
    season = null;
    // A new series may not have any seasons yet.
    if (seasons.length > 0 || ids.season === 0) confidence = MAX_UNKNOWN_SEASON;
    reasons.push(`It says season ${ids.season}, which TheTVDB does not have.`);
  } else if (period && seasons) {
    // Without a season, it can be any of them.
    const aired = listed ? listed.aired : seasons.flatMap((one) => one.aired);
    const isNear = aired.some((time) => daysApart(period, time) <= MAX_DAYS_OFF);
    // A lack of dates only says something once the show has aired.
    const hasDates = aired.length > 0 || period.to < Date.now() - MAX_DAYS_OFF * DAY_MS;
    if (hasDates && !isNear) {
      confidence = MAX_UNKNOWN_SEASON;
      const what = listed ? `season ${listed.number}` : "the series";
      reasons.push(`But ${what} has no episode around the start of this show.`);
    }
  }

  const limit = (value: number) => {
    confidence = Math.min(confidence, value);
  };
  const isOfMain = show.mainShows.some(
    (main) =>
      (main.season === undefined || main.season === season) &&
      (main.tvdbId === details.id || (main.tvdbId === undefined && isPartOfMain))
  );
  if (season !== 0 && isPartOfMain && (season === null || isOfMain)) {
    limit(MAX_EXTRA);
    reasons.push(PART_OF_MAIN);
  } else if (season !== 0 && show.isExtra && !(start?.isExact && byDate?.season === season)) {
    limit(MAX_EXTRA);
    reasons.push(UNCONFIRMED_EXTRA);
  }

  if (season === 0) {
    confidence = MAX_UNKNOWN_SEASON;
    reasons.push("It is one of the specials of this series.");
  } else if (season === null) {
    if (show.isSequel) confidence = MAX_UNKNOWN_SEASON;
    reasons.push(UNKNOWN_SEASON);
  }
  const target = { kind: "series" as const, tvdbId: details.id, season };
  return {
    result: target,
    method: "mapping",
    confidence,
    reasons,
    candidates: [{ target, title: series.title, year: series.year ?? null, confidence, reasons }],
  };
}

/** Search by one title after another, until one finds a convincing series. */
async function search(
  show: ShowFacts,
  lookUp: LookUp,
  maxQueries: number
): Promise<MatchCandidate[]> {
  const found = new Map<number, { series: SeriesFacts; candidate: MatchCandidate }>();
  const add = (results: SeriesFacts[]) => {
    for (const series of results) {
      found.set(series.tvdbId, { series, candidate: scoreSeries(show, series) });
    }
  };
  const ranked = () => [...found.values()].sort((a, b) => b.candidate.confidence - a.candidate.confidence);
  const best = () => ranked().at(0)?.candidate.confidence ?? 0;

  const queries = queriesFor(show).slice(0, maxQueries);
  for (const query of [...queries, ...plainQueriesFor(show, queries)]) {
    const results = await lookUp.search(query);
    add(results);
    if (best() >= GOOD_ENOUGH) break;
    // Too many series have these words, so the right one may not be among them.
    if (results.length >= SEARCH_LIMIT && show.start && !show.isSequel) {
      add(await lookUp.search(query, new Date(show.start.from).getUTCFullYear()));
      if (best() >= GOOD_ENOUGH) break;
    }
  }

  const checked = new Set<number>();
  const check = async ({ series }: { series: SeriesFacts }) => {
    checked.add(series.tvdbId);
    const details = await lookUp.series(series.tvdbId);
    if (!details) found.delete(series.tvdbId);
    else add([fromDetails(details, series)]);
  };
  const lowest = Math.max(MIN_FOR_DETAILS, best() - WITHIN_REACH);
  await Promise.all(
    ranked()
      .slice(0, MAX_DETAILS)
      .filter(({ candidate }) => candidate.confidence >= lowest)
      .map(check)
  );
  // Those may have been ruled out, which makes another one the best.
  for (let count = 0; count < MAX_MORE_DETAILS; count++) {
    const top = ranked().at(0);
    if (!top || checked.has(top.series.tvdbId) || top.candidate.confidence < MIN_FOR_DETAILS) break;
    await check(top);
  }
  return ranked().map(({ series, candidate }) =>
    checked.has(series.tvdbId) || candidate.confidence <= MAX_UNCHECKED
      ? candidate
      : {
          ...candidate,
          confidence: MAX_UNCHECKED,
          reasons: [...candidate.reasons, "Its episodes were not looked at."],
        }
  );
}

/** The first titles as they are searched for if they were not found as they are. */
function plainQueriesFor(show: ShowFacts, tried: string[]): string[] {
  const isTried = new Set(tried.map((query) => query.toLowerCase()));
  const plain = show.titles
    .filter(({ kind, isShortened }) => !isShortened && ["english", "romaji", "native"].includes(kind))
    .flatMap(({ text }) => plainTitle(text) ?? [])
    .filter((query) => query !== "" && !isTried.has(query));
  return [...new Set(plain)].slice(0, MAX_PLAIN_QUERIES);
}

/** The titles to search for, the most promising ones first. */
export function queriesFor(show: ShowFacts): string[] {
  // The title without the season finds the series. With it, it finds nothing.
  const numbered = new Set(show.titles.filter((t) => t.isShortened).map((t) => t.kind));
  const own = show.titles.filter(
    ({ kind, isShortened }) => isShortened || !numbered.has(kind)
  );
  const ofKind = (kind: string, count = 1) =>
    own.filter((title) => title.kind === kind).slice(0, count);
  const queries = [
    ...ofKind("english"),
    ...ofKind("native"),
    ...ofKind("common", 2),
    ...ofKind("prequel"),
    ...ofKind("romaji"),
    ...ofKind("synonym"),
    ...ofKind("main"),
  ].map(({ text }) => text);
  const seen = new Set<string>();
  return queries.filter((query) => {
    const key = normalizeTitle(query);
    return !seen.has(key) && seen.add(key);
  });
}
