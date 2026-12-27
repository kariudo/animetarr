import type { AnichartMedia } from "./AnichartMedia";
import type { Season } from "./Season.enum";

/** A show matched to TheTVDB, as sent to the UI. */
export interface SeriesData {
  tvdbId: number;
  title: string;
  queryYear?: number;
  originalTitle: string;
  matchedQuery: string;
  status: string;
  season: Season;
  description: string;
  imageUrl: string;
  airdate?: Date;
  posterUrl: string;
  aliases: string[];
  tags: string[];
  data: AnichartMedia;
}
