import { z } from "zod";

import { HttpError } from "../errors";
import {
  type AnichartMedia,
  anichartMediaSchema,
  type Availability,
  type BlockedBy,
  type CorrectedShow,
  type LibraryMovie,
  type LibrarySeason,
  type LibrarySeries,
  type Season,
  type SeasonResult,
  type MatchTarget,
  type ShowMatch,
} from "../models";
import type { AniList } from "./anichart";
import type { Blocks } from "./blocks";
import { StorageError } from "./db";
import type { Matcher } from "./matcher";
import { toMedia } from "./media";
import type { KeyValueStore } from "./repositories";
import type { Radarr } from "./radarr";
import type { Sonarr } from "./sonarr";

/** Long enough for switching between seasons, short enough for new shows. */
const SEASON_LIFETIME_MS = 60 * 60 * 1000;

export interface ScheduleServices {
  anilist: AniList;
  matcher: Matcher;
  blocks: Blocks;
  sonarr: Sonarr;
  /** Undefined if it is not set up. */
  radarr?: Radarr;
  kv: KeyValueStore;
}

export interface SeasonOptions {
  /** Also list the shows that still go on from the seasons before. */
  withContinuing?: boolean;
}

/**
 * Get everything of a season with its match and whether it is in the library.
 *
 * @throws UpstreamError if AniList does not give the season itself. Anything
 * else that is unavailable is part of the result.
 */
export async function getSeason(
  services: ScheduleServices,
  year: number,
  season: Season,
  { withContinuing = false }: SeasonOptions,
  signal: AbortSignal
): Promise<SeasonResult> {
  const { matcher, blocks, sonarr, radarr } = services;
  const load = async () => {
    const listed = await getListed(services, year, season, signal);
    const others = withContinuing
      ? await tryShows(services, "continuing", year, season, signal)
      : { shows: [], availability: { status: "not-requested" as const } };
    const own = new Set(listed.shows.map(({ id }) => id));
    const shows = [...listed.shows, ...others.shows.filter(({ id }) => !own.has(id))];
    const blocked = await blocks.check(shows);
    // The blocked ones are not looked up. What is known tells whether they are in the library.
    const wanted = shows.filter(({ id }) => !blocked.has(id));
    const matches = await matcher.matchAll(wanted, signal);
    const matchOf = new Map(wanted.map(({ id }, index) => [id, matches[index]]));
    for (const [id, by] of await blocks.check(wanted, matchOf)) blocked.set(id, by);
    return {
      music: listed.music,
      continuing: others.availability,
      shows: shows.map((media, index) => ({
        media,
        match: matchOf.get(media.id) ?? matcher.recall(media) ?? NOT_FOR_BLOCKED,
        blockedBy: blocked.get(media.id) ?? null,
        isContinuing: index >= own.size,
      })),
    };
  };
  const [{ shows, music, continuing }, series, movies] = await Promise.all([
    load(),
    readLibrary(() => readSeries(sonarr)),
    radarr && readLibrary(() => readMovies(radarr)),
  ]);
  const library = { series: series.content, movies: movies?.content };
  return {
    year,
    season,
    matchThreshold: matcher.threshold,
    library: series.status,
    movieLibrary: movies?.status ?? { status: "not-configured" },
    music,
    continuing,
    shows: shows.map((show) => ({
      ...toShowResult(show, library),
      isContinuing: show.isContinuing,
    })),
  };
}

const NOT_FOR_BLOCKED: ShowMatch = {
  status: "unmatched",
  target: null,
  confidence: 0,
  method: "none",
  reasons: ["Its franchise is blocked, so it was not looked up."],
  candidates: [],
};

/**
 * Get what started in a season, also music.
 *
 * @throws UpstreamError if AniList does not give it. Without the music, it is
 * still useful.
 */
export async function getListed(
  services: Pick<ScheduleServices, "anilist" | "kv">,
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<{ shows: AnichartMedia[]; music: Availability }> {
  const listed = await getShows(services, "season", year, season, signal);
  const music = await tryShows(services, "music", year, season, signal);
  const shows = new Map([...listed, ...music.shows].map((show) => [show.id, show]));
  return { shows: [...shows.values()], music: music.availability };
}

/** What Sonarr and Radarr have. Undefined if that is not known. */
export interface LibraryIds {
  series?: SeriesLibrary;
  movies?: MovieLibrary;
}

/**
 * @returns All but `isContinuing`, which depends on the season that lists it.
 */
export function toShowResult(
  { media, match, blockedBy }: { media: AnichartMedia; match: ShowMatch; blockedBy: BlockedBy | null },
  library: LibraryIds
): CorrectedShow {
  return {
    media: toMedia(media),
    match,
    inLibrary: isInLibrary(match.target, library),
    librarySeason: library.series ? findLibrarySeason(match.target, library.series) : null,
    libraryMovie: match.target?.kind === "movie" ? (library.movies?.get(match.target.tmdbId) ?? null) : null,
    blockedBy,
  };
}

function isInLibrary(target: MatchTarget | null, { series, movies }: LibraryIds): boolean | null {
  if (!target) return null;
  const isThere = target.kind === "series" ? series?.has(target.tvdbId) : movies?.has(target.tmdbId);
  return isThere ?? null;
}

function findLibrarySeason(target: MatchTarget | null, library: SeriesLibrary): LibrarySeason | null {
  if (target?.kind !== "series") return null;
  const series = library.get(target.tvdbId);
  if (!series?.seasons) return null;
  if (target.season === null) {
    // Whichever it is, Sonarr has it or will get it.
    const regular = series.seasons.filter(({ season }) => season > 0);
    const hasAll = regular.length > 0 && regular.every(({ monitored }) => monitored);
    return hasAll && series.monitorNewItems === "all" && series.monitored !== false ? "monitored" : null;
  }
  const season = series.seasons.find((one) => one.season === target.season);
  if (!season) {
    // Sonarr never monitors the specials by itself when they appear.
    const isAwaited =
      target.season > 0 &&
      series.monitored !== false &&
      series.monitorNewItems === "all" &&
      series.status !== "deleted";
    return isAwaited ? "awaited" : "not-listed";
  }
  // Nothing is downloaded for a series that isn't monitored itself.
  return season.monitored && series.monitored !== false ? "monitored" : "not-monitored";
}

type List = "season" | "music" | "continuing";

/** Like getShows, but the season is still useful if this list is unavailable. */
async function tryShows(
  services: Pick<ScheduleServices, "anilist" | "kv">,
  list: List,
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<{ shows: AnichartMedia[]; availability: Availability }> {
  try {
    const shows = await getShows(services, list, year, season, signal);
    return { shows, availability: { status: "ok" } };
  } catch (error) {
    if (!(error instanceof HttpError) || signal.aborted) throw error;
    return { shows: [], availability: { status: "error", message: error.message } };
  }
}

/** Ask AniList, or use its recent answer. */
async function getShows(
  { anilist, kv }: { anilist: AniList; kv: KeyValueStore },
  list: List,
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<AnichartMedia[]> {
  // Change the number when anichartMediaSchema needs more than before.
  const key = `anilist:2:${list}:${year}:${season}`;
  const known = tolerate(() => kv.get(key, z.array(anichartMediaSchema)));
  if (known) return known;
  const load = {
    season: () => anilist.getSeasonMedia(year, season, signal),
    music: () => anilist.getMusic(year, season, signal),
    continuing: () => anilist.getContinuingMedia(year, season, signal),
  };
  const shows = await load[list]();
  kv.cache(key, shows, SEASON_LIFETIME_MS);
  return shows;
}

/** The series in Sonarr, by TheTVDB id. */
export type SeriesLibrary = ReadonlyMap<number, LibrarySeries>;

export async function readSeries(sonarr: Sonarr): Promise<SeriesLibrary> {
  return new Map((await sonarr.getLibrary()).map((one) => [one.tvdbId, one]));
}

/** The movies in Radarr, by TMDB id. */
export type MovieLibrary = ReadonlyMap<number, LibraryMovie>;

export async function readMovies(radarr: Radarr): Promise<MovieLibrary> {
  const movies = await radarr.getLibrary();
  return new Map(
    movies.map(({ tmdbId, hasFile, monitored }) => [
      tmdbId,
      hasFile ? "downloaded" : monitored ? "monitored" : "not-monitored",
    ])
  );
}

async function readLibrary<T>(read: () => Promise<T>): Promise<{ status: Availability; content?: T }> {
  try {
    return { content: await read(), status: { status: "ok" } };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { status: { status: "error", message: error.message } };
  }
}

/** AniList can be asked again, so a failing database is no problem. */
function tolerate<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof StorageError)) throw error;
    console.warn(`Continuing without the stored seasons. ${error.message}`);
    return undefined;
  }
}
