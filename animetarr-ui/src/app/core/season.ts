/** The seasons of a year, in order. Also their names in the API and the URL. */
export const SEASON_NAMES = ["winter", "spring", "summer", "fall"] as const;

export type SeasonName = (typeof SEASON_NAMES)[number];

export interface Season {
  year: number;
  name: SeasonName;
}

/** The earliest year for which the API answers. */
export const FIRST_YEAR = 1940;

/** A number that is one higher for the next season. */
const position = ({ year, name }: Season) => year * 4 + SEASON_NAMES.indexOf(name);

const atPosition = (index: number): Season => ({
  year: Math.floor(index / 4),
  name: SEASON_NAMES[index % 4],
});

/** December already belongs to the winter of the next year. */
export function currentSeason(now = new Date()): Season {
  return atPosition(now.getFullYear() * 4 + Math.floor((now.getMonth() + 1) / 3));
}

export function lastYear(now = new Date()): number {
  return currentSeason(now).year + 1;
}

/** The season before (-1) or after (1), if there is one to show. */
export function neighbour(season: Season, step: -1 | 1): Season | undefined {
  const next = atPosition(position(season) + step);
  return isAvailable(next.year) ? next : undefined;
}

/**
 * Whether it is further away than the next season. Little is known about those,
 * so shows are missing and dates are wrong.
 */
export function isFarAhead(season: Season, now = new Date()): boolean {
  return position(season) - position(currentSeason(now)) > 1;
}

/** Undefined if they are not a season that can be shown. */
export function parseSeason(year: string, name: string): Season | undefined {
  const known = SEASON_NAMES.find((candidate) => candidate === name.toLowerCase());
  return known && /^\d{4}$/.test(year) && isAvailable(Number(year))
    ? { year: Number(year), name: known }
    : undefined;
}

const isAvailable = (year: number) => year >= FIRST_YEAR && year <= lastYear();

export const seasonPath = ({ year, name }: Season) => ["/dashboard", String(year), name];

/** Such as "Fall 2026". */
export const seasonLabel = ({ year, name }: Season) =>
  `${name[0].toUpperCase()}${name.slice(1)} ${year}`;
