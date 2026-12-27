import type { AnichartMedia } from "./AnichartMedia";
import type { Season } from "./Season.enum";
import type { ShowMatch } from "./Season";

/** A show as sent to the UI from before 3.0. See legacySchedule.ts. */
export interface SeriesData {
  /** 0 if there is no match. */
  tvdbId: number;
  title: string;
  queryYear?: number;
  originalTitle: string;
  matchedQuery: string;
  status: string;
  season: Season;
  description: string;
  imageUrl: string;
  /** Such as "2026-10-04". */
  airdate?: string;
  posterUrl: string;
  aliases: string[];
  tags: string[];
  data: AnichartMedia;
  matchStatus: ShowMatch["status"];
  /** The name of the match on TheTVDB, or empty if it is not known. */
  matchTitle: string;
  matchReasons: string[];
}
