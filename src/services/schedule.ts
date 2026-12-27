import { UpstreamError } from "../errors";
import { type AnichartMedia, Format, GetTitle, type Season, type SeriesData } from "../models";
import type { AniList } from "./anichart";
import { matchSeriesTitle, type TVDB, TVDBLoginError } from "./tvdb";

/**
 * How many shows may fail to be looked up before TheTVDB as a whole counts as
 * unavailable. Below that the season is still worth showing without them.
 */
const MAX_FAILED_LOOKUPS = 2;

/**
 * Get the shows of a season, each matched to TheTVDB.
 *
 * @throws UpstreamError if AniList or TheTVDB is unavailable, rather than
 * returning a list that only looks complete.
 */
export async function getSchedule(
  { anilist, tvdb }: { anilist: AniList; tvdb: TVDB },
  year: number,
  season: Season,
  signal: AbortSignal
): Promise<SeriesData[]> {
  // Get both TV, and ONA
  const tv = await anilist.getSeasonMedia(year, season, Format.TV, signal);
  const ona = await anilist.getSeasonMedia(year, season, Format.ONA, signal);
  const shows = [...tv, ...ona];

  // Stops the remaining lookups once one of them ends the request.
  const stop = new AbortController();
  const stopOrClosed = AbortSignal.any([signal, stop.signal]);
  let failures = 0;

  const match = async (show: AnichartMedia): Promise<SeriesData | undefined> => {
    const title = GetTitle(show);
    if (!title) {
      console.warn(`Skipping AniList show ${show.id}: it has no title.`);
      return undefined;
    }
    try {
      const series = await matchSeriesTitle(tvdb, title, year, season, show, stopOrClosed);
      if (!series) {
        console.warn(
          "Failed to match (a translation alias probably needs to be added to the TVDB): ",
          title,
          season,
          year
        );
      }
      return series;
    } catch (error) {
      if (!(error instanceof UpstreamError) || error instanceof TVDBLoginError) throw error;
      failures++;
      if (failures > MAX_FAILED_LOOKUPS || failures === shows.length) throw error;
      console.warn(`Skipping "${title}": ${error.message}`);
      return undefined;
    }
  };

  try {
    const series = await Promise.all(shows.map(match));
    return series.filter((item) => item !== undefined);
  } catch (error) {
    stop.abort();
    throw error;
  }
}
