// Everything that the UI needs to know about the API. The UI imports its types
// from here (as "@api"), so there is only one copy of them. Add new ones here.
//
// Only types: what the UI imports is erased when it is built.
export type {
  CandidatesResult,
  MatchChange,
  MovieCandidate,
  PickerCandidate,
  PickerMovie,
  PickerSeries,
  RestoredChoice,
} from "./Corrections";
export type { MatchCandidate, MatchMethod, MatchTarget } from "./Match";
export type { MovieAdded } from "./RadarrMovie";
export type { Category, Continuity, Media } from "./Media";
export type { Availability, CorrectedShow, LibrarySeason, SeasonResult, ShowMatch, ShowResult } from "./Season";
export type { LibrarySeries, MonitorNewItems, SeasonsAdded } from "./SonarrSeries";
export type { ServiceState, ServiceStatus, Status } from "./Status";

/** The body of every answer with an error status. */
export interface ApiErrorBody {
  /** Written for the user. */
  message: string;
  /**
   * Tells apart errors that have the same status, such as "confirm-specials".
   * See `AddSeriesErrorCode` for those of POST /series.
   */
  code?: string;
  /** More about it, depending on the code. */
  [detail: string]: unknown;
}

/** GET /auth/session */
export interface SessionInfo {
  signedIn: boolean;
}

/** POST /auth/session. Answers 204, or 401 if the password is wrong. */
export interface SignInRequest {
  password: string;
  /** Stay signed in after the browser is closed. */
  remember: boolean;
}

/** POST /series. Without a choice it adds every season except the specials. */
export interface AddSeriesRequest {
  tvdbId: number;
  /** 0 holds the specials. */
  season?: number;
  allSeasons?: boolean;
  confirmSpecials?: boolean;
  /** If Sonarr doesn't have the season yet, monitor it once it appears. */
  waitForSeason?: boolean;
  /**
   * Also monitor the seasons after it that have not aired, and those that appear
   * later. If it is left out, a new series does so, except for the specials, and
   * a series that is in Sonarr already keeps its setting. Answers with
   * `SeasonsAdded`, as does every request with a choice.
   */
  laterSeasons?: boolean;
  /** Search even if the season is monitored already. */
  searchAgain?: boolean;
}

/** The codes with which POST /series can fail. */
export type AddSeriesErrorCode =
  /** Season 0 needs `confirmSpecials`. */
  | "confirm-specials"
  /**
   * Sonarr doesn't have the season. The answer has the `seasons` that it has, and
   * `canWait`: whether `waitForSeason` with `laterSeasons` would succeed.
   */
  | "season-not-listed"
  /** The series is in Sonarr, but not monitored. */
  | "series-unmonitored"
  /** Sonarr is working on the series, or on its whole library. */
  | "series-busy"
  /** Sonarr could not update the series from TheTVDB. Nothing was changed. */
  | "update-failed"
  /** The change may have been made all the same, so look before trying again. */
  | "outcome-unknown";

/** POST /movies. It answers with MovieAdded. */
export interface AddMovieRequest {
  tmdbId: number;
}

/** The codes with which POST /movies can fail. */
export type AddMovieErrorCode =
  /** Its settings are missing. */
  | "radarr-not-configured"
  | "movie-not-found"
  /** Radarr said no. The message has its reason. */
  | "movie-refused"
  /** The movie is in Radarr, but neither monitored nor downloaded. */
  | "movie-unmonitored"
  /** Radarr says that it has the movie, but doesn't list it. */
  | "movie-exists";

/** POST /support/visits, sent once a season is shown. */
export interface SupportVisitRequest {
  /** Today's date where the user is, such as "2026-12-27". */
  day: string;
}

/** Whether to ask for support. */
export interface SupportPromptAnswer {
  show: boolean;
}
