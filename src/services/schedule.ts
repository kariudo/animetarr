import { z } from "zod";

import { HttpError } from "../errors";
import {
  type AnichartMedia,
  anichartMediaSchema,
  Format,
  type LibraryStatus,
  type Season,
  type SeasonResult,
  type ShowMatch,
  type ShowResult,
} from "../models";
import type { AniList } from "./anichart";
import { StorageError } from "./db";
import type { Matcher } from "./matcher";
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

/**
 * Get every show of a season with its match and whether it is in the library.
 *
 * @throws UpstreamError if AniList is unavailable. TheTVDB or Sonarr being
 * unavailable is part of the result.
 */
export async function getSeason(
  services: ScheduleServices,
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<SeasonResult> {
  const [shows, { library, ids }] = await Promise.all([
    getMatchedShows(services, year, season, signal),
    readLibrary(services.sonarr),
  ]);
  return {
    year,
    season,
    matchThreshold: services.matcher.threshold,
    library,
    shows: shows.map((show) => toShowResult(show, ids)),
  };
}

/** @param ids What the library has, or undefined if that is not known. */
export function toShowResult(
  { media, match }: { media: AnichartMedia; match: ShowMatch },
  ids?: Set<number>
): ShowResult {
  return {
    media,
    match,
    // Movies are in another library, which is not supported yet.
    inLibrary: ids && match.target?.kind === "series" ? ids.has(match.target.tvdbId) : null,
  };
}

export async function getMatchedShows(
  { anilist, matcher, kv }: Omit<ScheduleServices, "sonarr">,
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<{ media: AnichartMedia; match: ShowMatch }[]> {
  const shows: AnichartMedia[] = [];
  for (const format of [Format.TV, Format.ONA]) {
    shows.push(...(await getShows({ anilist, kv }, year, season, format, signal)));
  }
  const matches = await matcher.matchAll(shows, signal);
  return shows.map((media, index) => ({ media, match: matches[index] }));
}

/** Ask AniList, or use its recent answer. */
async function getShows(
  { anilist, kv }: { anilist: AniList; kv: KeyValueStore },
  year: number,
  season: Season,
  format: Format,
  signal: AbortSignal
): Promise<AnichartMedia[]> {
  const key = `anilist:${year}:${season}:${format}`;
  const known = tolerate(() => kv.get(key, z.array(anichartMediaSchema)));
  if (known) return known;
  const shows = await anilist.getSeasonMedia(year, season, format, signal);
  tolerate(() => kv.set(key, shows, SEASON_LIFETIME_MS));
  return shows;
}

export async function readLibrary(
  sonarr: Sonarr
): Promise<{ library: LibraryStatus; ids?: Set<number> }> {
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
