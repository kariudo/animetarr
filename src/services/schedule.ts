import { z } from "zod";

import { HttpError } from "../errors";
import {
  type AnichartMedia,
  anichartMediaSchema,
  type Availability,
  type CorrectedShow,
  Format,
  type Season,
  type SeasonResult,
  type ShowMatch,
} from "../models";
import type { AniList } from "./anichart";
import { StorageError } from "./db";
import type { Matcher } from "./matcher";
import { toMedia } from "./media";
import type { KeyValueStore } from "./repositories";
import type { Sonarr } from "./sonarr";

/** Long enough for switching between seasons, short enough for new shows. */
const SEASON_LIFETIME_MS = 60 * 60 * 1000;

export interface ScheduleServices {
  anilist: AniList;
  matcher: Matcher;
  sonarr: Sonarr;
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
  const { matcher, sonarr } = services;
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
  const [{ shows, music, continuing }, { library, ids }] = await Promise.all([
    load(),
    readLibrary(sonarr),
  ]);
  return {
    year,
    season,
    matchThreshold: matcher.threshold,
    library,
    music,
    continuing,
    shows: shows.map((show) => ({
      ...toShowResult(show, ids),
      isContinuing: show.isContinuing,
    })),
  };
}

/**
 * @param ids What the library has, or undefined if that is not known.
 * @returns All but `isContinuing`, which depends on the season that lists it.
 */
export function toShowResult(
  { media, match }: { media: AnichartMedia; match: ShowMatch },
  ids?: Set<number>
): CorrectedShow {
  return {
    media: toMedia(media),
    match,
    // Movies are in another library, which is not supported yet.
    inLibrary: ids && match.target?.kind === "series" ? ids.has(match.target.tvdbId) : null,
  };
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

export async function readLibrary(
  sonarr: Sonarr
): Promise<{ library: Availability; ids?: Set<number> }> {
  try {
    return { library: { status: "ok" }, ids: new Set(await sonarr.getAllSeriesIds()) };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { library: { status: "error", message: error.message } };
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
