import { z } from "zod";

import { HttpError } from "../errors";
import {
  type AnichartMedia,
  anichartMediaSchema,
  type Availability,
  type CorrectedShow,
  Format,
  type MatchTarget,
  type Season,
  type SeasonResult,
  type ShowMatch,
} from "../models";
import type { AniList } from "./anichart";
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
  const { matcher, sonarr, radarr } = services;
  const load = async () => {
    const listed = await getShows(services, "season", year, season, signal);
    const music = await tryShows(services, "music", year, season, signal);
    const others = withContinuing
      ? await tryShows(services, "continuing", year, season, signal)
      : { shows: [], availability: { status: "not-requested" as const } };
    const own = new Map([...listed, ...music.shows].map((show) => [show.id, show]));
    const shows = [...own.values(), ...others.shows.filter(({ id }) => !own.has(id))];
    const matches = await matcher.matchAll(shows, signal);
    return {
      music: music.availability,
      continuing: others.availability,
      shows: shows.map((media, index) => ({
        media,
        match: matches[index],
        isContinuing: index >= own.size,
      })),
    };
  };
  const [{ shows, music, continuing }, series, movies] = await Promise.all([
    load(),
    readLibrary(() => sonarr.getAllSeriesIds()),
    radarr && readLibrary(() => radarr.getAllMovieIds()),
  ]);
  const library = { series: series.ids, movies: movies?.ids };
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

/** The ids of what Sonarr and Radarr have. Undefined if that is not known. */
export interface LibraryIds {
  series?: Set<number>;
  movies?: Set<number>;
}

/**
 * @returns All but `isContinuing`, which depends on the season that lists it.
 */
export function toShowResult(
  { media, match }: { media: AnichartMedia; match: ShowMatch },
  library: LibraryIds
): CorrectedShow {
  return {
    media: toMedia(media),
    match,
    inLibrary: isInLibrary(match.target, library),
  };
}

function isInLibrary(target: MatchTarget | null, { series, movies }: LibraryIds): boolean | null {
  if (!target) return null;
  const isThere = target.kind === "series" ? series?.has(target.tvdbId) : movies?.has(target.tmdbId);
  return isThere ?? null;
}

/** What the old /schedule route lists: first TV, then ONA. */
export async function getLegacyShows(
  { anilist, matcher, kv }: Omit<ScheduleServices, "sonarr">,
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<{ media: AnichartMedia; match: ShowMatch }[]> {
  const all = await getShows({ anilist, kv }, "season", year, season, signal);
  const shows = [Format.TV, Format.ONA].flatMap((format) =>
    all.filter((show) => show.format === format)
  );
  const matches = await matcher.matchAll(shows, signal);
  return shows.map((media, index) => ({ media, match: matches[index] }));
}

type List = "season" | "music" | "continuing";

/** Like getShows, but the season is still useful if this list is unavailable. */
async function tryShows(
  services: ScheduleServices,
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
  tolerate(() => kv.set(key, shows, SEASON_LIFETIME_MS));
  return shows;
}

/** @param read Gets the ids of everything in it. */
async function readLibrary(
  read: () => Promise<number[]>
): Promise<{ status: Availability; ids?: Set<number> }> {
  try {
    return { ids: new Set(await read()), status: { status: "ok" } };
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
