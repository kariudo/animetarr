import type { SonarrEpisode, SonarrSeason } from "../models";

/**
 * Sort the seasons after `season` by whether any of their episodes has aired.
 * The specials are never among them.
 *
 * A season without dates counts as not aired only if it comes after everything
 * that has. That is how TheTVDB lists a season that was just announced, also of
 * a series that it calls ended: with one episode as a placeholder. Several
 * episodes without dates in such a series are old ones that nobody dated.
 * Otherwise it counts as released, so that old episodes are not taken for new
 * ones.
 */
export function sortLaterSeasons(
  season: number,
  seasons: SonarrSeason[],
  episodes: SonarrEpisode[],
  /** Whether the series has ended, or is gone from TheTVDB. */
  isOver: boolean,
  now = Date.now()
): { upcoming: number[]; released: number[] } {
  const hasAired = ({ airDateUtc, hasFile }: SonarrEpisode) =>
    hasFile || (airDateUtc !== null && Date.parse(airDateUtc) <= now);
  const lastAired = Math.max(0, ...episodes.filter(hasAired).map((e) => e.seasonNumber));

  const isUpcoming = (number: number) => {
    const own = episodes.filter((episode) => episode.seasonNumber === number);
    if (own.some(hasAired)) return false;
    if (own.some(({ airDateUtc }) => airDateUtc !== null)) return true;
    if (isOver && own.length > 1) return false;
    // Without any episodes, Sonarr doesn't know the series yet.
    return episodes.length > 0 && number > lastAired;
  };
  const later = seasons.map(({ seasonNumber }) => seasonNumber).filter((n) => n > season);
  return {
    upcoming: later.filter(isUpcoming),
    released: later.filter((number) => !isUpcoming(number)),
  };
}
