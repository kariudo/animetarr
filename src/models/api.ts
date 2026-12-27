// Everything that the UI needs to know about the API. The UI imports its types
// from here (as "@api"), so there is only one copy of them. Add new ones here.
//
// Only types: what the UI imports is erased when it is built.
export type { AnichartMedia } from "./AnichartMedia";
export type { MatchCandidate, MatchMethod, MatchTarget } from "./Match";
export type { LibraryStatus, SeasonResult, ShowMatch, ShowResult } from "./Season";

/** The body of every answer with an error status. */
export interface ApiErrorBody {
  /** Written for the user. */
  message: string;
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

/** POST /series */
export interface AddSeriesRequest {
  tvdbId: number;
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
