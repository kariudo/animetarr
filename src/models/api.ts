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
  RestoredChoice,
} from "./Corrections";
export type { MatchCandidate, MatchMethod, MatchTarget } from "./Match";
export type { MovieAdded } from "./RadarrMovie";
export type { Category, Continuity, Media } from "./Media";
export type { Availability, CorrectedShow, SeasonResult, ShowMatch, ShowResult } from "./Season";
export type { LibrarySeries, SeasonsAdded } from "./SonarrSeries";
export type { ServiceState, ServiceStatus, Status } from "./Status";

/** The body of every answer with an error status. */
export interface ApiErrorBody {
  /** Written for the user. */
  message: string;
  /** Tells apart errors that have the same status, such as "confirm-specials". */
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
  waitForSeason?: boolean;
}

/** POST /movies. It answers with MovieAdded. */
export interface AddMovieRequest {
  tmdbId: number;
}

/** POST /support/visits, sent once a season is shown. */
export interface SupportVisitRequest {
  /** Today's date where the user is, such as "2026-12-27". */
  day: string;
}

/** Whether to ask for support. */
export interface SupportPromptAnswer {
  show: boolean;
}
