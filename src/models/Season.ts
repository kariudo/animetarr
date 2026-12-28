// The API's answers. These types are meant to be shared with the UI, so new
// fields and new values of `status` and `method` may be added, but the existing
// ones keep their meaning.
import type { BlockedBy } from "./Blocks";
import type { MatchCandidate, MatchMethod, MatchTarget, PreviousDecision } from "./Match";
import type { Media } from "./Media";
import type { Season } from "./Season.enum";
import type { Suggestion, SuggestionState } from "./Suggestions";

interface MatchDetails {
  /** From 0 to 100. */
  confidence: number;
  method: MatchMethod;
  /** Short sentences for the user, the most important one first. */
  reasons: string[];
  /** Other possibilities as well as the match itself, the best ones first. */
  candidates: MatchCandidate[];
}

/** What a show is on TheTVDB or TMDB, and how sure that is. */
export type ShowMatch =
  /**
   * `needs-review`: the confidence is below the threshold, so it has to be
   * confirmed by the user before anything is added.
   */
  | (MatchDetails & {
      status: "matched" | "needs-review";
      target: MatchTarget;
      /** The name of the target, if it is known. */
      title: string | null;
      /**
       * What the target is about, in English and as plain text. For a series that
       * is the whole of it, and not only this season. Null if it is not known, or
       * not yet: it can be there the next time.
       */
      description: string | null;
    })
  /** Nothing was found, or the user said that it isn't listed or not wanted. */
  | (MatchDetails & { status: "unmatched" | "not-listed"; target: null })
  /** `restores` is what the user had decided before hiding it, if anything. */
  | (MatchDetails & { status: "hidden"; target: null; restores: PreviousDecision | null })
  /** It could not be looked up. That says nothing about whether it is listed. */
  | { status: "error"; target: null; message: string };

/**
 * Whether Sonarr looks for the episodes of a season. `not-listed`: it knows the
 * series, but not (yet) this season of it. `awaited`: the same, but it will
 * monitor the season once TheTVDB lists it, since it follows the series.
 */
export type LibrarySeason = "monitored" | "not-monitored" | "not-listed" | "awaited";

/** What Radarr does about a movie that it has. It never downloads one that is `not-monitored`. */
export type LibraryMovie = "downloaded" | "monitored" | "not-monitored";

export interface ShowResult {
  /** The show as AniList describes it, which is what identifies it. */
  media: Media;
  match: ShowMatch;
  /** Whether the target is in the library. Null if that is not known. */
  inLibrary: boolean | null;
  /**
   * What the library has of the season that the show is. Null if the series is
   * not in the library, or if the season or its state is not known. If Sonarr
   * monitors every season and new ones, a season that is not known is too.
   */
  librarySeason: LibrarySeason | null;
  /** The same for a movie. Null if it is not in the library, or for a series. */
  libraryMovie: LibraryMovie | null;
  /**
   * The entry of the block list that keeps it out of sight, or null. A blocked
   * show is not looked up, so a season lists it as unmatched. The server always
   * sends this. It is optional for the UI, which doesn't use it yet.
   */
  blockedBy?: BlockedBy | null;
  /**
   * It started in an earlier season, `media.season` of `media.seasonYear`, and
   * still goes on. Only listed if asked for with `?continuing=true`.
   */
  isContinuing: boolean;
  /**
   * How well it fits the library. Only there if suggestions are turned on and
   * ready. Not for what the library has already, what is hidden or blocked, and
   * music videos.
   */
  suggestion?: Suggestion;
}

/**
 * A show after its match was changed. It doesn't depend on a season, so it
 * can't say whether the show continues in one, or how well it fits the library:
 * that stays as it was listed.
 */
export type CorrectedShow = Omit<ShowResult, "isContinuing" | "suggestion">;

/** Whether something could be read, and if not why, as a sentence for the user. */
export type Availability = { status: "ok" } | { status: "error"; message: string };

/** How old the list of a season is. AniList is only asked again now and then. */
export interface Listing {
  /** When AniList gave it, as an ISO date. */
  fetchedAt: string;
  /** Why it could not be renewed since then, as a sentence for the user. */
  refreshError?: string;
}

export interface SeasonResult {
  year: number;
  season: Season;
  /** Matches with a lower confidence need to be reviewed. */
  matchThreshold: number;
  /** The library of Sonarr. If it could not be read, `inLibrary` and `librarySeason` are null for every series. */
  library: Availability;
  /** The same for the movies among them, which are in Radarr if it is set up. */
  movieLibrary: Availability | { status: "not-configured" };
  /**
   * If the list is old, a new one is fetched for the next time. The server always
   * sends this. It is optional for the UI, which doesn't use it yet.
   */
  listing?: Listing;
  /** If it could not be read, `shows` lacks the music videos. */
  music: Availability;
  /**
   * If it could not be read, `shows` lacks the shows that still go on from the
   * seasons before. The same goes for `not-requested`: see `isContinuing`.
   */
  continuing: Availability | { status: "not-requested" };
  /** What the suggestions are based on. Missing if they are turned off. */
  suggestions?: SuggestionState;
  /**
   * Everything of the season, also without a match, and also music. If asked
   * for, followed by the shows that still go on from the seasons before.
   */
  shows: ShowResult[];
}
