import { Season } from './Season.enum';

export interface SeriesData {
  tvdbId: number; // 0 if there is no match.
  title: string;
  queryYear: number;
  originalTitle: string;
  matchedQuery: string;
  status: string;
  season: Season | string;
  description: string;
  imageUrl: string;
  airdate: Date | string;
  posterUrl: string;
  aliases: string[];
  tags?: string[];
  data?: any;
  matchStatus:
    | 'matched'
    | 'needs-review'
    | 'unmatched'
    | 'not-listed'
    | 'hidden'
    | 'error';
  matchTitle: string; // Name on TheTVDB, or empty.
  matchReasons: string[];
  _isLoading?: boolean; // used by application to mark the value in process of action.
}
