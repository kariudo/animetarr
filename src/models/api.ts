// Everything that the UI needs to know about the API. The UI imports its types
// from here (as "@api"), so there is only one copy of them. Add new ones here.
//
// Only types: what the UI imports is erased when it is built.
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";

import type { Preferences } from "./Preferences";

export type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
export type {
  AddBlockRequest,
  BlockedBy,
  BlockEntry,
  BlockList,
  BlockPreview,
  CoveredShow,
  FranchiseLookup,
  WiderFranchise,
} from "./Blocks";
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
export type { Country, Preferences, Sort, Tab } from "./Preferences";
export type { Availability, CorrectedShow, LibraryMovie, LibrarySeason, Listing, SeasonResult, ShowMatch, ShowResult } from "./Season";
export type { LibrarySeries, MonitorNewItems, SeasonsAdded, SeriesInSonarr, SeriesRemoved } from "./SonarrSeries";
export type { Suggestion, SuggestionState } from "./Suggestions";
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
  /** Don't add the series if it is not in Sonarr, or no longer. */
  onlyExisting?: boolean;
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
  /** With `onlyExisting`: Sonarr doesn't have the series. Also if it is deleted meanwhile. */
  | "series-not-in-library"
  /** The series is in Sonarr, but not monitored. */
  | "series-unmonitored"
  /** Sonarr is working on the series, or on its whole library. */
  | "series-busy"
  /** Sonarr could not update the series from TheTVDB. Nothing was changed. */
  | "update-failed"
  /** The change may have been made all the same, so look before trying again. */
  | "outcome-unknown";

/** The codes with which GET and DELETE /series/:tvdbId can fail. */
export type RemoveSeriesErrorCode =
  /** Only for GET. For DELETE, that is a success. */
  | "series-not-in-library"
  /** The series may have been removed all the same, so look before trying again. */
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

/** PATCH /preferences: what to change. It answers with all of them, as GET does. */
export type PreferencesChange = Partial<Preferences>;

/** POST /support/visits, sent once a season is shown. */
export interface SupportVisitRequest {
  /** Today's date where the user is, such as "2026-12-27". */
  day: string;
}

/** Whether to ask for support. */
export interface SupportPromptAnswer {
  show: boolean;
}

/** GET /auth/passkey */
export interface PasskeySignInInfo {
  /**
   * The only origin where signing in with a passkey works, such as
   * "https://animetarr.example.com". Null if it doesn't work, or if there is no
   * passkey yet.
   */
  origin: string | null;
}

/**
 * POST /auth/passkey, with the answer to the options of POST
 * /auth/passkey/options. Answers 204, or 401 if the passkey is refused.
 */
export interface PasskeySignInRequest {
  response: AuthenticationResponseJSON;
  remember: boolean;
}

/** How long saved data lasts: until the server stops, or the container is recreated. */
export type DataLifetime = "process" | "container" | "lasting";

/** Why passkeys can't be used at the address in PUBLIC_URL. */
export type PublicUrlProblem = "not-set" | "not-https" | "ip-address";

/** GET /passkeys */
export interface PasskeySettings {
  /** PUBLIC_URL, the only origin where passkeys work. Null if it is not set. */
  origin: string | null;
  /** Null if there is none. */
  problem: PublicUrlProblem | null;
  dataLifetime: DataLifetime;
  /** The oldest first. */
  passkeys: Passkey[];
}

export interface Passkey {
  id: string;
  name: string;
  /** An ISO date, like the next one. */
  createdAt: string;
  lastUsedAt: string | null;
  /** The host name it was made for. It only works there. */
  host: string;
  /**
   * Why it doesn't work any more: PUBLIC_URL has another host name now, or it
   * was refused because PASSWORD has changed.
   */
  problem: "other-host" | "password-changed" | null;
  /** This session was started with it, and ends when it is removed. */
  isCurrent: boolean;
}

/** POST /passkeys/options. Answers 403 if the password is wrong. */
export interface PasskeyOptionsRequest {
  password: string;
}

export type PasskeyOptions = PublicKeyCredentialCreationOptionsJSON;

/** POST /passkeys, with the answer to those options. Answers with the passkey. */
export interface AddPasskeyRequest {
  name: string;
  response: RegistrationResponseJSON;
}

/** PATCH /passkeys/:id. DELETE removes it. */
export interface RenamePasskeyRequest {
  name: string;
}
