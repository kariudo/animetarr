// Finds the season of a TheTVDB series that starts together with an AniList show.
import { type AnichartMedia, AIRED_ORDER, type TVDBSeriesDetails } from "../models";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A longer break between two episodes separates two parts of a season. */
const BREAK_DAYS = 21;
/**
 * AniList has the date in Japan, and often that of an early release on a
 * streaming service, which is up to a week before the broadcast.
 */
const DAYS_BEFORE = 4;
const DAYS_AFTER = 8;

/** The days on which the first episode is expected, in milliseconds. */
export interface StartDate {
  from: number;
  to: number;
  /** AniList knows the day, not only the month. */
  isExact: boolean;
}

/** When a show starts, or undefined if AniList doesn't know the month. */
export function startOf(show: Pick<AnichartMedia, "startDate">): StartDate | undefined {
  const { year, month, day } = show.startDate ?? {};
  if (!year || !month) return undefined;
  const first = Date.UTC(year, month - 1, day ?? 1);
  // Day 0 of the next month is the last day of this one.
  const last = day ? first : Date.UTC(year, month, 0);
  return { from: first, to: last, isExact: Boolean(day) };
}

/** For a show of which only the year is known. */
export function wholeYear(year: number): StartDate {
  return { from: Date.UTC(year, 0, 1), to: Date.UTC(year, 11, 31), isExact: false };
}

export function parseDay(value: string | null | undefined): number | undefined {
  const time = Date.parse(value ?? "");
  return Number.isNaN(time) ? undefined : time;
}

/** Whether something that aired then can be the first episode of the show. */
export function isStart(start: StartDate, aired: number): boolean {
  return aired >= start.from - DAYS_BEFORE * DAY_MS && aired <= start.to + DAYS_AFTER * DAY_MS;
}

/** The days between a date and the start of a show, or 0 within its month. */
export function daysApart(start: StartDate, aired: number): number {
  return Math.max(0, start.from - aired, aired - start.to) / DAY_MS;
}

export interface SeasonDates {
  number: number;
  /** When its episodes aired or will air, in order. Undated ones are left out. */
  aired: number[];
}

/** The seasons in the order that Sonarr uses, or undefined if it's not known. */
export function seasonsOf(series: TVDBSeriesDetails): SeasonDates[] | undefined {
  // Its episodes are numbered in another way, such as that of the DVDs.
  if ((series.defaultSeasonType ?? AIRED_ORDER) !== AIRED_ORDER) return undefined;
  const seasons = new Map<number, number[]>();
  for (const { number, type } of series.seasons) {
    if (type.id === AIRED_ORDER) seasons.set(number, []);
  }
  for (const { seasonNumber, aired } of series.episodes) {
    const dates = seasons.get(seasonNumber) ?? [];
    seasons.set(seasonNumber, dates);
    const time = parseDay(aired);
    if (time !== undefined) dates.push(time);
  }
  return [...seasons]
    .map(([number, aired]) => ({ number, aired: aired.sort((a, b) => a - b) }))
    .sort((a, b) => a.number - b.number);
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

export interface SeasonStart {
  season: number;
  /** When its first episode aired, or the first one after a break. */
  aired: number;
}

/**
 * Find the season that starts, or goes on after a break, when the show starts.
 * An episode in the middle of a run says nothing: weekly shows always have one.
 *
 * Specials only count if there is nothing else.
 */
export function findSeason(seasons: SeasonDates[], start: StartDate): SeasonStart | undefined {
  const starts = seasons.flatMap(({ number, aired }) =>
    aired
      .filter((time, index) => index === 0 || time - aired[index - 1] > BREAK_DAYS * DAY_MS)
      .filter((time) => isStart(start, time))
      .map((time) => ({ season: number, aired: time }))
  );
  const regular = starts.filter(({ season }) => season > 0);
  return (regular.length > 0 ? regular : starts)
    .sort((a, b) => daysApart(start, a.aired) - daysApart(start, b.aired))
    .at(0);
}
