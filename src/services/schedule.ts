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
 * @throws UpstreamError if AniList is unavailable. TheTVDB or Sonarr being
 * unavailable is part of the result.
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
    const own = await getShows(services, "season", year, season, signal);
    const known = new Set(own.map(({ id }) => id));
    const others = withContinuing
      ? await getShows(services, "continuing", year, season, signal)
      : [];
    const shows = [...own, ...others.filter(({ id }) => !known.has(id))];
    const matches = await matcher.matchAll(shows, signal);
    return shows.map((media, index) => ({
      media,
      match: matches[index],
      isContinuing: index >= own.length,
    }));
  };
  const [shows, { library, ids }] = await Promise.all([load(), readLibrary(sonarr)]);
  return {
    year,
    season,
    matchThreshold: matcher.threshold,
    library,
    shows: shows.map((show) => toShowResult(show, ids)),
  };
}

/** @param ids The TheTVDB ids of the library, if it could be read. */
function toShowResult(
  { media, match, isContinuing }: { media: AnichartMedia; match: ShowMatch; isContinuing: boolean },
  ids?: Set<number>
): ShowResult {
  return {
    media: toMedia(media),
    match,
    // Movies are in another library, which is not supported yet.
    inLibrary: ids && match.target?.kind === "series" ? ids.has(match.target.tvdbId) : null,
    isContinuing,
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

/** Ask AniList, or use its recent answer. */
async function getShows(
  { anilist, kv }: { anilist: AniList; kv: KeyValueStore },
  list: "season" | "continuing",
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<AnichartMedia[]> {
  // Change the number when anichartMediaSchema needs more than before.
  const key = `anilist:2:${list}:${year}:${season}`;
  const known = tolerate(() => kv.get(key, z.array(anichartMediaSchema)));
  if (known) return known;
  const shows = await (list === "season"
    ? anilist.getSeasonMedia(year, season, signal)
    : anilist.getContinuingMedia(year, season, signal));
  tolerate(() => kv.set(key, shows, SEASON_LIFETIME_MS));
  return shows;
}

async function readLibrary(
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
